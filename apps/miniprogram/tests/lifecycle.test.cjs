const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const vm = require("node:vm");
test("detail projects server partial coverage and source positions without extracted body", () => {
  const f = pageFixture();
  const packet = {
    id: "packet",
    text: "",
    sources: [],
    attachments: [],
    captureDate: "2026-10-28",
    itemIds: ["item"],
    readingCoverage: [
      {
        attachmentId: "a",
        name: "合成表.csv",
        state: "partial",
        covered: [{ sourceId: "row", kind: "csv", row: 1, rowEnd: 2 }],
        uncovered: [{ kind: "csv", row: 3, code: "CSV_MALFORMED" }],
        reasons: ["CSV_MALFORMED"],
      },
    ],
    result: {
      summary: "合成",
      items: [
        {
          kind: "note",
          title: "合成要求",
          summary: "安全部分",
          facts: [],
          nextSteps: [],
          uncertainties: [],
          due: null,
          evidence: [{ sourceId: "row", quote: "依据" }],
          sourceIds: ["row"],
        },
      ],
    },
  };
  f.page._client = {
    records: () => [{ id: "packet", version: 1, data: packet }],
  };
  const detail = f.page._detail("item");
  assert.equal(detail.reading[0].label, "部分读取");
  assert.equal(detail.reading[0].missing, "CSV 第 3 行：CSV 行或引号损坏");
  assert.equal(detail.evidence[0].name, "合成表.csv · CSV 第 1–2 行");
  assert.equal(detail.sources.length, 0);
});
const { createRequire } = require("node:module");

function pageFixture({
  store = new Map(),
  failWrite = () => false,
  app = { globalData: { updateReady: true } },
  confirm = false,
  request,
} = {}) {
  let definition,
    applies = 0;
  app.updateManager = {
    applyUpdate() {
      applies++;
    },
  };
  const context = {
    Page(value) {
      definition = value;
    },
    getApp: () => app,
    require: createRequire(resolve(__dirname, "../pages/index/index.js")),
    setInterval,
    clearInterval,
    setTimeout,
    clearTimeout,
    wx: {
      getStorageSync: (key) => store.get(key),
      setStorageSync: (key, value) => {
        if (failWrite(key, value)) throw new Error("disk full");
        store.set(key, structuredClone(value));
      },
      request,
      onNetworkStatusChange() {},
      offNetworkStatusChange() {},
      getAccountInfoSync: () => ({ miniProgram: { envVersion: "develop" } }),
      showToast() {},
      showModal: (options) => options.success({ confirm }),
    },
  };
  vm.runInNewContext(
    readFileSync(resolve(__dirname, "../pages/index/index.js"), "utf8"),
    context,
  );
  const page = Object.assign({}, definition, {
    data: structuredClone(definition.data),
    setData(value) {
      Object.assign(this.data, value);
    },
  });
  page.onLoad();
  return { page, store, applied: () => applies };
}
test("account capability detection separates a blocked domain from a legacy service", async () => {
  let reply = ({ fail }) => fail({ errMsg: "request:fail url not in domain list" });
  const { page } = pageFixture({ request: (options) => reply(options) });

  await page.probeAccountCapabilities();
  assert.match(page.data.accountProbeError, /request 合法域名/);
  assert.equal(page.data.legacyAccountActivation, false);

  reply = ({ success }) => success({ statusCode: 200, data: { features: { registration: true } } });
  await page.probeAccountCapabilities();
  assert.equal(page.data.accountProbeError, "");
  assert.equal(page.data.passwordAccounts, true);
  assert.equal(page.data.legacyAccountActivation, false);

  reply = ({ success }) => success({ statusCode: 404, data: {} });
  await page.probeAccountCapabilities();
  assert.equal(page.data.passwordAccounts, false);
  assert.equal(page.data.legacyAccountActivation, true);
});
test("manual world refresh shares in-flight sync and honors the server retry window", async () => {
  const { page } = pageFixture();
  page.setData({ localMode: false, connected: true, tab: "world" });
  let requests = 0;
  page._client.sync = async () => {
    requests++;
    throw Object.assign(Error("请求较多"), { status: 429, retryAfterSeconds: 10 });
  };

  await Promise.all([page.syncQuietly(), page.refreshWorld()]);
  assert.equal(requests, 1);
  assert.equal(page.data.refreshingWorld, false);
  await page.refreshWorld();
  assert.equal(requests, 1);
  assert.match(page.data.syncStatus, /秒后恢复同步/);
});

