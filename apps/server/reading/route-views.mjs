import { SyncError } from "../sync-store.mjs";

export const ROUTE_ACTIVE_STATES = ["queued", "running", "applying"];
export const ROUTE_RECOVERABLE_STATES = [
  "cancelled",
  "paused",
  "interrupted",
  "error",
];

export const SHUTDOWN_MESSAGES = {
  CARD_MERGE_REMOVED: "合并功能已移除，已有卡片、原件与来源保持可用",
  INVALID_CARD_OPERATION:
    "卡片操作信息不完整，请刷新后重新选择目标；尚未保存本次修改",
  REVISION_CONFLICT: "卡片已被其他操作修改，请刷新并重新确认；尚未保存本次修改",
  MATERIAL_DECIDED: "材料已保留或删除，原任务不再继续；普通卡片与已有费用保留",
  MAINTENANCE: "服务器维护中，进度与费用保留；维护完成后请主动继续",
  SITE_MONTH_BUDGET:
    "全站月预算不足，进度保留；维护者调整预算或下月恢复后请主动继续",
  READING_TASK_FAILED:
    "处理结果未通过核对，资料与累计费用保留；不会自动重试，主动继续可能再次计费",
  INVALID_MODEL_OUTPUT:
    "模型返回的内容未通过核对，已保存原文、进度和费用记录。可查看已读内容，再决定是否继续。",
  NO_READABLE_MATERIAL:
    "本步没有可读内容，未派发新的模型请求；请核对文件与读取覆盖",
  ADMIN_PAUSED: "管理员已暂停后续 AI 派发，进度保留；恢复权限后请主动继续",
  ACCOUNT_DISABLED:
    "账号已停用，任务与费用保留；恢复账号及设备授权后请主动继续",
  RECONCILIATION_REQUIRED: "历史费用待核对，AI暂不可用；记录和同步仍可用",
  ASSOCIATION_CONTEXT_LIMIT:
    "历史关联内容超过当前安全容量，已读取结果保留，可收下部分结果",
  ASSOCIATION_INPUT_CHANGED:
    "历史事项已变化，已付费进度保留；可收下本次结果或清除任务后重新整理",
  WINDOW_STATE_RECONCILIATION:
    "读取进度与独立记录不一致，已暂停；请联系维护者核对",
  WINDOW_STATE_AUDITED: "读取进度已核对，累计调用、费用和时间保留；请主动继续",
  VISUAL_REVIEW_REQUIRED: "图像事项尚待依据核对，已识别进度保留",
  VISUAL_REVIEW_NOT_READY: "图像核对服务尚未就绪，不能直接收下未经核对的结果",
  VISUAL_REVIEW_CONTEXT_LIMIT:
    "图像依据核对内容超过本窗安全范围，进度保留待处理",
  SHUTDOWN: "服务关闭，进度已保留；重新连接后可继续",
  SHUTDOWN_TIMEOUT: "关闭等待已结束，有调用费用待核对；已完成进度保留",
  SHUTDOWN_TIME_UNCERTAIN:
    "关闭时读取尚未结束，需核对活跃时间后继续；已完成进度保留",
  ACTIVE_TIME_RECONCILIATION:
    "任务活跃时间待核对，请联系维护者；已完成进度保留",
  SERVICE_CLOSING: "服务正在关闭，请稍后重试",
  CHECKPOINT_NO_PROGRESS: "累计24次调用未取得新增有效块，需核对后继续",
  CHECKPOINT_RECONCILIATION: "历史任务的累计调用检查点待核对，已完成进度保留",
  SAFETY_RECONCILIATION:
    "资料进度与安全记录不一致，请联系维护者核对；累计费用与时间保留",
  LEDGER_PAUSED: "费用账本待核对，AI已暂停；已完成进度保留",
  TASK_CALL_LIMIT: "本任务已达到调用次数上限，已保存处理进度",
  EXECUTION_LIMIT: "该投递累计活跃时间已用尽，请联系维护者核对",
  REUPLOAD_REQUIRED: "原件已清理，请从保留本机副本的设备重传核对后继续",
  READING_TIMEOUT: "单步读取超时，已完成进度保留；可稍后继续",
};

export const routeFail = (status, code) => {
  throw new SyncError(status, code, SHUTDOWN_MESSAGES[code] || code);
};

