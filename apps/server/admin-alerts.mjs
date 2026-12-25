import { cpus, freemem, totalmem, hostname } from "node:os";
import { statfsSync, readFileSync } from "node:fs";
import { serviceFailureSignals } from "./admin-risk.mjs";

const iso = (at) => new Date(at).toISOString();

const availableMemory = () =>
  process.platform === "linux"
    ? Number(
        readFileSync("/proc/meminfo", "utf8").match(
          /^MemAvailable:\s+(\d+) kB/m,
        )?.[1] || Math.floor(freemem() / 1024),
      ) * 1024
    : freemem();

export function readCpuTimes() {
  return cpus().reduce(
    (v, c) => ({
      idle: v.idle + c.times.idle,
      total: v.total + Object.values(c.times).reduce((a, b) => a + b, 0),
    }),
    { idle: 0, total: 0 },
  );
}

export function sampleAdminAlerts(backend) {
  const at = backend.now(),
    cpu = backend.cpuTimes(),
    elapsed = cpu.total - backend.cpu.total;
  const disk = statfsSync(backend.directory),
    total = disk.blocks * disk.bsize,
    free = disk.bavail * disk.bsize;
  backend.resources = {
    cpuPercent: elapsed
      ? Math.round(100 * (1 - (cpu.idle - backend.cpu.idle) / elapsed))
      : 0,
    memoryUsedMB: Math.round((totalmem() - availableMemory()) / 1048576),
    memoryTotalMB: Math.round(totalmem() / 1048576),
    diskUsedGB: (total - free) / 1073741824,
    diskTotalGB: total / 1073741824,
    diskPauseThresholdPercent: 80,
    sampledAt: iso(at),
    source: `${hostname()} · OS CPU/内存/statfs`,
  };
  backend.cpu = cpu;
  const signals = [];
  const add = (kind, object, severity, message) =>
    signals.push({ kind, object, severity, message });
  const maintenance = backend.cloudOperations.maintenance(),
    inventory = backend.cloudOperations.inventory();
  if (maintenance.paused)
    add(
      "maintenance",
      "site",
      "warning",
      maintenance.reason || "维护暂停，等待执行回执",
    );
  const failed = backend.cloudOperations
    .jobs()
    .find((j) => j.state === "failed");
  if (failed && maintenance.paused)
    add(
      "operation-failed",
      failed.id,
      "critical",
      "维护失败：" + failed.code + "；核对运维执行记录后处理",
    );
  if (inventory && backend.now() - Date.parse(inventory.sampledAt) > 120000)
    add(
      "operations-worker",
      "site",
      "critical",
      "运维执行器超过两分钟未更新，请核对定时备份和服务运维",
    );
  if (inventory && !inventory.snapshots.some((s) => s.available))
    add(
      "backup-missing",
      "site",
      "warning",
      "当前没有通过验证且未到期的备份，请执行一致性备份",
    );
  const budget = backend.budget();
  if (budget.daySpentMicro + budget.riskMicro >= budget.dailyMicro)
    add(
      "daily-budget",
      "site",
      "warning",
      "全站每日预算不足，保留进度，预算恢复后需主动继续",
    );
  if (
    budget.monthlyMicro !== null &&
    budget.monthSpentMicro + budget.riskMicro >= budget.monthlyMicro
  )
    add(
      "monthly-budget",
      "site",
      "warning",
      "全站月预算不足，保留进度，核对预算后需主动继续",
    );
  const ratio = backend.ledger.limits.budgetWarningRatio;
  for (const [period, spent, limit] of [
    ["daily", budget.daySpentMicro, budget.dailyMicro],
    ["monthly", budget.monthSpentMicro, budget.monthlyMicro],
  ]) {
    const used = spent + budget.riskMicro;
    if (limit !== null && used >= limit * ratio && used < limit)
      add(
        period + "-warning",
        "site",
        "warning",
        `${period === "daily" ? "今日" : "本月"}预算已使用或预留 ${Math.floor((used / limit) * 100)}%`,
      );
  }
  const priceError = backend.pricingHealth();
  signals.push(
    ...serviceFailureSignals(
      backend.routes.snapshot().failures,
      backend.failureObservations,
      at,
    ),
  );
  if (priceError)
    add("tariff", "site", "critical", `模型价格验证门禁：${priceError}`);
  if (backend.routes.snapshot().waiting >= 10)
    add("backlog", "site", "warning", "处理队列积压达到 10 个任务");
  if (backend.resources.cpuPercent >= 90)
    add("cpu", "host", "warning", "CPU 占用达到 90%，请核对任务积压");
  if ((totalmem() - availableMemory()) / totalmem() >= 0.9)
    add("memory", "host", "warning", "内存占用达到 90%");
  if ((total - free) / total >= 0.8)
    add("disk", "host", "critical", "磁盘占用达到 80%，请核对存储空间");
  if (backend.registry.aiPaused())
    add(
      "safety",
      "site",
      "warning",
      "服务安全开关仍关闭，人工恢复不会解除此门禁",
    );
  for (const { account } of backend.ledger.db
    .prepare("SELECT account FROM reading_wallets")
    .all()) {
    const w = backend.ledger.wallet(account);
    if (w.pausedReason)
      add("ledger", account, "critical", `账本门禁：${w.pausedReason}`);
  }
  backend.db.exec("BEGIN IMMEDIATE");
  try {
    const keys = new Set(signals.map((s) => s.kind + ":" + s.object));
    for (const r of backend.db
      .prepare("SELECT id,kind,object FROM alerts WHERE recovered_at IS NULL")
      .all())
      if (!keys.has(r.kind + ":" + r.object))
        backend.db
          .prepare("UPDATE alerts SET recovered_at=?,last_at=? WHERE id=?")
          .run(at, at, r.id);
    for (const s of signals) {
      const old = backend.db
        .prepare(
          "SELECT id FROM alerts WHERE kind=? AND object=? AND recovered_at IS NULL",
        )
        .get(s.kind, s.object);
      if (old)
        backend.db
          .prepare("UPDATE alerts SET last_at=?,message=? WHERE id=?")
          .run(at, s.message, old.id);
      else
        backend.db
          .prepare(
            "INSERT INTO alerts(kind,object,severity,message,first_at,last_at) VALUES(?,?,?,?,?,?)",
          )
          .run(s.kind, s.object, s.severity, s.message, at, at);
    }
    backend.db.exec("COMMIT");
  } catch (e) {
    backend.db.exec("ROLLBACK");
    throw e;
  }
}

