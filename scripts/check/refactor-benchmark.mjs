// Node 24. All setup precedes the measured calls. No real accounts or services.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname, basename } from "node:path";
import { parseArgs } from "node:util";
import { CloudWorkspace } from "../../apps/desktop/cloud.cjs";
import { DesktopStore } from "../../apps/desktop/storage.cjs";
import { SyncStore } from "../../apps/server/sync-store.mjs";
import { createAttachmentStore } from "../../apps/server/sync-files.mjs";
import { OriginalStore } from "../../apps/server/originals.mjs";
import {
  ReadingLedger,
  beijingDay,
} from "../../apps/server/reading/ledger.mjs";
import { AdminBackend } from "../../apps/server/admin-backend.mjs";
import { AccountRegistry } from "../../apps/server/sync-accounts.mjs";
import { AccountsV4 } from "../../apps/server/accounts-v4.mjs";
import { AccountSafety } from "../../apps/server/account-safety.mjs";
import { absoluteItem } from "../../packages/shared/deadlines.mjs";
import { cardCopy } from "../../apps/web/src/bucket/card-copy.ts";
import { layoutPacket } from "../../apps/web/src/bucket/world-layout.ts";
import world from "../../apps/miniprogram/lib/world.js";
import touch from "../../apps/miniprogram/lib/touch-order.js";

const MiB = 1024 ** 2;
const day = "2026-06-01";
const capturedAt = day + "T04:00:00Z";
const round = (n) => Number(n.toFixed(3));
export const price = {
  id: "synthetic",
  model: "synthetic",
  source: "synthetic",
  verifiedAt: 1,
  currency: "CNY",
  inputMicrosPerMillion: 1000000,
  cachedMicrosPerMillion: 0,
  outputMicrosPerMillion: 1000000,
};

export function packet(i) {
  const id = "packet-" + i;
  const text = "明天 15:00 提交合成报告";
  const item = {
    kind: "task",
    title: "报告 " + i,
    summary: text,
    facts: [],
    nextSteps: [],
    uncertainties: [],
    sourceIds: ["source"],
    evidence: [{ sourceId: "source", quote: text }],
  };
  return {
    id,
    capturedAt,
    updatedAt: capturedAt,
    captureDate: day,
    text,
    attachments: [],
    sources: [{ id: "source", name: "输入", text }],
    status: "ready",
    error: "",
    doneIds: [],
    itemIds: ["item-" + i],
    result: { summary: text, items: [item], warnings: [] },
  };
}

function measure(fn) {
  const start = performance.now();
  const value = fn();
  return { ms: round(performance.now() - start), value };
}

// Shared with the offline cleanup repro. Bind synthetic accounts in bulk so
// password hashing and registration do not dominate fixture setup.
export function adminFixture(root, count, inspect) {
  const directory = join(root, "registry");
  const config = {
    directory,
    ledgerPath: join(root, "authority.sqlite"),
    operationsPath: join(root, "ops.sqlite"),
    backupRoot: join(root, "snapshots"),
    secret: "synthetic-only-".repeat(4),
  };
  fs.mkdirSync(config.backupRoot);
  const registry = new AccountRegistry(directory, config.secret);
  let credentials, ledger, backend;
  try {
    credentials = new AccountsV4(registry);
    ledger = new ReadingLedger(config.ledgerPath);
    ledger.freezePrice(price);
    new AccountSafety(registry, ledger);
    const users = [];
    while (users.length < count)
      users.push(...registry.generate(Math.min(100, count - users.length)));
    registry.transaction(() => {
      const bind = registry.db.prepare(
        "INSERT INTO bindings(id,user_id,kind,identity,expires) VALUES(?,?,'windows',?,?)",
      );
      const slot = registry.db.prepare(
        "INSERT INTO account_device_slots VALUES(?,?,'windows',1,'synthetic',?)",
      );
      for (const { userId } of users) {
        bind.run(userId, userId, userId, Date.now() + 86400000);
        slot.run(userId, userId, Date.now());
      }
    });
    for (const { userId } of users) {
      ledger.grantInitial(userId);
      const store = new SyncStore(
        join(directory, "users", userId, "workspace.sqlite"),
      );
      try {
        createAttachmentStore(store);
        new OriginalStore(store, {
          safety: { ledger, account: userId },
        }).close();
      } finally {
        store.close();
      }
    }
    backend = new AdminBackend({
      path: config.operationsPath,
      registry,
      ledger,
      directory,
      routes: { snapshot: () => ({ running: 0, waiting: 0, failures: [] }) },
    });
    inspect(backend);
    return config;
  } finally {
    backend?.close();
    credentials?.close();
    registry.close();
    ledger?.close();
  }
}