test("card edits during sync follow up once and removed cards leave the latest capture", async () => {
  const { page } = pageFixture();
  page.onDraft({ detail: { value: "合成双端事项" } });
  page.submit();
  const packet = page.data.currentCaptureId;
  page._client.put(packet, {
    itemIds: ["test-card"],
    result: { summary: "", items: [{ kind: "task", title: "合成事项", summary: "", facts: [], due: null }] },
  });
  page._refresh();
  assert.equal(page.data.currentRows[0].items.length, 1);
  const id = page.data.currentRows[0].items[0].id;
  page._changeItem(id, { deletedAt: "2026-11-21T10:00:00.000Z" });
  assert.equal(page.data.currentRows[0].items.length, 0);
  assert.equal(page.data.currentRows[0].hadCards, true);

  let release, followups = 0;
  page._syncing = new Promise((resolve) => { release = resolve; }).finally(() => { page._syncing = null; });
  page._client = { pendingCount: () => 1 };
  page.syncQuietly = () => { followups++; };
  const followup = page._syncCardChanges();
  page._syncCardChanges();
  assert.equal(followups, 0);
  release();
  await followup;
  assert.equal(followups, 1);
});

test("organizing a capture with a server task keeps the original task even after an error", async () => {
  const { page } = pageFixture();
  page.setData({ localMode: false, connected: true, capabilities: { aiOrganize: true } });
  page._connection = { protocolVersion: 3, userId: "test" };
  page._jobs = [{
    id: "model-task", state: "error", serverAccepted: true,
    request: { kind: "organize", packetId: "capture" },
  }];
  page.sync = async () => true;
  page._transport = () => assert.fail("must not submit another task");

  await page.organizeRecord({ currentTarget: { dataset: { id: "capture" } } });
  assert.match(page.data.notice, /已有整理任务/);
  assert.equal(page._jobs.length, 1);
  assert.equal(page.data.jobBusy, false);
});

