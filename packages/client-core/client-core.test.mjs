import test from "node:test";
import assert from "node:assert/strict";
import { ddlView, itemsFor, taskProjection, worldView } from "./index.mjs";
import { layoutPacket } from "../domain/index.mjs";

test("client-core excludes system records (worldLayout & board-workspace) across world, DDL and task projections", () => {
  const normal = {
    id: "p1",
    version: 1,
    purged: false,
    deletedAt: null,
    data: {
      id: "p1",
      text: "明天 15:00 提交物理作业",
      captureDate: "2026-06-01",
      capturedAt: "2026-06-01T04:00:00Z",
      sources: [{ id: "s1", name: "输入", text: "明天 15:00 提交物理作业" }],
      attachments: [],
      doneIds: [],
      itemIds: ["item-1"],
      result: {
        summary: "物理作业",
        warnings: [],
        items: [
          {
            kind: "task",
            title: "物理作业",
            summary: "明天 15:00 提交",
            facts: [],
            nextSteps: [],
            uncertainties: [],
            due: null,
          },
        ],
      },
    },
  };
  const layout = {
    id: "shixu_world_layout",
    version: 1,
    purged: false,
    deletedAt: null,
    data: {
      ...layoutPacket([], { groups: [{ id: "g", name: "课程" }], hiddenKinds: [] }),
      result: normal.data.result,
      itemIds: ["leaked-1"],
    },
  };
  const board = {
    id: "shixu_board",
    version: 1,
    purged: false,
    deletedAt: null,
    data: {
      id: "shixu_board",
      recordType: "board-workspace",
      result: normal.data.result,
    },
  };

  const records = [normal, layout, board];
  assert.deepEqual(
    itemsFor(records, { day: "2026-06-01" }).map((r) => r.packetId),
    ["p1"],
  );
  const view = worldView(records, { day: "2026-06-01" });
  assert.equal(view.matched, 1);
  assert.equal(view.items[0].date, "2026-06-02");
  assert.equal(view.items[0].time, "15:00");

  const ddl = ddlView(records, { day: "2026-06-01", clock: "12:00", windowDays: 7 });
  assert.equal(ddl.activeCount, 1);
  assert.equal(ddl.soon.length, 1);

  const tasks = taskProjection(
    [
      { id: "j1", packetId: "p1", state: "running", actions: ["stop"] },
      { id: "j2", packetId: "shixu_world_layout", state: "running" },
    ],
    records,
  );
  assert.equal(tasks.items.length, 1);
  assert.equal(tasks.activeCount, 1);
  assert.equal(tasks.byPacket.get("p1").id, "j1");
});
