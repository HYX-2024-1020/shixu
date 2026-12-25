import http from "node:http";
import { Readable } from "node:stream";
import { randomBytes } from "node:crypto";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { realpathSync, existsSync } from "node:fs";
import { AccountRegistry } from "./sync-accounts.mjs";
import { createSyncService } from "./sync-server.mjs";
import { SyncError } from "./sync-store.mjs";
import { createServerAI } from "./sync-provider.mjs";
import { createReadingRoutes } from "./reading/routes.mjs";
import { AccountsV4 } from "./accounts-v4.mjs";
import { OriginalStore, originalMemoryPool } from "./originals.mjs";
import { acquireDataLease, resolveDataVersion } from "./data-versions.mjs";
import { TenantPool } from "./tenant-pool.mjs";
import {
  sendJson as send,
  readBody as body,
  parseJsonBody as parse,
  buildAccountPayload,
  wechatCodeExchange,
} from "./sync-http.mjs";
import { handlePublicSyncRoute } from "./sync-auth-routes.mjs";

export { wechatCodeExchange };

export const DEFAULT_AI_LIMITS = Object.freeze({
  enabled: false,
  concurrency: 2,
  queueLength: 20,
  maxInputBytes: 24000,
  maxOutputTokens: 1024,
  taskBudgetMicros: 0,
  dailyBudgetMicros: 0,
});
// This module never opens the legacy workspace.sqlite. Each account gets its own
// SQLite file, including its records, cursors, blobs, idempotency log and jobs.
export function createMultiUserService(options) {
  const lease = acquireDataLease(options.directory, "runtime"),
    cleanup = [() => lease.release()];
  function abortStartup() {
    const errors = [];
    while (cleanup.length) {
      try { cleanup.pop()(); } catch (e) { errors.push(e); }
    }
    if (errors.length) throw new AggregateError(errors, "STARTUP_CLEANUP_FAILED");
  }
  try {
    const selected = resolveDataVersion(lease, {
      ledgerPath: options.reading?.ledger?.db.location() || undefined,
    });
    if (
      selected.version &&
      (!options.reading || !options.reading.ledger.db.location())
    )
      throw Error("VERSIONED_READING_REQUIRED");
    const service = createAccountService(
      { ...options, directory: selected.directory },
      cleanup,
    );
    service.server.once("close", () => {
      if (options.reading) service.drained().then(() => lease.release());
      else lease.release();
    });
    return {
      ...service,
      abortStartup,
      dataVersion: selected.version,
      async quiesce() {
        await new Promise((done, reject) =>
          service.server.close((error) => (error ? reject(error) : done())),
        );
        await service.drained();
        lease.release();
      },
    };
  } catch (error) {
    try { abortStartup(); } catch (cause) { error.cleanupError = cause; }
    throw error;
  }
}
function createAccountService(
  {
    directory,
    secret,
    origin = "https://sync.shixunote.top",
    ai = null,
    aiLimits = {},
    wechat = null,
    reading = null,
    shutdownGraceMs = 30000,
  },
  startupCleanup,
) {
  if (
    !Number.isSafeInteger(shutdownGraceMs) ||
    shutdownGraceMs < 1 ||
    shutdownGraceMs > 30000
  )
    throw Error("INVALID_SHUTDOWN_GRACE");
  if (new URL(origin).origin !== origin)
    throw Error("Origin must not contain a path");
  if (
    reading &&
    "credentials" in reading &&
    typeof reading.credentials !== "boolean"
  )
    throw Error("INVALID_ACCOUNT_CONFIGURATION");
  if (reading) {
    if (
      !reading.ledger ||
      typeof reading.reader !== "function" ||
      typeof reading.provider !== "function" ||
      !reading.modelVersion
    )
      throw Error("READING_CONFIGURATION_REQUIRED");
    reading.ledger.price(reading.priceId);
    reading.ledger.audit();
  }
  const limits = { ...DEFAULT_AI_LIMITS, ...aiLimits };
  for (const [key, value] of Object.entries(limits)) {
    if (key === "enabled") {
      if (typeof value !== "boolean") throw Error("Invalid AI enabled flag");
    } else if (!Number.isSafeInteger(value) || value < 0 || value > 1000000000)
      throw Error("Invalid AI limit: " + key);
  }
  if (
    limits.concurrency < 1 ||
    limits.concurrency > 2 ||
    limits.queueLength < 1 ||
    limits.maxInputBytes < 1 ||
    limits.maxOutputTokens < 1
  )
    throw Error("Invalid AI queue configuration");
  const registry = new AccountRegistry(directory, secret),
    tenants = new TenantPool({
      maxSize: 64,
      // Keep reading-attached tenants and any tenant with pending jobs pinned.
      isPinned: (userId) =>
        !!readingRoutes ||
        !!registry.db
          .prepare(
            "SELECT 1 FROM ai_usage WHERE user_id=? AND state='pending' LIMIT 1",
          )
          .get(userId),
      onEvict: (_userId, service) => {
        service.jobs.stop();
        service.store.originals?.close();
        service.store.close();
      },
    });
  startupCleanup.push(()=>registry.close());
  if (
    registry.db
      .prepare("SELECT 1 FROM account_meta WHERE key='auth_v4'")
      .get() &&
    !reading?.credentials
  ) {
    registry.close();
    throw Error("AUTH_V4_REQUIRED");
  }
  const originalPool = originalMemoryPool();
  const credentials = reading?.credentials ? new AccountsV4(registry) : null;
  if(credentials)startupCleanup.push(()=>credentials.close());
  if (credentials)
    for (const intent of registry.db
      .prepare("SELECT account FROM account_grant_intents")
      .all())
      reading.ledger.grantInitial(intent.account);
  const readingRoutes = reading
    ? createReadingRoutes({
        ...reading,
        registration: !!credentials,
        authorize: (account, device) => {
          const binding = registry.authenticate(registry.token({ id: device }));
          if (binding.user_id !== account)
            throw new SyncError(403, "FORBIDDEN", "设备不属于此账号");
        },
        enabled: () => reading.enabled === true && !registry.aiPaused(),
      })
    : null;
  if(readingRoutes)startupCleanup.push(()=>readingRoutes.finalizeShutdown());
  let running = 0,
    closed = false;
  let finalized = false;
  const assertLive = () => {
    if (finalized)
      throw new SyncError(503, "SERVICE_CLOSING", "服务正在关闭，请稍后重试");
  };
  const waiting = [];
  let uploadGuard = () => {};
  async function acquire(signal) {
    if (closed || signal.aborted) throw Error("Stopped");
    if (running < limits.concurrency) {
      running++;
      return;
    }
    await new Promise((resolve, reject) => {
      const entry = { resolve, reject, signal, abort: null };
      entry.abort = () => {
        const index = waiting.indexOf(entry);
        if (index >= 0) waiting.splice(index, 1);
        reject(Error("Stopped"));
      };
      signal.addEventListener("abort", entry.abort, { once: true });
      waiting.push(entry);
    });
  }
  function release() {
    const next = waiting.shift();
    if (next) {
      next.signal.removeEventListener("abort", next.abort);
      next.resolve();
    } else running--;
  }
  function tenant(userId, includeDisabledMetadata = false) {
    if (tenants.has(userId)) {
      const service = tenants.get(userId);
      return service;
    }
    // IDs originate exclusively from our registry, never from a URL/body.
    if (!/^[a-f0-9-]{36}$/.test(userId))
      throw Error("Invalid internal account ID");
    // Startup also retains disabled accounts' task metadata for management.
    // This does not authorize their devices or resume their queued work.
    let account;
    if (includeDisabledMetadata) {
      const row=registry.db.prepare("SELECT id,enabled,limits FROM accounts WHERE id=?").get(userId);
      if(!row)throw Error("Invalid internal account ID");
      account={id:row.id,limits:JSON.parse(row.limits),disabled:!row.enabled};
    } else account = registry.account(userId);
    const database = join(directory, "users", userId, "workspace.sqlite");
    const wrap =
      (fn) =>
      async (...args) => {
        const context = args.pop();
        const signal = args.at(-1);
        await acquire(signal);
        try {
          registry.account(userId);
          registry.authenticate(registry.token({ id: context.deviceId }));
          if (!limits.enabled || registry.aiPaused())
            throw new SyncError(503, "AI_DISABLED", "服务端 AI 已暂停");
          return await fn(...args, { maxOutputTokens: limits.maxOutputTokens });
        } finally {
          release();
        }
      };
    const service = createSyncService({
      originalsV4: !!readingRoutes,
      database,
      password: randomBytes(32).toString("base64url"),
      origin,
      ai:
        ai && !readingRoutes
          ? {
              ...(ai.organize ? { organize: wrap(ai.organize) } : {}),
              ...(ai.chat ? { chat: wrap(ai.chat) } : {}),
            }
          : null,
      fileLimits: {
        maxWorkspaceBytes: Math.max(1, account.limits.storageBytes),
      },
      jobHooks: {
        authorize: (deviceId) =>
          registry.authenticate(registry.token({ id: deviceId })),
        reserve(id, fingerprint, packet, request) {
          const payload = JSON.stringify({
            packet,
            instruction: request.instruction,
          });
          if (Buffer.byteLength(payload) > limits.maxInputBytes)
            throw new SyncError(
              413,
              "AI_INPUT_LIMIT",
              "AI 输入超过限制，请缩减材料",
            );
          registry.reserve(userId, id, fingerprint, limits);
        },
        release: (id) => registry.release(userId, id),
        finish: (id, state) => registry.finish(userId, id, state),
      },
    });
    startupCleanup.push(()=>{service.jobs.stop();service.store.originals?.close();service.store.close();});
    // Also check queued work and result application against the authoritative
    // registry, so disabling/revoking takes effect without restarting a tenant.
    const apply = service.store.apply.bind(service.store);
    service.store.apply = (deviceId, ...args) => {
      registry.authenticate(registry.token({ id: deviceId }));
      return apply(deviceId, ...args);
    };
    const storedBytes = () => {
      const db = service.store.db;
      return db
        .prepare(
          `SELECT
        (SELECT COALESCE(SUM(length(CAST(data AS BLOB))),0) FROM sync_records) +
        ${readingRoutes ? "0" : "(SELECT COALESCE(SUM(size),0) FROM sync_blobs)"} +
        (SELECT COALESCE(SUM(length(CAST(request AS BLOB))+COALESCE(length(CAST(output AS BLOB)),0)),0) FROM sync_jobs) +
        (SELECT COUNT(*)*256 FROM sync_operations) AS n`,
        )
        .get().n;
    };
    function checkStorage(delta) {
      if (storedBytes() + delta > registry.account(userId).limits.storageBytes)
        throw new SyncError(
          413,
          "STORAGE_QUOTA",
          "账号存储空间已满，请保留本地资料或联系管理员",
        );
    }
    service.store.validateStorage = (next, current) =>
      checkStorage(
        Buffer.byteLength(JSON.stringify(next)) -
          Buffer.byteLength(JSON.stringify(current?.data || null)) +
          256,
      );
    service.store.validateBlobStorage = checkStorage;
    if (readingRoutes)
      new OriginalStore(service.store, {
        pool: originalPool,
        ...reading.originals,
      });
    readingRoutes?.attach(userId, service.store, { resume: !account.disabled });
    tenants.set(userId, service);
    if (!readingRoutes) for (const row of registry.db
      .prepare(
        "SELECT job_id FROM ai_usage WHERE user_id=? AND state='pending'",
      )
      .all(userId)) {
      const job = service.jobs.get(row.job_id);
      if (!job || !["queued", "running", "applying"].includes(job.state))
        registry.finish(userId, row.job_id, job?.state || "interrupted");
    }
    service.jobs.start();
    return service;
  }
  const requests = new Set();
  let originalUploadReaders = 0;
  const readOriginalBody = async (req) => {
    if (originalUploadReaders >= 2)
      throw new SyncError(
        503,
        "ORIGINAL_UPLOAD_BUSY",
        "原件上传繁忙，请稍后重试",
      );
    originalUploadReaders++;
    try {
      return await body(req, 10 * 1024 * 1024);
    } finally {
      originalUploadReaders--;
    }
  };
  const handleRequest = async (req, res) => {
    try {
      if (closed)
        throw new SyncError(503, "SERVICE_CLOSING", "服务正在关闭，请稍后重试");
      if (req.headers.origin && req.headers.origin !== origin)
        throw new SyncError(403, "UNTRUSTED_ORIGIN", "请求来源不受信任");
      if (
        await handlePublicSyncRoute(req, res, {
          registry,
          credentials,
          readingRoutes,
          reading,
          wechat,
          ai,
          limits,
          tenant,
          assertLive,
        })
      )
        return;
      // v2 enrollment and all v2 data endpoints are inaccessible in account mode.
      const isReading = req.url.startsWith("/api/v4/") && !!readingRoutes;
      if (!req.url.startsWith("/api/v3/") && !isReading)
        throw new SyncError(404, "NOT_FOUND", "没有这个接口");
      if (
        !isReading &&
        !/^\/api\/v3\/(account|device|changes|operations|jobs(?:\/[a-zA-Z0-9_-]{1,120})?|attachments\/[a-zA-Z0-9_-]{1,120}\/[a-zA-Z0-9_-]{1,120})$/.test(
          req.url.split("?")[0],
        )
      )
        throw new SyncError(404, "NOT_FOUND", "没有这个接口");
      const token = req.headers.authorization?.match(/^Bearer (\S+)$/)?.[1];
      const binding = registry.authenticate(token),
        account = registry.account(binding.user_id);
      if (
        (req.method === "PUT" && /\/files\//.test(req.url)) ||
        (req.method === "POST" &&
          /^\/api\/v4\/submissions(?:\?|$)/.test(req.url))
      )
        uploadGuard();
      registry.rate(
        "account:" + binding.user_id,
        account.limits.requestsPerMinute,
      );
      const bytes =
        isReading && req.method === "PUT"
          ? await readOriginalBody(req)
          : await body(req, req.method === "PUT" ? 10 * 1024 * 1024 : 1000000);
      assertLive();
      registry.authenticate(token); // Revocation may happen while bytes arrive.
      if (binding.kind === "windows")
        registry.proof(binding, req.method, req.url, bytes, req.headers);
      if (
        credentials?.passwordResetState(binding.user_id) &&
        ![
          "/api/v3/account",
          "/api/v4/auth/password",
          "/api/v4/devices",
        ].includes(req.url)
      )
        throw new SyncError(
          403,
          "PASSWORD_CHANGE_REQUIRED",
          "管理员已重置密码，请在账号设置中先修改临时密码，再同步和使用 AI",
        );
      const service = tenant(binding.user_id);
      const credentialValue =
        credentials &&
        req.method === "POST" &&
        /^\/api\/v4\/(?:auth\/(?:claim-legacy|password)|devices\/[\w-]{1,90}\/revoke)$/.test(
          req.url,
        )
          ? parse(req, bytes)
          : null;
      if (credentialValue && credentialValue.contractVersion !== 1)
        throw new SyncError(426, "CLIENT_UPGRADE_REQUIRED", "请更新客户端");
      if (
        credentials &&
        req.url === "/api/v4/auth/claim-legacy" &&
        req.method === "POST"
      ) {
        const value = credentialValue;
        send(
          res,
          200,
          await credentials.claim(
            binding.user_id,
            value,
            binding.id,
            req.socket.remoteAddress,
          ),
        );
        return;
      }
      if (
        credentials &&
        req.url === "/api/v4/devices" &&
        req.method === "GET"
      ) {
        send(res, 200, {
          contractVersion: 1,
          devices: credentials.devices(binding.user_id),
        });
        return;
      }
      if (
        credentials &&
        req.url === "/api/v4/auth/password" &&
        req.method === "POST"
      ) {
        send(
          res,
          200,
          await credentials.changePassword(
            binding.user_id,
            credentialValue,
            binding.id,
            req.socket.remoteAddress,
          ),
        );
        return;
      }
      const revoke =
        credentials &&
        /^\/api\/v4\/devices\/([\w-]{1,90})\/revoke$/.exec(req.url);
      if (revoke && req.method === "POST") {
        send(
          res,
          200,
          credentials.revoke(
            binding.user_id,
            revoke[1],
            credentialValue.operationId,
          ),
        );
        return;
      }
      if (isReading) {
        send(
          res,
          req.method === "POST" ? 202 : 200,
          await readingRoutes.handle({
            account: binding.user_id,
            device: binding.id,
            store: service.store,
            method: req.method,
            url: new URL(req.url, origin),
            value:
              req.method === "PUT" ? {} : bytes.length ? parse(req, bytes) : {},
            bytes,
            headers: req.headers,
          }),
        );
        return;
      }
      if (readingRoutes && req.url === "/api/v3/jobs" && req.method === "POST")
        throw new SyncError(
          426,
          "CLIENT_UPGRADE_REQUIRED",
          "请升级客户端以使用累计额度任务；原文已保留",
        );
      if (
        readingRoutes &&
        req.url.startsWith("/api/v3/changes?") &&
        req.method === "GET"
      ) {
        const url = new URL(req.url, origin);
        const pull = service.store.pull({
          cursor: Number(url.searchParams.get("cursor") || 0),
          epoch: url.searchParams.get("epoch"),
          limit: Number(url.searchParams.get("limit") || 100),
        });
        if (
          pull.records.some(
            (r) =>
              r.data?.processingCoverage?.partial ||
              Buffer.byteLength(JSON.stringify(r)) > 400000,
          )
        )
          throw new SyncError(
            426,
            "CLIENT_UPGRADE_REQUIRED",
            "这次投递包含部分或长结果，请升级客户端后继续同步；本地队列已保留",
          );
        send(res, 200, pull);
        return;
      }
      service.files.limits.maxWorkspaceBytes = Math.max(
        1,
        account.limits.storageBytes,
      );
      if (req.url === "/api/v3/account" && req.method === "GET") {
        send(
          res,
          200,
          buildAccountPayload({
            account,
            service,
            registry,
            credentials,
            readingRoutes,
            reading,
            ai,
            limits,
          }),
        );
        return;
      }
      if (req.url === "/api/v3/device" && req.method === "DELETE") {
        registry.revoke(binding.user_id, binding.kind);
        service.store.revokeDevice(binding.id);
        send(res, 200, { ok: true });
        return;
      }
      if (req.method === "PUT" && !account.limits.storageBytes)
        throw new SyncError(413, "STORAGE_QUOTA", "附件空间已暂停");
      // Replay already bounded bytes into the existing protocol handler. Every
      // handler is reached only after account auth and routed to that account DB.
      const inner = Readable.from(bytes.length ? [bytes] : []);
      Object.assign(inner, {
        method: req.method,
        url: req.url.replace(/^\/api\/v3\//, "/api/v2/"),
        headers: req.headers,
        socket: req.socket,
      });
      // The legacy enrollment handler must never be reachable through the router.
      if (
        inner.url.split("?")[0] === "/api/v2/devices" ||
        inner.url.split("?")[0] === "/api/v2/status"
      )
        throw new SyncError(404, "NOT_FOUND", "没有这个接口");
      // Await the accepted upload/operation handler itself, including replayed
      // bytes, so shutdown cannot close its tenant DB during an async body read.
      await service.handleRequest(inner, res);
    } catch (error) {
      if (res.destroyed) return;
      if (res.headersSent) {
        res.destroy();
        return;
      }
      if (error instanceof SyncError && error.code === "RATE_LIMIT")
        res.setHeader("Retry-After", error.details.retryAfterSeconds);
      send(res, error instanceof SyncError ? error.status : 500, {
        code: error instanceof SyncError ? error.code : "INTERNAL_ERROR",
        error:
          error instanceof SyncError
            ? error.message
            : "服务暂时不可用，本地内容已保留",
        ...(error instanceof SyncError ? error.details : {}),
      });
    }
  };
  const server = http.createServer((req, res) => {
    const pending = handleRequest(req, res);
    requests.add(pending);
    pending.then(
      () => requests.delete(pending),
      () => {
        requests.delete(pending);
        res.destroy();
      },
    );
  });
  server.requestTimeout = 15000;
  server.headersTimeout = 10000;
  // Resume durable queued work even if a user has not opened their client yet.
  if (readingRoutes)
    for (const account of registry.db
      .prepare("SELECT id FROM accounts")
      .all()) {
      if (existsSync(join(directory, "users", account.id, "workspace.sqlite")))
        tenant(account.id, true);
    }
  if (!readingRoutes)
    for (const row of registry.db
      .prepare("SELECT DISTINCT user_id FROM ai_usage WHERE state='pending'")
      .all()) {
      try {
        tenant(row.user_id);
      } catch {
        registry.db
          .prepare(
            "UPDATE ai_usage SET state='interrupted' WHERE user_id=? AND state='pending'",
          )
          .run(row.user_id);
      }
    }
  let drained = Promise.resolve();
  const finishClose = () => {
    for (const service of tenants.values()) {
      service.jobs.stop();
      service.store.originals?.close();
      service.store.close();
    }
    for (const entry of waiting.splice(0)) {
      entry.signal.removeEventListener("abort", entry.abort);
      entry.reject(Error("Stopped"));
    }
    registry.close();
  };
  const beginShutdown = () => {
    if (closed) return;
    closed = true;
    drained = (async () => {
      let timer;
      const completed = Promise.allSettled([
        ...requests,
        readingRoutes.close(),
      ]).then(() => true);
      const withinGrace = await Promise.race([
        completed,
        new Promise((resolve) => {
          timer = setTimeout(() => resolve(false), shutdownGraceMs);
        }),
      ]);
      clearTimeout(timer);
      finalized = true;
      credentials?.close();
      if (!withinGrace) {
        readingRoutes.finalizeShutdown();
        server.closeAllConnections();
      }
      finishClose();
    })();
  };
  // Start cancellation before waiting for HTTP connections: an upstream may
  // ignore cancellation while its HTTP request is still open.
  if (readingRoutes) {
    const nativeClose = server.close.bind(server);
    server.close = (...args) => {
      beginShutdown();
      return nativeClose(...args);
    };
  }
  server.on("close", () => {
    if (readingRoutes) beginShutdown();
    else {
      closed = true;
      finishClose(); // v3 backup callers require synchronous closure.
    }
  });
  return {
    server,
    registry,
    limits,
    readingRoutes,
    credentials,
    setUploadGuard(guard) {
      if (typeof guard !== "function") throw Error("INVALID_GUARD");
      uploadGuard = guard;
    },
    drained: () => drained,
  };
}
if (
  process.argv[1] &&
  existsSync(process.argv[1]) &&
  [resolve(process.argv[1]), realpathSync(process.argv[1])].some(
    (path) => import.meta.url === pathToFileURL(path).href,
  )
) {
  process.umask(0o077);
  const { server } = createMultiUserService({
    directory: resolve(process.env.SYNC_ACCOUNT_DIR || "data/accounts-v3"),
    secret: process.env.SYNC_ACCOUNT_SECRET,
    origin: process.env.SYNC_ORIGIN || "https://sync.shixunote.top",
    ai:
      process.env.SYNC_AI_ENABLED === "true" && process.env.DEEPSEEK_API_KEY
        ? createServerAI({
            apiKey: process.env.DEEPSEEK_API_KEY,
            model: process.env.DEEPSEEK_MODEL,
          })
        : null,
    aiLimits: {
      enabled: process.env.SYNC_AI_ENABLED === "true",
      concurrency: Number(process.env.SYNC_AI_CONCURRENCY || 2),
      queueLength: Number(process.env.SYNC_AI_QUEUE_LENGTH || 20),
      maxInputBytes: Number(process.env.SYNC_AI_MAX_INPUT_BYTES || 24000),
      maxOutputTokens: Number(process.env.SYNC_AI_MAX_OUTPUT_TOKENS || 1024),
      taskBudgetMicros: Number(process.env.SYNC_AI_TASK_BUDGET_MICROS || 0),
      dailyBudgetMicros: Number(process.env.SYNC_AI_DAILY_BUDGET_MICROS || 0),
    },
    wechat:
      process.env.WECHAT_APP_ID && process.env.WECHAT_APP_SECRET
        ? wechatCodeExchange(
            process.env.WECHAT_APP_ID,
            process.env.WECHAT_APP_SECRET,
          )
        : null,
  });
  server.listen(Number(process.env.SYNC_PORT || 8788), "127.0.0.1");
  const stop = () => server.close();
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
}