test("a failed draft clear reuses the durable capture ID after restart", () => {
  let full = false;
  const fixture = pageFixture({
    failWrite: (key, value) => full && key.includes(":draft:") && value === "",
  });
  const ids = [];
  fixture.page.onDraft({ detail: { value: "老师的通知" } });
  const queuedId = fixture.store.get("shixu:mini:draft:v1").id;
  fixture.page._client = {
    newId: () => assert.fail("must reuse draft ID"),
    put: (id) => ids.push(id),
  };
  fixture.page._refresh = () => {};
  fixture.page.syncQuietly = () => {};
  full = true;
  fixture.page.submit();
  assert.equal(ids[0], queuedId);
  assert.equal(fixture.page.data.draft, "老师的通知");
  const reopened = pageFixture({ store: fixture.store });
  reopened.page._client = {
    newId: () => assert.fail("must reuse persisted draft ID"),
    put: (id) => ids.push(id),
  };
  reopened.page._refresh = () => {};
  reopened.page.syncQuietly = () => {};
  reopened.page.submit();
  assert.equal(ids[1], ids[0]);
  assert.equal(reopened.page.data.draft, "");
});
test("updates require a successful draft save and wait for active synchronization", () => {
  const failed = pageFixture({ failWrite: () => true, confirm: true });
  failed.page.setData({ draft: "keep my input" });
  failed.page.applyUpdate();
  assert.equal(failed.applied(), 0);
  assert.match(failed.page.data.error, /草稿保存失败/);
  const busy = pageFixture({ confirm: true });
  busy.page.setData({ syncing: true });
  busy.page.applyUpdate();
  assert.equal(busy.applied(), 0);
  const ready = pageFixture({ confirm: true });
  ready.page.onDraft({ detail: { value: "saved before update" } });
  ready.page.applyUpdate();
  assert.equal(ready.applied(), 1);
  assert.equal(
    ready.store.get("shixu:mini:draft:v1").text,
    "saved before update",
  );
});
test("launching a new version preserves draft and merely offers the downloaded update", () => {
  let definition,
    callback,
    applies = 0;
  const visible = {
    setData(value) {
      this.value = value;
    },
  };
  vm.runInNewContext(readFileSync(resolve(__dirname, "../app.js"), "utf8"), {
    App(value) {
      definition = value;
    },
    getCurrentPages: () => [visible],
    wx: {
      getUpdateManager: () => ({
        onUpdateReady(fn) {
          callback = fn;
        },
        onUpdateFailed() {},
        applyUpdate() {
          applies++;
        },
      }),
    },
  });
  definition.onLaunch();
  callback();
  assert.equal(definition.globalData.updateReady, true);
  assert.equal(visible.value.updateReady, true);
  assert.equal(applies, 0);
});

const navigate = (page, tab) => page.switchTab({ currentTarget: { dataset: { tab } } });

test("P0-03 capture, trash, counters and stale destructive events exclude system records", () => {
  const { KEY } = require("../lib/local-workspace");
  const records = [
    { id: "ok", data: { id: "ok", text: "本机投递" } },
    { id: "shixu_world_layout", data: { id: "shixu_world_layout" } },
    { id: "layout", data: { id: "layout", worldLayout: { groups: ["学习"] } } },
    { id: "board", data: { id: "board", recordType: "board-workspace" } },
    { id: "trash", deletedAt: "2026-12-01", data: { id: "trash", worldLayout: {} } },
  ];
  const store = new Map([[KEY, { version: 1, records }]]);
  const { page } = pageFixture({ store, confirm: true });
  assert.deepEqual(page.data.rows.map((row) => row.id), ["ok"]);
  assert.equal(page.data.count, 1);
  assert.equal(page.data.recordTotal, 1);
  page.setData({ currentCaptureId: "layout" });
  page.toggleDeleted();
  assert.equal(page.data.recordTotal, 0);
  assert.equal(page.data.currentRows.length, 0);
  for (const { id } of records.slice(1)) {
    const event = { currentTarget: { dataset: { id } } };
    assert.equal(page._record(id), undefined);
    page.remove(event);
    page.restore(event);
    page.purgePacket(event);
    page.resolveConflict(event);
  }
  page._showTab("settings");
  assert.equal(page.data.localCount, 1);
  assert.deepEqual(page._client.records(), records);
});

test("P0-03 old queued layout deletions stay on disk and never reach the server", async () => {
  const { createMiniClient } = require("../lib/mini-client");
  const id = "shixu_world_layout";
  const local = { id, data: { id }, pending: true, deletedAt: "2026-12-01" };
  const outbox = [{ operation: { id, type: "delete" }, local }];
  const conflicts = [{ id: "legacy", local: { data: { worldLayout: {} } } }];
  let state = { version: 1, epoch: null, cursor: 0, records: {}, outbox, conflicts };
  const client = createMiniClient({
    read: () => state,
    write: (value) => { state = value; },
    request: async (method, path) => {
      assert.equal(method, "GET");
      return path.endsWith("/status")
        ? { application: "shixu-sync", protocolVersion: 2, epoch: "server" }
        : { epoch: "server", cursor: 0, more: false, records: [] };
    },
  });
  assert.throws(() => client.remove(id), /系统记录/);
  assert.throws(() => client.purge(id), /系统记录/);
  assert.throws(() => client.put("legacy", { worldLayout: {} }), /系统记录/);
  const result = await client.sync();
  assert.equal(result.pending, 0);
  assert.equal(result.conflicts, 0);
  assert.deepEqual(state.outbox, outbox);
  assert.deepEqual(state.conflicts, conflicts);
});

