import { SyncError } from "../sync-store.mjs";
import { validateResult } from "../generated/ai-core.mjs";
import { sha256, READER_VERSION, NORMALIZATION_VERSION } from "./material.mjs";

export const TASK_ACTIVE_STATES = ["queued", "running", "applying"];
export const validTaskId = (v) => typeof v === "string" && /^[\w-]{1,90}$/.test(v);

export const TASK_VERSIONS = {
  reader: READER_VERSION,
  normalization: NORMALIZATION_VERSION,
  prompt: "reading/3-visual-grounding",
  schema: "bucket/1",
};

const ERROR_MESSAGES = {
  MATERIAL_DECIDED:
    "材料已保留或删除，原任务不再继续；普通卡片与已有费用保留",
  ASSOCIATION_INPUT_CHANGED:
    "历史事项已变化，已付费进度保留；可收下本次结果或重新整理",
  REMAINDER_REQUIRED:
    "这次投递已收下部分事项，请选择完成剩余材料；如需重新整理全部，请另建投递以保留已收下事项",
  ACTIVE_TIME_RECONCILIATION:
    "任务活跃时间待核对，请联系维护者；已完成进度保留",
  CHECKPOINT_NO_PROGRESS: "累计24次调用未取得新增有效块，需核对后继续",
  CHECKPOINT_RECONCILIATION:
    "历史任务的累计调用检查点待核对，已完成进度保留",
  TASK_SLOT_FULL:
    "还有一项任务正在处理，请等它完成或暂停后重试；本次资料已保留",
  STALE_TASK: "任务状态已变化，请刷新后再操作",
  EXECUTION_LIMIT: "该投递累计活跃时间已用尽，请联系维护者核对",
  WINDOW_STATE_RECONCILIATION:
    "读取进度与独立记录不一致，已暂停；请联系维护者核对",
  SAFETY_RECONCILIATION:
    "资料进度与安全记录不一致，请联系维护者核对；累计费用与时间保留",
  SERVICE_CLOSING: "服务正在关闭，请稍后重试",
};

export const taskError = (code) =>
  new SyncError(409, code, ERROR_MESSAGES[code] || code);

export function validatePaidResult(
  raw,
  sources,
  date,
  { certifiedReuse = false } = {},
) {
  // Empty optional lists carry no facts. Models sometimes omit them despite
  // the example schema; accept absence only, never coerce malformed content.
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    raw = {
      ...raw,
      warnings: raw.warnings === undefined ? [] : raw.warnings,
      items: Array.isArray(raw.items)
        ? raw.items.map((item) => {
            if (!item || typeof item !== "object") return item;
            const normalized = { ...item };
            for (const field of ["facts", "nextSteps", "uncertainties"])
              if (normalized[field] === undefined) normalized[field] = [];
            return normalized;
          })
        : raw.items,
    };
  }
  if (
    !raw ||
    Buffer.byteLength(JSON.stringify(raw)) > 1024 * 1024 ||
    !Array.isArray(raw.items) ||
    raw.items.length > 40 ||
    typeof raw.summary !== "string" ||
    raw.summary.length > 1600 ||
    !Array.isArray(raw.warnings) ||
    raw.warnings.length > (sources.some((s) => s.image) ? 9 : 8)
  )
    throw Error("INVALID_MODEL_OUTPUT");
  for (const item of raw.items) {
    if (
      !item ||
      typeof item.title !== "string" ||
      item.title.length > 150 ||
      typeof item.summary !== "string" ||
      item.summary.length > 2000
    )
      throw Error("INVALID_MODEL_OUTPUT");
    for (const [field, cap] of Object.entries({
      facts: 40,
      nextSteps: 8,
      uncertainties: 8,
      evidence: 8,
    }))
      if (!Array.isArray(item[field]) || item[field].length > cap)
        throw Object.assign(Error("INVALID_MODEL_OUTPUT"), {
          validationRule: field + "-shape",
        });
    for (const quote of item.evidence) {
      const source = sources.find((s) => s.id === quote.sourceId);
      if (
        !source ||
        typeof quote.quote !== "string" ||
        quote.quote.length > 500 ||
        (!source.image && !source.text.includes(quote.quote))
      )
        throw Error("INVALID_MODEL_SOURCE");
    }
    for (const field of ["facts", "nextSteps", "uncertainties"])
      if (item[field].some((s) => typeof s !== "string" || s.length > 500))
        throw Error("INVALID_MODEL_OUTPUT");
  }
  // Exact reuse has already verified the immutable paid-result hash, current
  // image hashes, range IDs, capture date and model/prompt/schema context. Keep
  // locator-only citations after the shared 2000-character privacy cap without
  // inventing a transcription or paying again to reconstruct discarded quotes.
  if (certifiedReuse && sources.every((s) => s.image))
    return structuredClone(raw);
  const validatedSources = sources.map((source) => {
    if (!source.image) return source;
    const quotes = raw.items.flatMap((item) =>
      item.evidence.filter((e) => e.sourceId === source.id).map((e) => e.quote),
    );
    if (quotes.reduce((n, q) => n + q.length, 0) > 2000)
      throw Error("INVALID_MODEL_SOURCE");
    return { ...source, text: quotes.length ? quotes.join("\n") : source.text };
  });
  const validated = validateResult(raw, validatedSources, date);
  const imageWarning = "图像内容由模型识别，请对照原图核对文字、日期和关系";
  if (
    sources.some((s) => s.image) &&
    !validated.warnings.includes(imageWarning)
  )
    validated.warnings.push(imageWarning);
  return validated;
}

