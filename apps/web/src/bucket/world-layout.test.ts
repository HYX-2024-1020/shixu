import { expect, it } from "vitest";
import { LAYOUT_ID, layoutPacket, worldLayout } from "./world-layout";

const empty = { groups: [], hiddenKinds: [] };
const group = { id: "one", name: "学习" };
const layout = { groups: [group], hiddenKinds: ["habit"] };

it("只读取未删除的保留 ID，缺少布局时返回空设置", () => {
  expect(LAYOUT_ID).toBe("shixu_world_layout");
  const packet = layoutPacket([], layout);
  expect(packet).toMatchObject({
    id: LAYOUT_ID,
    status: "ready",
    attachments: [],
    result: { items: [] },
  });
  expect(packet.captureDate).toBe(packet.capturedAt.slice(0, 10));
  const ignored = [
    { ...packet, id: "other" },
    { ...packet, deletedAt: packet.updatedAt },
  ];
  expect(worldLayout([])).toEqual(empty);
  expect(worldLayout(ignored)).toEqual(empty);
  expect(worldLayout([{ ...packet, worldLayout: undefined }])).toEqual(empty);
  expect(worldLayout([...ignored, packet])).toEqual(layout);
});

it("替换布局与更新时间，保留录入、同步和原文信息", () => {
  const old = {
    ...layoutPacket([], empty),
    updatedAt: "2000-01-01T00:00:00Z",
    text: "原文",
    syncVersion: 7,
  };
  const next = layoutPacket([old], layout);
  expect(next.updatedAt).not.toBe(old.updatedAt);
  expect(next).toEqual({
    ...old,
    updatedAt: next.updatedAt,
    worldLayout: layout,
  });
  expect(old.worldLayout).toEqual(empty);
});

it("允许 100 组、80 字名称和不同 ID 同名，拒绝第 101 组", () => {
  const groups = Array.from({ length: 100 }, (_, i) => ({
    id: String(i),
    name: "组".repeat(80),
  }));
  expect(layoutPacket([], { ...layout, groups }).worldLayout?.groups).toEqual(
    groups,
  );
  expect(() =>
    layoutPacket([], { ...layout, groups: [...groups, group] }),
  ).toThrow(/100/);
});

it.each([
  { name: "重复 ID", groups: [group, { ...group, name: "工作" }] },
  { name: "空名", groups: [{ ...group, name: "" }] },
  { name: "纯空白", groups: [{ ...group, name: " 　" }] },
  { name: "超长", groups: [{ ...group, name: "组".repeat(81) }] },
])("拒绝$name", ({ groups }) => {
  expect(() => layoutPacket([], { ...layout, groups })).toThrow(/小组名称/);
});