// Count logical bytes delivered by the list entry points, including JSON.
// OS disk counters would miss reads served by the filesystem cache.
async function desktopRead(read, count) {
  const sync = fs.readFileSync,
    asyncRead = fsp.readFile;
  let readBytes = 0,
    attachmentReadBytes = 0;
  function track(path, result) {
    const size = Buffer.byteLength(result);
    readBytes += size;
    if (basename(dirname(path)) === "files") attachmentReadBytes += size;
    return result;
  }
  fs.readFileSync = (path, ...args) => track(path, sync(path, ...args));
  fsp.readFile = async (path, ...args) =>
    track(path, await asyncRead(path, ...args));
  try {
    const before = process.memoryUsage(),
      start = performance.now();
    const rows = await read();
    const ms = round(performance.now() - start),
      after = process.memoryUsage();
    assert.equal(rows.length, count);
    return {
      ms,
      rows: rows.length,
      readBytes,
      attachmentReadBytes,
      rssDeltaMB: round((after.rss - before.rss) / MiB),
      heapDeltaMB: round((after.heapUsed - before.heapUsed) / MiB),
    };
  } finally {
    fs.readFileSync = sync;
    fsp.readFile = asyncRead;
  }
}

async function desktop(root, packets, files) {
  const cloud = new CloudWorkspace({
    root,
    fetcher: () => {
      throw Error("OFFLINE");
    },
  });
  cloud.config.active = "https://synthetic.invalid";
  const { cache } = cloud.space();
  assert.ok(cache instanceof DesktopStore);
  const state = await cache.load();
  for (let i = 0; i < files; i++) {
    const bytes = Buffer.alloc(MiB, i);
    const hash = createHash("sha256").update(bytes).digest("hex");
    fs.writeFileSync(cache.file("files/" + hash), bytes);
    packets[i].attachments.push({
      id: "file-" + i,
      hash,
      name: i + ".txt",
      type: "text/plain",
      size: bytes.length,
    });
  }
  await cache.commit({ ...state, packets });
  const records = Object.fromEntries(
    packets.map((data, i) => [data.id, { id: data.id, version: i + 1, data }]),
  );
  fs.writeFileSync(
    cache.file("queue.json"),
    JSON.stringify({
      version: 1,
      epoch: "synthetic",
      cursor: packets.length,
      records,
      outbox: [],
      conflicts: [],
    }),
  );
  cloud.spaces.clear();
  cloud.space(); // hydrate the sync client before measuring its in-memory list
  return {
    cloud: await desktopRead(() => cloud.packets(), packets.length),
    local: await desktopRead(() => cache.call("packets"), packets.length),
  };
}

// Count executions, including repeated calls on one prepared statement.
// Leave native DatabaseSync identity intact for the write authority checks.
function query(store, ledger, fn) {
  const sql = { tenant: 0, ledger: 0 };
  const databases = { tenant: store.db, ledger: ledger.db };
  for (const [key, db] of Object.entries(databases)) {
    const prepare = db.prepare.bind(db);
    db.prepare = (...args) =>
      new Proxy(prepare(...args), {
        get(target, method) {
          const value = target[method];
          if (typeof value !== "function") return value;
          return (...params) => {
            if (["all", "get", "run", "iterate"].includes(method)) sql[key]++;
            return value.apply(target, params);
          };
        },
      });
  }
  try {
    const { ms, value } = measure(fn);
    return {
      ms,
      rows: value.length,
      sqlExecutions: sql.tenant + sql.ledger,
      sql,
    };
  } finally {
    for (const db of Object.values(databases)) delete db.prepare;
  }
}

