const fs = require("node:fs");
const path = require("node:path");
const {
  createHash,
  createPublicKey,
  generateKeyPairSync,
  randomUUID,
} = require("node:crypto");

const hash = (value) => createHash("sha256").update(value).digest("hex");

function atomic(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const fd = fs.openSync(file + ".next", "w", 0o600);
  try {
    fs.writeFileSync(fd, value);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(file + ".next", file);
}

function runAccountAction(ws, action, value, fallback) {
  if (action === "cardOperation")
    return ws.serial(async () => {
      if (value?.kind === "merge")
        throw Error("合并功能已移除，已有内容和原件保留");
      if (!ws.config.active || !["apply-chat", "undo"].includes(value?.kind))
        throw Error("请先连接账号并核对卡片");
      await ws.sync({ force: true });
      if (
        !(value.kind === "undo"
          ? ws.accountState?.reading?.features?.legacyCardUndo
          : ws.accountState?.reading?.features?.cardChatCreations)
      )
        throw Error(
          "当前服务尚未接入此项卡片操作，请更新服务后重试；资料保持原样",
        );
      if (
        ws.space().client.pendingCount() ||
        ws.space().client.conflicts().length
      )
        throw Error("请先处理同步冲突，再确认卡片修改");
      const file = ws.space().cache.file("card-actions.json");
      const saved = fs.existsSync(file)
        ? JSON.parse(fs.readFileSync(file, "utf8"))
        : {};
      const key = hash(JSON.stringify(value));
      saved[key] ||= {
        contractVersion: 1,
        epoch: ws.config.devices[ws.config.active].epoch,
        operationId: randomUUID(),
        receiptPacketId: value.targets?.[0]?.packetId,
        ...value,
      };
      atomic(file, JSON.stringify(saved));
      await ws.request(
        ws.config.active,
        "POST",
        "/api/v4/cards/" + value.kind,
        saved[key],
      );
      delete saved[key];
      atomic(file, JSON.stringify(saved));
      return ws.sync({ force: true });
    });
  if (action === "sync" && value?.force)
    return ws.serial(() => ws.sync({ force: true }));
  if (action === "taskPreview")
    return ws.serial(async () => {
      ws.taskPreview = await ws.request(
        ws.config.active,
        "GET",
        `/api/v4/tasks/${encodeURIComponent(value.id)}/preview?offset=${value.offset || 0}`,
      );
      return ws.status();
    });
  if (action === "materialConsent")
    return ws.serial(async () => {
      const notice = ws.accountState?.reading?.materialUseNotice;
      if (
        !ws.config.active ||
        !notice ||
        typeof value?.accepted !== "boolean"
      )
        throw Error("请先连接账号并刷新资料说明");
      const key = ws.materialConsentKey();
      const old =
        ws.config.materialAcknowledgements?.[key] ||
        Object.fromEntries(
          ["purpose", "retention"].map((kind) => [
            kind,
            {
              version: notice.version,
              accepted: ws.materialAcknowledgement(kind),
            },
          ]),
        );
      if (
        value.kind !== undefined &&
        !["purpose", "retention"].includes(value.kind)
      )
        throw Error("无效的用途确认");
      const updates = Object.fromEntries(
        (value.kind ? [value.kind] : ["purpose", "retention"]).map((kind) => [
          kind,
          {
            version: notice.version,
            accepted: value.accepted,
            at: new Date().toISOString(),
          },
        ]),
      );
      await ws.configure({
        ...ws.config,
        materialAcknowledgements: {
          ...ws.config.materialAcknowledgements,
          [key]: { ...old, ...updates },
        },
        materialConsents: { ...ws.config.materialConsents, [key]: 0 },
      });
      return ws.status();
    });
  if (action === "purgeAttachment") {
    const identity = ws.config.active;
    const generation = ws.identityGeneration || 0;
    return ws.action("stopPacket", { packetId: value.packetId }).then(() =>
      ws.serial(async () => {
        if (
          identity !== ws.config.active ||
          generation !== (ws.identityGeneration || 0)
        )
          throw Error("账号已切换，请在当前账号重新打开材料后操作");
        const { client, cache } = ws.space();
        const row = client.records().find((r) => r.id === value.packetId);
        if (!row || row.pending || row.conflict || row.deletedAt)
          throw Error("请先同步并核对所属投递");
        const file = cache.file("attachment-purge-intents.json");
        const intents = fs.existsSync(file)
          ? JSON.parse(fs.readFileSync(file, "utf8"))
          : {};
        const key = value.packetId + "/" + value.id;
        if (!intents[key]) {
          const storage = await ws.request(
            ws.config.active,
            "GET",
            `/api/v4/storage?packetId=${encodeURIComponent(value.packetId)}&includeDeleted=true`,
          );
          const original = storage.originals.find((f) => f.id === value.id);
          if (!original) throw Error("未找到云端原件，附件引用尚未移除");
          intents[key] = {
            contractVersion: 1,
            operationId: randomUUID(),
            packetId: value.packetId,
            id: value.id,
            baseVersion: row.version,
            expectedVersion: original.version,
            epoch: ws.config.devices[ws.config.active].epoch,
          };
          atomic(file, JSON.stringify(intents));
        }
        try {
          await ws.request(
            ws.config.active,
            "POST",
            "/api/v4/originals/purge-reference",
            intents[key],
          );
        } catch (error) {
          if ([400, 403, 404, 409, 422, 426].includes(error.status)) {
            delete intents[key];
            atomic(file, JSON.stringify(intents));
          }
          throw error;
        }
        await client.sync();
        ws.originalStorage = await ws.request(
          ws.config.active,
          "GET",
          "/api/v4/storage",
        );
        delete intents[key];
        atomic(file, JSON.stringify(intents));
        return ws.status();
      }),
    );
  }
  if (action === "moreOriginals")
    return ws.serial(async () => {
      if (ws.originalStorage?.hasMore) {
        const next = await ws.request(
          ws.config.active,
          "GET",
          `/api/v4/storage?cursor=${ws.originalStorage.nextCursor}`,
        );
        ws.originalStorage = {
          ...next,
          originals: [...ws.originalStorage.originals, ...next.originals],
        };
      }
      return ws.status();
    });
  if (["renewOriginal", "deleteOriginal"].includes(action))
    return ws.serial(async () => {
      const kind = action === "renewOriginal" ? "renew" : "delete";
      const file = ws.space().cache.file("original-actions.json");
      const saved = fs.existsSync(file)
        ? JSON.parse(fs.readFileSync(file, "utf8"))
        : {};
      const key = hash(JSON.stringify({ kind, value }));
      if (!saved[key]) {
        saved[key] = randomUUID();
        atomic(file, JSON.stringify(saved));
      }
      const result = await ws.request(
        ws.config.active,
        "POST",
        `/api/v4/originals/${kind}`,
        {
          operationId: saved[key],
          ids: [
            {
              packetId: value.packetId,
              id: value.id,
              expectedVersion: value.version,
            },
          ],
          stopTask: value.stopTask === true,
        },
      );
      delete saved[key];
      atomic(file, JSON.stringify(saved));
      ws.originalStorage = await ws.request(
        ws.config.active,
        "GET",
        "/api/v4/storage",
      );
      if (result.results.some((r) => r.code !== "OK"))
        throw Error("原件版本已变化，请刷新后重试");
      return ws.status();
    });
  if (action === "downloadOriginal")
    return ws.serial(async () => {
      const bytes = await ws.request(
        ws.config.active,
        "GET",
        `/api/v3/attachments/${value.packetId}/${value.id}?epoch=${encodeURIComponent(ws.config.devices[ws.config.active].epoch)}`,
        null,
        { binary: true },
      );
      const f = ws.originalStorage?.originals.find(
        (f) => f.packetId === value.packetId && f.id === value.id,
      );
      if (!f || hash(bytes) !== f.hash || bytes.length !== f.size)
        throw Error("下载校验不一致，未保存原件");
      atomic(ws.space().cache.file("files/" + f.hash), bytes);
      if (ws.saveOriginal) {
        const destination = await ws.saveOriginal(f, bytes);
        ws.originalDownload = destination
          ? { saved: true, path: destination }
          : { saved: false, path: "" };
      }
      ws.originalNotice = "原件已校验并保存到本机，可从材料面板打开";
      return ws.status();
    });
  if (action === "capabilities")
    return ws.serial(async () => {
      try {
        ws.publicCapabilities = await ws.request(
          ws.config.active,
          "GET",
          "/api/v4/capabilities",
        );
      } catch (error) {
        if (error.status !== 404) throw error;
        ws.publicCapabilities = { features: { registration: false } };
      }
      return ws.status();
    });
  if (["register", "login", "claim"].includes(action))
    return ws.serial(() => ws.credentials(action, value));
  if (action === "revokeDevice")
    return ws.serial(async () => {
      await ws.request(
        ws.config.active,
        "POST",
        `/api/v4/devices/${value.id}/revoke`,
        { contractVersion: 1, operationId: randomUUID() },
      );
      if (value.id === ws.config.devices[ws.config.active]?.deviceId) {
        ws.authorization = "invalid";
        return ws.status();
      }
      return ws.sync();
    });
  if (action === "password")
    return ws.serial(async () => {
      const response = await ws.request(
        ws.config.active,
        "POST",
        "/api/v4/auth/password",
        { contractVersion: 1, operationId: randomUUID(), ...value },
      );
      if (response.revokedAll) {
        ws.authorization = "invalid";
        return ws.status();
      }
      return ws.sync();
    });
  if (action === "stopPacket")
    return ws.serial(async () => {
      const { client } = ws.space();
      const packet = client.records().find((r) => r.id === value.packetId);
      if (
        !packet ||
        packet.deletedAt ||
        packet.purged ||
        packet.conflict ||
        packet.pending
      )
        throw Error("材料状态已变化或尚未同步，请刷新后再停止");
      const remote = await ws.request(ws.config.active, "GET", "/api/v4/tasks");
      for (const task of remote.tasks.filter(
        (t) =>
          t.packetId === value.packetId &&
          !["done", "partial", "purged", "cancelled"].includes(t.state),
      )) {
        const jobs = ws.readJobs();
        let local = jobs.find((j) => j.id === task.id);
        if (!local) {
          local = {
            ...task,
            request: {
              packetId: task.packetId,
              kind: task.kind || "organize",
            },
          };
          jobs.push(local);
        }
        const intent =
          local.pendingAction?.action === "stop"
            ? local.pendingAction
            : {
                action: "stop",
                contractVersion: 1,
                operationId: randomUUID(),
                expectedGeneration: task.generation,
                expectedRevision: task.inputRevision,
                expectedMaintenanceOperation:
                  task.maintenanceOperation || null,
              };
        local.pendingAction = intent;
        ws.writeJobs(jobs);
        const { action: _, ...body } = intent;
        let stopped;
        try {
          stopped = await ws.request(
            ws.config.active,
            "POST",
            `/api/v4/tasks/${task.id}/stop`,
            body,
          );
        } catch (error) {
          if ([400, 403, 404, 409, 422, 426].includes(error.status))
            ws.writeJobs(
              ws.readJobs().map((j) =>
                j.id === task.id ? { ...j, pendingAction: null } : j,
              ),
            );
          throw error;
        }
        ws.writeJobs(
          ws.readJobs().map((j) =>
            j.id === task.id ? { ...j, ...stopped, pendingAction: null } : j,
          ),
        );
      }
      if (!packet.data.result) {
        client.put(packet.id, {
          status: "error",
          error: "本次整理已停止，原材料保留；可手动保留、删除或主动重试。",
        });
        await client.sync();
      }
      return ws.status();
    });
  if (action === "taskAction")
    return ws.serial(async () => {
      const jobs = ws.readJobs(),
        task = jobs.find((j) => j.id === value.id);
      if (
        !task ||
        task.protocol !== 4 ||
        !task.actions?.includes(value.action)
      )
        throw Error("任务状态已变化，请刷新");
      if (["continue", "remaining"].includes(value.action))
        ws.requireMaterialConsent();
      if (!task.pendingAction)
        task.pendingAction = {
          action: value.action,
          contractVersion: 1,
          operationId: randomUUID(),
          expectedGeneration: task.generation,
          expectedRevision: task.inputRevision,
          expectedMaintenanceOperation: task.maintenanceOperation || null,
          ...(value.action === "remaining"
            ? {
                expectedCostOperation:
                  ws.accountState?.wallet?.costAuditOperation || null,
              }
            : {}),
        };
      ws.writeJobs(jobs); // Persist intent before network; lost responses reuse the same operation.
      await ws.pollJobs();
      return ws.sync();
    });
  if (action === "connect" || action === "activate")
    return ws.serial(() => ws.activate(value));
  if (action === "ai") return ws.serial(() => ws.createAI(value));
  if (action === "local")
    return ws.serial(async () => {
      await ws.configure({
        ...ws.config,
        lastAccount: ws.config.active,
        active: "",
      });
      ws.accountState = null;
      return ws.status();
    });
  if (action === "resume")
    return ws.serial(async () => {
      const base = ws.config.lastAccount;
      if (!base || !ws.config.devices[base])
        throw Error("此设备尚无可恢复的账号");
      await ws.configure({ ...ws.config, active: base });
      ws.accountState = null;
      ws.authorization = undefined;
      await ws.sync().catch(() => {});
      return ws.status();
    });
  return fallback();
}

async function runAccountCredentials(ws, action, value) {
  if (ws.config.active && ws.space().client.pendingCount())
    throw Error("请先同步待传操作，再登录或切换账号");
  const username = String(value.username || "")
    .trim()
    .replace(/[A-Z]/g, (c) => c.toLowerCase());
  const keyId =
    action === "claim"
      ? "claim:" + ws.config.active
      : "credential:" + username;
  const operationKey = `${action}:${keyId}:${value.replaceBindingId || ""}`;
  const next = structuredClone(ws.config);
  next.authOperations ||= {};
  next.authOperations[operationKey] ||= randomUUID();
  if (action !== "claim" && !next.keys[keyId]) {
    const pair = generateKeyPairSync("ed25519");
    next.keys[keyId] = {
      privateKey: pair.privateKey
        .export({ type: "pkcs8", format: "pem" })
        .toString(),
      publicKey: pair.publicKey
        .export({ type: "spki", format: "pem" })
        .toString(),
    };
  }
  await ws.configure(next); // Signing identity/operation only; never persist the password.
  ws.loginDevices = [];
  const pair = next.keys[keyId];
  const request = {
    contractVersion: 1,
    operationId: next.authOperations[operationKey],
    username,
    password: value.password,
    ...(action === "register" ? { invite: value.invite } : {}),
    ...(action === "claim"
      ? {}
      : {
          // The deployed service uses this wire value for signed desktop devices.
          platform: "windows",
          deviceName:
            value.deviceName ||
            (process.platform === "darwin" ? "拾序 Mac" : "拾序 Windows"),
          publicKey: pair.publicKey,
        }),
    ...(value.replaceBindingId
      ? { replaceBindingId: value.replaceBindingId }
      : {}),
  };
  let enrolled;
  try {
    enrolled = await ws.request(
      ws.config.active,
      "POST",
      `/api/v4/auth/${action === "claim" ? "claim-legacy" : action}`,
      request,
      action === "claim" ? {} : { activationKey: pair.privateKey },
    );
  } catch (error) {
    if (error.code === "DEVICE_SLOTS_FULL")
      ws.loginDevices = error.devices || [];
    if (
      [400, 401, 403, 404, 409, 422, 426, 429, 503].includes(error.status)
    ) {
      const config = structuredClone(ws.config);
      delete config.authOperations[operationKey];
      await ws.configure(config);
    }
    throw error;
  }
  if (action === "claim") {
    const device = ws.config.devices[ws.config.active],
      config = structuredClone(ws.config);
    config.keys["credential:" + username] = {
      privateKey: device.privateKey,
      publicKey: createPublicKey(device.privateKey)
        .export({ type: "spki", format: "pem" })
        .toString(),
    };
    await ws.configure(config);
    return ws.sync();
  }
  if (
    enrolled.protocolVersion !== 3 ||
    !/^[a-f0-9-]{36}$/.test(enrolled.userId) ||
    typeof enrolled.token !== "string"
  )
    throw Error("账号登录响应无效");
  const base = "account:" + enrolled.userId;
  const queueFile = ws.space(base).cache.file("queue.json");
  if (fs.existsSync(queueFile)) {
    const epoch = JSON.parse(fs.readFileSync(queueFile)).epoch;
    if (epoch && epoch !== enrolled.epoch)
      throw Error("账号资料版本已变化，本机队列保留，请核对后接入");
  }
  const config = structuredClone(ws.config);
  config.active = base;
  config.devices[base] = { ...enrolled, privateKey: pair.privateKey };
  if (action === "login") delete config.authOperations[operationKey];
  await ws.configure(config);
  ws.accountState = null;
  ws.authorization = "active";
  await ws.sync().catch(() => {});
  return ws.status();
}

module.exports = { runAccountAction, runAccountCredentials };
