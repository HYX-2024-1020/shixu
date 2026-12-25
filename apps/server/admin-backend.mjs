import { storageAccounts } from "./cloud-operations.mjs";
import { DatabaseSync } from "node:sqlite";
import { existsSync, lstatSync } from "node:fs";
import { dirname, join } from "node:path";
import { createHash } from "node:crypto";
import { CloudOperations } from "./cloud-operations.mjs";
import {
  readCpuTimes,
  sampleAdminAlerts,
  listAdminAlerts,
} from "./admin-alerts.mjs";

const fail = (status, code) => {
  throw Object.assign(
    Error(
      {
        CLEANUP_PREVIEW_CHANGED:
          "预演已过期或待释放对象有变化，请刷新后重新预演；尚未执行本次释放。",
      }[code] || code,
    ),
    { status, code },
  );
};
const iso = (at) => new Date(at).toISOString();

// Separate operational state. Billing decisions go through the independent ledger.
export class AdminBackend {
  constructor({
    path,
    registry,
    ledger,
    routes,
    directory,
    now = Date.now,
    pricingHealth = () => null,
    credentials = null,
  }) {
    Object.assign(this, {
      registry,
      ledger,
      routes,
      directory,
      now,
      pricingHealth,
      credentials,
    });
    this.db = new DatabaseSync(path);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS controls(scope TEXT PRIMARY KEY,paused INTEGER NOT NULL,reason TEXT NOT NULL,at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS audit(id INTEGER PRIMARY KEY,at INTEGER NOT NULL,actor TEXT NOT NULL,action TEXT NOT NULL,scope TEXT NOT NULL,operation TEXT UNIQUE NOT NULL,fingerprint TEXT NOT NULL,reason TEXT NOT NULL);
      CREATE TRIGGER IF NOT EXISTS audit_no_update BEFORE UPDATE ON audit BEGIN SELECT RAISE(ABORT,'APPEND_ONLY');END;
      CREATE TRIGGER IF NOT EXISTS audit_no_delete BEFORE DELETE ON audit BEGIN SELECT RAISE(ABORT,'APPEND_ONLY');END;
      CREATE TABLE IF NOT EXISTS alerts(id INTEGER PRIMARY KEY,kind TEXT NOT NULL,object TEXT NOT NULL,severity TEXT NOT NULL,message TEXT NOT NULL,first_at INTEGER NOT NULL,last_at INTEGER NOT NULL,recovered_at INTEGER,read_at INTEGER);
      CREATE UNIQUE INDEX IF NOT EXISTS alerts_active ON alerts(kind,object) WHERE recovered_at IS NULL;`);
    this.db.exec(`PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS operation_intents(operation TEXT PRIMARY KEY,fingerprint TEXT NOT NULL,action TEXT NOT NULL,scope TEXT NOT NULL,actor TEXT NOT NULL,reason TEXT NOT NULL,at INTEGER NOT NULL);
      CREATE TRIGGER IF NOT EXISTS intents_no_update BEFORE UPDATE ON operation_intents BEGIN SELECT RAISE(ABORT,'APPEND_ONLY');END;
      CREATE TRIGGER IF NOT EXISTS intents_no_delete BEFORE DELETE ON operation_intents BEGIN SELECT RAISE(ABORT,'APPEND_ONLY');END;`);
    this.operations = new Map();
    // An active service alert has already passed the observation window.
    // Recheck its live threshold immediately after restart instead of recording
    // a false recovery while a fresh in-memory observation matures.
    this.failureObservations = new Map(
      this.db
        .prepare(
          "SELECT kind FROM alerts WHERE kind LIKE 'task-%' AND object='site' AND recovered_at IS NULL",
        )
        .all()
        .map(({ kind }) => [kind.slice(5), now() - 120000]),
    );
    this.cloudOperations = new CloudOperations(path, { now });
    this.cpu = this.cpuTimes();
    this.sample();
    this.timer = setInterval(() => {
      try {
        this.sample();
      } catch {
        /* last sample expires visibly */
      }
    }, 10_000);
    this.timer.unref();
  }
  cpuTimes() {
    return readCpuTimes();
  }
  async mutate(action, scope, operation, actor, input, apply) {
    if (
      typeof operation !== "string" ||
      !/^[\w-]{8,90}$/.test(operation) ||
      typeof actor !== "string" ||
      !actor ||
      typeof input.reason !== "string" ||
      input.reason.length > 200
    )
      fail(400, "INVALID_OPERATION");
    const fingerprint = createHash("sha256")
      .update(JSON.stringify([action, scope, actor, input]))
      .digest("hex");
    const intent = this.db
      .prepare("SELECT * FROM operation_intents WHERE operation=?")
      .get(operation);
    const audit = this.db
      .prepare("SELECT * FROM audit WHERE operation=?")
      .get(operation);
    if (
      (intent && intent.fingerprint !== fingerprint) ||
      (audit && audit.fingerprint !== fingerprint)
    )
      fail(409, "IDEMPOTENCY_CONFLICT");
    if (!intent)
      this.db
        .prepare("INSERT INTO operation_intents VALUES(?,?,?,?,?,?,?)")
        .run(
          operation,
          fingerprint,
          action,
          scope,
          actor,
          input.reason,
          this.now(),
        );
    if (this.operations.has(operation)) return this.operations.get(operation);
    const pending = (async () => {
      const result = await apply(); // Underlying coordinator must also be idempotent.
      this.db
        .prepare(
          "INSERT OR IGNORE INTO audit(at,actor,action,scope,operation,fingerprint,reason) VALUES(?,?,?,?,?,?,?)",
        )
        .run(
          this.now(),
          actor,
          action,
          scope,
          operation,
          fingerprint,
          input.reason,
        );
      return result;
    })().finally(() => this.operations.delete(operation));
    this.operations.set(operation, pending);
    return pending;
  }
  topup(id, amount, note, operation, actor) {
    this.user(id);
    if (
      !Number.isSafeInteger(amount) ||
      amount < 1 ||
      amount > 1000000000 ||
      typeof note !== "string" ||
      note.length > 200
    )
      fail(400, "INVALID_GRANT");
    return this.mutate(
      "quota-add",
      id,
      operation,
      actor,
      { amount, reason: note },
      () => {
        const w = this.ledger.grantAdditional(id, amount, operation);
        return { grantedMicro: w.granted, availableMicro: w.available };
      },
    );
  }
  revokeDevice(id, device, operation, actor) {
    this.user(id);
    if (!this.credentials) fail(503, "CREDENTIALS_UNAVAILABLE");
    return this.mutate(
      "device-revoke",
      id,
      operation,
      actor,
      { device, reason: "" },
      () => {
        this.credentials.revoke(id, device, operation);
        return this.user(id);
      },
    );
  }
  resetPassword(id, operation, actor) {
    this.user(id);
    if (!this.credentials) fail(503, "CREDENTIALS_UNAVAILABLE");
    return this.mutate(
      "password-reset",
      id,
      operation,
      actor,
      { reason: "" },
      () => this.credentials.adminReset(id, operation, actor),
    );
  }
  setAccountEnabled(id, enabled, operation, actor, reason) {
    this.user(id);
    if (
      typeof enabled !== "boolean" ||
      typeof reason !== "string" ||
      !reason.trim() ||
      reason.length > 200
    )
      fail(400, "INVALID_OPERATION");
    return this.mutate(
      enabled ? "account-enable" : "account-disable",
      id,
      operation,
      actor,
      { enabled, reason },
      () => {
        // Replays of a committed intent only read the current state; a later
        // independent control must not be silently undone by an old HTTP retry.
        if (!this.credentials) fail(503, "CREDENTIALS_UNAVAILABLE");
        this.credentials.adminSetEnabled(id, enabled, operation, actor);
        return this.user(id);
      },
    );
  }
  budget() {
    return this.ledger.budget();
  }
  storage(cutoff = this.now()) {
    const root = dirname(this.registry.db.location());
    const users = storageAccounts(this.registry.db).map(
      (user) => {
        const path = join(root, "users", user.id, "workspace.sqlite");
        if (!existsSync(path))
          return {
            accountId: user.id,
            username: user.username,
            available: false,
            physicalBytes: 0,
            usedBytes: 0,
            reservedBytes: 0,
            freePageBytes: 0,
            originals: [],
          };
        if (lstatSync(path).isSymbolicLink())
          fail(503, "STORAGE_PATH_REJECTED");
        const db = new DatabaseSync(path, { readOnly: true });
        try {
          const has = db
            .prepare("SELECT 1 FROM sqlite_master WHERE name='original_files'")
            .get();
          const originals = has
            ? db
                .prepare(
                  "SELECT state,COUNT(*) count,COALESCE(SUM(size),0) bytes FROM original_files WHERE mode='retained' GROUP BY state",
                )
                .all()
            : [];
          const hasTasks = db
            .prepare("SELECT 1 FROM sqlite_master WHERE name='reading_tasks'")
            .get();
          const eligible = has
            ? db
                .prepare(
                  "SELECT packet,id,version,size,cleanup FROM original_files f WHERE mode='retained' AND state NOT IN ('deleted','cleaned') AND cleanup<=?" +
                    (hasTasks
                      ? " AND NOT EXISTS(SELECT 1 FROM reading_tasks t WHERE t.packet=f.packet AND t.state IN ('queued','running','applying'))"
                      : "") +
                    " ORDER BY packet,id",
                )
                .all(cutoff)
            : [];
          const page = db.prepare("PRAGMA page_size").get().page_size;
          return {
            accountId: user.id,
            username: user.username,
            available: true,
            physicalBytes:
              lstatSync(path).size +
              (existsSync(path + "-wal") ? lstatSync(path + "-wal").size : 0),
            freePageBytes:
              db.prepare("PRAGMA freelist_count").get().freelist_count * page,
            autoVacuum: db.prepare("PRAGMA auto_vacuum").get().auto_vacuum,
            usedBytes: originals
              .filter((r) => !["deleted", "cleaned"].includes(r.state))
              .reduce((n, r) => n + r.bytes, 0),
            reservedBytes: has
              ? db
                  .prepare(
                    "SELECT COALESCE(SUM(reserved),0) n FROM original_submissions WHERE state='uploading'",
                  )
                  .get().n
              : 0,
            originals,
            cleanupEligibleCount: eligible.length,
            cleanupEligibleBytes: eligible.reduce((n, f) => n + f.size, 0),
            cleanupStamp: createHash("sha256")
              .update(JSON.stringify(eligible))
              .digest("hex"),
          };
        } finally {
          db.close();
        }
      },
    );
    return {
      sampledAt: iso(this.now()),
      users,
      physicalBytes: users.reduce((n, u) => n + u.physicalBytes, 0),
      usedBytes: users.reduce((n, u) => n + u.usedBytes, 0),
      freePageBytes: users.reduce((n, u) => n + u.freePageBytes, 0),
      disk: this.resources,
      backup: this.overview().backup,
      categories: this.cloudOperations.inventory()?.storage || null,
      categoriesSampledAt: this.cloudOperations.inventory()?.sampledAt || null,
    };
  }
  changeBudget(value, operation, actor) {
    return this.mutate("budget-change", "site", operation, actor, value, () =>
      this.ledger.changeBudget(
        value.dailyMicro,
        value.monthlyMicro,
        value.reason,
        operation,
        actor,
      ),
    );
  }
  tasks(query) {
    const page = Number(query.get("page") || 1),
      pageSize = Number(query.get("pageSize") || 20);
    if (
      !Number.isSafeInteger(page) ||
      page < 1 ||
      !Number.isSafeInteger(pageSize) ||
      pageSize < 1 ||
      pageSize > 100
    )
      fail(400, "INVALID_PAGE");
    const keyword = (query.get("keyword") || "").toLowerCase(),
      status = query.get("status");
    const rows = this.routes
      .adminTasks()
      .map((t) => ({ ...t, username: this.user(t.accountId).username }))
      .filter(
        (t) =>
          (!status || status === "all" || status === t.status) &&
          [t.username, t.accountId, t.taskId, t.errorCode || ""].some((s) =>
            s.toLowerCase().includes(keyword),
          ),
      );
    return {
      items: rows.slice((page - 1) * pageSize, page * pageSize),
      total: rows.length,
      page,
      pageSize,
    };
  }
  taskAction(ref, value, operation, actor) {
    const parts = ref.split("~");
    if (
      parts.length !== 2 ||
      !parts.every((v) => /^[\w-]{1,90}$/.test(v)) ||
      !["pause", "stop", "retry"].includes(value.action) ||
      !Number.isSafeInteger(value.generation) ||
      typeof value.revision !== "string" ||
      !/^[a-f0-9]{64}$/.test(value.revision) ||
      (value.maintenanceOperation !== null &&
        typeof value.maintenanceOperation !== "string")
    )
      fail(400, "INVALID_ACTION");
    this.user(parts[0]);
    return this.mutate(
      "task-" + value.action,
      ref,
      operation,
      actor,
      { ...value, reason: "" },
      () =>
        this.routes.adminTaskAction(parts[0], parts[1], value.action, {
          operationId: operation,
          expectedGeneration: value.generation,
          expectedRevision: value.revision,
          expectedMaintenanceOperation: value.maintenanceOperation,
        }),
    );
  }
  paused(account) {
    return !!this.db
      .prepare("SELECT 1 FROM controls WHERE paused=1 AND scope IN ('site',?)")
      .get(account);
  }
  assertDispatch(account) {
    this.registry.account(account);
    if (this.cloudOperations.maintenance().paused) throw Error("MAINTENANCE");
    if (this.registry.aiPaused() || this.paused(account))
      throw Error("ADMIN_PAUSED");
  }
  assertUpload() {
    if (this.cloudOperations.maintenance().paused) fail(503, "MAINTENANCE");
    const disk = statfsSync(this.directory);
    if (Number(disk.bavail) / Number(disk.blocks) <= 0.2)
      fail(503, "DISK_FULL");
  }
  cleanupPreview(cutoff = this.now()) {
    const storage = this.storage(cutoff);
    const snapshots = this.cloudOperations.inventory()?.snapshots || [];
    const source = {
      cutoff,
      originals: storage.users.map((u) => [u.accountId, u.cleanupStamp || ""]),
      snapshots: snapshots.map((s) => [s.id, s.expiresAt, s.available]),
    };
    return {
      at: cutoff,
      fingerprint: createHash("sha256")
        .update(JSON.stringify(source))
        .digest("hex"),
      originals: storage.users.reduce(
        (n, u) => n + (u.cleanupEligibleCount || 0),
        0,
      ),
      logicalBytes: storage.users.reduce(
        (n, u) => n + (u.cleanupEligibleBytes || 0),
        0,
      ),
      reusablePageBytes: storage.freePageBytes,
      expiredBackups: snapshots.filter(
        (s) => s.expiresAt && Date.parse(s.expiresAt) <= cutoff,
      ).length,
      protected:
        "有效原件引用、在途任务、卡片、账本、安全审计及最后一份校验有效备份保留；物理回收量以执行结果为准",
    };
  }
  operationsStatus() {
    return {
      maintenance: this.cloudOperations.maintenance(),
      jobs: this.cloudOperations.jobs(),
      budget: this.budget(),
      inventory: this.cloudOperations.inventory(),
      cleanupPreview: this.cleanupPreview(),
    };
  }
  requestOperation(value, operation, actor) {
    if (!["kind", "args"].every((k) => Object.hasOwn(value, k)))
      fail(400, "INVALID_OPERATION");
    return this.mutate(
      "ops-" + value.kind,
      "site",
      operation,
      actor,
      { ...value, reason: value.args?.reason || "" },
      () => {
        if (
          value.kind === "cleanup" &&
          !this.cloudOperations.jobs().some((j) => j.id === operation)
        ) {
          if (
            !Number.isSafeInteger(value.args.cleanupBefore) ||
            value.args.cleanupBefore > this.now() ||
            this.now() - value.args.cleanupBefore > 120000 ||
            value.args.cleanupFingerprint !==
              this.cleanupPreview(value.args.cleanupBefore).fingerprint
          )
            fail(409, "CLEANUP_PREVIEW_CHANGED");
        }
        return this.cloudOperations.request(
          value.kind,
          value.args,
          operation,
          actor,
        );
      },
    );
  }
  control(scope, paused, operation, actor, reason = "") {
    if (
      scope !== "site" &&
      !this.registry.db.prepare("SELECT 1 FROM accounts WHERE id=?").get(scope)
    )
      fail(404, "USER_NOT_FOUND");
    if (
      typeof operation !== "string" ||
      !/^[\w-]{8,120}$/.test(operation) ||
      typeof reason !== "string" ||
      reason.length > 200
    )
      fail(400, "INVALID_OPERATION");
    const fingerprint = createHash("sha256")
      .update(JSON.stringify([scope, paused, reason, actor]))
      .digest("hex");
    this.db.exec("BEGIN IMMEDIATE");
    try {
      if (
        this.db
          .prepare("SELECT 1 FROM operation_intents WHERE operation=?")
          .get(operation)
      )
        fail(409, "IDEMPOTENCY_CONFLICT");
      const old = this.db
        .prepare("SELECT fingerprint FROM audit WHERE operation=?")
        .get(operation);
      if (old && old.fingerprint !== fingerprint)
        fail(409, "IDEMPOTENCY_CONFLICT");
      if (!old) {
        this.db
          .prepare(
            "INSERT INTO controls VALUES(?,?,?,?) ON CONFLICT(scope) DO UPDATE SET paused=excluded.paused,reason=excluded.reason,at=excluded.at",
          )
          .run(scope, Number(paused), reason, this.now());
        this.db
          .prepare(
            "INSERT INTO audit(at,actor,action,scope,operation,fingerprint,reason) VALUES(?,?,?,?,?,?,?)",
          )
          .run(
            this.now(),
            actor,
            paused ? "ai-pause" : "ai-resume",
            scope,
            operation,
            fingerprint,
            reason,
          );
      }
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
    // No scheduler kick and no ledger changes. Old tasks require explicit continue.
    return scope === "site" ? this.site() : this.user(scope);
  }
  site() {
    return {
      paused: this.paused("site"),
      safetyPaused: this.registry.aiPaused(),
    };
  }
  audits(scope) {
    return this.db
      .prepare(
        `SELECT * FROM audit ${scope ? "WHERE scope=?" : ""} ORDER BY id DESC LIMIT 200`,
      )
      .all(...(scope ? [scope] : []))
      .map((r) => ({
        id: String(r.id),
        at: iso(r.at),
        actor: r.actor,
        action: r.action,
        detail: r.scope + (r.reason ? ` · ${r.reason}` : ""),
        operationId: r.operation,
      }));
  }
  auditSearch(query) {
    const page = Number(query.get("page") || 1),
      pageSize = Number(query.get("pageSize") || 50),
      keyword = query.get("keyword") || "";
    if (
      !Number.isSafeInteger(page) ||
      page < 1 ||
      !Number.isSafeInteger(pageSize) ||
      pageSize < 1 ||
      pageSize > 100 ||
      keyword.length > 200
    )
      fail(400, "INVALID_PAGE");
    const pattern =
      "%" +
      keyword
        .replaceAll("\\", "\\\\")
        .replaceAll("%", "\\%")
        .replaceAll("_", "\\_") +
      "%";
    const where =
      "actor LIKE ? ESCAPE '\\' OR action LIKE ? ESCAPE '\\' OR scope LIKE ? ESCAPE '\\' OR reason LIKE ? ESCAPE '\\' OR operation LIKE ? ESCAPE '\\'";
    const params = Array(5).fill(pattern),
      total = this.db
        .prepare("SELECT COUNT(*) n FROM audit WHERE " + where)
        .get(...params).n;
    const items = this.db
      .prepare(
        "SELECT * FROM audit WHERE " +
          where +
          " ORDER BY id DESC LIMIT ? OFFSET ?",
      )
      .all(...params, pageSize, (page - 1) * pageSize)
      .map((r) => ({
        id: String(r.id),
        at: iso(r.at),
        actor: r.actor,
        action: r.action,
        detail: r.scope + (r.reason ? " · " + r.reason : ""),
        operationId: r.operation,
      }));
    return { items, total, page, pageSize };
  }
  user(id) {
    const row = this.registry.db
      .prepare("SELECT id,enabled,created_at FROM accounts WHERE id=?")
      .get(id);
    if (!row) fail(404, "USER_NOT_FOUND");
    const named = this.registry.db
      .prepare("SELECT username FROM account_credentials WHERE user_id=?")
      .get(id);
    let w;
    try {
      w = this.ledger.wallet(id);
    } catch {
      w = {
        granted: 0,
        spent: 0,
        reserved: 0,
        unknownRisk: 0,
        available: 0,
        pausedReason: "RECONCILIATION_REQUIRED",
      };
    }
    const devices = this.registry.db
      .prepare(
        "SELECT b.id,b.kind,b.expires,s.name,s.last_seen FROM bindings b LEFT JOIN account_device_slots s ON s.binding=b.id WHERE b.user_id=? AND b.revoked=0",
      )
      .all(id)
      .map((d) => ({
        id: d.id,
        name: d.name || d.kind,
        platform: d.kind,
        lastActiveAt: d.last_seen ? iso(d.last_seen) : null,
      }));
    const control = this.db
      .prepare("SELECT * FROM controls WHERE scope=?")
      .get(id);
    return {
      id,
      username: named?.username || id,
      personalAiPaused: !!control?.paused,
      siteAiPaused: this.paused("site"),
      status: !row.enabled
        ? "disabled"
        : this.paused(id)
          ? "ai-paused"
          : "active",
      deviceCount: devices.length,
      grantedMicro: w.granted,
      spentMicro: w.spent,
      reservedMicro: w.reserved,
      unknownRiskMicro: w.unknownRisk,
      availableMicro: w.available,
      aiPausedReason: this.paused(id)
        ? control?.reason || "管理员暂停（含全站控制）"
        : w.pausedReason || null,
      createdAt: iso(row.created_at),
      updatedAt: iso(control?.at || row.created_at),
      devices,
      recentAudit: this.audits(id),
    };
  }
  users(query) {
    const page = Number(query.get("page") || 1),
      pageSize = Number(query.get("pageSize") || 10);
    if (
      !Number.isSafeInteger(page) ||
      page < 1 ||
      !Number.isSafeInteger(pageSize) ||
      pageSize < 1 ||
      pageSize > 100
    )
      fail(400, "INVALID_PAGE");
    const keyword = (query.get("keyword") || "").toLowerCase(),
      status = query.get("status");
    const sitePaused = this.paused("site");
    const pausedAccounts = new Set(
      this.db
        .prepare("SELECT scope FROM controls WHERE paused=1 AND scope!='site'")
        .all()
        .map((r) => r.scope),
    );
    const matchedIds = this.registry.db
      .prepare(
        `SELECT a.id,a.enabled,c.username FROM accounts a
        LEFT JOIN account_credentials c ON c.user_id=a.id
        WHERE EXISTS(SELECT 1 FROM account_credentials c2 WHERE c2.user_id=a.id) OR
        EXISTS(SELECT 1 FROM bindings b WHERE b.user_id=a.id) OR
        EXISTS(SELECT 1 FROM ai_usage u WHERE u.user_id=a.id)
        ORDER BY a.created_at,a.id`,
      )
      .all()
      .filter((row) => {
        const name = (row.username || row.id).toLowerCase();
        if (
          keyword &&
          !name.includes(keyword) &&
          !row.id.toLowerCase().includes(keyword)
        )
          return false;
        if (!status || status === "all") return true;
        const rowStatus = !row.enabled
          ? "disabled"
          : sitePaused || pausedAccounts.has(row.id)
            ? "ai-paused"
            : "active";
        return rowStatus === status;
      })
      .map((row) => row.id);
    const slice = matchedIds.slice((page - 1) * pageSize, page * pageSize);
    return {
      items: slice.map((id) => this.user(id)),
      total: matchedIds.length,
      page,
      pageSize,
    };
  }
  sample() {
    sampleAdminAlerts(this);
  }
  alerts() {
    return listAdminAlerts(this.db);
  }
  handleAlert(id, operation, actor) {
    if (!/^\d{1,20}$/.test(id)) fail(400, "INVALID_OPERATION");
    const alert = this.db.prepare("SELECT * FROM alerts WHERE id=?").get(id);
    if (!alert) fail(404, "ALERT_NOT_FOUND");
    return this.mutate("alert-handle", "alert:" + id, operation, actor, { reason: "核对并处理告警" }, () => {
      if (alert.kind === "backup-missing" && !alert.recovered_at && !this.cloudOperations.jobs().some(j => j.id === operation))
        this.cloudOperations.request("backup", { reason: "从告警创建一致备份" }, operation, actor);
      this.sample();
      const current = this.db.prepare("SELECT recovered_at FROM alerts WHERE id=?").get(id);
      const recovered = !!current?.recovered_at;
      const message = recovered
        ? "问题已恢复，已退出待处理列表。"
          : alert.kind === "backup-missing" ? "已提交一致备份，完成后告警自动关闭；可查看执行回执。"
          : "已重新检测，问题仍存在；请使用下方处理入口。恢复后会自动退出待处理，不会自动继续旧任务。";
      return { accepted: true, recovered, message };
    });
  }
  followAlert(id, state, note, operation, actor) {
    if (
      !/^\d{1,20}$/.test(id) ||
      !["following", "developer", "user-action", "reviewed"].includes(state) ||
      typeof note !== "string" ||
      !note.trim() ||
      note.length > 200
    )
      fail(400, "INVALID_OPERATION");
    const alert = this.db
      .prepare("SELECT recovered_at FROM alerts WHERE id=?")
      .get(id);
    if (!alert) fail(404, "ALERT_NOT_FOUND");
    if (state === "reviewed" && !alert.recovered_at)
      fail(409, "ALERT_NOT_RECOVERED");
    return this.mutate(
      "alert-followup-" + state,
      "alert:" + id,
      operation,
      actor,
      { reason: note },
      () => ({ accepted: true, recovered: !!alert.recovered_at }),
    );
  }
  markRead(id, operation, actor) {
    if (
      !/^\d{1,20}$/.test(id) ||
      typeof operation !== "string" ||
      !/^[\w-]{8,120}$/.test(operation)
    )
      fail(400, "INVALID_OPERATION");
    if (!this.db.prepare("SELECT 1 FROM alerts WHERE id=?").get(id))
      fail(404, "ALERT_NOT_FOUND");
    const fingerprint = createHash("sha256")
      .update(JSON.stringify(["alert-read", id, actor]))
      .digest("hex");
    this.db.exec("BEGIN IMMEDIATE");
    try {
      if (
        this.db
          .prepare("SELECT 1 FROM operation_intents WHERE operation=?")
          .get(operation)
      )
        fail(409, "IDEMPOTENCY_CONFLICT");
      const old = this.db
        .prepare("SELECT fingerprint FROM audit WHERE operation=?")
        .get(operation);
      if (old && old.fingerprint !== fingerprint)
        fail(409, "IDEMPOTENCY_CONFLICT");
      if (!old) {
        this.db
          .prepare("UPDATE alerts SET read_at=COALESCE(read_at,?) WHERE id=?")
          .run(this.now(), id);
        this.db
          .prepare(
            "INSERT INTO audit(at,actor,action,scope,operation,fingerprint,reason) VALUES(?,?,?,?,?,?,?)",
          )
          .run(
            this.now(),
            actor,
            "alert-read",
            "alert:" + id,
            operation,
            fingerprint,
            "",
          );
      }
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
    return this.alerts().find((a) => a.id === id);
  }
  overview() {
    const jobs = this.cloudOperations.jobs(),
      snapshots =
        this.cloudOperations
          .inventory()
          ?.snapshots?.filter((s) => s.available) || [];
    const backupSuccess = jobs.find(
        (j) => j.kind === "backup" && j.state === "succeeded",
      ),
      backupFailure = jobs.find(
        (j) => j.kind === "backup" && j.state === "failed",
      );
    const sampledAt = this.resources.sampledAt,
      q = this.routes.snapshot();
    const day = iso(this.now() + 8 * 3600000).slice(0, 10);
    const today = this.ledger.db
      .prepare(
        "SELECT COALESCE(SUM(actual),0) n FROM reading_calls WHERE state='settled' AND day=?",
      )
      .get(day).n;
    const month = this.ledger.db
      .prepare(
        "SELECT COALESCE(SUM(actual),0) n FROM reading_calls WHERE state='settled' AND day LIKE ?",
      )
      .get(day.slice(0, 7) + "%").n;
    const reserved = this.ledger.db
      .prepare(
        "SELECT COALESCE(SUM(reserved),0) n FROM reading_calls WHERE state IN ('reserved','sent')",
      )
      .get().n;
    return {
      services: [
        {
          id: "sync",
          name: "拾序云服务",
          status: "ok",
          detail: "真实运行进程 · v4",
          updatedAt: iso(this.now()),
        },
      ],
      resources: this.resources,
      queue: [
        {
          stage: "reading",
          label: "云端处理",
          pending: q.waiting,
          running: q.running,
          waitingUser: q.waitingUser || 0,
          oldestPendingSeconds: null,
        },
      ],
      costs: {
        currency: "CNY",
        todayMicro: today,
        monthMicro: month,
        siteBudgetMonthMicro: this.budget().monthlyMicro,
        siteDailyMicro: this.budget().dailyMicro,
        reservedMicro: reserved,
        asOf: iso(this.now()),
      },
      backup: {
        available: !!this.cloudOperations.inventory(),
        lastSuccessAt: backupSuccess?.updatedAt || null,
        lastFailureAt: backupFailure?.updatedAt || null,
        retainedCount: snapshots.length,
        retentionDays: 7,
        nextExpireAt: snapshots.map((s) => s.expiresAt).sort()[0] || null,
        maintenanceReason: this.cloudOperations.maintenance().reason,
        uploadsPaused: this.cloudOperations.maintenance().paused,
        aiPaused:
          this.registry.aiPaused() || this.cloudOperations.maintenance().paused,
      },
      alerts: this.alerts().filter((a) => !a.recoveredAt),
      control: this.site(),
      sampledAt,
      source: "cloud-runtime",
    };
  }
  close() {
    clearInterval(this.timer);
    this.cloudOperations.close();
    this.db.close();
  }
}
