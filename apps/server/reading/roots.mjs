import {ensureDatabaseSchema}from '../database-schema.mjs';
import {READING_ROOTS_SCHEMA}from '../database-schemas.mjs';

// Root safety metadata contains no input, extracted text or model result. A
// packet's later task IDs/revisions share counters, including after purge.
export class ReadingRoots {
  constructor(store, ledger, account, executorIdentity) {
    this.db = store.db;
    this.ledger = ledger;
    this.account = account;
    ensureDatabaseSchema(this.db,'tenant-roots',READING_ROOTS_SCHEMA);
    this.db.exec(`INSERT OR IGNORE INTO reading_roots(id,packet)
      SELECT id,packet FROM reading_tasks ORDER BY rowid`);
    this.db.exec(`INSERT OR IGNORE INTO reading_root_progress(root,fingerprint)
      SELECT r.id,b.fingerprint FROM reading_blocks b
      JOIN reading_tasks t ON t.id=b.task JOIN reading_roots r ON r.packet=t.packet
      LEFT JOIN reading_reused_blocks u ON u.task=b.task AND u.fingerprint=b.fingerprint
      WHERE u.task IS NULL`);
  }
  tasks(root) {
    return this.db.prepare(
      "SELECT t.id FROM reading_tasks t JOIN reading_roots r ON r.packet=t.packet WHERE r.id=?",
    ).all(root).map((t) => t.id);
  }
  attach(task) {
    const root = task.id;
    this.db
      .prepare("INSERT OR IGNORE INTO reading_roots(id,packet) VALUES(?,?)")
      .run(root, task.packet);
  }
  forTask(id) {
    return this.db
      .prepare(
        "SELECT r.* FROM reading_roots r JOIN reading_tasks t ON r.packet=t.packet WHERE t.id=?",
      )
      .get(id);
  }
  block(id, reason) {
    // Unknown active time has priority and cannot be washed by another reason.
    this.db
      .prepare(
        "UPDATE reading_roots SET reason=? WHERE packet=(SELECT packet FROM reading_tasks WHERE id=?) AND reason!='ACTIVE_TIME_RECONCILIATION'",
      )
      .run(reason, id);
    this.stats(id);
  }
  progress(id, fingerprint) {
    this.db
      .prepare(
        "INSERT OR IGNORE INTO reading_root_progress(root,fingerprint) VALUES(?,?)",
      )
      .run(this.forTask(id).id, fingerprint);
  }
  stats(id) {
    const root = this.forTask(id);
    const tasks = this.db
      .prepare(
        "SELECT id,calls,active_ms,reason FROM reading_tasks WHERE packet=?",
      )
      .all(root.packet);
    let calls = 0,
      spent = 0,
      unknownRisk = 0;
    // Separate databases: bounded SQL parameter batches instead of attaching a
    // mutable tenant DB to the independent billing connection.
    const linkedTasks = tasks.map((t) => t.id);
    for (let i = 0; i < linkedTasks.length; i += 400) {
      const ids = linkedTasks.slice(i, i + 400);
      const totals = this.ledger.db
        .prepare(
          `SELECT COUNT(*) calls,COALESCE(SUM(actual),0) spent,
        0 risk
        FROM reading_calls c WHERE account=? AND task IN (${ids.map(() => "?").join(",")}) AND (state IN ('sent','settled','unknown') OR (state='released' AND EXISTS(SELECT 1 FROM reading_events e WHERE e.account=c.account AND e.operation='sent:'||c.id)))`,
        )
        .get(this.account, ...ids);
      calls += totals.calls;
      spent += totals.spent;
      unknownRisk += totals.risk;
    }
    const checkpoint = this.db
      .prepare(
        "SELECT * FROM reading_root_checkpoints WHERE root=? ORDER BY calls DESC LIMIT 1",
      )
      .get(root.id);
    return {
        id: root.id,
        calls: Math.max(
          calls,
          tasks.reduce((n, t) => n + t.calls, 0),
        ),
        activeMs: tasks.reduce((n, t) => n + t.active_ms, 0),
        spent,
        unknownRisk,
        completed: this.db
          .prepare("SELECT COUNT(*) n FROM reading_root_progress WHERE root=?")
          .get(root.id).n,
        reason: tasks.some((t) => t.reason === "SHUTDOWN_TIME_UNCERTAIN")
          ? "ACTIVE_TIME_RECONCILIATION"
          : root.reason,
        checkpointCalls: checkpoint?.calls || 0,
        nextCheckpointCalls: (checkpoint?.calls || 0) + 24,
    };
  }
  checkpoint(id) {
    const stats = this.stats(id);
    if (stats.calls < stats.nextCheckpointCalls) return stats;
    const prior = this.db
      .prepare(
        "SELECT calls,completed FROM reading_root_checkpoints WHERE root=? ORDER BY calls DESC LIMIT 1",
      )
      .get(stats.id);
    const baseline = prior?.completed || 0;
    const reason =
      stats.completed <= baseline
        ? "CHECKPOINT_NO_PROGRESS"
        : "";
    this.db
      .prepare("INSERT INTO reading_root_checkpoints VALUES(?,?,?,?,?,?,?)")
      .run(
        stats.id,
        stats.calls,
        stats.completed,
        stats.spent,
        stats.unknownRisk,
        stats.activeMs,
        reason,
      );
    if (reason) this.block(id, reason);
    return this.stats(id);
  }
}
