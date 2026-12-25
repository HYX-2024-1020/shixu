import type { SyncRecord } from "../contracts/sync.mjs";
import type { ProjectedWorldItem } from "./world-view.mjs";

export interface DdlLists {
  overdue: ProjectedWorldItem[];
  today: ProjectedWorldItem[];
  soon: ProjectedWorldItem[];
  later: ProjectedWorldItem[];
  unsure: ProjectedWorldItem[];
  done: ProjectedWorldItem[];
}

export interface DdlViewResult extends DdlLists {
  activeCount: number;
  todayCount: number;
}

export function ddlLists(
  rows: ProjectedWorldItem[],
  day?: string,
  clock?: string,
  windowDays?: number,
): DdlLists;

export function ddlView(
  records: SyncRecord[],
  options?: { day?: string; clock?: string; windowDays?: number },
): DdlViewResult;