test("PERF-06 only active lists cross setData, tab changes read the latest records", () => {
  const { page } = pageFixture();
  const patches = [];
  const setData = page.setData;
  page.setData = function (patch) {
    patches.push(patch);
    setData.call(this, patch);
  };
  const sent = (key) => patches.some((patch) => Object.hasOwn(patch, key));
  const put = (title) => page._client.put("p", {
    text: title, itemIds: ["task"],
    result: { items: [{ kind: "task", title, due: null }] },
  });
  put("第一次");
  page._refresh();
  assert.equal(page.data.ddlCount, 1);
  assert.ok(sent("rows"));
  assert.ok(!sent("items") && !sent("ddlUnsure"));
  patches.length = 0;
  page._refresh();
  assert.equal(patches.length, 0);
  navigate(page, "world");
  assert.equal(page.data.items[0].title, "第一次");
  patches.length = 0;
  put("第二次");
  page._refresh();
  assert.ok(sent("items"));
  assert.ok(!sent("rows") && !sent("draftFiles") && !sent("ddlUnsure"));
  navigate(page, "ddl");
  assert.equal(page.data.ddlUnsure[0].title, "第二次");
  patches.length = 0;
  put("第三次");
  page._refresh();
  assert.ok(sent("ddlUnsure"));
  assert.ok(!sent("items") && !sent("rows"));
  navigate(page, "capture");
  assert.equal(page.data.rows[0].title, "第三次");
});

test("PERF-06 sync batches uploads and polling into one refresh, including failure", async () => {
  const { page } = pageFixture();
  page.setData({ localMode: false });
  const calls = [];
  const refresh = page._refresh.bind(page);
  page._refresh = () => { calls.push("refresh"); refresh(); };
  page._client.sync = async () => ({ epoch: "server", conflicts: 0 });
  page._uploadFiles = async () => { calls.push("upload"); };
  page._pollJobs = async () => { calls.push("poll"); };
  await Promise.all([page.sync(), page.syncQuietly()]);
  assert.deepEqual(calls, ["upload", "poll", "refresh"]);
  calls.length = 0;
  page._uploadFiles = async () => { throw Error("offline"); };
  assert.equal(await page.sync(), false);
  assert.deepEqual(calls, ["refresh"]);
  assert.match(page.data.syncStatus, /offline/);
  calls.length = 0;
  await Promise.all([page._queueRefresh(), page._queueRefresh()]);
  assert.deepEqual(calls, ["refresh"]);
  calls.length = 0;
  page._client.revision = () => 1;
  page._uploadFiles = async () => false;
  await page.syncQuietly();
  assert.deepEqual(calls, []);
});

test("all WXML bind/catch handlers exist on the composed Page or the gesture WXS module", () => {
  const { page } = pageFixture();
  const xml = readFileSync(resolve(__dirname, "../pages/index/index.wxml"), "utf8");
  const gesture = { module: { exports: {} } };
  vm.runInNewContext(readFileSync(resolve(__dirname, "../lib/drag-gesture.wxs"), "utf8"), gesture);
  const bindings = [...xml.matchAll(/\b(?:bind|catch)[\w:-]+\s*=\s*["']([^"']+)["']/g)];
  assert.ok(bindings.length > 0);
  for (const [, name] of bindings) {
    const wxs = name.match(/^\{\{dragGesture\.(\w+)\}\}$/);
    const handler = wxs ? gesture.module.exports[wxs[1]] : page[name];
    assert.equal(typeof handler, "function", name);
  }
});