export function inputRevision(store, packetId) {
  const r = store.record(packetId);
  if (!r || r.purged || r.deletedAt) throw taskError("INPUT_DELETED");
  const files = (r.data.attachments || [])
    .filter((f) => !f.deletedAt)
    .map((f) => {
      // Authoritative original bytes, including on continue; a descriptor is not
      // proof that an original still exists or retains its hash.
      let original;
      try {
        original = store.files.get(packetId, f.id, { forReading: true });
      } catch (cause) {
        if (cause.code === "NOT_FOUND") throw taskError("REUPLOAD_REQUIRED");
        throw cause;
      }
      return {
        id: original.id,
        name: original.name,
        hash: original.hash,
        size: original.size,
      };
    });
  return sha256(
    JSON.stringify({
      text: (r.data.text || "").replace(/\r\n?/g, "\n"),
      captureDate: r.data.captureDate,
      files,
      versions: TASK_VERSIONS,
    }),
  );
}

export function boundTaskQuotes(engine, id, result, readable, batch) {
  const quoteTotals = new Map();
  const attachments = new Map(
    JSON.parse(engine.get(id).coverage).flatMap((m) =>
      (m.covered || []).map((r) => [r.sourceId, m.attachmentId]),
    ),
  );
  for (const row of engine.db
    .prepare("SELECT result FROM reading_blocks WHERE task=?")
    .all(id))
    for (const item of JSON.parse(row.result).items)
      for (const evidence of item.evidence) {
        const attachment = attachments.get(evidence.sourceId);
        if (attachment)
          quoteTotals.set(
            attachment,
            (quoteTotals.get(attachment) || 0) + evidence.quote.length,
          );
      }
  for (const item of result.items)
    for (const evidence of item.evidence) {
      const segment = batch.find((s) => s.sourceId === evidence.sourceId);
      if (
        !segment ||
        evidence.quote.length > 500 ||
        (!segment.image && !segment.text.includes(evidence.quote))
      )
        throw Error("INVALID_MODEL_SOURCE");
      const attachment = readable.find((m) =>
        m.segments.some((s) => s.sourceId === evidence.sourceId),
      ).attachmentId;
      const available = Math.max(
        0,
        2000 - (quoteTotals.get(attachment) || 0),
      );
      if (evidence.quote.length > available) {
        evidence.quote = evidence.quote.slice(0, available);
        if (/[\ud800-\udbff]$/.test(evidence.quote))
          evidence.quote = evidence.quote.slice(0, -1);
      }
      quoteTotals.set(
        attachment,
        (quoteTotals.get(attachment) || 0) + evidence.quote.length,
      );
    }
  return result;
}
