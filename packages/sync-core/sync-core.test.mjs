import test from "node:test";
import assert from "node:assert/strict";
import {
  SyncEntityRegistry,
  classifyRecord,
  createPageCache,
  createSyncClient,
  createSyncEntityRegistry,
  isSystemRecord,
  isUserPacket,
} from "./index.mjs";

test("SyncEntityRegistry classifies packet, board-workspace, world-layout and supports custom plugins", () => {
  assert.equal(
    classifyRecord({ id: "shixu_world_layout", data: { id: "shixu_world_layout" } }),
    "world-layout",
  );
  assert.equal(
    classifyRecord({
      id: "board",
      data: { id: "board", recordType: "board-workspace" },
    }),
    "board-workspace",
  );
  assert.equal(classifyRecord({ id: "p1", data: { id: "p1" }, purged: false }), "packet");
  assert.equal(isSystemRecord({ id: "shixu_world_layout" }), true);
  assert.equal(isUserPacket({ id: "shixu_world_layout", data: { id: "shixu_world_layout" } }), false);
  assert.equal(isUserPacket({ id: "p1", data: { id: "p1" }, purged: false }), true);

  const custom = createSyncEntityRegistry();
  custom.registerEntity({
    id: "custom-meta",
    system: true,
    matches: (r) => r?.data?.recordType === "custom-meta",
  });
  assert.equal(
    custom.isSystemRecord({ id: "c1", data: { id: "c1", recordType: "custom-meta" } }),
    true,
  );
  assert.ok(SyncEntityRegistry.list().length >= 3);
});

test("createSyncClient.applyBatch commits mixed put/delete/restore atomically in a single write", () => {
  let saved = null;
  let writes = 0;
  let seq = 0;
  const client = createSyncClient({
    protocolVersion: 3,
    makeId: () => `op_${++seq}`,
    read: () => saved,
    write: (next) => {
      writes++;
      saved = next;
    },
    request: async () => {
      throw new Error("OFFLINE");
    },
  });

  client.put("p1", { text: "first" });
  client.put("p2", { text: "second" });
  const beforeWrites = writes;

  // Atomic mixed batch: edit p1, delete p2, create p3 — exactly 1 write call!
  client.applyBatch([
    { type: "put", id: "p1", data: { text: "first-edited" } },
    { type: "delete", id: "p2" },
    { type: "put", id: "p3", data: { text: "third" } },
  ]);
  assert.equal(writes, beforeWrites + 1);
  const rows = Object.fromEntries(client.records().map((r) => [r.id, r]));
  assert.equal(rows.p1.data.text, "first-edited");
  assert.ok(rows.p2.deletedAt);
  assert.equal(rows.p3.data.text, "third");

  // Failed validation inside a batch must roll back without calling write().
  const writesBeforeFail = writes;
  assert.throws(() =>
    client.applyBatch([
      { type: "put", id: "p1", data: { text: "should-not-stick" } },
      { type: "delete", id: "does-not-exist" },
    ]),
  );
  assert.equal(writes, writesBeforeFail);
  assert.equal(
    client.records().find((r) => r.id === "p1").data.text,
    "first-edited",
  );
});

test("createPageCache memoizes versioned record slices cleanly", () => {
  const cache = createPageCache(2);
  const record = { id: "p1", version: 1, data: { text: "abcdef" } };
  const full = JSON.stringify(record);
  const p0 = cache.page("ep1", record, 0, 10);
  const p1 = cache.page("ep1", record, 10, 10);
  assert.equal(p0.total, full.length);
  assert.equal(p0.text, full.slice(0, 10));
  assert.equal(p1.text, full.slice(10, 20));
  const v2 = cache.page("ep1", { ...record, version: 2 }, 0, 100);
  assert.equal(v2.version, 2);
});
