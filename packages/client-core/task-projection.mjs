import { processingView, readingView } from "../reading-core/index.mjs";
import { isSystemRecord } from "../sync-core/entities.mjs";

const ACTIVE_STATES = new Set(["submitting", "queued", "running", "applying"]);

export function taskProjection(jobs = [], records = []) {
  const systemIds = new Set(
    (records || []).filter(isSystemRecord).map((r) => r.id),
  );
  const visible = (jobs || []).filter((job) => {
    const packetId = job?.packetId || job?.request?.packetId;
    return !packetId || (!systemIds.has(packetId) && !isSystemRecord({ id: packetId }));
  });
  const byPacket = new Map();
  let activeCount = 0;
  const items = visible.map((job) => {
    const packetId = job.packetId || job.request?.packetId || "";
    const active = ACTIVE_STATES.has(job.state) || !!job.pendingAction;
    if (active) activeCount++;
    const projected = {
      id: job.id,
      packetId,
      kind: job.kind || job.request?.kind || "organize",
      state: job.state,
      active,
      error: job.error || "",
      processing: processingView(job),
      reading: job.readingSummary ? readingView(job.readingSummary) : null,
      actions: Array.isArray(job.actions) ? job.actions : [],
      hasPreview: !!job.hasPreview,
    };
    if (packetId && !byPacket.has(packetId)) byPacket.set(packetId, projected);
    return projected;
  });
  return {
    items,
    activeCount,
    byPacket,
  };
}