export function buildTaskView(e, t, roots, wallet) {
  const info = e.chat.publicInfo(t.id);
  const diagnostic = e.diagnostics.latest(t.id);
  const savedRoot = roots?.get(t.packet) || e.roots.stats(t.id);
  const root = {
    ...savedRoot,
    reason: savedRoot.reason || info.chatSafetyReason || "",
  };
  roots?.set(t.packet, root);
  const displayReason = root.reason || wallet.pausedReason || t.reason;
  return {
    contractVersion: 1,
    diagnostic,
    ...info,
    id: t.id,
    packetId: t.packet,
    state: t.state,
    phase:
      info.kind !== "chat" &&
      (e.association.active(t.id) ||
        ["ASSOCIATION_INPUT_CHANGED", "ASSOCIATION_CONTEXT_LIMIT"].includes(
          t.reason,
        ))
        ? "associating"
        : info.kind !== "chat" && e.visual.active(t.id)
          ? "verifying"
          : info.kind !== "chat" && e.merge.active(t.id)
            ? "merging"
            : "reading",
    completedVisualBatches: e.db
      .prepare("SELECT COUNT(*) n FROM reading_visual_results WHERE task=?")
      .get(t.id).n,
    completedAssociationBatches: e.db
      .prepare(
        "SELECT COUNT(*) n FROM reading_association_results WHERE task=?",
      )
      .get(t.id).n,
    completedMergeBatches: e.db
      .prepare("SELECT COUNT(*) n FROM reading_merge_results WHERE task=?")
      .get(t.id).n,
    generation: t.generation,
    maintenanceOperation: null,
    inputRevision: t.input_revision,
    calls: t.calls,
    hasPreview:
      info.kind !== "chat" &&
      t.state !== "purged" &&
      !!e.db
        .prepare("SELECT 1 FROM reading_blocks WHERE task=? LIMIT 1")
        .get(t.id),
    reusedBlocks: e.reuse.count(t.id),
    remainingOf: e.remainders.info(t)?.parent || null,
    activeMs: t.active_ms,
    reason: displayReason,
    rootTaskId: root.id,
    rootCalls: root.calls,
    rootActiveMs: root.activeMs,
    rootActiveSeconds: Math.ceil(root.activeMs / 1000),
    rootSpent: root.spent,
    checkpointCalls: root.checkpointCalls,
    nextCheckpointCalls: root.nextCheckpointCalls,
    error:
      (SHUTDOWN_MESSAGES[displayReason] || displayReason || "") +
      (displayReason && diagnostic ? `；报告编号 ${diagnostic.id}` : ""),
    protocol: 4,
    disposition:
      e.store.record(t.packet)?.data?.defaultCardDisposition?.choice || null,
    actions:
      t.state === "purged" ||
      e.store.record(t.packet)?.data?.defaultCardDisposition
        ? []
        : [
            ...(ROUTE_ACTIVE_STATES.includes(t.state) ? ["stop"] : []),
            ...(t.state === "partial" &&
            !e.remainders.child(t.id) &&
            !root.reason &&
            !wallet.pausedReason &&
            root.activeMs < e.executionLimit(t.id)
              ? ["remaining"]
              : []),
            ...(ROUTE_RECOVERABLE_STATES.includes(t.state) &&
            t.reason !== "ASSOCIATION_INPUT_CHANGED" &&
            t.reason !== "EXECUTION_LIMIT" &&
            root.activeMs < e.executionLimit(t.id) &&
            !wallet.pausedReason &&
            ![
              "ACTIVE_TIME_RECONCILIATION",
              "CHECKPOINT_RECONCILIATION",
              "CHECKPOINT_NO_PROGRESS",
              "SAFETY_RECONCILIATION",
              "WINDOW_STATE_RECONCILIATION",
            ].includes(root.reason)
              ? ["continue"]
              : []),
            ...(root.reason !== "WINDOW_STATE_RECONCILIATION" &&
            info.kind !== "chat" &&
            e.visual.publishable(t) &&
            ["paused", "interrupted", "error", "conflict"].includes(t.state)
              ? ["accept-partial"]
              : []),
            "purge",
          ],
    readingSummary: JSON.parse(t.coverage).map((c) => ({
      attachmentId: c.attachmentId,
      name: c.name,
      state: c.state,
      archivePdfPages: c.archivePdfPages,
      archiveImageTiles: c.archiveImageTiles,
      officeImageParts: c.officeImageParts,
      archivePdfVisualPages: c.archivePdfVisualPages,
      pdfVisual: c.pdfVisualPagination,
      imageTiles: c.imagePagination
        ? {
            checked: c.covered?.filter((r) => r.kind === "image").length || 0,
            total: c.imagePagination.totalTiles,
          }
        : undefined,
      readRanges: c.covered?.length || 0,
      unreadRanges: c.uncovered?.length || 0,
      ...(c.pagination
        ? {
            pdfPages: {
              checked:
                c.pagination.nextPage === null
                  ? c.pagination.totalPages
                  : c.pagination.nextPage - 1,
              total: c.pagination.totalPages,
            },
          }
        : {}),
    })),
    completedBlocks: e.db
      .prepare("SELECT COUNT(*) n FROM reading_blocks WHERE task=?")
      .get(t.id).n,
    wallet,
  };
}

