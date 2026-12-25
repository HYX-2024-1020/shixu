import { sourceLocation } from "../../../packages/shared/reading-view.mjs";
import { sha256 } from "./material.mjs";
import { MERGE_VERSION } from "./merge.mjs";
import { TASK_VERSIONS, taskError } from "./task-validation.mjs";

export function buildReadingFingerprint(task, modelVersion, ranges) {
  return sha256(
    JSON.stringify([
      task.input_revision,
      TASK_VERSIONS,
      modelVersion,
      ranges,
    ]),
  );
}

export function previewTask(engine, id, offset = 0) {
  const task = engine.get(id);
  if (!task || task.state === "purged" || engine.chat.isChat(id))
    throw taskError("TASK_NOT_FOUND");
  if (
    !engine.store.record(task.packet) ||
    engine.store.record(task.packet).purged
  )
    throw taskError("INPUT_DELETED");
  if (!Number.isSafeInteger(offset) || offset < 0)
    throw taskError("INVALID_PREVIEW_OFFSET");
  const items = [];
  const coverage = JSON.parse(task.coverage);
  let seen = 0,
    bytes = 0,
    nextOffset = null;
  blocks: for (const block of engine.db
    .prepare("SELECT * FROM reading_blocks WHERE task=? ORDER BY rowid")
    .iterate(id)) {
    const effective = engine.visual.effective(task, block, true);
    if (!effective) continue;
    for (const item of effective.result.items) {
      if (seen < offset) {
        seen++;
        continue;
      }
      const entry = {
        ...item,
        evidence: (item.evidence || []).map((evidence) => ({
          ...evidence,
          name:
            sourceLocation(coverage, evidence.sourceId) || evidence.sourceId,
        })),
      };
      const size = Buffer.byteLength(JSON.stringify(entry));
      if (items.length >= 8 || (items.length && bytes + size > 200000)) {
        nextOffset = seen;
        break blocks;
      }
      if (size > 200000) throw taskError("INVALID_MODEL_OUTPUT");
      items.push({ ...entry, previewKey: `${id}_${seen++}` });
      bytes += size;
    }
  }
  return {
    taskId: id,
    generation: task.generation,
    items,
    nextOffset,
    published: ["done", "partial"].includes(task.state),
    readOnly: true,
  };
}

