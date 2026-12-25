import { defaultCard } from "../../default-card";
import { absoluteItem } from "../../../../../../packages/shared/deadlines.mjs";
import {
  buildGroups,
  itemRef,
} from "../../../../../../packages/shared/relations.mjs";
import type { Packet } from "../../types";

export function buildSourceSearch(packets: Packet[]) {
  return new Map(
    packets.map((p) => [
      p.id,
      [
        p.text,
        ...p.sources.map((s) => s.name + " " + s.text),
        ...p.attachments.map((a) => a.name),
      ]
        .join("\n")
        .toLowerCase(),
    ]),
  );
}

// 将每条投递展开为事项行，兼容历史索引与稳定事项 ID，并沿用已有分组。
export function buildResultRows(
  packets: Packet[],
  automaticGroups: ReturnType<typeof buildGroups>,
) {
  return packets.map(defaultCard).flatMap((p) =>
    (p.result?.items || []).map((rawItem, index) => {
      const id = p.itemIds?.[index] || `${p.id}:${index}`,
        storedMeta = p.itemState?.[id] || {};
      const item = absoluteItem(
        rawItem,
        p.captureDate,
        p.sources,
        storedMeta.chat,
      );
      const meta = {
        ...storedMeta,
        group:
          storedMeta.group ??
          (item.group ||
            automaticGroups.find((g) =>
              g.refs.includes(itemRef(p.id, p.itemIds?.[index] || index)),
            )?.title),
      };
      return {
        p,
        item,
        index,
        id,
        meta,
        deleted: p.deletedAt || meta.deletedAt,
        done:
          item.kind !== "habit" &&
          (meta.status === "done" || p.doneIds.includes(index)),
      };
    }),
  );
}

export type ResultRow = ReturnType<typeof buildResultRows>[number];

export function rankingFields(row: ResultRow, activeGroup: string) {
  return {
    id: row.id,
    date: row.item.due?.date,
    time: row.item.due?.time,
    kind: row.item.kind,
    importance: row.meta.importance ?? row.item.importance ?? 1,
    pinned: !!row.meta.pinned,
    createdAt: row.p.capturedAt,
    order:
      (activeGroup ? row.meta.groupOrder?.[activeGroup] : undefined) ??
      row.meta.order ??
      row.index,
  };
}
