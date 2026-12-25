import {
  applyChatChanges,
  undoCardMerge,
  CardOperationError,
} from "../generated/ai-core.mjs";
import { createPageCache } from "../../../packages/sync-core/reading-transport.mjs";
import { ReadingTasks } from "./tasks.mjs";
import { createReadingScheduler } from "./scheduler.mjs";
import { SyncError } from "../sync-store.mjs";
import {
  ROUTE_ACTIVE_STATES as active,
  routeFail as fail,
  buildTaskView,
  buildAdminTaskView,
  buildReadingCapabilities,
  pagedRecord as paged,
} from "./route-views.mjs";

// Explicitly injected into an isolated service. No automatic wallet grant,
// migration, provider configuration or production enablement.
export function createReadingRoutes({
  ledger,
  reader,
  provider,
  priceId,
  modelVersion,
  authorize,
  enabled = () => true,
  registration = false,
  materialNoticeRequired = false,
  activeLimitMs = 1800000,
  executorIdentity,
}) {
  if (
    !ledger ||
    typeof reader !== "function" ||
    typeof provider !== "function" ||
    typeof authorize !== "function" ||
    !Number.isInteger(activeLimitMs) ||
    activeLimitMs < 1 ||
    activeLimitMs > 1800000
  )
    throw Error("READING_CONFIGURATION_REQUIRED");
  ledger.price(priceId);
  ledger.audit();
  ledger.recoverSent();
  for (const call of ledger.db
    .prepare("SELECT id FROM reading_calls WHERE state='reserved'")
    .all())
    ledger.releaseUnsent(call.id);
  const scheduler = createReadingScheduler(),
    engines = new Map(),
    inflight = new Map(),
    pageCache = createPageCache(16);
  let closed = false;
  function engine(account, store) {
    if (!engines.has(account))
      engines.set(
        account,
        new ReadingTasks({
          store,
          account,
          ledger,
          reader,
          provider,
          priceId,
          modelVersion,
          activeLimitMs,
          executorIdentity,
          authorize: (device) => authorize(account, device),
        }),
      );
    return engines.get(account);
  }
  function schedule(e, id) {
    const key = e.account + ":" + id;
    if (closed || inflight.has(key)) return;
    const pending = scheduler
      .submit(e, id)
      .catch((error) => {
        if (closed) return;
        e.db
          .prepare(
            "UPDATE reading_tasks SET state='paused',reason=? WHERE id=? AND state='queued'",
          )
          .run(
            error.message === "QUEUE_FULL"
              ? "RESOURCE"
              : error.code === "REUPLOAD_REQUIRED"
                ? "REUPLOAD_REQUIRED"
                : "READING_TASK_FAILED",
            id,
          );
      })
      .finally(() => {
        inflight.delete(key);
        // A user may continue while an aborted older generation is draining.
        if (!closed && e.get(id)?.state === "queued") schedule(e, id);
      });
    inflight.set(key, pending);
  }
  function taskWallet(account) {
    try {
      return ledger.wallet(account);
    } catch {
      return { available: 0, pausedReason: "RECONCILIATION_REQUIRED" };
    }
  }
  const view = (e, t, roots, wallet = taskWallet(e.account)) =>
    buildTaskView(e, t, roots, wallet);
  return {
    // Host-only adapter. The public dispatcher below cannot supply this authority
    // or inspect another tenant. Never return the full user view to management.
    adminTasks() {
      if (closed) fail(503, "SERVICE_CLOSING");
      return [...engines.values()].flatMap((e) =>
        e.db
          .prepare(
            "SELECT * FROM reading_tasks WHERE state!='purged' ORDER BY rowid DESC",
          )
          .all()
          .map((t) => buildAdminTaskView(e, t, view(e, t))),
      );
    },
    adminTaskAction(account, id, action, request) {
      if (closed) fail(503, "SERVICE_CLOSING");
      const e = engines.get(account),
        task = e?.get(id);
      if (!task) fail(404, "TASK_NOT_FOUND");
      if (!["pause", "stop", "retry"].includes(action))
        fail(400, "INVALID_ACTION");
      if (action === "retry") {
        if (!enabled()) fail(503, "AI_DISABLED");
        ledger.dispatchGuard?.(account);
        // Keep all normal device, cost, input, time and checkpoint gates.
        authorize(account, task.device);
      }
      const result = e.action(
        id,
        request,
        action === "retry" ? "continue" : action,
        undefined,
        true,
      );
      if (result.state === "queued") schedule(e, result.id);
      return { state: result.state, generation: result.generation };
    },
    attach(account, store, { resume = true } = {}) {
      const e = engine(account, store);
      if (!resume) {
        e.db
          .prepare(
            "UPDATE reading_tasks SET state='paused',reason='ACCOUNT_DISABLED' WHERE state='queued'",
          )
          .run();
        return;
      }
      for (const task of e.db
        .prepare("SELECT * FROM reading_tasks WHERE state='queued'")
        .all()) {
        try {
          const wallet = ledger.wallet(account);
          if (!enabled(account) || wallet.pausedReason)
            throw Error(wallet.pausedReason || "MAINTENANCE");
          schedule(e, task.id);
        } catch (error) {
          e.db
            .prepare(
              "UPDATE reading_tasks SET state='paused',reason=? WHERE id=?",
            )
            .run(
              [
                "RECONCILIATION_REQUIRED",
                "MAINTENANCE",
              ].includes(error.message)
                ? error.message
                : "MAINTENANCE",
              task.id,
            );
        }
      }
    },
    capabilities() {
      return buildReadingCapabilities({
        materialNoticeRequired,
        enabled,
        reader,
        provider,
        registration,
      });
    },
    async handle({
      account,
      device,
      store,
      method,
      url,
      value,
      bytes,
      headers,
    }) {
      authorize(account, device);
      if (closed) fail(503, "MAINTENANCE");
      if (method === "POST" && url.pathname === "/api/v4/cards/merge") fail(410, "CARD_MERGE_REMOVED");
      if (
        ["/api/v4/cards/apply-chat", "/api/v4/cards/undo"].includes(url.pathname) &&
        method === "POST"
      ) {
        if (
          value.contractVersion !== 1 ||
          value.epoch !== store.epoch ||
          !/^[\w-]{1,80}$/.test(value.operationId || "") ||
          !Array.isArray(value.targets) ||
          value.targets.length < 1 ||
          value.targets.length > 20 ||
          value.targets.some(
            (t) =>
              !t ||
              typeof t.packetId !== "string" ||
              typeof t.itemId !== "string" ||
              !Number.isSafeInteger(t.baseVersion),
          ) ||
          (url.pathname.endsWith("/apply-chat") &&
            (![value.ownerPacket, value.ownerItem, value.proposalId].every(v => typeof v === "string" && /^[\w-]{1,110}$/.test(v))))
        )
          fail(422, "INVALID_CARD_OPERATION");
        return store.originals.transaction(() => {
          const prior = store.db
            .prepare(
              "SELECT fingerprint FROM sync_operations WHERE device_id=? AND op_id=?",
            )
            .get(device, value.operationId + "_receipt");
          const identity = JSON.stringify(value);
          if (prior) {
            const receipt = store.record(value.receiptPacketId)?.data
              ?.cardOperations?.[value.operationId];
            if (!receipt || receipt !== identity)
              fail(409, "IDEMPOTENCY_CONFLICT");
            return { accepted: true };
          }
          const records = store.db
            .prepare(
              "SELECT id FROM sync_records WHERE deleted_at IS NULL AND purged=0",
            )
            .all()
            .map((r) => store.record(r.id));
          for (const target of value.targets) {
            const r = records.find((r) => r.id === target.packetId);
            if (!r || r.version !== target.baseVersion)
              fail(409, "REVISION_CONFLICT");
          }
          const packets = records.map((r) => r.data);
          let changes;
          try {
            changes = url.pathname.endsWith("/apply-chat")
              ? applyChatChanges(packets, value.ownerPacket, value.ownerItem, value.proposalId)
              : undoCardMerge(
                  packets,
                  value.targets[0],
                  value.preserveEdited === true,
                );
          } catch (error) {
            if (error instanceof CardOperationError || url.pathname.endsWith("/apply-chat"))
              throw new SyncError(409, "CARD_OPERATION_CHANGED", error.message);
            throw error;
          }
          if (url.pathname.endsWith("/apply-chat") && changes.some(p => !value.targets.some(t => t.packetId === p.id))) fail(422, "INVALID_CARD_OPERATION");
          // All source membership and main-card changes commit in one tenant
          // safety transaction; no attachments are copied or re-uploaded.
          for (const [i, p] of changes.entries()) {
            const data = { ...p };
            delete data.remote;
            delete data.remoteDirty;
            delete data.deletedAt;
            delete data.syncVersion;
            store.apply(
              device,
              {
                opId: value.operationId + "_" + i,
                id: p.id,
                type: "put",
                baseVersion: store.record(p.id).version,
                data,
              },
              store.epoch,
            );
          }
          const receipt = store.record(value.receiptPacketId);
          if (!receipt || !changes.some((p) => p.id === receipt.id))
            fail(422, "INVALID_CARD_OPERATION");
          store.apply(
            device,
            {
              opId: value.operationId + "_receipt",
              id: receipt.id,
              type: "put",
              baseVersion: receipt.version,
              data: {
                cardOperations: {
                  ...receipt.data.cardOperations,
                  [value.operationId]: identity,
                },
              },
            },
            store.epoch,
          );
          return { accepted: true };
        });
      }
      if (store.originals) {
        const originals = store.originals;
        if (url.pathname === "/api/v4/storage" && method === "GET")
          return originals.list({
            cursor: Number(url.searchParams.get("cursor") || 0),
            includeDeleted: url.searchParams.get("includeDeleted") === "true",
            ...(url.searchParams.has("packetId")
              ? { packetId: url.searchParams.get("packetId") }
              : {}),
          });
        if (
          url.pathname === "/api/v4/originals/purge-reference" &&
          method === "POST"
        ) {
          if (
            value.contractVersion !== 1 ||
            typeof value.operationId !== "string" ||
            !/^[\w-]{1,90}$/.test(value.operationId)
          )
            fail(422, "INVALID_ORIGINAL_ACTION");
          const record = store.record(value.packetId);
          if (!record || record.purged || record.deletedAt)
            fail(409, "DELETED", "请先恢复所属投递后再管理其中附件");
          // Let SyncStore handle replay and current version checks atomically.
          const attachment = record.data.attachments?.find(
            (a) => a.id === value.id,
          );
          if (attachment && !attachment.deletedAt)
            fail(409, "NOT_DELETED", "请先将附件移入最近删除");
          return store.apply(
            device,
            {
              opId: value.operationId,
              id: value.packetId,
              type: "put",
              baseVersion: value.baseVersion,
              data: {
                attachments: (record.data.attachments || []).filter(
                  (a) => a.id !== value.id,
                ),
              },
            },
            value.epoch,
            {
              beforeValidate: () => {
                if (
                  store.db
                    .prepare(
                      "SELECT 1 FROM sync_records r, json_each(r.data,'$.itemState') m, json_each(m.value,'$.mergedCard.sources') s WHERE r.purged=0 AND json_extract(m.value,'$.purgedAt') IS NULL AND json_extract(s.value,'$.packetId')=? LIMIT 1",
                    )
                    .get(value.packetId)
                )
                  fail(
                    409,
                    "MERGED_SOURCE_REFERENCED",
                    "此原件仍被合并主卡引用，请先撤销合并；原件与引用尚未删除",
                  );
                const result = originals.action("delete", {
                  operationId: value.operationId + "_original",
                  ids: [
                    {
                      packetId: value.packetId,
                      id: value.id,
                      expectedVersion: value.expectedVersion,
                    },
                  ],
                });
                if (
                  result.results.some(
                    (r) => !["OK", "ORIGINAL_DELETED"].includes(r.code),
                  )
                )
                  fail(
                    409,
                    "ORIGINAL_CHANGED",
                    "原件状态已变化，请刷新后再删除；引用尚未移除",
                  );
              },
            },
          );
        }
        if (url.pathname === "/api/v4/submissions" && method === "POST")
          return originals.begin(value);
        const verification =
          /^\/api\/v4\/originals\/([\w-]{1,100})\/([\w-]{1,100})\/verify$/.exec(
            url.pathname,
          );
        if (verification && method === "PUT") {
          if (headers?.["content-type"] !== "application/octet-stream")
            fail(415, "BINARY_REQUIRED");
          return originals.verifyForReading(
            verification[1],
            verification[2],
            bytes,
          );
        }
        const upload =
          /^\/api\/v4\/submissions\/([\w-]{1,100})\/files\/([\w-]{1,100})$/.exec(
            url.pathname,
          );
        if (upload && method === "PUT") {
          if (headers?.["content-type"] !== "application/octet-stream")
            fail(415, "BINARY_REQUIRED");
          return originals.put(upload[1], upload[2], bytes);
        }
        const commit = /^\/api\/v4\/submissions\/([\w-]{1,100})\/commit$/.exec(
          url.pathname,
        );
        if (commit && method === "POST")
          return originals.commit(commit[1], value, device);
        const action = /^\/api\/v4\/originals\/(renew|delete)$/.exec(
          url.pathname,
        );
        if (action && method === "POST")
          return originals.action(action[1], value, (packet) => {
            const e = engine(account, store);
            const t = e.db
              .prepare(
                "SELECT * FROM reading_tasks WHERE packet=? AND state IN ('queued','running','applying')",
              )
              .get(packet);
            if (t)
              e.action(
                t.id,
                {
                  operationId:
                    "original_stop_" + value.operationId.slice(0, 70),
                  expectedGeneration: t.generation,
                  expectedRevision: t.input_revision,
                },
                "stop",
                device,
              );
            for (const task of e.db
              .prepare("SELECT id FROM reading_tasks WHERE packet=?")
              .all(packet))
              e.clearMaterial(task.id);
          });
      }
      if (url.pathname === "/api/v4/changes" && method === "GET") {
        const cursor = url.searchParams.get("cursor") || "0";
        if (!/^\d+$/.test(cursor)) fail(400, "INVALID_CURSOR");
        const result = store.pull({
          cursor: Number(cursor),
          epoch: url.searchParams.get("epoch"),
          limit: 8,
        });
        const records = [];
        let bytes = 0;
        for (const row of result.records) {
          const record = paged(row);
          const size = Buffer.byteLength(JSON.stringify(record));
          if (records.length && bytes + size > 512 * 1024)
            return { ...result, records, cursor: records.at(-1).version, more: true };
          bytes += size;
          records.push(record);
        }
        return { ...result, records };
      }
      const recordMatch = /^\/api\/v4\/records\/([\w-]{1,120})$/.exec(
        url.pathname,
      );
      if (recordMatch && method === "GET") {
        if (url.searchParams.get("epoch") !== store.epoch)
          fail(409, "RESET_REQUIRED");
        const record = store.record(recordMatch[1]);
        if (
          !record ||
          record.version !== Number(url.searchParams.get("version"))
        )
          fail(409, "REVISION_CONFLICT");
        const offsetText = url.searchParams.get("offset");
        if (!/^\d+$/.test(offsetText || "")) fail(400, "INVALID_CURSOR");
        const offset = Number(offsetText);
        if (!Number.isSafeInteger(offset)) fail(400, "INVALID_CURSOR");
        let page;
        try {
          page = pageCache.page(store.epoch, record, offset, 65536);
        } catch {
          fail(400, "INVALID_CURSOR");
        }
        return {
          contractVersion: 1,
          ...page,
        };
      }
      if (url.pathname === "/api/v4/wallet" && method === "GET")
        try {
          return {
            contractVersion: 1,
            ...ledger.wallet(account),
            timezone: "Asia/Shanghai",
          };
        } catch {
          fail(503, "RECONCILIATION_REQUIRED");
        }
      const e = engine(account, store);
      if (url.pathname === "/api/v4/tasks" && method === "GET") {
        const roots = new Map();
        const wallet = taskWallet(e.account);
        return {
          contractVersion: 1,
          tasks: e.db
            .prepare(
              "SELECT * FROM reading_tasks ORDER BY rowid DESC LIMIT 100",
            )
            .all()
            .map((t) => view(e, t, roots, wallet)),
        };
      }
      if (url.pathname === "/api/v4/tasks" && method === "POST") {
        if (!enabled()) fail(503, "AI_DISABLED");
        if (
          value.contractVersion !== 1 ||
          !["organize", "chat"].includes(value.kind)
        )
          fail(426, "CLIENT_UPGRADE_REQUIRED");
        if (value.epoch !== store.epoch) fail(409, "RESET_REQUIRED");
        try {
          ledger.wallet(account);
        } catch {
          fail(503, "RECONCILIATION_REQUIRED");
        } // Reconcile before queue mutation.
        const prior = e.get(value.id);
        if (!prior && ledger.wallet(account).pausedReason)
          fail(503, ledger.wallet(account).pausedReason);
        if (
          !prior &&
          store.record(value.packetId)?.version !== value.baseVersion
        )
          fail(409, "REVISION_CONFLICT");
        const task = e.enqueue({
          id: value.id,
          packetId: value.packetId,
          deviceId: device,
          expectedCostOperation: value.expectedCostOperation ?? null,
          ...(value.kind === "chat"
            ? {
                chat: {
                  itemId: value.itemId,
                  instruction: value.instruction,
                  scope: value.scope,
                  groupId: value.groupId,
                  targets: value.targets,
                  readAttachments: value.readAttachments,
                  baseVersion: value.baseVersion,
                  epoch: value.epoch,
                },
              }
            : {}),
        });
        if (task.state === "queued") schedule(e, task.id);
        return view(e, task);
      }
      const match =
        /^\/api\/v4\/tasks\/([\w-]{1,90})(?:\/(stop|continue|purge|accept-partial|remaining|preview))?$/.exec(
          url.pathname,
        );
      if (!match) fail(404, "NOT_FOUND");
      const task = e.get(match[1]);
      if (!task) fail(404, "TASK_NOT_FOUND");
      if (method === "GET" && match[2] === "preview") {
        const offset = url.searchParams.get("offset") || "0";
        if (!/^\d+$/.test(offset)) fail(400, "INVALID_PREVIEW_OFFSET");
        return e.preview(task.id, Number(offset));
      }
      if (method === "GET" && !match[2]) return view(e, task);
      if (method !== "POST" || !match[2]) fail(404, "NOT_FOUND");
      if (value.contractVersion !== 1) fail(426, "CLIENT_UPGRADE_REQUIRED");
      if (match[2] === "remaining") {
        if (!enabled()) fail(503, "AI_DISABLED");
        const wallet = ledger.wallet(account),
          root = e.roots.stats(task.id);
        if (wallet.pausedReason) fail(503, wallet.pausedReason);
        if (root.reason) fail(409, root.reason);
        if (root.activeMs >= e.executionLimit(task.id))
          fail(409, "EXECUTION_LIMIT");
        const child = e.enqueue({
          id: value.operationId,
          packetId: task.packet,
          deviceId: device,
          expectedCostOperation: value.expectedCostOperation ?? null,
          remainingOf: task.id,
          remainingReview: {
            expectedGeneration: value.expectedGeneration,
            expectedRevision: value.expectedRevision,
            expectedMaintenanceOperation:
              value.expectedMaintenanceOperation ?? null,
          },
        });
        if (child.state === "queued") schedule(e, child.id);
        return view(e, child);
      }
      if (match[2] === "continue" && !enabled()) fail(503, "AI_DISABLED");
      const response = e.action(
        task.id,
        {
          operationId: value.operationId,
          expectedGeneration: value.expectedGeneration,
          expectedRevision: value.expectedRevision,
          expectedMaintenanceOperation: value.expectedMaintenanceOperation,
        },
        match[2],
        device,
      );
      if (response.state === "queued") schedule(e, response.id);
      return view(e, response);
    },
    async close() {
      closed = true;
      scheduler.close();
      for (const e of engines.values()) e.close();
      await Promise.allSettled([...inflight.values()]);
    },
    finalizeShutdown() {
      closed = true;
      scheduler.close();
      for (const e of engines.values()) e.finalizeShutdown();
    },
    snapshot: () => ({
      ...scheduler.snapshot(),
      waitingUser: closed
        ? 0
        : [...engines.values()].reduce(
            (n, e) =>
              n +
              e.db
                .prepare(
                  "SELECT COUNT(*) n FROM reading_tasks WHERE state IN ('paused','interrupted','error')",
                )
                .get().n,
            0,
          ),
      failures: closed
        ? []
        : [...engines.values()].flatMap((e) =>
            e.db
              .prepare(
                "SELECT reason,COUNT(*) count FROM reading_tasks WHERE state IN ('paused','error','interrupted') AND updated_at>=? AND NOT EXISTS(SELECT 1 FROM sync_records r WHERE r.id=reading_tasks.packet AND json_extract(r.data,'$.defaultCardDisposition.choice') IN ('kept','deleted')) AND reason IN ('READING_TASK_FAILED','NO_READABLE_MATERIAL','READING_TIMEOUT','SHUTDOWN_TIMEOUT') GROUP BY reason",
              )
              .all(ledger.now() - 10 * 60000)
              .map((r) => ({ account: e.account, ...r })),
          ),
    }),
  };
}