export function buildAdminTaskView(e, t, v) {
  return {
    id: e.account + "~" + t.id,
    accountId: e.account,
    taskId: t.id,
    status: t.state,
    stage: v.phase,
    stageLabel: v.phase,
    progress: ["done", "partial"].includes(t.state) ? 100 : null,
    errorCode: v.reason || null,
    diagnostic: v.diagnostic,
    costMicro: v.rootSpent,
    calls: v.rootCalls,
    activeSeconds: v.rootActiveSeconds,
    completedBlocks: v.completedBlocks,
    generation: t.generation,
    revision: t.input_revision,
    maintenanceOperation: v.maintenanceOperation,
    limitSeconds: Math.ceil(e.executionLimit(t.id) / 1000),
    limitReview: null,
    actions: [
      ...(ROUTE_ACTIVE_STATES.includes(t.state) ? ["pause", "stop"] : []),
      ...(v.actions.includes("continue") ? ["retry"] : []),
    ],
    updatedAt: t.updated_at ? new Date(t.updated_at).toISOString() : null,
  };
}

export function buildReadingCapabilities({
  materialNoticeRequired,
  enabled,
  reader,
  provider,
  registration,
}) {
  return {
    contractVersion: 1,
    authRequired: true,
    timezone: "Asia/Shanghai",
    serverTime: new Date().toISOString(),
    materialUseNotice: materialNoticeRequired
      ? {
          version: 3,
          text: "连接账号后资料同步至拾序服务器；选择AI整理或事项对话时，相关材料会发送至DeepSeek。云端原件通常保存30天，到期后7天待清理，可下载、续期或删除；临时整理不长期保存原件，清理后继续需补传。云端删除不删除已下载的本机副本。服务器每天一致性备份，最近两份成功备份通常保留7天；最后一份校验有效备份在新备份可用前继续保留，避免清空恢复点；删除不等于立即从已有备份消失，恢复仍须通过费用与安全记录核对。",
        }
      : null,
    features: {
      readingTasks: true,
      remainingTasks: true,
      readingEnabled: enabled(),
      formats: [
        "txt",
        "csv",
        "docx",
        "xlsx",
        "pdf",
        ...(reader.imageWindows === true && provider.imageInput === true
          ? ["png", "apng", "jpg", "jpeg", "gif", "webp"]
          : []),
      ],
      imageTiles: reader.imageWindows === true && provider.imageInput === true,
      officeImageAssets:
        reader.officeWindows === true && provider.imageInput === true,
      windowProgressProofs: true,
      solid7z: reader.archiveWindows === true,
      animatedPng: reader.imageWindows === true && provider.imageInput === true,
      visualFactReview: typeof provider.reviewVisual === "function",
      historyAssociation: typeof provider.association === "function",
      itemChat: typeof provider.chat === "function",
      attachmentChat: typeof provider.chat === "function",
      accountChatProposals: typeof provider.chat === "function",
      manualCardMerge: false,
      cardChatCreations: true,
      legacyCardUndo: true,
      scopedItemChat: typeof provider.chat === "function",
      pdfPageVisual:
        reader.pdfVisualWindows === true && provider.imageInput === true,
      pdfTextOnly: !(
        reader.pdfVisualWindows === true && provider.imageInput === true
      ),
      registration,
      originalLifecycle: true,
      originalReverification: true,
      submissionManifest: true,
      purgeOriginalReference: true,
    },
    limits: {
      windowCharacters: 120000,
      checkpointCalls: 24,
      initialMicros: 20000000,
      siteDailyMicros: 50000000,
      taskInflightMicros: 2000000,
      originalBytes: 500 * 1024 * 1024,
      submissionBytes: 20 * 1024 * 1024,
    },
  };
}

export function pagedRecord(record) {
  const text = JSON.stringify(record);
  return Buffer.byteLength(text) > 400000
    ? {
        id: record.id,
        version: record.version,
        deletedAt: record.deletedAt,
        purged: record.purged,
        paged: { units: text.length },
      }
    : record;
}
