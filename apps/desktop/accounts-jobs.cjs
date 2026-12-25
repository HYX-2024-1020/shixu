const { randomUUID } = require("node:crypto");

async function pollAccountJobs(ws) {
  let published = false;
  const newlyPublished = (task, old) =>
    ["done", "partial"].includes(task.state) && task.state !== old?.state;
  if (ws.accountState?.reading) {
    const remote = await ws.request(ws.config.active, "GET", "/api/v4/tasks");
    const jobs = ws.readJobs();
    for (const task of remote.tasks) {
      if (ws.taskPreview?.taskId === task.id)
        ws.taskPreview =
          task.state === "purged"
            ? null
            : {
                ...ws.taskPreview,
                published: ["done", "partial"].includes(task.state),
              };
      const old = jobs.find((j) => j.id === task.id);
      published ||= newlyPublished(task, old);
      if (old) Object.assign(old, task);
      else
        jobs.push({
          ...task,
          request: {
            packetId: task.packetId,
            kind: task.kind || "organize",
            ...(task.itemId ? { itemId: task.itemId } : {}),
          },
        });
    }
    ws.writeJobs(jobs);
  }
  for (const job of ws.readJobs()) {
    if (job.pendingAction) {
      const { action, ...request } = job.pendingAction;
      if (["continue", "remaining"].includes(action))
        ws.requireMaterialConsent();
      let task;
      try {
        if (["continue", "accept-partial", "remaining"].includes(action))
          await ws.reuploadTemporary(job.packetId || job.request.packetId);
        task = await ws.request(
          ws.config.active,
          "POST",
          `/api/v4/tasks/${job.id}/${action}`,
          request,
        );
      } catch (error) {
        if ([401, 403, 404, 409, 422, 426, 429, 503].includes(error.status))
          ws.writeJobs(
            ws.readJobs().map((j) =>
              j.id === job.id
                ? { ...j, pendingAction: null, error: error.message }
                : j,
            ),
          );
        throw error;
      }
      published ||= newlyPublished(task, action === "remaining" ? null : job);
      if (action === "remaining") {
        const latest = ws.readJobs().map((j) =>
          j.id === job.id
            ? {
                ...j,
                pendingAction: null,
                actions: j.actions?.filter((a) => a !== "remaining"),
              }
            : j,
        );
        if (!latest.some((j) => j.id === task.id))
          latest.push({
            ...task,
            request: { packetId: task.packetId, kind: "organize" },
          });
        ws.writeJobs(latest);
        continue;
      }
      if (action === "purge" && ws.taskPreview?.taskId === job.id)
        ws.taskPreview = null;
      ws.writeJobs(
        ws.readJobs().map((j) =>
          j.id === job.id ? { ...j, ...task, pendingAction: null } : j,
        ),
      );
      continue;
    }
    if (
      [
        "done",
        "partial",
        "purged",
        "cancelled",
        "paused",
        "error",
        "conflict",
        "interrupted",
      ].includes(job.state)
    )
      continue;
    let result;
    if (job.state === "submitting" && job.protocol === 4)
      ws.requireMaterialConsent();
    try {
      result = await ws.request(
        ws.config.active,
        job.state === "submitting" ? "POST" : "GET",
        job.state === "submitting"
          ? job.protocol === 4
            ? "/api/v4/tasks"
            : "/api/v3/jobs"
          : (job.protocol === 4 ? "/api/v4/tasks/" : "/api/v3/jobs/") + job.id,
        job.state === "submitting" ? job.request : null,
      );
    } catch (error) {
      // A temporary read/rate failure is not a terminal server task result.
      // Preserve ID, paid progress and action state; the next bounded poll
      // obtains the authoritative result without creating a replacement job.
      if (
        error.status === 429 ||
        (job.state !== "submitting" && error.status === 503)
      )
        throw error;
      if (![400, 403, 404, 409, 413, 422, 429, 503].includes(error.status))
        throw error;
      result = { state: "error", error: error.message };
    }
    const jobs = ws.readJobs();
    published ||= newlyPublished(result, job);
    const index = jobs.findIndex((j) => j.id === job.id);
    jobs[index] = { ...jobs[index], ...result };
    ws.writeJobs(jobs);
  }
  return published;
}

