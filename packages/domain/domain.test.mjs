import test from "node:test";
import assert from "node:assert/strict";
import {
  LAYOUT_ID,
  absoluteItem,
  cardCopy,
  compareItems,
  isBoardRecord,
  isLayoutRecord,
  isSystemRecord,
  layoutPacket,
  worldLayout,
} from "./index.mjs";

test("domain world-layout and system record classifiers enforce invariants", () => {
  assert.equal(LAYOUT_ID, "shixu_world_layout");
  const layout = layoutPacket([], {
    groups: [{ id: "g1", name: "数学" }],
    hiddenKinds: ["habit"],
  });
  assert.equal(isLayoutRecord(layout), true);
  assert.equal(isSystemRecord(layout), true);
  assert.equal(isBoardRecord({ recordType: "board-workspace" }), true);
  assert.equal(isSystemRecord({ id: "normal-1", data: { id: "normal-1" } }), false);
  assert.deepEqual(worldLayout([layout]), {
    groups: [{ id: "g1", name: "数学" }],
    hiddenKinds: ["habit"],
  });
  assert.throws(() =>
    layoutPacket([], { groups: [{ id: "g1", name: "   " }], hiddenKinds: [] }),
  );
});

test("domain preserves capture-date deadline inference and card copy", () => {
  const raw = {
    kind: "task",
    title: "提交实验报告",
    summary: "明天 15:00 前提交",
    facts: [],
    nextSteps: [],
    uncertainties: [],
    due: null,
  };
  const resolved = absoluteItem(raw, "2026-06-01", [
    { id: "src", name: "输入", text: "明天 15:00 前提交" },
  ]);
  assert.equal(resolved.due?.date, "2026-06-02");
  assert.equal(resolved.due?.time, "15:00");
  const copy = cardCopy(resolved);
  assert.equal(copy.title, "提交实验报告");
  assert.equal(
    compareItems(
      { pinned: true, importance: 1, date: "", createdAt: "" },
      { pinned: false, importance: 3, date: "2026-06-01", createdAt: "" },
      "priority",
      "2026-06-01",
    ) < 0,
    true,
  );
});
