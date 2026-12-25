import { ensureDatabaseSchema } from "../database-schema.mjs";
import {
  LEDGER_CORE_SCHEMA,
} from "../database-schemas.mjs";
import { DatabaseSync } from "node:sqlite";
import { sha256 } from "./material.mjs";

const integer = (v) => Number.isSafeInteger(v) && v >= 0;
const id = (v) => typeof v === "string" && /^[\w:-]{1,160}$/.test(v);
export const beijingDay = (ms) =>
  new Date(ms + 8 * 3600000).toISOString().slice(0, 10);
const ceilPrice = (tokens, rate) =>
  Number((BigInt(tokens) * BigInt(rate) + 999999n) / 1000000n);
export function validateUsage(usage) {
  if (
    !usage ||
    !integer(usage.prompt_tokens) ||
    !integer(usage.completion_tokens) ||
    ("prompt_cache_hit_tokens" in usage &&
      (!integer(usage.prompt_cache_hit_tokens) ||
        usage.prompt_cache_hit_tokens > usage.prompt_tokens)) ||
    ("prompt_cache_miss_tokens" in usage &&
      (!integer(usage.prompt_cache_miss_tokens) ||
        usage.prompt_cache_miss_tokens +
          (usage.prompt_cache_hit_tokens ?? 0) !==
          usage.prompt_tokens))
  )
    throw Error("INVALID_USAGE");
  return {
    prompt_tokens: usage.prompt_tokens,
    completion_tokens: usage.completion_tokens,
    prompt_cache_hit_tokens: usage.prompt_cache_hit_tokens ?? 0,
  };
}
export function estimatedCost(price, usage) {
  const u = validateUsage(usage);
  const value =
    ceilPrice(
      u.prompt_tokens - u.prompt_cache_hit_tokens,
      price.inputMicrosPerMillion,
    ) +
    ceilPrice(u.prompt_cache_hit_tokens, price.cachedMicrosPerMillion) +
    ceilPrice(u.completion_tokens, price.outputMicrosPerMillion);
  if (!integer(value)) throw Error("COST_OVERFLOW");
  return value;
}