async function createAccountAI(ws, value) {
  if (!ws.config.active) throw Error("请先激活；本地记录仍可使用");
  await ws.sync();
  ws.requireMaterialConsent();
  const { client } = ws.space();
  const row = client.records().find((r) => r.id === value.packetId);
  if (!row || row.deletedAt || row.purged || row.pending || row.conflict)
    throw Error("请先完成这次投递的同步");
  const jobs = ws.readJobs();
  const v4 = !!ws.accountState?.reading;
  if (
    v4 &&
    value.kind === "chat" &&
    !ws.accountState?.reading?.features?.itemChat
  )
    throw Error("事项对话尚未接入累计账本，暂不可用");
  if (
    v4 &&
    value.kind === "chat" &&
    value.readAttachments &&
    !ws.accountState.reading.features.attachmentChat
  )
    throw Error("当前服务尚未支持附件对话，请更新服务后再核对原件");
  if (
    v4 &&
    value.kind === "chat" &&
    value.scope === "account" &&
    !ws.accountState.reading.features.accountChatProposals
  )
    throw Error("当前服务尚未支持跨卡片查询与修改建议");
  if (v4) await ws.reuploadTemporary(value.packetId);
  let saved = jobs.findLast(
    (j) =>
      j.request.packetId === value.packetId &&
      !j.disposition &&
      !(row.data?.defaultCardDisposition && j.request.kind === "organize") &&
      ![
        "done",
        "partial",
        "purged",
        ...(j.actions?.includes("continue")
          ? []
          : ["cancelled", "error", "conflict", "interrupted"]),
      ].includes(j.state),
  );
  if (
    saved &&
    (saved.request.kind !== value.kind ||
      saved.request.instruction !== value.instruction ||
      saved.request.scope !== value.scope ||
      saved.request.groupId !== value.groupId ||
      JSON.stringify(saved.request.targets) !== JSON.stringify(value.targets) ||
      saved.request.readAttachments !== value.readAttachments ||
      saved.request.itemId !== value.itemId)
  )
    throw Error("这次投递已有其他 AI 任务，请等待完成");
  if (saved?.protocol === 4 && saved.actions?.includes("continue")) {
    // A fresh user retry explicitly resumes the authoritative task. Merely
    // returning a paused ID leaves it paused forever and loses the UI intent.
    saved.pendingAction ||= {
      action: "continue",
      contractVersion: 1,
      operationId: randomUUID(),
      expectedGeneration: saved.generation,
      expectedRevision: saved.inputRevision,
      expectedMaintenanceOperation: saved.maintenanceOperation || null,
    };
    ws.writeJobs(jobs);
  }
  if (!saved) {
    const request = {
      id: randomUUID(),
      packetId: value.packetId,
      kind: value.kind,
      epoch: row ? ws.config.devices[ws.config.active].epoch : null,
      baseVersion: row.version,
      ...(v4
        ? {
            contractVersion: 1,
            expectedCostOperation:
              ws.accountState?.wallet?.costAuditOperation || null,
          }
        : {}),
      ...(value.kind === "chat"
        ? {
            itemId: value.itemId,
            instruction: value.instruction,
            scope: value.scope,
            groupId: value.groupId,
            targets: value.targets,
            readAttachments: value.readAttachments,
          }
        : {}),
    };
    saved = {
      id: request.id,
      state: "submitting",
      request,
      ...(v4 ? { protocol: 4 } : {}),
    };
    jobs.push(saved);
    ws.writeJobs(jobs);
  }
  await ws.pollJobs();
  const submitted = ws.readJobs().find((j) => j.id === saved.id);
  if (submitted?.state === "error") throw Error(submitted.error);
  return { ...ws.status(), job: submitted?.id };
}