const ALERT_TITLES = {
  "daily-budget": "全站今日预算已用尽",
  "monthly-budget": "全站本月预算已用尽",
  "backup-missing": "缺少可恢复的备份",
  "operation-failed": "维护操作未完成",
  maintenance: "服务维护中",
  "operations-worker": "运维执行器未及时回应",
  tariff: "模型计价依据需要核对",
  disk: "服务器空间不足",
  cpu: "服务器处理繁忙",
  memory: "服务器内存紧张",
  "daily-warning": "今日预算接近上限",
  "monthly-warning": "本月预算接近上限",
  ledger: "账号费用门禁尚未解除",
  backlog: "新任务正在排队",
  safety: "AI安全开关已关闭",
};

export function listAdminAlerts(db) {
  return db
    .prepare(
      `SELECT * FROM alerts WHERE recovered_at IS NULL
        UNION ALL SELECT * FROM (SELECT * FROM alerts WHERE recovered_at IS NOT NULL ORDER BY id DESC LIMIT 200)
        ORDER BY id DESC`,
    )
    .all()
    .map((r) => {
      const taskFailure = r.kind.startsWith("task-");
      const userIssue = ["unknown-cost", "ledger"].includes(r.kind);
      const friendlyMessage = taskFailure
        ? r.message
        : r.kind === "operation-failed"
          ? "最近的维护操作未完成，维护权限仍暂停；请核对执行回执并修复原因。"
          : r.kind === "operation-pending"
            ? "维护请求已入队，等待后台执行；请查看后续执行回执。"
            : r.kind === "maintenance"
              ? "服务维护中，新增上传和AI暂停，已保存资料继续保留。"
              : r.message;
      const followup = db
        .prepare(
          "SELECT action,actor,reason,at FROM audit WHERE scope=? AND action LIKE 'alert-followup-%' ORDER BY id DESC LIMIT 1",
        )
        .get("alert:" + r.id);
      return {
        id: String(r.id),
        title: taskFailure
          ? "多人持续处理异常，需要核对服务"
          : ALERT_TITLES[r.kind] || "服务状态需要核对",
        kind: r.kind,
        technicalMessage: r.message,
        severity: r.severity,
        message: friendlyMessage,
        object: r.object,
        firstAt: iso(r.first_at),
        lastAt: iso(r.last_at),
        recoveredAt: r.recovered_at ? iso(r.recovered_at) : null,
        readAt: r.read_at ? iso(r.read_at) : null,
        actionLabel: taskFailure
          ? "定位受影响任务"
          : userIssue
            ? "查看账号与费用"
            : ["backup-missing", "operation-failed"].includes(r.kind)
              ? "查看备份与维护回执"
              : "核对运行与审计",
        actionHref: taskFailure
          ? "#/tasks"
          : userIssue
            ? "#/users?account=" + encodeURIComponent(r.object)
            : ["backup-missing", "operation-failed"].includes(r.kind)
              ? "#/storage"
              : "#/ops",
        suggestion: taskFailure
          ? "查看任务报告和费用；管理员可暂停或停止在途任务。核对失败需开发修复，恢复权限后原任务仍需用户主动继续。不得通过清账或强制放行结果处理。"
          : userIssue
            ? "查看该账号的用量和权限。"
            : r.kind === "backup-missing"
              ? "在存储与备份页发起一致备份，再查看实际执行回执；提交请求还不代表备份成功。"
              : ["daily-budget", "monthly-budget"].includes(r.kind)
                ? "在运维页核对并调整预算，或等待预算周期更新；费用和风险保留。"
                : "查看对应维护或服务回执；权限或主机故障需维护者按具体报告修复。",
        followup: followup
          ? {
              state: followup.action.slice("alert-followup-".length),
              actor: followup.actor,
              note: followup.reason,
              at: iso(followup.at),
            }
          : null,
      };
    });
}
