// Layout and board packets belong to the desktop. Tombstones may have no data.
function isSystemRecord(record) {
  const data = record?.data;
  return record?.id === "shixu_world_layout" ||
    data?.id === "shixu_world_layout" ||
    data?.recordType === "board-workspace" ||
    !!data?.worldLayout;
}

function isDelivery(record) {
  return !!record.data && !record.purged && !isSystemRecord(record);
}

function itemState(packet, index) {
  const id = packet.itemIds?.[index] || `${packet.id}:${index}`;
  return packet.itemState?.[id] || {};
}

function hasVisibleItems(packet) {
  return Array.isArray(packet.result?.items) &&
    packet.result.items.some((_, i) => !itemState(packet, i).purgedAt);
}

// Navigation badges only need status, kind and date. Avoid building search
// strings, groups, countdowns or card views for hidden tabs.
function itemCounts(active) {
  let itemCount = 0, doneCount = 0, ddlCount = 0;
  for (const { data } of active) {
    if (!Array.isArray(data.result?.items)) continue;
    const done = new Set(data.doneIds || []);
    data.result.items.forEach((item, i) => {
      const meta = itemState(data, i);
      if (meta.purgedAt || meta.deletedAt) return;
      itemCount++;
      if (item.kind !== "habit" && (meta.status === "done" || done.has(i)))
        doneCount++;
      else if (item.due?.date || ["task", "event", "notice"].includes(item.kind))
        ddlCount++;
    });
  }
  return { itemCount, doneCount, activeCount: itemCount - doneCount, ddlCount };
}

module.exports = { isSystemRecord, isDelivery, hasVisibleItems, itemCounts };
