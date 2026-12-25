import { compareItems, deadlineSections } from "../domain/index.mjs";
import { itemsFor, localDay } from "./world-view.mjs";

function sortDeadlineRows(rows, day) {
  return [...rows].sort(
    (a, b) =>
      (a.date || "9999-12-31").localeCompare(b.date || "9999-12-31") ||
      (a.order ?? a.index ?? 0) - (b.order ?? b.index ?? 0) ||
      compareItems(a, b, "date", day),
  );
}

export function ddlLists(rows, day = localDay(), clock = "", windowDays = 7) {
  const sections = deadlineSections(
    (rows || []).filter((row) => !row.deleted),
    day,
    clock,
    windowDays,
  );
  return {
    overdue: sortDeadlineRows(sections.overdue, day),
    today: sortDeadlineRows(sections.today, day),
    soon: sortDeadlineRows(sections.soon, day),
    later: sortDeadlineRows(sections.later, day),
    unsure: sortDeadlineRows(sections.unsure, day),
    done: sortDeadlineRows(sections.done, day),
  };
}

export function ddlView(
  records,
  { day = localDay(), clock = "", windowDays = 7 } = {},
) {
  const rows = itemsFor(records, { day });
  const lists = ddlLists(rows, day, clock, windowDays);
  return {
    ...lists,
    activeCount:
      lists.overdue.length +
      lists.today.length +
      lists.soon.length +
      lists.later.length +
      lists.unsure.length,
    todayCount: lists.today.length,
  };
}
