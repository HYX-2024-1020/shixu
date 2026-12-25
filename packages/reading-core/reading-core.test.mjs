import test from "node:test";
import assert from "node:assert/strict";
import {
  AICallRunner,
  createReadingStageRegistry,
  summarizeCoverage,
  summarizeWindows,
  transitionTask,
} from "./index.mjs";

test("ReadingStageRegistry registers stages and transitionTask enforces valid states", () => {
  const reg = createReadingStageRegistry();
  reg.registerStage({ id: "summary-digest" });
  assert.equal(reg.get("summary-digest").id, "summary-digest");

  const queued = { id: "t1", state: "queued", generation: 1 };
  const running = transitionTask(queued, "running", 1);
  assert.equal(running.state, "running");
  assert.equal(running.generation, 1);

  const paused = transitionTask(running, "paused", 1);
  assert.equal(paused.state, "paused");
  assert.equal(paused.generation, 2);

  assert.throws(() => transitionTask(paused, "running", 2), /INVALID_TASK_TRANSITION/);
  assert.throws(() => transitionTask(paused, "queued", 1), /STALE_TASK/);
});

test("AICallRunner enforces call limits, unified AbortSignal cancellation and non-blocking usage observer", async () => {
  const observed = [];
  const runner = new AICallRunner({
    maxCalls: 2,
    onUsage: async (entry) => {
      observed.push(entry);
      throw new Error("observer failure must not block");
    },
  });

  const r1 = await runner.run("block", async () => ({
    usage: { prompt_tokens: 10, completion_tokens: 5 },
    ok: true,
  }));
  assert.equal(r1.ok, true);
  assert.equal(runner.calls, 1);

  // Unified AbortSignal cancellation
  const ac = new AbortController();
  const pending = runner.run(
    "merge",
    async () => new Promise((resolve) => setTimeout(resolve, 200)),
    { signal: ac.signal },
  );
  ac.abort("user-stop");
  await assert.rejects(pending, (e) => e.code === "AI_CANCELLED");

  // Call limit reached (2/2)
  await assert.rejects(
    runner.run("association", async () => ({ ok: true })),
    (e) => e.code === "AI_CALL_LIMIT",
  );
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(observed.length, 2);
  assert.equal(observed[0].status, "ok");
  assert.equal(observed[1].status, "cancelled");
});

test("summarizeWindows unions overlapping ranges and reports gaps", () => {
  const summary = summarizeWindows(
    [
      { start: 0, end: 10 },
      { start: 5, end: 15 },
      { start: 20, end: 30 },
    ],
    35,
  );
  assert.equal(summary.covered, 25);
  assert.equal(summary.complete, false);
  assert.deepEqual(summary.pending, [
    { start: 15, end: 20 },
    { start: 30, end: 35 },
  ]);

  const cov = summarizeCoverage([
    { covered: [{ sourceId: "s1" }], uncovered: [] },
    { covered: [], uncovered: [{ reason: "truncated" }] },
  ]);
  assert.equal(cov.attachments, 2);
  assert.equal(cov.partial, true);
});
