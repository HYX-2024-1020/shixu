import { refreshSchedule } from "./refresh";
import { describe, expect, it, vi } from "vitest";
import type { BoardSnapshot, BoardTask } from "../types/board";
import {
  clone,
  createId,
  deadlineLabel,
  formatDate,
  formatDateTime,
  fromDateTimeInput,
  getParent,
  getTask,
  isOverdue,
  removeBoardTask,
  toDateTimeInput,
} from "./board";

const now = new Date("2026-03-15T12:00:00Z");
describe("看板日期", () => {
  it.each([
    [-90000, "已逾期 1 天 1 小时"],
    [-3600, "已逾期 1 小时"],
    [-3599, "已逾期 59 分钟"],
    [-1, "已逾期 1 分钟"],
    [0, "还有 0 分钟"],
    [119, "还有 1 分钟"],
    [3600, "还有 1 小时"],
    [86400, "还有 1 天 0 小时"],
  ] as const)("截止时间相差 %i 秒", (seconds, label) => {
    const due = new Date(now.getTime() + seconds * 1000).toISOString();
    expect(deadlineLabel(due, now)).toBe(label);
    expect(isOverdue(due, now)).toBe(seconds < 0);
  });

  it("区分空值和无效日期", () => {
    expect(formatDateTime(null)).toBe("未设置日期");
    expect(formatDateTime("invalid")).toBe("日期待接入");
    for (const value of [null, "invalid"]) {
      expect(formatDate(value)).toBe("");
      expect(toDateTimeInput(value)).toBe("");
    }
    expect(fromDateTimeInput("")).toBeNull();
  });

  it("按本地时区显示并以分钟精度往返", () => {
    const local = "2026-06-12T14:05";
    const iso = new Date(local + ":51.123").toISOString();
    expect(toDateTimeInput(iso)).toBe(local);
    expect(fromDateTimeInput(local)).toBe(
      new Date(2026, 5, 12, 14, 5).toISOString(),
    );
    expect(formatDate(iso)).toContain("2026");
    expect(formatDateTime(iso)).toContain("14:05");
  });
});

it("按 ID 查找，来源任务移除引用，手动与步骤任务保留删除时间", () => {
  const plan = createId("plan");
  expect(plan).toMatch(/^plan-.+/);
  const base = { planningId: plan, title: "同名", completedAt: null };
  const task = (origin: BoardTask["origin"]): BoardTask => ({
    ...base,
    id: origin,
    origin,
    archived: false,
    timePrecision: "explicit",
    dueAt: null,
  });
  const original: BoardSnapshot = {
    version: 1,
    activePlanId: plan,
    plans: [{ id: plan, name: "计划" }],
    tasks: [
      task("source"),
      task("manual"),
      { ...task("step"), parentId: "parent" },
    ],
    longPlans: [{ ...base, id: "parent", stepIds: ["step"] }],
    sourceTasks: [{ id: "source", title: "原任务", sourceLabel: "世界" }],
    deadlines: [],
    resources: [],
  };
  const board = clone(original);
  expect(getTask("missing", board.tasks)).toBeUndefined();
  expect(getParent(undefined, board.longPlans)).toBeUndefined();
  expect(
    getParent(getTask("step", board.tasks)?.parentId, board.longPlans),
  ).toBe(board.longPlans[0]);
  vi.useFakeTimers();
  try {
    vi.setSystemTime(now);
    for (const row of original.tasks) removeBoardTask(board, row);
    expect(board.tasks.map((t) => [t.id, t.deletedAt])).toEqual([
      ["manual", now.toISOString()],
      ["step", now.toISOString()],
    ]);
    expect(board.sourceTasks).toEqual(original.sourceTasks);
    expect(original.tasks).toHaveLength(3);
    expect(original.tasks.every((t) => !t.deletedAt)).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});

it("合并焦点和窗口通知，隐藏时暂停，读取期间只补刷一次", async () => {
  vi.useFakeTimers();
  let visible = true;
  let finish!: () => void;
  const refresh = vi.fn(async () => {});
  refresh.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  const schedule = refreshSchedule(refresh, () => visible, 5000);
  try {
    schedule.request();
    schedule.request();
    await vi.advanceTimersByTimeAsync(200);
    schedule.request();
    schedule.request();
    await vi.advanceTimersByTimeAsync(10000);
    expect(refresh).toHaveBeenCalledTimes(1);
    finish();
    await vi.advanceTimersByTimeAsync(200);
    expect(refresh).toHaveBeenCalledTimes(2);
    visible = false;
    schedule.request();
    await vi.advanceTimersByTimeAsync(10000);
    expect(refresh).toHaveBeenCalledTimes(2);
    visible = true;
    schedule.request();
    await vi.advanceTimersByTimeAsync(5200);
    expect(refresh).toHaveBeenCalledTimes(4);
    schedule.stop();
    await vi.advanceTimersByTimeAsync(10000);
    expect(refresh).toHaveBeenCalledTimes(4);
  } finally {
    schedule.stop();
    vi.useRealTimers();
  }
});