function server(root, packets, calls) {
  const ledger = new ReadingLedger(join(root, "ledger.sqlite"), {
    now: () => Date.parse(capturedAt),
  });
  const account = "synthetic";
  let store, originals;
  try {
    ledger.freezePrice(price);
    ledger.grantInitial(account);
    store = new SyncStore(join(root, "workspace.sqlite"));
    createAttachmentStore(store);
    originals = new OriginalStore(store, { safety: { ledger, account } });
    // Only metadata is needed for list queries. Seed one coordinated snapshot.
    store.safety.transaction(() => {
      const insert = store.db.prepare(
        "INSERT INTO sync_records(id,version,data) VALUES(?,?,?)",
      );
      const file = store.db.prepare(
        "INSERT INTO original_files(packet,id,hash,name,type,size,mode,state) VALUES(?,?,?,?,?,?,'retained','available')",
      );
      packets.forEach((p, i) => {
        insert.run(p.id, i + 1, JSON.stringify(p));
        for (const a of p.attachments)
          file.run(p.id, a.id, a.hash, a.name, a.type, a.size);
      });
      store.db
        .prepare("UPDATE sync_meta SET value=? WHERE key='sequence'")
        .run(String(packets.length));
    });
    const pull = query(store, ledger, () => store.pull({ limit: 200 }).records);
    const list = query(store, ledger, () => originals.list().originals);
    assert.equal(pull.rows, Math.min(200, packets.length));
    assert.equal(list.rows, packets.filter((p) => p.attachments.length).length);
    // Aggregate workload only. No provider receipts or paid calls.
    ledger.transaction(() => {
      const insert = ledger.db.prepare(
        "INSERT INTO reading_calls VALUES(?,?,?,'block',1,?,?,'settled',1,1,NULL,?)",
      );
      for (let i = 0; i < calls; i++)
        insert.run(
          "call-" + i,
          account,
          "task-" + i,
          price.id,
          beijingDay(ledger.now()),
          String(i),
        );
    });
    const { ms, value } = measure(() => ledger.usageSummary(account));
    assert.equal(value.daySpentMicro, calls);
    const reservation = measure(() =>
      ledger.reserve({
        callId: "probe",
        account,
        task: "task-0",
        block: "probe",
        generation: 1,
        priceId: price.id,
        maxPromptTokens: 50,
        maxOutputTokens: 10,
      }),
    );
    assert.equal(reservation.value.state, "reserved");
    return {
      pull,
      originalsList: list,
      usageSummary: { ms, calls },
      reserve: { ms: reservation.ms, priorCalls: calls },
    };
  } finally {
    originals?.close();
    store?.close();
    ledger.close();
  }
}

function projections(packets) {
  const iterations = 20;
  const web = measure(() => {
    let matched = 0;
    for (let n = 0; n < iterations; n++) {
      const rows = packets.flatMap((p) =>
        p.result.items.map((raw) => {
          const item = absoluteItem(raw, p.captureDate, p.sources);
          return { ...cardCopy(item), date: item.due?.date, kind: item.kind };
        }),
      );
      matched = rows.filter(
        (r) => r.kind === "task" && r.title.includes("报告") && r.date > day,
      ).length;
    }
    return matched;
  });
  assert.equal(web.value, packets.length);
  const layout = layoutPacket([], {
    groups: [{ id: "group", name: "合成" }],
    hiddenKinds: [],
  });
  const records = [...packets.slice(0, -1), layout].map((data) => ({
    id: data.id,
    data,
    version: 1,
  }));
  const items = measure(() => world.itemsFor(records));
  const view = measure(() => world.worldView(records, { day }));
  const ddl = measure(() => touch.ddlLists(items.value, day, "12:00", 7));
  const ddlRows = Object.values(ddl.value).flat().length;
  assert.equal(ddlRows, packets.length - 1);
  return {
    web: { ms: web.ms, iterations, matched: web.value },
    mini: {
      records: records.length,
      itemsForMs: items.ms,
      worldViewMs: view.ms,
      ddlListsMs: ddl.ms,
      matched: view.value.matched,
      ddlRows,
    },
  };
}

async function main() {
  const {
    values: { scale, output },
  } = parseArgs({
    options: {
      scale: { type: "string", default: "full" },
      output: { type: "string" },
    },
  });
  if (!["full", "quick"].includes(scale))
    throw Error("Expected --scale=full or --scale=quick");
  const sizes =
    scale === "full"
      ? { packets: 1000, files: 100, calls: 10000, accounts: 105 }
      : { packets: 60, files: 5, calls: 300, accounts: 4 };
  const root = fs.mkdtempSync(join(tmpdir(), "shixu-bench-"));
  try {
    const packets = Array.from({ length: sizes.packets }, (_, i) => packet(i));
    // Reuse exactly the attachment descriptors written into the desktop cache.
    const lists = await desktop(root, packets, sizes.files);
    const report = {
      scale,
      node: process.version,
      platform: process.platform,
      sizes,
      attachmentBytes: sizes.files * MiB,
      desktop: lists,
      server: server(root, packets, sizes.calls),
      ...projections(packets),
    };
    adminFixture(root, sizes.accounts, (backend) => {
      const { ms, value } = measure(() => backend.storage());
      report.storage = {
        ms,
        accounts: sizes.accounts,
        scanned: value.users.length,
      };
    });
    const json = JSON.stringify(report, null, 2);
    if (output) fs.writeFileSync(output, json + "\n");
    console.log(json);
  } finally {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
}
if (import.meta.main) await main();
