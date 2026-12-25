const fs = require("node:fs");
const path = require("node:path");
const {
  createHash,
  generateKeyPairSync,
  randomBytes,
  randomUUID,
  sign,
} = require("node:crypto");
const { CloudWorkspace, serviceURL } = require("./cloud.cjs");
const { hydrateReadingChanges } = require("./generated/reading-transport.cjs");
const {
  pollAccountJobs,
  createAccountAI,
  submitAccountOriginals,
  reuploadAccountTemporary,
} = require("./accounts-jobs.cjs");
const {
  runAccountAction,
  runAccountCredentials,
} = require("./accounts-actions.cjs");
const SERVICE_ORIGIN = "https://sync.shixunote.top";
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
class AccountWorkspace extends CloudWorkspace {
  constructor(options) {
    super(options);
    this.minimumReadIntervalMs = options.minimumReadIntervalMs || 0;
    if (
      !Number.isSafeInteger(this.minimumReadIntervalMs) ||
      this.minimumReadIntervalMs < 0 ||
      this.minimumReadIntervalMs > 30000
    )
      throw Error("INVALID_POLL_INTERVAL");
    this.protocolVersion = 3;
    // Injectable only in the main-process test harness; the renderer cannot set a URL.
    this.origin = serviceURL(options.serviceOrigin || SERVICE_ORIGIN);
    this.config = { active: "", devices: {}, keys: {} };
    this.accountState = null;
    this.confirmTemporaryLoss =
      options.confirmTemporaryLoss || (async () => false);
    this.saveOriginal = options.saveOriginal;
  }
  async init() {
    const file = path.join(this.root, "account.enc");
    if (fs.existsSync(file))
      this.config = JSON.parse(await this.unseal(fs.readFileSync(file)));
  }
  async configure(next) {
    atomic(
      path.join(this.root, "account.enc"),
      await this.seal(JSON.stringify(next)),
    );
    if (
      `${this.config.active}#${this.config.devices[this.config.active]?.userId || ""}` !==
      `${next.active}#${next.devices[next.active]?.userId || ""}`
    ) {
      this.identityGeneration = (this.identityGeneration || 0) + 1;
      this.taskPreview = null;
      this.accountState = null;
      this.originalStorage = undefined;
      this.originalDownload = null;
      this.originalNotice = "";
      this.deviceList = [];
      this.loginDevices = [];
      this.authorization = undefined;
      this.readSyncBase = undefined;
      this.nextReadAt = 0;
      this.retryBase = undefined;
      this.retryUntil = 0;
    }
    this.config = next;
    this.lastError = "";
  }
  async request(base, method, api, data, extra = {}) {
    const identityGeneration = this.identityGeneration || 0;
    if (
      base === this.retryBase &&
      this.retryUntil > Date.now() &&
      !extra.activationKey
    )
      throw Object.assign(Error("请求较多，稍后自动重试；资料和任务进度保留"), {
        status: 429,
        retryable: true,
      });
    api = api.replace(/^\/api\/v2\//, "/api/v3/");
    if (
      this.accountState?.reading &&
      method === "GET" &&
      api.startsWith("/api/v3/changes?")
    )
      return hydrateReadingChanges(
        (method, path) => this.request(base, method, path),
        api,
      );
    const device = this.config.devices[base];
    const key = extra.activationKey || device?.privateKey;
    const bytes = extra.body
      ? Buffer.from(extra.body)
      : data
        ? Buffer.from(JSON.stringify(data))
        : Buffer.alloc(0);
    const headers = {
      ...(bytes.length ? { "Content-Type": "application/json" } : {}),
      ...extra.headers,
      ...(device?.token ? { Authorization: `Bearer ${device.token}` } : {}),
    };
    if (key) {
      const timestamp = String(Date.now()),
        nonce = randomBytes(24).toString("base64url");
      const message = [
        "shixu-v3",
        method,
        api,
        hash(bytes),
        timestamp,
        nonce,
      ].join("\n");
      Object.assign(headers, {
        "X-Shixu-Time": timestamp,
        "X-Shixu-Nonce": nonce,
        "X-Shixu-Signature": sign(null, Buffer.from(message), key).toString(
          "base64url",
        ),
      });
    }
    const response = await this.fetcher(this.origin + api, {
      method,
      headers,
      redirect: "error",
      signal: AbortSignal.timeout(15000),
      ...(bytes.length ? { body: bytes } : {}),
    });
    if (identityGeneration !== (this.identityGeneration || 0))
      throw Object.assign(Error("账号已切换，已忽略上一账号的响应"), {
        code: "ACCOUNT_CHANGED",
      });
    if (!response.ok) {
      if (response.status === 429) {
        const seconds = Number(response.headers?.get?.("retry-after"));
        this.retryBase = base;
        this.retryUntil =
          Date.now() +
          (Number.isFinite(seconds) && seconds > 0
            ? Math.min(300, seconds)
            : 60) *
            1000;
      }
      const value = await response.json().catch(() => ({}));
      if (identityGeneration !== (this.identityGeneration || 0))
        throw Object.assign(Error("账号已切换，已忽略上一账号的响应"), {
          code: "ACCOUNT_CHANGED",
        });
      if (device && response.status === 401) {
        this.authorization = "invalid";
        this.accountState = null;
        this.originalStorage = undefined;
        this.originalDownload = null;
        this.originalNotice = "";
        this.deviceList = [];
        this.taskPreview = null;
      }
      throw Object.assign(
        Error(value.error || "服务暂时不可用，本地资料保留"),
        value,
        { status: response.status },
      );
    }
    if (device) this.authorization = "active";
    const result = extra.binary
      ? Buffer.from(await response.arrayBuffer())
      : await response.json();
    if (identityGeneration !== (this.identityGeneration || 0))
      throw Object.assign(Error("账号已切换，已忽略上一账号的响应"), {
        code: "ACCOUNT_CHANGED",
      });
    if (api === "/api/v3/account") this.accountState = result;
    return result;
  }
  async activate({ invite }) {
    if (typeof invite !== "string" || !invite.trim() || invite.length > 100)
      throw Error("请填写邀请码");
    if (this.config.active && this.space().client.pendingCount())
      throw Error("请先同步当前账号的待传操作，再切换账号");
    const fingerprint = hash(invite.trim());
    if (!this.config.keys[fingerprint]) {
      const pair = generateKeyPairSync("ed25519");
      await this.configure({
        ...this.config,
        keys: {
          ...this.config.keys,
          [fingerprint]: {
            privateKey: pair.privateKey
              .export({ type: "pkcs8", format: "pem" })
              .toString(),
            publicKey: pair.publicKey
              .export({ type: "spki", format: "pem" })
              .toString(),
          },
        },
      });
    }
    const pair = this.config.keys[fingerprint];
    const enrolled = await this.request(
      "",
      "POST",
      "/api/v3/activate/windows",
      { invite: invite.trim(), publicKey: pair.publicKey },
      { activationKey: pair.privateKey },
    );
    if (
      !/^[a-f0-9-]{36}$/.test(enrolled.userId) ||
      enrolled.protocolVersion !== 3 ||
      typeof enrolled.token !== "string"
    )
      throw Error("激活响应无效");
    const base = "account:" + enrolled.userId;
    const epochFile = this.space(base).cache.file("queue.json");
    if (
      fs.existsSync(epochFile) &&
      JSON.parse(fs.readFileSync(epochFile)).epoch &&
      JSON.parse(fs.readFileSync(epochFile)).epoch !== enrolled.epoch
    )
      throw Error("账号资料版本已变化，本地队列保留，请联系管理员核对");
    await this.configure({
      ...this.config,
      active: base,
      devices: {
        ...this.config.devices,
        [base]: { ...enrolled, privateKey: pair.privateKey },
      },
    });
    this.accountState = null;
    this.authorization = undefined;
    await this.sync().catch(() => {}); // Activation is durable even if its first sync fails.
    return this.status();
  }
  readJobs() {
    if (!this.config.active) return [];
    const file = this.space().cache.file("jobs.json");
    if (!fs.existsSync(file)) return [];
    const jobs = JSON.parse(fs.readFileSync(file));
    if (!Array.isArray(jobs)) throw Error("任务记录损坏，请保留资料联系管理员");
    return jobs;
  }
  writeJobs(jobs) {
    atomic(this.space().cache.file("jobs.json"), JSON.stringify(jobs));
  }
  async pollJobs() {
    return pollAccountJobs(this);
  }
  async sync({ force = false } = {}) {
    if (!this.config.active) return this.status();
    if (this.retryBase === this.config.active && this.retryUntil > Date.now()) {
      this.lastError = `请求较多，${Math.ceil((this.retryUntil - Date.now()) / 1000)}秒后自动重试；资料和任务进度保留`;
      return this.status();
    }
    if (
      !force &&
      this.readSyncBase === this.config.active &&
      this.nextReadAt > Date.now() &&
      !this.space().client.pendingCount() &&
      !this.readJobs().some((j) => j.pendingAction || j.state === "submitting")
    )
      return this.status();
    try {
      // A new/temporary login must pass its password gate before material sync.
      // For an established space, refresh the wallet after polling: the last
      // call may settle while that poll publishes the completed task.
      if (
        !this.accountState ||
        this.accountState.authentication?.passwordChangeRequired
      )
        this.accountState = await this.request(
          this.config.active,
          "GET",
          "/api/v3/account",
        );
      if (this.accountState.authentication?.passwordChangeRequired) {
        this.lastError =
          "请在账号设置中先修改管理员签发的临时密码，再同步和使用 AI";
        this.authorization = "active";
        return this.status();
      }
      const status = await super.sync();
      if (this.accountState.authentication?.version === 4)
        this.deviceList = (
          await this.request(this.config.active, "GET", "/api/v4/devices")
        ).devices;
      if (this.accountState.reading?.features?.submissionManifest)
        this.originalStorage = await this.request(
          this.config.active,
          "GET",
          "/api/v4/storage",
        );
      if (await this.pollJobs()) await this.space().client.sync();
      this.accountState = await this.request(
        this.config.active,
        "GET",
        "/api/v3/account",
      );
      this.readSyncBase = this.config.active;
      this.nextReadAt = Date.now() + this.minimumReadIntervalMs;
      return { ...status, ...this.status() };
    } catch (error) {
      this.lastError = error.message;
      throw error;
    }
  }
  status() {
    return {
      ...super.status(),
      activation: this.config.active
        ? this.authorization || "saved"
        : "inactive",
      account: this.accountState,
      materialUseNotice: this.accountState?.reading?.materialUseNotice || null,
      materialConsentAccepted: this.materialConsentAccepted(),
      materialPurposeAccepted: this.materialAcknowledgement("purpose"),
      materialRetentionAccepted: this.materialAcknowledgement("retention"),
      taskPreview: this.taskPreview || null,
      jobs: this.readJobs().map(({ request, ...job }) => job),
      capabilities: this.publicCapabilities,
      devices: this.deviceList || [],
      loginDevices: this.loginDevices || [],
      originalStorage: this.originalStorage,
      originalNotice: this.originalNotice || "",
      originalDownload: this.originalDownload || null,
      localSaveNotice: this.space()?.cache.localSaveError || "",
    };
  }
  async createAI(value) {
    return createAccountAI(this, value);
  }
  async submitOriginals(base, cache, operation, epoch) {
    return submitAccountOriginals(this, base, cache, operation, epoch);
  }
  async reuploadTemporary(packetId) {
    return reuploadAccountTemporary(this, packetId);
  }
  store(method, value, lease) {
    // Validate inside the queue, after any earlier identity switch has settled.
    return this.serial(() => this.callLeased(method, value, lease));
  }
  async call(method, value, lease) {
    if (this.config.active && method === "savePackets")
      value = value.map((p) => ({
        ...p,
        sources: p.sources?.length
          ? p.sources
          : p.text?.trim()
            ? [{ id: "input", name: "随手输入", text: p.text.trim() }]
            : [],
      }));
    return super.call(method, value, lease);
  }
  async packets(options) {
    const rows = await super.packets(options),
      jobs = this.readJobs();
    return rows.map((packet) => {
      const job = jobs
        .filter(
          (j) =>
            j.request.kind === "organize" && j.request.packetId === packet.id,
        )
        .at(-1);
      if (packet.result || packet.deletedAt) return packet;
      if (!job) {
        if (
          this.accountState?.reading &&
          !this.space()
            .client.records()
            .find((r) => r.id === packet.id)?.pending &&
          packet.status === "pending" &&
          Date.now() - Date.parse(packet.capturedAt) > 30000
        )
          return {
            ...packet,
            status: "error",
            error: "这次材料尚未启动整理，可手动保留、删除或主动重试。",
          };
        return packet;
      }
      return {
        ...packet,
        status: [
          "error",
          "conflict",
          "interrupted",
          "paused",
          "cancelled",
          "purged",
        ].includes(job.state)
          ? "error"
          : job.state === "done"
            ? packet.status
            : "processing",
        error: job.error || "",
      };
    });
  }
  materialConsentKey() {
    return `${this.config.active}#${this.config.devices[this.config.active]?.userId || ""}`;
  }
  materialAcknowledgement(kind) {
    const notice = this.accountState?.reading?.materialUseNotice;
    if (!notice) return true;
    const record =
      this.config.materialAcknowledgements?.[this.materialConsentKey()];
    if (record)
      return (
        record[kind]?.version === notice.version &&
        record[kind]?.accepted === true
      );
    // Existing explicit agreement remains valid; never infer new-user consent.
    return (
      this.config.materialConsents?.[this.materialConsentKey()] ===
      notice.version
    );
  }
  materialConsentAccepted() {
    return (
      this.materialAcknowledgement("purpose") &&
      this.materialAcknowledgement("retention")
    );
  }
  requireMaterialConsent() {
    if (!this.materialConsentAccepted())
      throw Error("请先在账号设置确认资料用途和保存期限；尚未发起AI调用");
  }
  action(action, value) {
    return runAccountAction(this, action, value, () =>
      super.action(action, value),
    );
  }
  async credentials(action, value) {
    return runAccountCredentials(this, action, value);
  }
}
module.exports = { AccountWorkspace, SERVICE_ORIGIN };