export function publishTask(
  engine,
  task,
  coverage,
  partial = false,
  afterPublication,
) {
  const id = task.id;
  const isChat = engine.chat.isChat(id);
  const rawBlocks = engine.db
    .prepare("SELECT * FROM reading_blocks WHERE task=? ORDER BY rowid")
    .all(id);
  let selected;
  try {
    selected = rawBlocks
      .map((block) => ({
        block,
        effective: isChat
          ? { result: JSON.parse(block.result) }
          : engine.visual.effective(task, block, partial),
      }))
      .filter((row) => row.effective);
  } catch (e) {
    if (e.message === "SAFETY_RECONCILIATION")
      engine.roots.block(id, e.message);
    throw e;
  }
  if (partial && !selected.length) throw taskError("VISUAL_REVIEW_REQUIRED");
  const selectedKeys = new Set(selected.map((row) => row.block.fingerprint));
  const blocks = selected.map((row) => row.effective.result);
  const result = isChat
    ? null
    : {
        summary: blocks.map((b) => b.summary).join("\n"),
        warnings: blocks.flatMap((b) => b.warnings),
        items: blocks.flatMap((b) => b.items),
      };
  if (!isChat && selected.length < rawBlocks.length)
    result.warnings.push(
      `另有${rawBlocks.length - selected.length}个已识别图像块尚未完成依据核对，未收下`,
    );
  const semantic = !isChat ? engine.merge.result(task, partial) : null;
  if (semantic) result.items = semantic.items;
  if (semantic?.warnings) result.warnings.push(...semantic.warnings);
  const history = !isChat ? engine.association.result(task, partial) : null;
  if (history) result.warnings.push(...history.warnings);
  if (
    !isChat &&
    partial &&
    (engine.association.active(id) ||
      ["ASSOCIATION_CONTEXT_LIMIT", "ASSOCIATION_INPUT_CHANGED"].includes(
        task.reason,
      ))
  )
    result.warnings.push("收下部分结果，未应用历史事项关联");
  if (!isChat && result.items.length > 1 && (!semantic || partial))
    result.warnings.push(
      partial
        ? "收下部分结果，跨块语义核对尚未全部完成"
        : "未启用跨块语义核对，可能存在重复或未关联事项",
    );
  const processed = engine.db
    .prepare(
      "SELECT fingerprint,ranges FROM reading_block_ranges WHERE task=? ORDER BY rowid",
    )
    .all(id)
    .filter((r) => selectedKeys.has(r.fingerprint))
    .flatMap((r) => JSON.parse(r.ranges));
  const processedKeys = new Set(processed.map((r) => JSON.stringify(r)));
  const processingCoverage = {
    partial,
    processed,
    unread: coverage.flatMap((c) =>
      (c.uncovered || [])
        .filter((r) =>
          [
            "PDF_WINDOW_PENDING",
            "PDF_VISUAL_WINDOW_PENDING",
            "ARCHIVE_WINDOW_PENDING",
            "IMAGE_WINDOW_PENDING",
          ].includes(r.code),
        )
        .map((r) => ({ ...r, name: c.name })),
    ),
    pending: coverage
      .flatMap((c) => c.covered || [])
      .filter((r) => !processedKeys.has(JSON.stringify(r))),
  };
  // The store's beforeCommit hook performs every task/publication mutation
  // atomically, including an accept-partial operation receipt.
  engine.store.apply(
    task.device,
    {
      opId: "reading_" + id,
      id: task.packet,
      type: "put",
      baseVersion: task.base_version,
      data: isChat
        ? engine.chat.publication(task)
        : engine.remainders.append(task, {
            result,
            status: "ready",
            readingCoverage: coverage,
            processingCoverage,
            itemIds: result.items.map((_, i) => `${id}_item_${i}`),
            ...(semantic || history
              ? {
                  association: {
                    links: [
                      ...(semantic?.related || []).map(([from, target], i) => ({
                        id: `${id}_relation_${i}`,
                        from: `${task.packet}#${id}_item_${from}`,
                        target: `${task.packet}#${id}_item_${target}`,
                        relation: "related",
                        reason: "本次投递已读取事项的模型语义关联",
                        title:
                          result.items[from].group || result.items[from].title,
                      })),
                      ...(history?.links || []),
                    ],
                  },
                  historyAssociation: history
                    ? {
                        version: history.version,
                        complete: history.complete,
                        candidates: history.candidates,
                      }
                    : null,
                  ...(semantic
                    ? {
                        semanticMerge: {
                          version: MERGE_VERSION,
                          originalItems: semantic.originalItems,
                          mergedItems: semantic.mergedItems,
                          complete: !partial && semantic.complete !== false,
                        },
                      }
                    : {}),
                }
              : { association: { links: [] }, historyAssociation: null }),
            sources: [],
            updatedAt: new Date().toISOString(),
          }),
    },
    engine.store.epoch,
    {
      taskId: id,
      generation: task.generation,
      beforeValidate: () => {
        // A chat changes its saved-item dependency; verify the old context
        // inside this transaction before applying the patch itself.
        if (isChat && engine.revision(task) !== task.input_revision)
          throw taskError("INPUT_CHANGED");
        if (!isChat && engine.association.active(id))
          engine.association.plan(task);
      },
      beforeCommit: (response) => {
        const current = engine.get(id);
        if (
          current.generation !== task.generation ||
          !["running", "paused", "interrupted", "error", "conflict"].includes(
            current.state,
          )
        )
          throw taskError("STALE_TASK");
        if (!isChat && engine.revision(task) !== task.input_revision)
          throw taskError("INPUT_CHANGED");
        engine.db
          .prepare("INSERT INTO reading_publications VALUES(?,?)")
          .run(id, response.acceptedVersion);
        engine.db
          .prepare(
            "UPDATE reading_tasks SET state=? WHERE id=? AND generation=?",
          )
          .run(partial ? "partial" : "done", id, task.generation);
        afterPublication?.();
      },
    },
  );
  return engine.get(id);
}