// Independent from tenant data: restoring a packet database cannot refund calls.
// Caller must own the supplied account identity (no HTTP input may pick tenants).
export class ReadingLedger {
  constructor(
    path,
    {
      now = Date.now,
      siteDailyMicros = 50000000,
      taskInflightMicros = 2000000,
      maxTaskCalls = 256,
      budgetWarningRatio = 0.8,
    } = {},
  ) {
    if (!integer(siteDailyMicros) || !integer(taskInflightMicros))
      throw Error("INVALID_LIMIT");
    this.now = now;
    if (!integer(maxTaskCalls) || !maxTaskCalls || !Number.isFinite(budgetWarningRatio) ||
        budgetWarningRatio <= 0 || budgetWarningRatio > 1) throw Error("INVALID_LIMIT");
    this.limits = { siteDailyMicros, taskInflightMicros, maxTaskCalls, budgetWarningRatio };
    this.db = new DatabaseSync(path);
    this.db.exec(
      "PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=3000; PRAGMA foreign_keys=ON;",
    );
    if (
      this.db
        .prepare(
          "SELECT 1 FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' LIMIT 1",
        )
        .get() &&
      !this.db
        .prepare("SELECT 1 FROM sqlite_master WHERE name='reading_wallets'")
        .get()
    ) {
      this.db.close();
      throw Error("DATABASE_STATE_RECONCILIATION");
    }
    try {
      for (const [component, migrations] of [
        ["ledger-core", LEDGER_CORE_SCHEMA],
      ])
        ensureDatabaseSchema(this.db, component, migrations, {
          now: this.now,
          ...(component === "ledger-core"
            ? {
                compatibleObjects: [
                  "CREATE INDEX reading_calls_account_task ON reading_calls(account,task)",
                ],
              }
            : {}),
        });
    } catch (error) {
      this.db.close();
      throw error;
    }
    if (!this.db.prepare("SELECT 1 FROM reading_controls WHERE id=1").get()) {
      this.db.close();
      throw Error("DATABASE_STATE_RECONCILIATION");
    }
  }
  transaction(fn) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const value = fn();
      this.db.exec("COMMIT");
      return value;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
  event(operation, kind, account, call, amount) {
    this.db
      .prepare(
        "INSERT INTO reading_events(operation,kind,account,call,amount,at) VALUES(?,?,?,?,?,?)",
      )
      .run(operation, kind, account, call, amount, this.now());
  }
  grantInitial(account) {
    if (!id(account)) throw Error("INVALID_ACCOUNT");
    return this.transaction(() => {
      if (
        this.db
          .prepare("SELECT 1 FROM reading_events WHERE operation=?")
          .get("initial:" + account)
      )
        return this.wallet(account);
      if (
        this.db
          .prepare("SELECT 1 FROM reading_wallets WHERE account=?")
          .get(account)
      )
        throw Error("RECONCILIATION_REQUIRED");
      this.db
        .prepare(
          "INSERT INTO reading_wallets(account,granted) VALUES(?,20000000)",
        )
        .run(account);
      this.event("initial:" + account, "grant", account, null, 20000000);
      return this.wallet(account);
    });
  }
  // Administrative additions never reset spent, reservations or safety gates.
  // The grant and immutable event commit together; retry after a crash is safe.
  grantAdditional(account, amount, operation) {
    if (
      !id(account) ||
      !id(operation) ||
      !Number.isSafeInteger(amount) ||
      amount < 1 ||
      amount > 1000000000
    )
      throw Error("INVALID_GRANT");
    return this.transaction(() => {
      const key = "admin-grant:" + operation;
      const prior = this.db
        .prepare("SELECT * FROM reading_events WHERE operation=?")
        .get(key);
      if (prior) {
        if (
          prior.kind !== "grant" ||
          prior.account !== account ||
          prior.amount !== amount
        )
          throw Error("IDEMPOTENCY_CONFLICT");
        return this.wallet(account);
      }
      const wallet = this.wallet(account);
      if (!Number.isSafeInteger(wallet.granted + amount))
        throw Error("COST_OVERFLOW");
      this.db
        .prepare("UPDATE reading_wallets SET granted=granted+? WHERE account=?")
        .run(amount, account);
      this.event(key, "grant", account, null, amount);
      return this.wallet(account);
    });
  }
  freezePrice(price) {
    if (
      !id(price.id) ||
      typeof price.model !== "string" ||
      !price.model ||
      price.currency !== "CNY" ||
      typeof price.source !== "string" ||
      !price.source ||
      !integer(price.verifiedAt) ||
      ![
        "inputMicrosPerMillion",
        "cachedMicrosPerMillion",
        "outputMicrosPerMillion",
      ].every((k) => integer(price[k])) ||
      price.cachedMicrosPerMillion > price.inputMicrosPerMillion
    )
      throw Error("INVALID_PRICE");
    const body = JSON.stringify({
      id: price.id,
      model: price.model,
      currency: "CNY",
      source: price.source,
      verifiedAt: price.verifiedAt,
      inputMicrosPerMillion: price.inputMicrosPerMillion,
      cachedMicrosPerMillion: price.cachedMicrosPerMillion,
      outputMicrosPerMillion: price.outputMicrosPerMillion,
    });
    const previous = this.db
      .prepare("SELECT body FROM reading_prices WHERE id=?")
      .get(price.id);
    if (previous && previous.body !== body) throw Error("PRICE_ID_REUSED");
    this.db
      .prepare("INSERT OR IGNORE INTO reading_prices VALUES(?,?)")
      .run(price.id, body);
    if (
      this.db
        .prepare("SELECT body FROM reading_prices WHERE id=?")
        .get(price.id).body !== body
    )
      throw Error("PRICE_ID_REUSED");
  }
  budget() {
    const row = this.db
      .prepare("SELECT * FROM reading_budget_changes ORDER BY seq DESC LIMIT 1")
      .get();
    const day = beijingDay(this.now()),
      month = day.slice(0, 7);
    const sum = (prefix) =>
      this.db
        .prepare(
          "SELECT COALESCE(SUM(actual),0) n FROM reading_calls WHERE state='settled' AND day LIKE ?",
        )
        .get(prefix + "%").n;
    const risk =
      this.db
        .prepare(
          "SELECT COALESCE(SUM(reserved),0) n FROM reading_calls WHERE state IN ('reserved','sent')",
        )
        .get().n;
    return {
      dailyMicro: row?.daily ?? this.limits.siteDailyMicros,
      monthlyMicro: row?.monthly ?? null,
      daySpentMicro: sum(day),
      monthSpentMicro: sum(month),
      riskMicro: risk,
      timezone: "Asia/Shanghai",
      updatedAt: row ? new Date(row.at).toISOString() : null,
    };
  }
  usageSummary(account) {
    const wallet = this.wallet(account), budget = this.budget(), day = beijingDay(this.now());
    const daySpentMicro = this.db.prepare("SELECT COALESCE(SUM(actual),0) n FROM reading_calls WHERE account=? AND day=? AND state='settled'").get(account, day).n;
    const daily = Math.max(0, budget.dailyMicro - budget.daySpentMicro - budget.riskMicro);
    const monthly = budget.monthlyMicro === null ? null : Math.max(0, budget.monthlyMicro - budget.monthSpentMicro - budget.riskMicro);
    return { day, timezone: "Asia/Shanghai", sampledAt: this.now(), daySpentMicro,
      personalRemainingMicro: wallet.available,
      siteRemainingMicro: monthly === null ? daily : Math.min(daily, monthly),
      siteDailyRemainingMicro: daily, siteMonthlyRemainingMicro: monthly,
      riskIncluded: true, source: "platform-ledger" };
  }
  changeBudget(daily, monthly, reason, operation, actor) {
    if (
      !id(operation) ||
      typeof actor !== "string" ||
      !actor ||
      actor.length > 64 ||
      !Number.isSafeInteger(daily) ||
      daily < 1 ||
      daily > 1000000000 ||
      (monthly !== null &&
        (!Number.isSafeInteger(monthly) ||
          monthly < 1 ||
          monthly > 10000000000)) ||
      typeof reason !== "string" ||
      !reason.trim() ||
      reason.length > 200
    )
      throw Error("INVALID_BUDGET");
    const fingerprint = sha256(JSON.stringify([daily, monthly, reason, actor]));
    return this.transaction(() => {
      const prior = this.db
        .prepare(
          "SELECT fingerprint FROM reading_budget_changes WHERE operation=?",
        )
        .get(operation);
      if (prior && prior.fingerprint !== fingerprint)
        throw Error("IDEMPOTENCY_CONFLICT");
      if (!prior)
        this.db
          .prepare(
            "INSERT INTO reading_budget_changes(operation,actor,daily,monthly,reason,fingerprint,at) VALUES(?,?,?,?,?,?,?)",
          )
          .run(
            operation,
            actor,
            daily,
            monthly,
            reason,
            fingerprint,
            this.now(),
          );
      return this.budget();
    });
  }
  call(callId) {
    return this.db
      .prepare("SELECT * FROM reading_calls WHERE id=?")
      .get(callId);
  }
  sequence(account) {
    return this.db
      .prepare(
        "SELECT COALESCE(MAX(seq),0) n FROM reading_events WHERE account=?",
      )
      .get(account).n;
  }
  price(priceId) {
    const row = this.db
      .prepare("SELECT body FROM reading_prices WHERE id=?")
      .get(priceId);
    if (!row) throw Error("PRICE_REQUIRED");
    return JSON.parse(row.body);
  }
  wallet(account) {
    const w = this.db
      .prepare("SELECT * FROM reading_wallets WHERE account=?")
      .get(account);
    if (!w) throw Error("RECONCILIATION_REQUIRED");
    const reserved = this.db
      .prepare(
        "SELECT COALESCE(SUM(reserved),0) n FROM reading_calls WHERE account=? AND state IN ('reserved','sent')",
      )
      .get(account).n;
    return {
      ...w,
      reserved,
      unknownRisk: 0,
      available: Math.max(0, w.granted - w.spent - reserved),
      pausedReason: "",
      lowBalance: w.granted - w.spent < 3000000,
    };
  }
  reserve({
    callId,
    account,
    task,
    block,
    generation,
    priceId,
    maxPromptTokens,
    maxOutputTokens,
  }) {
    // All paid paths (reading/chat/visual/merge/association) pass this synchronous
    // boundary immediately before sent/provider. Administrative resume never
    // modifies the independent billing or reconciliation controls below.
    this.dispatchGuard?.(account);
    if (
      ![callId, account, task, block, priceId].every(id) ||
      !integer(generation) ||
      generation < 1 ||
      !integer(maxPromptTokens) ||
      !integer(maxOutputTokens)
    )
      throw Error("INVALID_CALL");
    const fingerprint = sha256(
      JSON.stringify([
        account,
        task,
        block,
        generation,
        priceId,
        maxPromptTokens,
        maxOutputTokens,
      ]),
    );
    return this.transaction(() => {
      const previous = this.call(callId);
      if (previous) {
        if (previous.fingerprint !== fingerprint) throw Error("CALL_ID_REUSED");
        return previous;
      }
      const calls = this.db.prepare(
        "SELECT COUNT(*) n FROM reading_calls WHERE account=? AND task=? AND state!='released'",
      ).get(account, task).n;
      if (calls >= this.limits.maxTaskCalls) throw Error("TASK_CALL_LIMIT");
      const reserve = estimatedCost(this.price(priceId), {
        prompt_tokens: maxPromptTokens,
        completion_tokens: maxOutputTokens,
      });
      if (reserve < 1) throw Error("INVALID_RESERVATION");
      const wallet = this.wallet(account),
        day = beijingDay(this.now());
      if (wallet.available < reserve) throw Error("PERSONAL_BUDGET");
      const inflight = this.db
        .prepare(
          "SELECT COALESCE(SUM(reserved),0) n FROM reading_calls WHERE account=? AND task=? AND state IN ('reserved','sent')",
        )
        .get(account, task).n;
      if (inflight + reserve > this.limits.taskInflightMicros)
        throw Error("TASK_INFLIGHT_BUDGET");
      const budget = this.budget();
      if (budget.daySpentMicro + budget.riskMicro + reserve > budget.dailyMicro)
        throw Error("SITE_BUDGET");
      if (
        budget.monthlyMicro !== null &&
        budget.monthSpentMicro + budget.riskMicro + reserve >
          budget.monthlyMicro
      )
        throw Error("SITE_MONTH_BUDGET");
      this.db
        .prepare(
          "INSERT INTO reading_calls VALUES(?,?,?,?,?,?,?,'reserved',?,NULL,NULL,?)",
        )
        .run(
          callId,
          account,
          task,
          block,
          generation,
          priceId,
          day,
          reserve,
          fingerprint,
        );
      this.event("reserve:" + callId, "reserve", account, callId, reserve);
      return this.call(callId);
    });
  }
  sent(callId) {
    return this.transaction(() => {
      const c = this.call(callId);
      if (!c) throw Error("CALL_NOT_FOUND");
      if (c.state === "sent") return c;
      if (c.state !== "reserved") throw Error("INVALID_CALL_TRANSITION");
      this.db
        .prepare("UPDATE reading_calls SET state='sent' WHERE id=?")
        .run(callId);
      this.event("sent:" + callId, "sent", c.account, callId, 0);
      return this.call(callId);
    });
  }
  unknown(callId) {
    return this.transaction(() => {
      const c = this.call(callId);
      if (!c) throw Error("CALL_NOT_FOUND");
      if (c.state === "unknown" || c.state === "settled") return c;
      if (c.state !== "sent") throw Error("INVALID_CALL_TRANSITION");
      this.db
        .prepare("UPDATE reading_calls SET state='unknown' WHERE id=?")
        .run(callId);
      this.event("unknown:" + callId, "unknown", c.account, callId, c.reserved);
      return this.call(callId);
    });
  }
  // Keep successful output even when token counts are absent. Record the
  // reservation as an upper estimate in the log without charging the wallet.
  usageOrNull(usage) {
    try { return validateUsage(usage); } catch { return null; }
  }
  settle(callId, usage) {
    const normalized = this.usageOrNull(usage);
    return this.transaction(() => {
      const c = this.call(callId);
      if (!c) throw Error("CALL_NOT_FOUND");
      const serialized = JSON.stringify(normalized);
      if (c.state === "settled") {
        if (c.usage !== serialized) throw Error("USAGE_CONFLICT");
        return c;
      }
      if (!["sent", "unknown"].includes(c.state)) throw Error("INVALID_CALL_TRANSITION");
      const actual = normalized ? estimatedCost(this.price(c.price), normalized) : 0;
      if (!normalized) this.event("missing:" + callId, "missing-usage", c.account, callId, c.reserved);
      this.db.prepare("UPDATE reading_calls SET state='settled',actual=?,usage=? WHERE id=?")
        .run(actual, serialized, callId);
      this.db.prepare("UPDATE reading_wallets SET spent=spent+? WHERE account=?").run(actual, c.account);
      this.event("settle:" + callId, "settle", c.account, callId, actual);
      return this.call(callId);
    });
  }
  releaseUnsent(callId) {
    return this.transaction(() => {
      const c = this.call(callId);
      if (!c) throw Error("CALL_NOT_FOUND");
      if (c.state === "released") return c;
      if (c.state !== "reserved") throw Error("NOT_PROVEN_UNSENT");
      this.db
        .prepare("UPDATE reading_calls SET state='released' WHERE id=?")
        .run(callId);
      this.event("release:" + callId, "release", c.account, callId, c.reserved);
      return this.call(callId);
    });
  }
  recoverSent() {
    for (const c of this.db
      .prepare("SELECT id FROM reading_calls WHERE state='sent'")
      .all()) {
      const envelope = this.db
        .prepare("SELECT usage FROM reading_envelopes WHERE call=?")
        .get(c.id);
      if (envelope) this.settle(c.id, JSON.parse(envelope.usage));
      else this.unknown(c.id);
    }
  }
  audit() {
    const { accounts, invalid } = this.db.prepare(
      "SELECT COUNT(*) accounts, COUNT(*) FILTER (WHERE spent<0 OR granted<0) invalid FROM reading_wallets",
    ).get();
    if (invalid) throw Error("INVALID_WALLET");
    return { accounts, valid: true };
  }
  saveEnvelope(callId, fingerprint, result, usage) {
    const body = JSON.stringify(result),
      normalized = JSON.stringify(this.usageOrNull(usage));
    if (
      Buffer.byteLength(body) > 1024 * 1024 ||
      !/^[a-f0-9]{64}$/.test(fingerprint)
    )
      throw Error("INVALID_RESULT_ENVELOPE");
    const call = this.call(callId);
    if (
      !call ||
      call.block !== fingerprint ||
      !["sent", "settled"].includes(call.state)
    )
      throw Error("INVALID_RESULT_ENVELOPE");
    this.db
      .prepare("INSERT OR IGNORE INTO reading_envelopes VALUES(?,?,?,?)")
      .run(callId, fingerprint, body, normalized);
    const saved = this.db
      .prepare("SELECT * FROM reading_envelopes WHERE call=?")
      .get(callId);
    if (saved.result !== body || saved.usage !== normalized)
      throw Error("RESULT_ENVELOPE_CONFLICT");
  }
  completedEnvelope(account, task, fingerprint, price) {
    const envelope=this.db
      .prepare(
        `SELECT e.*,c.id call_id FROM reading_envelopes e JOIN reading_calls c ON e.call=c.id
      WHERE c.account=? AND c.task=? AND e.fingerprint=? AND (? IS NULL OR c.price=?) AND c.state='settled' ORDER BY c.rowid LIMIT 1`,
      )
      .get(account, task, fingerprint, price ?? null, price ?? null);
    return envelope;
  }
  clearEnvelope(callId) {
    this.db.prepare("DELETE FROM reading_envelopes WHERE call=?").run(callId);
  }
  close() {
    this.db.close();
  }
}