async function submitAccountOriginals(ws, base, cache, operation, epoch) {
  if (!ws.accountState?.reading?.features?.submissionManifest) return null;
  const manifest = operation.data.attachments.map(
    ({ id, name, type, size, hash }) => ({ id, name, type, size, hash }),
  );
  if (operation.baseVersion > 0) {
    const existing = await ws.request(
      base,
      "GET",
      `/api/v4/storage?packetId=${encodeURIComponent(operation.id)}`,
    );
    // Editing a published item must not re-upload or revive a deleted original.
    if (
      manifest.every((f) =>
        existing.originals.some((old) =>
          ["id", "name", "type", "size", "hash"].every((k) => old[k] === f[k]),
        ),
      )
    )
      return ws.request(base, "POST", "/api/v3/operations", {
        operation,
        epoch,
      });
  }
  let op = operation;
  if (op.baseVersion === 0) {
    const scaffold = await ws.request(base, "POST", "/api/v3/operations", {
      epoch,
      operation: {
        ...op,
        opId: op.opId + "_originals",
        data: { ...op.data, attachments: [] },
      },
    });
    op = { ...op, baseVersion: scaffold.acceptedVersion };
  }
  const submission = await ws.request(base, "POST", "/api/v4/submissions", {
    submissionId: op.opId,
    packetId: op.id,
    manifest,
    epoch,
    storageIntent: "retained",
  });
  ws.originalNotice = submission.warning;
  if (
    submission.mode === "temporary" &&
    manifest.some((f) => cache.volatileOriginals.has(f.hash)) &&
    !(await ws.confirmTemporaryLoss())
  )
    throw Error(
      "本机未保存且云端空间不足；已暂停上传，请另存副本或明确选择临时整理",
    );
  for (const f of manifest) {
    const bytes = await cache.readAttachment(f.hash);
    if (!bytes) continue;
    if (bytes.length !== f.size) throw Error("原件大小校验失败：" + f.name);
    await ws.request(
      base,
      "PUT",
      `/api/v4/submissions/${submission.submissionId}/files/${f.id}`,
      null,
      {
        headers: { "Content-Type": "application/octet-stream" },
        body: bytes,
      },
    );
  }
  return ws.request(
    base,
    "POST",
    `/api/v4/submissions/${submission.submissionId}/commit`,
    { manifestHash: submission.manifestHash, operation: op, epoch },
  );
}

async function reuploadAccountTemporary(ws, packetId) {
  if (!ws.accountState?.reading?.features?.submissionManifest) return;
  const storage = await ws.request(
    ws.config.active,
    "GET",
    `/api/v4/storage?packetId=${encodeURIComponent(packetId)}`,
  );
  for (const f of storage.originals.filter(
    (f) =>
      f.packetId === packetId &&
      !f.available &&
      !f.readingAvailable &&
      (f.mode === "temporary" || ["deleted", "cleaned"].includes(f.state)),
  )) {
    const bytes = await ws.space().cache.readAttachment(f.hash);
    if (!bytes)
      throw Error("原件已清理，请在有本地副本的设备继续，或重新选择同一原件");
    await ws.request(
      ws.config.active,
      "PUT",
      ["deleted", "cleaned"].includes(f.state)
        ? `/api/v4/originals/${packetId}/${f.id}/verify`
        : `/api/v4/submissions/${f.submissionId}/files/${f.id}`,
      null,
      {
        headers: { "Content-Type": "application/octet-stream" },
        body: bytes,
      },
    );
    if (["deleted", "cleaned"].includes(f.state))
      ws.originalNotice =
        "云端原件保持已清除；本次仅临时核验，停止或结束后清理";
  }
}

module.exports = {
  pollAccountJobs,
  createAccountAI,
  submitAccountOriginals,
  reuploadAccountTemporary,
};
