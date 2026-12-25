import test from "node:test";
import assert from "node:assert/strict";
import { TenantPool } from "./tenant-pool.mjs";

test("TenantPool evicts least-recently-used unpinned tenants while preserving pinned active accounts", () => {
  const evicted = [];
  const pinned = new Set(["a"]);
  const pool = new TenantPool({
    maxSize: 2,
    isPinned: (id) => pinned.has(id),
    onEvict: (id) => evicted.push(id),
  });

  pool.set("a", { id: "a" });
  pool.set("b", { id: "b" });
  // Touch "b" so "a" is older, yet "a" is pinned -> "b" must be evicted when "c" arrives.
  pool.get("b");
  pool.set("c", { id: "c" });

  assert.deepEqual(evicted, ["b"]);
  assert.equal(pool.has("a"), true);
  assert.equal(pool.has("b"), false);
  assert.equal(pool.has("c"), true);

  // Unpin "a", touch "a", add "d" -> "c" (LRU) is evicted.
  pinned.delete("a");
  pool.get("a");
  pool.set("d", { id: "d" });
  assert.deepEqual(evicted, ["b", "c"]);
  assert.equal(pool.has("a"), true);
  assert.equal(pool.has("d"), true);

  pool.clear();
  assert.equal(pool.size, 0);
  assert.deepEqual(evicted, ["b", "c", "a", "d"]);
});
