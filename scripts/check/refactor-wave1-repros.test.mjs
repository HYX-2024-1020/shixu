// Baseline mode proves the defects. Set SHIXU_EXPECT_FIXED=1 for Wave 1.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import { build } from "esbuild";
import { chromium } from "@playwright/test";
import { adminFixture, packet, price } from "./refactor-benchmark.mjs";
import { layoutPacket } from "../../apps/web/src/bucket/world-layout.ts";
import world from "../../apps/miniprogram/lib/world.js";
import { cleanCloudStorage } from "../../apps/server/cloud-backup.mjs";
import { ReadingLedger } from "../../apps/server/reading/ledger.mjs";

const fixed = process.env.SHIXU_EXPECT_FIXED === "1";
const root = resolve(import.meta.dirname, "../..");

function refresh(records) {
  const path = join(root, "apps/miniprogram/pages/index/index.js");
  let page;
  runInNewContext(
    readFileSync(path, "utf8"),
    {
      require: createRequire(path),
      Page: (definition) => {
        page = definition;
      },
      getApp: () => ({ globalData: {} }),
      wx: { getStorageSync: () => undefined },
    },
    { filename: path },
  );
  page.setData = (patch) => Object.assign(page.data, patch);
  page._client = {
    records: () => records,
    pendingCount: () => 0,
    conflicts: () => [],
  };
  page._refresh();
  return page.data;
}

test("P0-03 小程序投递行与世界卡片过滤布局记录", () => {
  const normal = packet(1);
  const layout = layoutPacket([], {
    groups: [{ id: "one", name: "学习" }],
    hiddenKinds: [],
  });
  const record = (data) => ({ id: data.id, version: 1, data });
  const records = [
    normal,
    layout,
    { ...packet(3), recordType: "board-workspace" },
  ].map(record);
  // A normal layout has no items. Its leak is observable in the delivery list.
  const data = refresh(records);
  const expected = fixed ? [normal.id] : [normal.id, layout.id];
  assert.deepEqual(Array.from(data.rows, (r) => r.id).sort(), expected);
  assert.equal(data.recordTotal, expected.length);
  assert.equal(data.count, expected.length);
  // Retained fields on a layout can include stale extraction results.
  const stale = packet(2);
  records[1] = record({
    ...layout,
    result: stale.result,
    itemIds: stale.itemIds,
  });
  assert.deepEqual(
    world.itemsFor(records).map((r) => r.packetId),
    expected,
  );
  assert.deepEqual(
    world
      .worldView(records)
      .items.map((r) => r.packetId)
      .sort(),
    expected,
  );
});

test("P1-06 后台更新同一事项的 meta 和 item 时检查编辑草稿与表单身份", async (t) => {
  const bundle = await build({
    stdin: {
      resolveDir: root,
      loader: "tsx",
      contents: `
      import {createRoot} from "react-dom/client";
      import {flushSync} from "react-dom";
      import Results from "./apps/web/src/bucket/Results";
      const root = createRoot(document.getElementById("root"));
      window.renderPacket = p => flushSync(()=>root.render(
        <Results compact packets={[p]} skin={{}} focusPacket="" />
      ));
    `,
    },
    bundle: true,
    write: false,
    jsx: "automatic",
    define: {
      "import.meta.env.BASE_URL": '"/"',
      "process.env.NODE_ENV": '"production"',
    },
  });
  const browser = await chromium.launch(
    existsSync(chromium.executablePath()) ? {} : { channel: "msedge" },
  );
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  await page.route("**/*", (route) =>
    route.request().isNavigationRequest()
      ? route.fulfill({
          contentType: "text/html",
          body: '<div id="root"></div>',
        })
      : route.abort(),
  );
  await page.goto("https://synthetic.invalid/");
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  const render = (p) => page.evaluate((value) => window.renderPacket(value), p);
  const p = packet(1);
  await render(p);
  await page.getByRole("button", { name: "手动编辑", exact: true }).click();
  const input = page.locator("dialog[open] form input[name=title]");
  const draft = "尚未保存的标题";
  const observations = [];
  for (const update of ["same", "meta", "item"]) {
    await input.fill(draft);
    const form = await input.evaluateHandle((el) => el.form);
    if (update === "meta") p.itemState = { [p.itemIds[0]]: { starred: true } };
    if (update === "item") p.result.items[0].title = "同步后的标题";
    await render(p);
    observations.push({
      update,
      sameForm: await input.evaluate((el, old) => el.form === old, form),
      title: await input.inputValue(),
    });
    await form.dispose();
  }
  assert.deepEqual(observations, [
    { update: "same", sameForm: true, title: draft },
    { update: "meta", sameForm: fixed, title: fixed ? draft : "报告 1" },
    { update: "item", sameForm: fixed, title: fixed ? draft : "同步后的标题" },
  ]);
});

test("P0-02 105 个已绑定账号的管理台预览与离线清理范围", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "shixu-cleanup-repro-"));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
  let preview;
  const config = adminFixture(dir, 105, (backend) => {
    assert.equal(backend.users(new URLSearchParams()).total, 105);
    preview = backend.storage().users;
    assert.ok(preview.every((u) => u.available));
  });
  const result = cleanCloudStorage(config);
  assert.equal(result.tenants, 105);
  assert.equal(
    new Set(preview.map((u) => u.accountId)).size,
    fixed ? result.tenants : 100,
  );
});

test("P1-01 同名任务的在途上限只约束同一账号", (t) => {
  const ledger = new ReadingLedger(":memory:", { taskInflightMicros: 100 });
  t.after(() => ledger.close());
  ledger.freezePrice(price);
  for (const id of ["A", "B"]) ledger.grantInitial(id);
  const reserve = (account, callId, task = "shared") =>
    ledger.reserve({
      account,
      callId,
      task,
      block: callId,
      generation: 1,
      priceId: price.id,
      maxPromptTokens: 50,
      maxOutputTokens: 10,
    });
  const conflict = { message: "TASK_INFLIGHT_BUDGET" };
  assert.equal(reserve("A", "first").reserved, 60);
  assert.throws(() => reserve("A", "second"), conflict);
  if (fixed) assert.equal(reserve("B", "third").reserved, 60);
  else assert.throws(() => reserve("B", "third"), conflict);
  assert.equal(reserve("B", "independent", "different").reserved, 60);
  assert.equal(ledger.wallet("A").reserved, 60);
  assert.equal(ledger.wallet("B").reserved, fixed ? 120 : 60);
});
