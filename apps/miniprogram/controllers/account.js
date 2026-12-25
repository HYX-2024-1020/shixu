const { makeId } = require("../lib/sync-client");
const { createTransport, normalizeServiceURL } = require("../lib/transport");
const { sha256: originalHash } = require("../lib/originals");
const {
  CONNECTION,
  accountServiceOrigin,
  credentials: accountCredentials,
  activate: activateAccount,
  spaceKey,
  accountTransport,
} = require("../lib/accounts");
const { createFileTransport, extension } = require("../lib/files");
const {
  walletView,
  reuseView,
  pdfProgressView,
  imageProgressView,
  mergeProgressView,
} = require("../lib/generated/desktop");
const { isDelivery } = require("../lib/records");
const { createMiniClient } = require("../lib/mini-client");
const { jobsKey, ACTIVE_JOB_STATES } = require("./shared");

function createAccountController({ wx, Date }) {
  const canResubmitOrganize = (job) =>
    !job.serverAccepted && !job.actions?.includes("continue") &&
    ["error", "conflict"].includes(job.state);
  const stateKey = (base) => `shixu:mini:workspace:v1:${base}`;
  const originalExpiry = (row) =>
    row?.expiresAt && row.available
      ? new Date(row.expiresAt).toLocaleDateString("zh-CN")
      : "";
  const presentOriginal = (row) => ({
    ...row,
    rowKey: `${row.packetId}:${row.id}`,
    expiresLabel: originalExpiry(row),
  });
  return {
    _activate(connection) {
      const environment = wx.getAccountInfoSync().miniProgram.envVersion;
      const base = normalizeServiceURL(connection.base, environment);
      if (connection.protocolVersion === 3 && base !== accountServiceOrigin(wx))
        throw new Error("激活服务地址无效");
      const transport =
        connection.protocolVersion === 3
          ? accountTransport(connection, wx, (account) => {
              if (this._connection !== connection) return;
              this._reading = account.reading || null;
              const materialUseNotice = account.reading?.materialUseNotice || null;
              this._setChanged({
                materialUseNotice,
                materialConsentAccepted: !materialUseNotice || wx.getStorageSync("material-use:" + spaceKey(connection)) === materialUseNotice.version,
                passwordAccounts: !!account.authentication,
                accountClaimed: !!account.authentication?.claimed,
                passwordChangeRequired: !!account.authentication?.passwordChangeRequired,
                activeAccountName: account.authentication?.username || "",
                accountUsername: this.data.accountUsername || account.authentication?.username || "",
              });
              const day = new Date().toISOString().slice(0, 10),
                used = account.ai.usage.find((u) => u.day === day)?.requests || 0;
              const wallet = account.wallet;
              this._setChanged({
                activationState: account.authentication?.passwordChangeRequired ? "请先修改临时密码" : "已连接",
                accountAiQuota: account.reading
                  ? wallet?.pausedReason
                    ? "AI 已暂停"
                    : Number.isFinite(wallet?.spent) && Number.isFinite(wallet?.available)
                      ? `已用 ¥${(wallet.spent / 1000000).toFixed(2)} · 可用 ¥${(wallet.available / 1000000).toFixed(2)}`
                      : "额度待刷新"
                  : account.ai.enabled ? `今日 ${used}/${account.ai.dailyLimit} 次` : "",
                accountAiState: account.reading
                  ? walletView(account.wallet)
                  : !account.ai.enabled
                    ? "服务端 AI 暂未启用"
                    : used >= account.ai.dailyLimit
                      ? "今日 AI 额度已用完；记录和同步仍可用"
                      : `今日 ${used} / ${account.ai.dailyLimit} 次，UTC 零点重置`,
              });
            })
          : createTransport(base, () => connection.token, wx);
      const space = spaceKey(connection);
      const client = createMiniClient({
        read: () => wx.getStorageSync(stateKey(space)) || null,
        write: (value) => wx.setStorageSync(stateKey(space), value),
        request: transport,
        protocolVersion: connection.protocolVersion || 2,
      });
      const jobs = wx.getStorageSync(jobsKey(space));
      if (jobs && !Array.isArray(jobs))
        throw new Error("任务记录无法读取，请保留资料联系开发者");
      this._reading = null;
      this._connection = connection;
      this._epoch = connection.epoch || null;
      this._transport = transport;
      this._client = client;
      this._jobs = jobs || [];
      this._loadDraft();
      this.setData({
        connected: true,
        authExpired: false,
        savedAccount: true,
        accountUsername: "",
        activeAccountName: "",
        accountDevices: [],
        accountClaimed: false,
        passwordChangeRequired: false,
        capabilities: {},
        accountAiState: "正在核对账号能力",
        accountAiQuota: "",
        activationState: "设备凭证已保存，等待核验",
        serverUrl: base,
        localMode: false,
        jobs: this._jobViews(this._jobs),
        taskPreview: null,
        materialUseNotice: null,
        materialConsentAccepted: false,
      });
      this._refresh();
    },
    async _refreshOriginalStorage() {
      if (!this._reading?.features?.submissionManifest || this.data.originalActionBusy) return;
      const generation = this._originalViewGeneration;
      const storage = await this._transport("GET", "/api/v4/storage");
      if (!this.data.originalActionBusy && generation === this._originalViewGeneration)
        this.setData({
          originalStorage: { ...storage, originals: this._presentOriginals(storage.originals) },
          ...(this.data.originalActionFeedback?.needsRefresh ? { originalActionFeedback: null } : {}),
        });
    },
    _presentOriginals(rows) {
      const copies = new Map((this._library()?.entries(null, this._space()) || [])
        .filter((entry) => !entry.volatile)
        .map((entry) => [`${entry.packetId}:${entry.id}`, entry]));
      return rows.filter((row) => !this._isSystemPacket(row.packetId)).map((row) => {
        const view = presentOriginal(row);
        const entry = copies.get(view.rowKey);
        return { ...view, localCopy: !!entry && (!row.hash || row.hash === entry.remote?.hash) };
      });
    },
    async _reuploadTemporary(packetId) {
      if (!this._reading?.features?.submissionManifest) return;
      const storage = await this._transport(
        "GET",
        `/api/v4/storage?packetId=${encodeURIComponent(packetId)}`,
      );
      const library = this._library();
      const transport = createFileTransport(
        this._connection.base,
        () => this._connection.token,
        wx,
        3,
      );
      for (const f of storage.originals.filter(
        (f) =>
          f.packetId === packetId &&
          !f.available &&
          !f.readingAvailable &&
          (f.mode === "temporary" || ["deleted", "cleaned"].includes(f.state)),
      )) {
        const entry = library
          ?.entries(packetId, this._space())
          .find((e) => e.id === f.id);
        if (!entry)
          throw Error("原件已清理，请在有本地副本的设备继续，或重新选择同一原件");
        if (["deleted", "cleaned"].includes(f.state)) {
          await transport.verifyOriginal(packetId, entry, library.bytes(entry));
          this.setData({
            notice: "云端原件保持已清除；本次仅临时核验，停止或结束后清理",
          });
        } else
          await transport.uploadSubmission(
            f.submissionId,
            entry,
            library.bytes(entry),
          );
      }
    },
    async originalAction(event) {
      const { id, packet, action } = event.currentTarget.dataset;
      if (this._isSystemPacket(packet) || !["renew", "download", "delete"].includes(action)) return;
      const f = this.data.originalStorage?.originals.find(
        (f) => f.id === id && f.packetId === packet,
      );
      if (!f) return;
      const index = this.data.originalStorage.originals.indexOf(f);
      const rowKey = `${packet}:${id}`;
      const feedback = (message, extra = {}) => this.setData({ originalActionFeedback: { rowKey, message, ...extra } });
      if (this.data.filesBusy) {
        if (this.data.originalActionBusy?.rowKey !== rowKey)
          wx.showToast?.({ title: "另一个原件正在处理，请稍候", icon: "none" });
        return;
      }
      if (this.data.offline) return feedback("当前离线，联网后再试", { failed: true });
      this._originalViewGeneration = (this._originalViewGeneration || 0) + 1;
      const key = `shixu:original-action:${this._space()}:${rowKey}:${f.version}:${action}`;
      this.setData({ filesBusy: true, originalActionBusy: { rowKey, action }, originalActionFeedback: null });
      try {
        if (action === "delete") {
          const answer = await new Promise((resolve) =>
            wx.showModal({
              title: "删除云端原件",
              content: "会停止对应任务并清理云端原件；本机副本保留。",
              success: resolve,
              fail: () => resolve({ confirm: false }),
            }),
          );
          if (!answer.confirm) return;
        }
        if (action === "download") {
          if (!this._epoch) throw Error("请先同步账号再下载");
          const library = this._library();
          if (!library) throw Error("当前微信环境无法保存原件");
          const bytes = await createFileTransport(
            this._connection.base,
            () => this._connection.token,
            wx,
            3,
          ).download(packet, id, this._epoch);
          if (originalHash(bytes) !== f.hash)
            throw Error("下载校验不一致，未保存原件");
          library.cache(f, packet, this._space(), bytes);
          this.setData({
            [`originalStorage.originals[${index}].localCopy`]: true,
            originalActionFeedback: { rowKey, message: "下载完成，已保存到本机" },
          });
          return;
        }
        let operationId = wx.getStorageSync(key);
        if (!operationId) {
          operationId = makeId();
          wx.setStorageSync(key, operationId);
        }
        const result = await this._transport(
          "POST",
          `/api/v4/originals/${action}`,
          {
            operationId,
            ids: [{ packetId: packet, id, expectedVersion: f.version }],
            stopTask: action === "delete",
          },
        );
        const receipt = result.results?.find((row) => row.id === id && row.packetId === packet);
        if (receipt?.code !== "OK") {
          wx.setStorageSync(key, null);
          throw Error("原件状态已变化，请刷新后重试");
        }
        let updated;
        if (action === "delete") {
          updated = { ...f, version: receipt.version, state: "deleted", available: false, remind: false };
        } else {
          try {
            const storage = await this._transport("GET", `/api/v4/storage?packetId=${encodeURIComponent(packet)}`);
            updated = storage.originals.find((row) => row.id === id);
          } catch (error) {
            this._rememberRateLimit(error);
          }
        }
        const storage = this.data.originalStorage;
        this.setData({
          originalStorage: {
            ...storage,
            usedBytes: action === "delete" && f.mode === "retained"
              ? Math.max(0, storage.usedBytes - f.size) : storage.usedBytes,
            originals: storage.originals.map((row) =>
              row.id === id && row.packetId === packet
                ? { ...presentOriginal(updated || { ...row, expiresAt: null }), localCopy: row.localCopy }
                : row),
          },
          originalActionFeedback: {
            rowKey,
            message: action === "delete" ? "云端原件已删除"
              : updated ? "已续期 30 天" : "已续期，请刷新同步查看新的到期时间",
            needsRefresh: !updated,
          },
        });
        if (updated) wx.setStorageSync(key, null);
      } catch (e) {
        this._rememberRateLimit(e);
        if (e.status === 401) this._error(e);
        feedback(e.message || "操作未完成，请重试", { failed: true, retryDownload: action === "download" });
      } finally {
        this.setData({ filesBusy: false, originalActionBusy: null });
      }
    },
    async moreOriginals() {
      if (
        !this.data.originalStorage?.hasMore ||
        this.data.filesBusy ||
        this.data.offline
      )
        return;
      this.setData({ filesBusy: true });
      try {
        const next = await this._transport(
          "GET",
          `/api/v4/storage?cursor=${this.data.originalStorage.nextCursor}`,
        );
        this.setData({
          originalStorage: {
            ...next,
            originals: [
              ...this.data.originalStorage.originals,
              ...this._presentOriginals(next.originals),
            ],
          },
        });
      } catch (e) {
        this._error(e);
      } finally {
        this.setData({ filesBusy: false });
      }
    },
    openAttachment(event) {
      return this._openAttachment(event.currentTarget.dataset, false);
    },
    exportAttachment(event) {
      if (event.currentTarget.dataset.localOriginal) return this.openCachedOriginal(event);
      return this._openAttachment(event.currentTarget.dataset, true);
    },
    async openCachedOriginal(event) {
      const { id, packet, action } = event.currentTarget.dataset;
      const rowKey = `${packet}:${id}`;
      if (this.data.filesBusy) {
        wx.showToast?.({ title: "另一个原件正在处理，请稍候", icon: "none" });
        return;
      }
      const file = this.data.originalStorage?.originals.find((row) => row.rowKey === rowKey);
      if (!file?.localCopy) return;
      this.setData({ filesBusy: true, ...(this.data.originalPreview?.localOriginal ? { error: "" } : {}) });
      try {
        const library = this._library();
        const entry = library?.entries(packet, this._space()).find((entry) => entry.id === id);
        let path;
        try {
          path = entry && library.path(entry);
        } catch {
          // The cached file may have been removed by the operating system.
        }
        if (!path) {
          const index = this.data.originalStorage.originals.indexOf(file);
          this.setData({ [`originalStorage.originals[${index}].localCopy`]: false });
          throw Error(file.available ? "本机副本已不可用，请重新下载" : "本机副本已不可用，云端没有可下载的原件");
        }
        await this._presentAttachment(file, packet, path, action === "export", true);
      } catch (error) {
        const message = error.message || "未能打开这份原件";
        this.setData({
          originalActionFeedback: { rowKey, message, failed: true },
          ...(this.data.originalPreview?.localOriginal ? { error: message } : {}),
        });
      } finally {
        this.setData({ filesBusy: false });
      }
    },
    async _openAttachment({ id, packet }, exporting) {
      if (this.data.filesBusy) return;
      this.setData({ filesBusy: true, error: "", notice: "" });
      try {
        const row = this._record(packet);
        if (!row || row.deletedAt) throw new Error("请先恢复整次投递");
        const file = (row.data.attachments || []).find(
          (f) => f.id === id && !f.deletedAt,
        );
        if (!file) throw new Error("附件不存在");
        const library = this._library();
        if (!library) throw new Error("当前环境无法读取原件");
        const space = this.data.localMode ? "local" : this._space();
        let entry = library.entries(packet, space).find((e) => e.id === id),
          path;
        if (entry) {
          try {
            path = library.path(entry);
          } catch {
            if (this.data.localMode)
              throw new Error("本机原件缺失，请保留资料后核对");
          }
        }
        if (!path) {
          if (this.data.localMode) throw Error("这份原件未在本机保存");
          if (this.data.offline) throw Error("联网后才能取回云端原件");
          if (!this._epoch) await this.sync();
          if (!this._epoch) throw new Error("请先完成同步并核对服务资料版本");
          const bytes = await createFileTransport(
            this._connection.base,
            () => this._connection.token,
            wx,
            this._connection.protocolVersion || 2,
          ).download(packet, id, this._epoch);
          const latest = this._record(packet);
          if (
            !latest ||
            latest.deletedAt ||
            !(latest.data.attachments || []).some(
              (f) => f.id === id && !f.deletedAt,
            )
          )
            throw new Error("投递状态已变化，未保存下载的原件");
          if (file.hash && originalHash(bytes) !== file.hash)
            throw Error("原件校验不一致，请重新同步后再试");
          path = library.cache(file, packet, space, bytes);
        }
        await this._presentAttachment(file, packet, path, exporting);
      } catch (error) {
        this._error(error);
      } finally {
        this.setData({ filesBusy: false });
      }
    },
    async _presentAttachment(file, packet, path, exporting, localOriginal = false) {
      if (exporting) {
        if (typeof wx.shareFileMessage !== "function")
          throw Error("当前微信版本无法发送原件，请更新微信后重试");
        return new Promise((resolve, reject) => wx.shareFileMessage({
          filePath: path,
          fileName: file.name,
          success: resolve,
          fail: (error) => /cancel/i.test(error?.errMsg || "")
            ? resolve()
            : reject(Error("微信暂时无法发送这份原件，文件已保留")),
        }));
      }
      const ext = extension(file.name);
      if (["png", "apng", "jpg", "jpeg", "gif", "webp"].includes(ext))
        return new Promise((resolve, reject) => wx.previewImage({
          urls: [path],
          current: path,
          success: resolve,
          fail: () => reject(Error("图片预览失败，原件仍保留")),
        }));
      if (["doc", "docx", "xls", "xlsx", "ppt", "pptx", "pdf"].includes(ext))
        return new Promise((resolve, reject) => wx.openDocument({
          filePath: path,
          fileType: ext,
          showMenu: true,
          success: resolve,
          fail: () => reject(Error("微信暂时无法打开这份原件，文件已保留")),
        }));
      if (/\.(txt|md|csv|tsv|json|ya?ml|xml|html?|css|js|mjs|cjs|tsx|jsx|py|java|c|cpp|h|rs|go|sql|log)$/i.test(file.name)) {
        if (file.size > 400000)
          throw Error("原件已保存，文字超过预览上限，可导出后查看");
        const text = wx.getFileSystemManager().readFileSync(path, "utf8");
        if (typeof text !== "string")
          throw Error("当前环境无法解码这份文字，原件已保留");
        this.setData({
          originalPreview: {
            name: file.name,
            id: file.id,
            packet,
            localOriginal,
            text: text.slice(0, 60000),
            truncated: text.length > 60000,
          },
        });
        return;
      }
      throw Error("这种格式无法在微信内预览，可点「导出」发送原件");
    },
    closeOriginal() {
      this.setData({
        originalPreview: null,
        ...(this.data.originalPreview?.localOriginal ? { error: "" } : {}),
      });
    },
    async resumeAccount() {
      if (
        this.data.filesBusy ||
        this.data.connecting ||
        this.data.syncing ||
        this.data.jobBusy
      )
        return;
      try {
        const connection = wx.getStorageSync(CONNECTION);
        if (!connection?.token || connection.protocolVersion !== 3)
          throw Error("此设备尚未激活");
        wx.setStorageSync(this._draftKey(), {
          id: this._draftId,
          text: this.data.draft,
        });
        wx.setStorageSync(CONNECTION + ":active", true);
        this._activate(connection);
        this.setData({ notice: "已切回云端账号", error: "" });
        await this.sync();
      } catch (error) {
        this._error(error);
      }
    },
    _activateLocal() {
      this._client = this._localWorkspace();
      this._connection = null;
      this._transport = null;
      this._reading = null;
      this._epoch = null;
      this._jobs = [];
      this._loadDraft();
      this.setData({
        localMode: true,
        connected: false,
        authExpired: false,
        savedAccount: !!wx.getStorageSync(CONNECTION)?.token,
        activationState: "当前在本机空间",
        jobs: [],
        accountDevices: [],
        accountClaimed: false,
        activeAccountName: "",
        switchAccountOpen: false,
        passwordChangeRequired: false,
        taskPreview: null,
        materialUseNotice: null,
        materialConsentAccepted: false,
        accountAiState: "本机空间 · 可记录和管理事项",
        accountAiQuota: "",
        capabilities: {},
      });
      this._refresh();
    },
    useLocal() {
      if (
        this.data.syncing ||
        this.data.connecting ||
        this.data.jobBusy ||
        this.data.filesBusy ||
        this.data.accountAction
      )
        return;
      // Remote outbox remains durable under its original service URL.
      try {
        wx.setStorageSync(this._draftKey(), {
          id: this._draftId,
          text: this.data.draft,
        });
        wx.setStorageSync(CONNECTION + ":active", false);
        this._activateLocal();
        this._showTab("capture", {
          error: "",
          notice: "已切换到本机空间，云端账号仍保留。可随时切回云端。",
        });
      } catch (error) {
        this._error(error);
      }
    },
    async importLocal() {
      if (this.data.localMode || this.data.syncing) return;
      try {
        if (!await this.sync()) return;
        const local = this._localWorkspace()
          .records()
          .filter((r) => isDelivery(r) && !r.deletedAt);
        const remote = this._client.records();
        for (const row of local) {
          const existing = remote.find((r) => r.id === row.id);
          if (
            existing &&
            JSON.stringify({ ...existing.data, attachments: [] }) !==
              JSON.stringify({ ...row.data, attachments: [] })
          )
            throw new Error(
              "服务中已有不同的同名投递，本机原件仍保留，请核对后再导入",
            );
          if (!existing)
            this._client.put(row.id, { ...row.data, attachments: [] });
          if (this._library())
            this._library().copySpace(row.id, "local", this._space());
        }
        this._refreshDirty = true;
        const synced = await this.sync();
        if (synced) this._acknowledge("本机投递已导入，原件仍保留");
        else if (!this.data.error) this._acknowledge("导入已保存，等待同步");
      } catch (error) {
        this._error(error);
        this._refreshDirty = true;
      }
      if (this._refreshDirty) await this._queueRefresh();
    },
    onServer(event) {
      this.setData({ serverUrl: event.detail.value });
    },
    onPassword(event) {
      this.setData({ password: event.detail.value });
    },
    openAiSettings() {
      void this.probeAccountCapabilities();
      if (this.data.tab !== "settings")
        this.setData({ settingsReturnTab: this.data.tab });
      this._stopSkinInteraction();
      this._showTab("settings", { selected: null, error: "", notice: "" });
      if (this.data.connected) return this.refreshAiStatus();
    },
    toggleAiGuide() {
      this.setData({ showAiGuide: !this.data.showAiGuide });
    },
    async refreshAiStatus() {
      if (!this._transport || this.data.aiChecking) return;
      this.setData({ aiChecking: true, error: "" });
      try {
        const status = await this._transport("GET", "/api/v2/status");
        if (
          status.application !== "shixu-sync" ||
          status.protocolVersion !== (this._connection?.protocolVersion || 2)
        )
          throw new Error("该地址不是兼容的拾序同步服务");
        this.setData({ capabilities: status.capabilities || {} });
        this._acknowledge("AI 状态已刷新");
      } catch (error) {
        this._error(error);
      } finally {
        this.setData({ aiChecking: false });
      }
    },
    async connect() {
      if (
        this.data.connecting ||
        this.data.syncing ||
        this.data.jobBusy ||
        this.data.filesBusy
      )
        return;
      this.setData({ connecting: true, error: "", notice: "" });
      try {
        if (this._connection && this._client.pendingCount())
          throw new Error("请先同步当前账号的待传操作");
        wx.setStorageSync(this._draftKey(), {
          id: this._draftId,
          text: this.data.draft,
        });
        const connection = await activateAccount(this.data.password, wx);
        if (this._client.pendingCount())
          throw Error("原空间新增了待同步操作，请先同步，再恢复激活");
        const previous = wx.getStorageSync(stateKey(spaceKey(connection)));
        if (previous?.epoch && previous.epoch !== connection.epoch)
          throw new Error("账号资料版本已变化，请保留本地队列联系管理员核对");
        this._activate(connection);
        wx.setStorageSync(CONNECTION, connection);
        wx.setStorageSync(CONNECTION + ":active", true);
        this.setData({ password: "", notice: "设备已激活，正在核对资料" });
        await this.sync();
      } catch (error) {
        this._error(error);
      } finally {
        this.setData({ connecting: false });
      }
    },
    async probeAccountCapabilities() {
      if (this.data.accountProbeChecking || typeof wx.request !== "function") return;
      this.setData({ accountProbeChecking: true, accountProbeError: "" });
      try {
        const capability = await createTransport(
          accountServiceOrigin(wx),
          () => null,
          wx,
        )("GET", "/api/v4/capabilities");
        const passwordAccounts = capability.features?.registration === true;
        this.setData({ passwordAccounts, legacyAccountActivation: !passwordAccounts });
      } catch (error) {
        if (error.status === 404) {
          this.setData({ passwordAccounts: false, legacyAccountActivation: true });
          return;
        }
        const messages = {
          REQUEST_DOMAIN_NOT_ALLOWED: "微信未允许访问同步域名，请在小程序后台配置 request 合法域名。",
          REQUEST_TIMEOUT: "连接同步服务超时，请检查网络后重试。",
        };
        this.setData({
          legacyAccountActivation: false,
          accountProbeError: messages[error.reason] || "暂时连不上同步服务，请重试。",
        });
      } finally {
        this.setData({ accountProbeChecking: false });
      }
    },
    toggleAccountForm() {
      this.setData({ showAccountForm: !this.data.showAccountForm, switchAccountOpen: false, accountPassword: "", loginDevices: [] });
    },
    toggleAccountSwitch() {
      this.setData({
        switchAccountOpen: !this.data.switchAccountOpen,
        showAccountForm: false,
        credentialMode: "login",
        accountUsername: this.data.activeAccountName,
        accountPassword: "",
        loginDevices: [],
      });
    },
    chooseCredentialMode(event) {
      const mode = event.currentTarget.dataset.mode;
      if (!["login", "register"].includes(mode)) return;
      this.setData({ credentialMode: mode, password: "", loginDevices: [], error: "", notice: "" });
    },
    onAccountField(event) {
      this.setData({ [event.currentTarget.dataset.field]: event.detail.value });
    },
    async credentialAction(event) {
      if (this.data.connecting || this.data.syncing || this.data.filesBusy || this.data.jobBusy || this.data.accountAction) return;
      let operationState;
      const { action, replace } = event.currentTarget.dataset;
      if (replace) {
        const answer = await new Promise((resolve) =>
          wx.showModal({
            title: "替换设备",
            content: "旧设备立即失去云端访问权限，本地副本保留。",
            success: resolve,
            fail: () => resolve({ confirm: false }),
          }),
        );
        if (!answer.confirm) return;
      }
      this.setData({ connecting: true, error: "" });
      try {
        const current = this._connection;
        const keepPending = current && this._client.pendingCount() > 0;
        if (keepPending && action !== "claim" && (!this.data.authExpired || action === "register"))
          throw Error("请先同步待传操作，再切换账号");
        const operationKey = "shixu:mini:auth-operations:v1",
          operations = wx.getStorageSync(operationKey) || {};
        const key = `${action}:${this.data.accountUsername}:${replace || ""}`;
        operationState = { operationKey, operations, key };
        operations[key] ||= makeId();
        wx.setStorageSync(operationKey, operations);
        const connection = await accountCredentials(
          action,
          {
            operationId: operations[key],
            username: this.data.accountUsername,
            password: this.data.accountPassword,
            ...(action === "register" ? { invite: this.data.password } : {}),
            ...(replace ? { replaceBindingId: replace } : {}),
          },
          wx,
          this._connection,
        );
        if (action !== "claim") {
          if (current && current.userId !== connection.userId && this._client.pendingCount())
            throw Error("请先重新登录当前账号，上传未同步的修改后再切换");
          const previous = wx.getStorageSync(stateKey(spaceKey(connection)));
          if (previous?.epoch && previous.epoch !== connection.epoch)
            throw Error("账号资料版本变化，本机队列已保留");
          wx.setStorageSync(this._draftKey(), {
            id: this._draftId,
            text: this.data.draft,
          });
          this._activate(connection);
          wx.setStorageSync(CONNECTION, connection);
          wx.setStorageSync(CONNECTION + ":active", true);
        }
        this.setData({
          accountPassword: "",
          password: "",
          loginDevices: [],
          showAccountForm: false,
          switchAccountOpen: false,
          notice: action === "claim" ? "账号密码已设置" : "账号已连接，本机资料已保留",
        });
        delete operations[key];
        wx.setStorageSync(operationKey, operations);
        await this.sync();
      } catch (error) {
        if (
          operationState &&
          [400, 401, 403, 404, 409, 422, 426, 429, 503].includes(error.status)
        ) {
          const { operations, key, operationKey } = operationState;
          delete operations[key];
          wx.setStorageSync(operationKey, operations);
        }
        if (error.code === "DEVICE_SLOTS_FULL")
          this.setData({
            loginDevices: (error.devices || []).map((device) => ({
              ...device,
              lastSeenLabel: new Date(device.lastSeen).toLocaleString(),
            })),
          });
        this._error(error, { session: action === "claim" });
      } finally {
        this.setData({ connecting: false });
      }
    },
    async revokeAccountDevice(event) {
      if (this.data.accountAction || this.data.connecting || this.data.authExpired || !this._transport) return;
      const id = event.currentTarget.dataset.id;
      this.setData({ accountAction: id });
      try {
        const answer = await new Promise((resolve) =>
          wx.showModal({
            title: "撤销设备",
            content: "该设备会失去云端访问权限，本地副本保留。",
            success: resolve,
            fail: () => resolve({ confirm: false }),
          }),
        );
        if (!answer.confirm) return;
        await this._transport("POST", `/api/v4/devices/${encodeURIComponent(id)}/revoke`, {
          contractVersion: 1,
          operationId: makeId(),
        });
        this.setData({ accountDevices: this.data.accountDevices.filter((device) => device.id !== id) });
        this._acknowledge("设备已撤销");
        await this.sync();
      } catch (error) {
        this._error(error);
      } finally {
        this.setData({ accountAction: "" });
      }
    },
    async changeAccountPassword() {
      if (this.data.accountAction || this.data.connecting || this.data.authExpired || !this._transport) return;
      this.setData({ accountAction: "password" });
      try {
        const answer = await new Promise((resolve) =>
          wx.showModal({
            title: "修改密码并撤销现有设备？",
            content: "修改后，需要在手机和 Windows 上重新登录。",
            success: resolve,
            fail: () => resolve({ confirm: false }),
          }),
        );
        if (!answer.confirm) return;
        await this._transport("POST", "/api/v4/auth/password", {
          contractVersion: 1,
          operationId: makeId(),
          oldPassword: this.data.accountPassword,
          newPassword: this.data.accountNewPassword,
          revokeAll: true,
        });
        this.setData({
          accountPassword: "",
          accountNewPassword: "",
          accountDevices: [],
          authExpired: true,
          passwordChangeRequired: false,
          showAccountForm: true,
          credentialMode: "login",
          activationState: "密码已修改，请使用新密码重新登录",
          accountAiState: "重新登录后可查看云端 AI 状态",
          syncStatus: "设备已撤销，等待重新登录",
        });
        this._acknowledge("密码已修改，请重新登录");
      } catch (error) {
        this._error(error);
      } finally {
        this.setData({ accountAction: "" });
      }
    },
    _organizeJob(packetId) {
      const jobs = (this._jobs || []).filter((job) =>
        job.state !== "purged" && (job.kind || job.request?.kind) === "organize" &&
        (job.packetId || job.request?.packetId) === packetId,
      );
      return jobs.find((job) => ACTIVE_JOB_STATES.includes(job.state)) ||
        jobs[jobs.length - 1];
    },
    _jobViews(jobs) {
      return jobs.filter((job) => !this._isSystemPacket(job.packetId || job.request?.packetId)).map(
        ({
          id,
          state,
          error,
          output,
          actions,
          serverAccepted,
          calls,
          hasPreview,
          reusedBlocks,
          phase,
          completedMergeBatches,
          completedAssociationBatches,
          completedVisualBatches,
          readingSummary,
          rootCalls,
          rootActiveSeconds,
        }) => ({
          id,
          state,
          error,
          retryable: canResubmitOrganize({ state, actions, serverAccepted }),
          hasOutput: !!output,
          hasPreview: !!hasPreview,
          calls: calls || 0,
          completedVisualBatches,
          reuseLabel: reuseView(reusedBlocks),
          mergeLabel: mergeProgressView(phase, completedMergeBatches, completedVisualBatches, completedAssociationBatches),
          pdfProgressLabel: [pdfProgressView(readingSummary),imageProgressView(readingSummary)].filter(Boolean).join("；"),
          rootCalls,
          rootActiveSeconds,
          canStop: actions?.includes("stop") || false,
          canContinue: actions?.includes("continue") || false,
          canPurge: actions?.includes("purge") || false,
          canAcceptPartial: actions?.includes("accept-partial") || false,
          canCompleteRemaining: actions?.includes("remaining") || false,
        }),
      );
    },
    _saveJobs(jobs) {
      if (JSON.stringify(jobs) === JSON.stringify(this._jobs)) return;
      wx.setStorageSync(jobsKey(this._space()), jobs);
      this._jobs = jobs;
      this._setChanged({ jobs: this._jobViews(jobs) });
    },
    async _startJob(kind, packetId, itemId, instruction, { reuseExisting = false } = {}) {
      if (this.data.jobBusy) return;
      if (this.data.localMode) {
        if (kind !== "chat") this.openAiSettings();
        this._error(
          new Error("请先连接配置了 AI 的同步服务，并导入这次本机投递"),
        );
        return;
      }
      this.setData({
        jobBusy: true,
        error: "",
        organizingPacketId: kind === "organize" ? packetId : "",
      });
      if (kind === "organize") this._setDeliveryIssue(packetId, "organize", "");
      try {
        const synced = await this.sync();
        if (
          !synced ||
          this._client.pendingCount() ||
          this.data.pendingFiles
        )
          throw new Error(this.data.error || this.data.syncStatus || "请先完成未同步操作");
        if (kind === "organize" && reuseExisting) {
          await this._pollJobs();
          const existing = this._organizeJob(packetId);
          if (existing && !canResubmitOrganize(existing)) {
            this.setData({ notice: "这次投递已有整理任务，请在原文下方查看进度" });
            return;
          }
        }
        if (
          !(kind === "chat"
            ? this.data.capabilities.itemChat
            : this.data.capabilities.aiOrganize)
        ) {
          throw new Error("服务器尚未启用此 AI 能力，原文和事项已保留");
        }
        this._requireMaterialConsent();
        const record = this._record(packetId);
        if (!record || record.deletedAt || record.conflict)
          throw new Error("请先恢复投递并解决同步冲突");
        const costWallet = this._reading
          ? await this._transport("GET", "/api/v4/wallet") : null;
        const request = {
          id: makeId(),
          kind,
          packetId,
          baseVersion: record.version,
          epoch: this._epoch,
          ...(this._reading ? {
            contractVersion: 1,
            expectedCostOperation: costWallet?.costAuditOperation || null,
          } : {}),
          ...(kind === "chat" ? { itemId, instruction } : {}),
        };
        const entry = {
          id: request.id,
          request,
          state: "submitting",
          error: "",
          ...(this._reading ? { protocol: 4 } : {}),
        };
        // Do not evict active requests; they may already have incurred a model charge.
        const jobs = this._jobs || [],
          active = jobs.filter((j) =>
            ACTIVE_JOB_STATES.includes(j.state),
          );
        if (active.length >= 20) throw new Error("任务较多，请等待已有任务完成");
        this._saveJobs([
          ...jobs.filter((j) => !active.includes(j)).slice(-19),
          ...active,
          entry,
        ]);
        await this._pollJobs();
        const submitted = this._jobs.find((j) => j.id === entry.id);
        if (submitted?.state === "error")
          throw new Error(submitted.error || "模型任务未创建，请核对后重试");
        this.setData({
          notice: kind === "chat" ? "对话任务已提交，可在设置中查看进度" : "",
          chatInput: "",
        });
      } catch (error) {
        this._rememberRateLimit(error);
        if (kind === "organize") this._setDeliveryIssue(packetId, "organize", error.message);
        if (kind === "chat" || error.status === 401) this._error(error);
      } finally {
        this.setData({ jobBusy: false, organizingPacketId: "" });
        this._refresh();
      }
    },
    organizeRecord(event) {
      return this._startJob("organize", event.currentTarget.dataset.id, undefined, undefined, { reuseExisting: true });
    },
    acceptMaterialUse() {
      const notice = this._reading?.materialUseNotice;
      if (!notice || !this._connection) return;
      try {
        wx.setStorageSync("material-use:" + spaceKey(this._connection), notice.version);
        this.setData({ materialConsentAccepted: true });
        this._acknowledge("已确认资料用途和保存期限");
      } catch (error) { this._error(error); }
    },
    async taskPreview(event) {
      const { id, offset } = event.currentTarget.dataset;
      if (!this._transport || this.data.jobBusy) return;
      this.setData({ jobBusy: true });
      const space = this._space();
      try {
        const preview = await this._transport("GET", `/api/v4/tasks/${encodeURIComponent(id)}/preview?offset=${offset || 0}`);
        if (space !== this._space()) return;
        this.setData({ taskPreview: preview, recordsOpen: false, error: "" });
      } catch (error) { this._error(error); }
      finally { this.setData({ jobBusy: false }); }
    },
    closeTaskPreview() {
      this.setData({ taskPreview: null });
    },
    _requireMaterialConsent() {
      const notice = this._reading?.materialUseNotice;
      if (notice && wx.getStorageSync("material-use:" + spaceKey(this._connection)) !== notice.version)
        throw Error("请先在账号设置确认资料用途和保存期限；尚未发起AI调用");
    },
    async taskAction(event) {
      const { id, action } = event.currentTarget.dataset;
      const saved = (this._jobs || []).find((j) => j.id === id);
      if (!saved?.actions?.includes(action) || this.data.jobBusy ||
          this._isSystemPacket(saved.packetId || saved.request?.packetId)) return;
      const job = { ...saved };
      if (action === "purge") {
        const answer = await new Promise((resolve) =>
          wx.showModal({
            title: "清除任务",
            content: "可复用块将清除，已发布事项和已消费额度保留。",
            success: resolve,
            fail: () => resolve({ confirm: false }),
          }),
        );
        if (!answer.confirm) return;
      }
      this.setData({ jobBusy: true });
      try {
        if (["continue", "remaining"].includes(action)) this._requireMaterialConsent();
        if (["continue", "accept-partial", "remaining"].includes(action))
          await this._reuploadTemporary(job.packetId || job.request.packetId);
        if (!job.pendingAction)
          job.pendingAction = {
            action,
            contractVersion: 1,
            operationId: makeId(),
            expectedGeneration: job.generation,
            expectedRevision: job.inputRevision,
            expectedMaintenanceOperation: job.maintenanceOperation || null,
            ...(action === "remaining" ? { expectedCostOperation: (await this._transport("GET", "/api/v4/wallet"))?.costAuditOperation || null } : {}),
          };
        this._saveJobs(this._jobs.map((j) => (j.id === id ? job : j)));
        await this._pollJobs();
        this._refreshDirty = true;
        await this.sync();
        if (this._refreshDirty) await this._queueRefresh();
        this._acknowledge("任务状态已更新");
      } catch (error) {
        this._error(error);
      } finally {
        this.setData({ jobBusy: false });
      }
    },
    copyJobResult(event) {
      const job = (this._jobs || []).find(
        (j) => j.id === event.currentTarget.dataset.id,
      );
      if (job && job.output)
        this._copyText(JSON.stringify(job.output, null, 2));
    },
  };
}

module.exports = { createAccountController };
