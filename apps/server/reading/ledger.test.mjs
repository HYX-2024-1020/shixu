import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { ReadingLedger, estimatedCost } from "./ledger.mjs";
const price = {
  id: "synthetic-v1",
  model: "synthetic",
  currency: "CNY",
  source: "synthetic fixture, never supplier pricing",
  verifiedAt: 1,
  inputMicrosPerMillion: 1000000,
  cachedMicrosPerMillion: 100000,
  outputMicrosPerMillion: 2000000,
};
function fixture(t, options) {
  const directory = mkdtempSync(join(tmpdir(), "shixu-ledger-")),
    path = join(directory, "ledger.sqlite");
  const ledger = new ReadingLedger(path, options);
  ledger.freezePrice(price);
  ledger.grantInitial("account");
  const connections = [ledger];
  t.after(() => {
    for (const c of connections) c.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return {
    ledger,
    path,
    reopen: () => {
      const c = new ReadingLedger(path);
      connections.push(c);
      return c;
    },
  };
}
const request = (n, extra = {}) => ({
  callId: "call:" + n,
  account: "account",
  task: "task",
  block: "block:" + n,
  generation: 1,
  priceId: price.id,
  maxPromptTokens: 500000,
  maxOutputTokens: 250000,
  ...extra,
});
test("public usage separates this account's day from site budgets and carries unsettled risk across midnight", t => {
  let now = Date.parse("2026-11-11T15:59:59Z");
  const { ledger } = fixture(t, { now: () => now });
  ledger.grantInitial("other");
  ledger.reserve(request(1)); ledger.sent("call:1");
  ledger.settle("call:1", { prompt_tokens: 10, completion_tokens: 2 });
  ledger.reserve(request(2, { account: "other" })); ledger.sent("call:2"); ledger.unknown("call:2");
  const before = ledger.usageSummary("account");
  assert.equal(before.day, "2026-11-11");
  assert.equal(before.daySpentMicro, 14);
  assert.equal(ledger.usageSummary("other").daySpentMicro, 0);
  assert.equal(before.siteRemainingMicro, ledger.budget().dailyMicro - 14 - ledger.wallet("other").unknownRisk);
  assert.ok(!JSON.stringify(before).includes("other"));
  now += 2000;
  const after = ledger.usageSummary("account");
  assert.equal(after.day, "2026-11-12");
  assert.equal(after.daySpentMicro, 0);
  assert.equal(after.siteRemainingMicro, ledger.budget().dailyMicro - ledger.wallet("other").unknownRisk);
});
test("initial cumulative grant is exactly once and does not reset across Beijing midnight", (t) => {
  let now = Date.parse("2026-10-28T15:59:59Z");
  const { ledger } = fixture(t, { now: () => now });
  ledger.reserve(request(1));
  ledger.sent("call:1");
  ledger.settle("call:1", { prompt_tokens: 10, completion_tokens: 2 });
  now += 2000;
  ledger.grantInitial("account");
  assert.equal(ledger.wallet("account").granted, 20000000);
  assert.equal(ledger.wallet("account").spent, 14);
  assert.throws(() => ledger.wallet("legacy"), /RECONCILIATION_REQUIRED/);
});
test("two connections cannot oversell the 2 yuan in-flight limit; settled cumulative task may exceed it", (t) => {
  const { ledger, reopen } = fixture(t);
  const rival = reopen();
  ledger.reserve(request(1));
  rival.reserve(request(2));
  assert.throws(() => rival.reserve(request(3)), /TASK_INFLIGHT_BUDGET/);
  for (let n = 1; n <= 4; n++) {
    if (n > 2) ledger.reserve(request(n));
    ledger.sent("call:" + n);
    ledger.settle("call:" + n, {
      prompt_tokens: 500000,
      completion_tokens: 250000,
    });
  }
  assert.equal(ledger.wallet("account").spent, 4000000);
  assert.equal(rival.wallet("account").reserved, 0);
});
test("call identity, frozen price and settlement are immutable/idempotent with cache-aware rounding", (t) => {
  const { ledger } = fixture(t);
  const first = ledger.reserve(request(1));
  assert.deepEqual(ledger.reserve(request(1)), first);
  assert.throws(
    () => ledger.reserve(request(1, { generation: 2 })),
    /CALL_ID_REUSED/,
  );
  assert.throws(
    () => ledger.freezePrice({ ...price, inputMicrosPerMillion: 2 }),
    /INVALID_PRICE|PRICE_ID_REUSED/,
  );
  ledger.sent("call:1");
  const usage = {
    prompt_tokens: 100,
    completion_tokens: 10,
    prompt_cache_hit_tokens: 90,
  };
  assert.equal(estimatedCost(price, usage), 39);
  const settled = ledger.settle("call:1", usage);
  assert.deepEqual(ledger.settle("call:1", usage), settled);
  assert.equal(ledger.wallet("account").spent, 39);
  assert.throws(
    () => ledger.settle("call:1", { ...usage, completion_tokens: 11 }),
    /USAGE_CONFLICT/,
  );
  assert.throws(
    () => ledger.db.exec("DELETE FROM reading_events"),
    /APPEND_ONLY/,
  );
  assert.throws(
    () => ledger.db.exec("UPDATE reading_prices SET body='{}'"),
    /IMMUTABLE_PRICE/,
  );
});
test("P1-01 same task id has independent in-flight limits per account", (t) => {
  const { ledger } = fixture(t, { taskInflightMicros: 1000000 });
  ledger.grantInitial("other");
  ledger.reserve(request(1));
  assert.throws(() => ledger.reserve(request(2)), /TASK_INFLIGHT_BUDGET/);
  assert.equal(ledger.reserve(request(3, { account: "other" })).state, "reserved");
});
test("missing usage logs an estimate without blocking the next call after restart", (t) => {
  const { ledger, reopen } = fixture(t);
  ledger.reserve(request(1));
  ledger.sent("call:1");
  ledger.settle("call:1", null);
  const next = reopen();
  assert.equal(next.db.prepare("SELECT amount FROM reading_events WHERE kind='missing-usage'").get().amount, 1000000);
  assert.equal(next.wallet("account").available, 20000000);
  assert.equal(next.reserve(request(2)).state, "reserved");
});
test("only provably unsent calls can release; under-reservation records actual spending", (t) => {
  const { ledger } = fixture(t);
  ledger.reserve(request(1));
  ledger.releaseUnsent("call:1");
  ledger.releaseUnsent("call:1");
  assert.equal(ledger.wallet("account").available, 20000000);
  ledger.reserve(request(2));
  ledger.sent("call:2");
  assert.throws(() => ledger.releaseUnsent("call:2"), /NOT_PROVEN_UNSENT/);
  ledger.settle("call:2", { prompt_tokens: 2000000, completion_tokens: 1 });
  assert.equal(ledger.wallet("account").spent, 2000002);
  assert.equal(ledger.reserve(request(3)).state, "reserved");
});

test("call ceiling counts missing usage and allows idempotent replay", (t) => {
  const { ledger } = fixture(t, { maxTaskCalls: 1 });
  ledger.reserve(request(1));
  ledger.sent("call:1");
  ledger.settle("call:1");
  assert.equal(ledger.reserve(request(1)).state, "settled");
  assert.throws(() => ledger.reserve(request(2)), /TASK_CALL_LIMIT/);
});
