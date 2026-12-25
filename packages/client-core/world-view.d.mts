import type { SyncRecord } from "../contracts/sync.mjs";
import type { BucketItem, ItemState } from "../contracts/packet.mjs";

export interface ProjectedWorldItem {
  clockInfo: { time: string; explicit: boolean; grounded?: boolean; anchor?: string };
  timeLabel: string;
  startDate: string;
  startTime: string;
  id: string;
  packetId: string;
  cardFiles: { id: string; name: string; extension: string }[];
  attachmentCount: number;
  index: number;
  title: string;
  summary: string;
  item: BucketItem;
  meta: ItemState;
  kind: string;
  kindLabel: string;
  done: boolean;
  checked: boolean;
  checkinCount: number;
  deleted: boolean;
  packetDeleted: boolean;
  starred: boolean;
  pinned: boolean;
  progress: boolean;
  group: string;
  date: string;
  time: string;
  importance: number;
  createdAt: string;
  order: number;
  conflict: boolean;
  search: string;
}

export interface WorldViewOptions {
  day?: string;
  scope?: "active" | "done" | "trash";
  query?: string;
  kind?: string;
  starOnly?: boolean;
  group?: string;
  packetId?: string;
  dateFilter?: "all" | "today" | "overdue" | "week";
  sort?: "priority" | "date" | "importance" | "created" | "custom";
  limit?: number;
}

export interface WorldViewResult {
  categories: { key: string; label: string; count: number }[];
  items: ProjectedWorldItem[];
  matched: number;
  total: number;
  active: number;
  done: number;
  groups: string[];
  sections: { key: string; title: string; items: ProjectedWorldItem[] }[];
}

export function localDay(now?: Date): string;
export function itemsFor(
  records: SyncRecord[],
  options?: { day?: string },
): ProjectedWorldItem[];
export function worldView(
  records: SyncRecord[],
  options?: WorldViewOptions,
): WorldViewResult;
