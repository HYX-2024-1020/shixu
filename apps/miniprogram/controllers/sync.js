const { spaceKey } = require("../lib/accounts");
const { createLocalWorkspace, KEY: LOCAL } = require("../lib/local-workspace");
const { worldView } = require("../lib/world");
const { isDelivery, isSystemRecord, itemCounts } = require("../lib/records");
const { ACTIVE_JOB_STATES } = require("./shared");

function createSyncController({ wx, Date }) {
  return {
    // Timer ticks and sync completion share a single pending refresh. An
    // immediate user action consumes it too. Drag/completion unlocks refresh.
    _queueRefresh() {
      if (!this._queuedRefresh) {
        this._queuedRefresh = Promise.resolve().then(() => {
          this._queuedRefresh = null;
          if (this._refreshDirty && !this._unloaded) this._refresh();
        });
      }
      this._refreshDirty = true;
      return this._queuedRefresh;
    },
    _refresh() {
      if (!this._client || this._unloaded) return;
      if (this._drag || this._completionLock) {
        this._refreshDirty = true;
        return;
      }
      this._refreshDirty = false;
      this._lastRefreshMinute = Math.floor(Date.now() / 60000);
      const records = this._client.records().filter((r) => !isSystemRecord(r));
      try {
        const library = this._library();
        if (library)
          for (const row of records.filter((r) => r.purged && !r.pending))
            library.forgetPacket(
              row.id,
              this.data.localMode ? "local" : this._space(),
            );
      } catch (error) {
        this._error(
          new Error("投递已永久删除，本机原件缓存清理尚未完成，请保留资料后重试"),
        );
      }
      const all = records.filter(isDelivery);
      const { tab, recordsOpen, localMode, selected } = this.data;
      const active = all.filter((r) => !r.deletedAt);
      const patch = {
        ...itemCounts(active),
        count: active.length,
        pending: this._client.pendingCount(),
        conflicts: this._client.conflicts().filter((c) =>
          !isSystemRecord(c) && !isSystemRecord(c.local)).length,
        pendingFiles: this._pendingFiles(active),
      };
      if (tab === "capture" || recordsOpen)
        Object.assign(patch, this._deliveryPatch(all));
      if (tab === "capture") Object.assign(patch, this._capturePatch(all));
      if (tab === "world") Object.assign(patch, this._worldPatch(worldView(all, this.data)));
      if (tab === "ddl") Object.assign(patch, this._ddlPatch(all));
      if (tab === "settings")
        patch.localCount = localMode ? active.length : this._localWorkspace().records()
          .filter((r) => isDelivery(r) && !r.deletedAt).length;
      if (selected) patch.selected = this._presentDetail(this._detail(selected.id));
      this._setChanged(patch);
    },
    _pendingFiles(active) {
      if (this.data.localMode || !this._library()) return 0;
      const ids = new Set(active.map((r) => r.id));
      return this._library().entries(null, this._space())
        .filter((e) => !e.remote && ids.has(e.packetId)).length;
    },
    _setChanged(patch) {
      // Quiet sync should not send entire lists across WeChat's render bridge.
      const changed = Object.fromEntries(Object.entries(patch).filter(([key, value]) =>
        typeof value === "object"
          ? JSON.stringify(value) !== JSON.stringify(this.data[key])
          : value !== this.data[key]));
      if (Object.keys(changed).length) this.setData(changed);
    },
    _localWorkspace() {
      return createLocalWorkspace(
        () => wx.getStorageSync(LOCAL),
        (value) => wx.setStorageSync(LOCAL, value),
      );
    },
    _space() {
      return this._connection ? spaceKey(this._connection) : "local";
    },
    sync() {
      return this._sync({ interactive: true, details: this.data.tab === "settings" });
    },
    async refreshWorld() {
      if (this.data.localMode || this.data.refreshingWorld) return;
      this.setData({ refreshingWorld: true });
      try {
        await this._sync({ interactive: true });
      } finally {
        this.setData({ refreshingWorld: false });
      }
    },
    _sync({ interactive = false, details = false } = {}) {
      if (this._syncing) return this._syncing;
      if (!this._client || this.data.localMode) return Promise.resolve(false);
      if (this.data.passwordChangeRequired) {
        if (interactive) this._acknowledge("请在设置中修改临时密码后同步");
        return Promise.resolve(false);
      }
      if (this.data.authExpired) {
        if (interactive) this._acknowledge("请在设置中重新登录账号");
        return Promise.resolve(false);
      }
      const wait = Math.ceil(((this._syncRetryAt || 0) - Date.now()) / 1000);
      if (this.data.offline || wait > 0) {
        if (interactive)
          this.setData({ syncStatus: this.data.offline
            ? "当前离线，修改已保留"
            : `请求较多，约 ${wait} 秒后恢复同步` });
        return Promise.resolve(false);
      }
      this._syncing = this._runSync({ interactive, details }).finally(() => {
        this._syncing = null;
      });
      return this._syncing;
    },
    _rememberRateLimit(error) {
      if (error.status !== 429 || (error.code && error.code !== "RATE_LIMIT")) return false;
      const seconds = Math.max(1, Math.min(60, error.retryAfterSeconds || 30));
      this._syncRetryAt = Date.now() + seconds * 1000;
      return true;
    },
    async _runSync({ interactive, details }) {
      const revision = this._client.revision?.();
      const jobs = this._jobs;
      let uploaded = false;
      let complete = false;
      let statusFailed = false;
      this.setData({ syncing: true });
      try {
        const result = await this._client.sync();
        this._epoch = result.epoch;
        const checkedAt = new Date();
        const time = [checkedAt.getHours(), checkedAt.getMinutes()]
          .map((part) => String(part).padStart(2, "0")).join(":");
        this._setChanged({
          capabilities: result.capabilities || {},
          syncStatus: result.conflicts
            ? "有同步冲突，本机副本已保留"
            : `${time} · 已同步卡片`,
          ...(interactive ? { error: "" } : {}),
        });
        try {
          uploaded = await this._uploadFiles(result.epoch, interactive);
        } catch (error) {
          this._rememberRateLimit(error);
          this.setData({ syncStatus: `卡片已同步，原件待上传：${error.message}` });
          if (interactive && (this.data.tab !== "capture" || error.status === 401)) this._error(error);
          return false;
        }
        try {
          const active = this._jobs?.some((job) =>
            job.pendingAction || ACTIVE_JOB_STATES.includes(job.state));
          if (!this.data.jobBusy && (active || interactive || Date.now() >= (this._nextJobPoll || 0))) {
            await this._pollJobs();
            this._nextJobPoll = Date.now() + 45000;
          }
          if (this.data.tab === "settings" && (details || !this.data.originalStorage))
            await this._refreshOriginalStorage();
          if (this.data.tab === "settings" && this.data.passwordAccounts &&
              (details || !this.data.accountDevices.length)) {
            const { devices } = await this._transport("GET", "/api/v4/devices");
            this.setData({
              accountDevices: devices.map((device) => ({
                ...device,
                lastSeenLabel: new Date(device.lastSeen).toLocaleString(),
              })),
            });
          }
        } catch (error) {
          this._rememberRateLimit(error);
          statusFailed = true;
          this.setData({ syncStatus: `卡片已同步，部分状态待刷新：${error.message}` });
        }
        complete = true;
        return true;
      } catch (error) {
        this._rememberRateLimit(error);
        this.setData({ syncStatus: `同步未完成：${error.message}` });
        if (interactive || error.status === 401) this._error(error);
        return false;
      } finally {
        this.setData({ syncing: false });
        if (!complete || revision === undefined || revision !== this._client.revision?.() ||
            jobs !== this._jobs || uploaded || this._refreshDirty)
          await this._queueRefresh();
        if (complete && !statusFailed && this.data.pendingFiles)
          this.setData({ syncStatus: "卡片已同步，仍有原件待上传" });
      }
    },
    syncQuietly() {
      if (this._client && !this.data.localMode && !this.data.connecting && !this.data.authExpired)
        return this._sync();
    },
    _syncCardChanges() {
      const running = this._syncing;
      if (!running) return this.syncQuietly();
      if (this._cardSyncFollowup === running) return;
      this._cardSyncFollowup = running;
      const client = this._client;
      // The current run may already be polling tasks after it drained the card queue.
      return running.then(() => {
        if (this._cardSyncFollowup === running) this._cardSyncFollowup = null;
        if (this._client === client && client.pendingCount() > 0)
          return this.syncQuietly();
      });
    },
    _isSystemPacket(id) {
      return isSystemRecord({ id }) || !!this._client?.isSystemId?.(id);
    },
    _record(id) {
      return this._client.records().find((r) => r.id === id && isDelivery(r));
    },
    _pollJobs() {
      if (!this._connection || !this._jobs) return;
      if (!this._pollingJobs) this._pollingJobs = this._updateJobs().finally(() => {
        this._pollingJobs = null;
      });
      return this._pollingJobs;
    },
    async _updateJobs() {
      try {
        const records = this._client.records().filter((row) => !isSystemRecord(row));
        const remoteTaskIds = new Set();
        if (this._reading) {
          const remote = await this._transport("GET", "/api/v4/tasks");
          const jobsById = new Map(this._jobs.map((job) => [job.id, job]));
          const jobs = [];
          let published = false;
          for (const task of remote.tasks.slice().reverse()) {
            if (this._isSystemPacket(task.packetId)) continue;
            remoteTaskIds.add(task.id);
            if (this.data.taskPreview?.taskId === task.id) this.setData({ taskPreview: task.state === "purged" ? null
              : { ...this.data.taskPreview, published: ["done", "partial"].includes(task.state) } });
            const old = jobsById.get(task.id);
            if (old) {
              if (["done", "partial"].includes(task.state) && old.state !== task.state) published = true;
              jobs.push({ ...old, ...task, protocol: 4, serverAccepted: true });
            }
            else
              jobs.push({
                ...task,
                protocol: 4,
                serverAccepted: true,
                request: { packetId: task.packetId, kind: task.kind || "organize", ...(task.itemId?{itemId:task.itemId}:{}) },
              });
          }
          if (published) await this._client.sync();
          this._saveJobs([...jobs, ...this._jobs.filter((job) => !remoteTaskIds.has(job.id))]);
        }
        for (const saved of this._jobs.slice()) {
          if (this._isSystemPacket(saved.packetId || saved.request?.packetId)) continue;
          if (saved.pendingAction) {
            const { action, ...request } = saved.pendingAction;
            if (["continue", "remaining"].includes(action)) this._requireMaterialConsent();
            let task;
            try {
              if (["continue", "accept-partial", "remaining"].includes(action))
                await this._reuploadTemporary(
                  saved.packetId || saved.request.packetId,
                );
              task = await this._transport(
                "POST",
                `/api/v4/tasks/${saved.id}/${action}`,
                request,
              );
            } catch (error) {
              if ([401, 403, 404, 409, 422, 426, 503].includes(error.status) ||
                  (error.status === 429 && !this._rememberRateLimit(error)))
                this._saveJobs(
                  this._jobs.map((j) =>
                    j.id === saved.id
                      ? { ...j, pendingAction: null, error: error.message }
                      : j,
                  ),
                );
              throw error;
            }
            if (action === "remaining") {
              const latest = this._jobs.map(j => j.id === saved.id
                ? { ...j, pendingAction: null, actions: j.actions?.filter(a => a !== "remaining") } : j);
              if (!latest.some(j => j.id === task.id)) latest.push({ ...task, request: { packetId: task.packetId, kind: "organize" } });
              this._saveJobs(latest);
              continue;
            }
            if (action === "purge" && this.data.taskPreview?.taskId === saved.id) this.setData({ taskPreview: null });
            this._saveJobs(
              this._jobs.map((j) =>
                j.id === saved.id ? { ...j, ...task, pendingAction: null } : j,
              ),
            );
            continue;
          }
          const record = records.find((r) => r.id === (saved.packetId || saved.request?.packetId));
          if (record && record.purged) {
            this._saveJobs(this._jobs.filter((j) => j.id !== saved.id));
            continue;
          }
          if (
            !["submitting", "queued", "running", "applying"].includes(saved.state)
          )
            continue;
          if (this._reading && saved.state !== "submitting" &&
              remoteTaskIds.has(saved.id)) continue;
          let job;
          try {
            if (saved.state === "submitting" && saved.protocol === 4) this._requireMaterialConsent();
            if (saved.state === "submitting" && saved.protocol === 4)
              await this._reuploadTemporary(saved.request.packetId);
            job =
              saved.state === "submitting"
                ? await this._transport(
                    "POST",
                    saved.protocol === 4 ? "/api/v4/tasks" : "/api/v2/jobs",
                    saved.request,
                  )
                : await this._transport(
                    "GET",
                    `${saved.protocol === 4 ? "/api/v4/tasks" : "/api/v2/jobs"}/${saved.id}`,
                  );
          } catch (error) {
            if ([400, 403, 404, 409, 413, 422, 503].includes(error.status) ||
                (error.status === 429 && !this._rememberRateLimit(error))) {
              this._saveJobs(
                this._jobs.map((j) =>
                  j.id === saved.id
                    ? { ...j, state: "error", error: error.message }
                    : j,
                ),
              );
              continue;
            }
            throw error;
          }
          this._saveJobs(
            this._jobs.map((j) => (j.id === saved.id ? { ...j, ...job, serverAccepted: true } : j)),
          );
          if (["done", "partial"].includes(job.state)) await this._client.sync();
        }
      } catch (error) {
        this._rememberRateLimit(error);
        throw error;
      }
    },
    resolveConflict(event) {
      const id = event.currentTarget.dataset.id;
      if (!this._record(id)) return;
      wx.showActionSheet({
        itemList: ["将本机内容另存一份", "采用服务器版本"],
        success: (result) => {
          if (result.tapIndex === 0) {
            try {
              this._client.keepLocalCopy(id);
              this._acknowledge("已将本机修改另存一份");
              this._refresh();
              this.syncQuietly();
            } catch (error) {
              this._error(error);
            }
          } else if (result.tapIndex === 1) {
            wx.showModal({
              title: "采用服务器版本？",
              content: "此操作会放弃这次冲突中保留的本机修改。",
              success: (answer) => {
                if (!answer.confirm) return;
                try {
                  this._client.acceptRemote(id);
                  this._acknowledge("已采用服务器版本");
                  this._refresh();
                } catch (error) {
                  this._error(error);
                }
              },
            });
          }
        },
      });
    },
  };
}

module.exports = { createSyncController };
