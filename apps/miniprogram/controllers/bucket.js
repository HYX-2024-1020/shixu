const { makeId } = require("../lib/sync-client");
const { sha256: originalHash } = require("../lib/originals");
const { KEY: FILES, createFileLibrary, createFileTransport } = require("../lib/files");
const { itemsFor } = require("../lib/world");
const { isDelivery, hasVisibleItems } = require("../lib/records");
const { captureKey, DRAFT, dateInfo } = require("./shared");

function createBucketController({ wx, Date }) {
  function formatBytes(value) {
    const bytes = Number(value) || 0;
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  return {
    _deliveryPatch(all) {
      const recordRows = all.filter(
        (row) => !!row.deletedAt === this.data.showDeleted,
      );
      const recordPage = Math.min(
        this.data.recordPage,
        Math.max(0, Math.ceil(recordRows.length / 30) - 1),
      );
      const rows = recordRows
        .sort((a, b) =>
          (b.data.capturedAt || "").localeCompare(a.data.capturedAt || ""),
        )
        .slice(recordPage * 30, (recordPage + 1) * 30)
        .map((row) => {
          const rawText = row.data.text || "",
            title = (
              rawText.split("\n")[0] ||
              (row.data.attachments || [])[0]?.name ||
              "文字投递"
            ).slice(0, 32),
            body = rawText.startsWith(title)
              ? rawText.slice(title.length).replace(/^\n+/, "")
              : rawText;
          return {
            id: row.id,
            text: rawText.slice(0, 600),
            body: body.slice(0, 600),
            title,
            date: row.data.captureDate || "",
            deleted: !!row.deletedAt,
            conflict: !!row.conflict,
            state: row.conflict ? "需处理冲突" : row.pending ? "待同步" : "已同步",
            summary: row.data.result?.summary || "",
            error: row.data.error || "",
            hasResult: hasVisibleItems(row.data),
            organizeJob: this._jobViews([this._organizeJob(row.id)].filter(Boolean))[0] || null,
            ...this._deliveryFiles(row),
          };
        });
      return { rows, recordPage, recordTotal: recordRows.length };
    },
    _capturePatch(all) {
      return {
        draftFiles: this._fileEntries(this._draftId).map((entry) => ({
          ...this._library().metadata(entry),
          sizeLabel: formatBytes(entry.size),
          volatile: !!entry.volatile,
        })),
        currentRows: all
          .filter((r) => r.id === this.data.currentCaptureId && !r.deletedAt)
          .map((r) => ({
            id: r.id,
            organized: !!r.data.result,
            hadCards: !!r.data.result?.items?.length,
            organizeJob: this._jobViews([this._organizeJob(r.id)].filter(Boolean))[0] || null,
            items: itemsFor([r]).filter((row) => !row.deleted).slice(0, 60).map(this._cardView),
            pendingOriginals: this._deliveryFiles(r).pendingOriginals,
          })),
      };
    },
    _library() {
      if (!wx.env || !wx.getFileSystemManager) return null;
      if (!this._files)
        this._files = createFileLibrary({
          read: () => wx.getStorageSync(FILES),
          write: (value) => wx.setStorageSync(FILES, value),
          fs: wx.getFileSystemManager(),
          root: `${wx.env.USER_DATA_PATH}/shixu-originals`,
        });
      return this._files;
    },
    _fileEntries(packetId, space) {
      if (!packetId || !this._library()) return [];
      if (space === undefined)
        space = packetId === this._draftId ? this._draftSpace() : this._space();
      const entries = this._library().entries(packetId, space);
      // A retained local copy and its remote import may share one original.
      return entries.filter(
        (e, i) => entries.findIndex((f) => f.id === e.id) === i,
      );
    },
    _deliveryFiles(row) {
      const attachments = (row.data.attachments || []).filter((file) => !file.deletedAt);
      const pending = this.data.localMode ? [] : this._fileEntries(row.id).filter((file) => !file.remote);
      const issue = this._deliveryIssues?.get(row.id);
      return {
        attachments,
        pendingOriginals: pending.length,
        temporaryOriginals: pending.some((file) => file.volatile),
        uploadIssue: issue?.upload,
        organizeIssue: issue?.organize,
      };
    },
    _setDeliveryIssue(id, stage, message) {
      this._deliveryIssues ||= new Map();
      this._deliveryIssues.set(id, { ...this._deliveryIssues.get(id), [stage]: message });
    },
    retryDeliveryUpload() {
      return this._sync({ interactive: true });
    },
    chooseFiles() {
      if (this.data.filesBusy) return;
      const count = 20 - this.data.draftFiles.length;
      if (!count) return this._error(Error("一次投递已选满 20 份原件"));
      if (!wx.chooseMessageFile) return this._error(Error("当前微信环境无法选择聊天文件"));
      this.setData({ filesBusy: true });
      wx.chooseMessageFile({
        count,
        type: "all",
        success: (answer) => this._collectFiles(answer.tempFiles),
        fail: (error) => {
          if (!/cancel/i.test(error?.errMsg || "")) this._error(Error("无法打开聊天文件，草稿已保留"));
        },
        complete: () => this.setData({ filesBusy: false }),
      });
    },
    chooseImages() {
      if (this.data.filesBusy) return;
      const count = Math.min(9, 20 - this.data.draftFiles.length);
      if (!count) return this._error(Error("一次投递已选满 20 份原件"));
      if (!wx.chooseMedia) return this._error(Error("当前微信环境无法打开相册或相机"));
      this.setData({ filesBusy: true });
      wx.chooseMedia({
        count,
        mediaType: ["image"],
        sourceType: ["album", "camera"],
        success: (answer) => this._collectFiles(answer.tempFiles),
        fail: (error) => {
          if (!/cancel/i.test(error?.errMsg || "")) this._error(Error("无法打开相册或相机，草稿已保留"));
        },
        complete: () => this.setData({ filesBusy: false }),
      });
    },
    _collectFiles(files) {
      if (!files?.length) return;
      try {
        if (!this._draftId) this._draftId = makeId();
        // Persist the owner ID before copying a temporary file to durable storage.
        wx.setStorageSync(this._draftKey(), {
          id: this._draftId,
          text: this.data.draft,
        });
        const library = this._library();
        if (!library) throw new Error("当前环境暂不支持原件保存");
        const failures = [];
        for (const file of files) {
          try {
            if (this._fileEntries(this._draftId).length >= 20)
              throw new Error("一次投递最多 20 份原件");
            library.add(file, this._draftId, this._draftSpace());
          } catch (error) {
            failures.push(error.message);
          }
        }
        this.setData({
          error: failures.length
            ? `${failures.length} 份原件未加入：${failures[0]}。可重选未加入的文件。`
            : "",
          notice: library
            .entries(this._draftId, this._draftSpace())
            .some((e) => e.volatile)
            ? "本机原件保存失败，仅本次会话可用；上传后请核对云端保存结果，关闭前另存副本"
            : "",
        });
      } catch (error) {
        this._error(error);
      }
      this._refresh();
    },
    removeDraftFile(event) {
      try {
        this._library().removeDraft(
          event.currentTarget.dataset.id,
          this._draftId,
          this._draftSpace(),
        );
        this._refresh();
        this._acknowledge("已从草稿移出附件");
      } catch (error) {
        this._error(error);
      }
    },
    async _uploadFiles(epoch, interactive) {
      const library = this._library();
      if (!library || this.data.filesBusy || !this.data.capabilities.attachments)
        return;
      const base = this._space();
      const packets = new Set(this._client.records()
        .filter((row) => isDelivery(row) && !row.deletedAt && !row.conflict).map((row) => row.id));
      const pending = library.entries(null, base).filter((entry) => !entry.remote && packets.has(entry.packetId));
      if (!pending.length) return;
      const transport = createFileTransport(
          this._connection.base,
          () => this._connection.token,
          wx,
          this._connection.protocolVersion || 2,
        );
      this.setData({ filesBusy: true });
      let uploadingPacketId;
      try {
        if (this._reading?.features?.submissionManifest) {
          let attached = false;
          for (const packetId of new Set(pending.map((e) => e.packetId))) {
            const row = this._record(packetId);
            if (!row || row.deletedAt || row.conflict) continue;
            uploadingPacketId = packetId;
            const entries = pending.filter((entry) => entry.packetId === packetId);
            const newFiles = entries.map((e) => ({
              id: e.id,
              name: e.name,
              type: e.type,
              size: e.size,
              hash: e.remote?.hash || originalHash(library.bytes(e)),
            }));
            const manifest = [
              ...(row.data.attachments || []).filter(
                (f) => !f.deletedAt && !newFiles.some((n) => n.id === f.id),
              ),
              ...newFiles,
            ];
            const key = `shixu:submission:${base}:${packetId}`;
            let saved = wx.getStorageSync(key);
            if (
              !saved ||
              JSON.stringify(saved.manifest) !== JSON.stringify(manifest)
            ) {
              saved = { id: makeId(), manifest, baseVersion: row.version };
              wx.setStorageSync(key, saved);
            }
            const submission = await this._transport(
              "POST",
              "/api/v4/submissions",
              {
                submissionId: saved.id,
                packetId,
                manifest,
                epoch,
                storageIntent: "retained",
              },
            );
            this.setData({ originalNotice: submission.warning });
            if (
              submission.mode === "temporary" &&
              entries.some((e) => e.volatile)
            ) {
              if (!interactive)
                throw Error("原件仅本次会话可用，请点「重试上传」确认临时整理，或先另存原件");
              const answer = await new Promise((resolve) =>
                wx.showModal({
                  title: "原件未保存",
                  content:
                    "本机保存失败且云端空间不足，只能临时整理；停止、失败或关闭后需重新选择原件。仍继续？",
                  success: resolve,
                  fail: () => resolve({ confirm: false }),
                }),
              );
              if (!answer.confirm)
                throw Error("已保留本次会话材料，请先另存原件后重试");
            }
            for (const entry of entries)
              await transport.uploadSubmission(
                saved.id,
                entry,
                library.bytes(entry),
              );
            try {
              await this._transport("POST", `/api/v4/submissions/${saved.id}/commit`, {
                manifestHash: submission.manifestHash,
                epoch,
                operation: {
                  opId: saved.id,
                  id: packetId,
                  type: "put",
                  baseVersion: saved.baseVersion,
                  data: { attachments: manifest },
                },
              });
            } catch (error) {
              if (error.code === "REVISION_CONFLICT" && error.current?.id === packetId &&
                  !error.current.deletedAt && !error.current.purged) {
                // The server rejected this operation before committing the upload.
                wx.setStorageSync(key, { ...saved, baseVersion: error.current.version });
              }
              throw error;
            }
            for (const entry of entries)
              library.markUploaded(
                entry,
                manifest.find((f) => f.id === entry.id),
              );
            wx.setStorageSync(key, null);
            attached = true;
          }
          if (attached) await this._client.sync();
          return attached;
        }
        let changed = false;
        for (const entry of pending) {
          const row = this._record(entry.packetId);
          if (!row || row.deletedAt || row.conflict) continue;
          uploadingPacketId = entry.packetId;
          const result = await transport.upload(
            entry,
            library.bytes(entry),
            epoch,
          );
          const confirmed = library.confirmation(entry, result.file);
          // Queue the reference durably before marking the transfer acknowledged.
          const latest = this._record(entry.packetId);
          if (!latest || latest.deletedAt || latest.conflict)
            throw new Error("投递状态已变化，原件上传结果保留，恢复或核对后重试");
          this._client.put(entry.packetId, {
            attachments: [
              ...(latest.data.attachments || []).filter((f) => f.id !== entry.id),
              confirmed,
            ],
          });
          library.markUploaded(entry, confirmed);
          changed = true;
        }
        if (changed) await this._client.sync();
        return changed;
      } catch (error) {
        if (uploadingPacketId) this._setDeliveryIssue(uploadingPacketId, "upload", error.message);
        throw error;
      } finally {
        this.setData({ filesBusy: false });
      }
    },
    _draftKey() {
      return this._connection?.protocolVersion === 3
        ? DRAFT + ":" + this._space()
        : DRAFT;
    },
    _draftSpace() {
      return this._connection?.protocolVersion === 3
        ? "draft:" + this._space()
        : "draft";
    },
    _loadDraft() {
      const saved = wx.getStorageSync(this._draftKey());
      this._draftId = saved && typeof saved === "object" ? saved.id : null;
      this._syncRetryAt = 0;
      this._nextJobPoll = 0;
      this._originalViewGeneration = (this._originalViewGeneration || 0) + 1;
      this._deliveryIssues = new Map();
      this.setData({
        draft: typeof saved === "string" ? saved : saved?.text || "",
        currentCaptureId: wx.getStorageSync(captureKey(this._space())) || "",
        captureResultAnchor: "",
        originalStorage: null,
        originalNotice: "",
        originalActionFeedback: null,
        expandedCardId: "",
        expandedId: "",
        syncStatus: "",
        draftFiles: [],
        selected: null,
        originalPreview: null,
        chatInput: "",
      });
    },
    onDraft(event) {
      const draft = event.detail.value;
      if (!this._draftId) this._draftId = makeId();
      try {
        wx.setStorageSync(this._draftKey(), { id: this._draftId, text: draft });
        this.setData({ draft, error: "", notice: "", captureResultAnchor: "" });
      } catch (_) {
        this.setData({
          draft,
          captureResultAnchor: "",
          error: "草稿保存失败，请先复制保留文字，再释放存储空间",
        });
      }
    },
    toggleDeleted() {
      this.setData({ showDeleted: !this.data.showDeleted, recordPage: 0 });
      this._refresh();
    },
    expand(event) {
      const id = event.currentTarget.dataset.id;
      this.setData({ expandedId: this.data.expandedId === id ? "" : id });
    },
    submit() {
      if (this.data.connecting) {
        wx.showToast({ title: "正在激活，请稍后投递", icon: "none" });
        return;
      }
      if (
        this.data.filesBusy ||
        (!this.data.draft.trim() && !this.data.draftFiles.length)
      )
        return;
      if (!this._client) {
        this.setData({
          tab: "settings",
          notice: "草稿已保留，请先连接自己的同步服务",
        });
        return;
      }
      try {
        const text = this.data.draft;
        const id = this._draftId || this._client.newId();
        this._draftId = id;
        const originals = this._fileEntries(id);
        if (this._library())
          this._library().assign(
            id,
            this.data.localMode ? "local" : this._space(),
            this._draftSpace(),
          );
        this._client.put(id, {
          id,
          text,
          ...dateInfo(new Date()),
          sources: text.trim() ? [{ id: "input", name: "随手输入", text }] : [],
          attachments: this.data.localMode
            ? originals.map((e) => this._library().metadata(e))
            : [],
          status: "pending",
          result: null,
          error: "",
          doneIds: [],
        });
        // Queue persistence happens before clearing the draft.
        wx.setStorageSync(this._draftKey(), "");
        this._draftId = null;
        this.setData({
          draft: "",
          currentCaptureId: id,
          notice: "",
          skinMessage: this.data.activeSkin.feeding,
          skinAnimating: true,
        });
        try {
          wx.setStorageSync(captureKey(this._space()), id);
        } catch {
          // The capture is already durable; this only restores its position.
        }
        this.feedSkin();
        this._refresh();
        this.setData({ captureResultAnchor: "" }, () => {
          if (
            this.data.tab === "capture" &&
            this.data.currentCaptureId === id
          )
            this.setData({ captureResultAnchor: "capture-result" });
        });
        this.syncQuietly();
      } catch (error) {
        this._error(error);
      }
    },
    toggleRecords() {
      this.setData({ recordsOpen: !this.data.recordsOpen, error: "", notice: "" });
    },
    recordPage(event) {
      const next =
        this.data.recordPage + Number(event.currentTarget.dataset.step);
      if (next < 0 || next * 30 >= this.data.recordTotal) return;
      this.setData({ recordPage: next });
      this._refresh();
    },
    purgePacket(event) {
      const id = event.currentTarget.dataset.id;
      wx.showModal({
        title: "永久删除整次投递？",
        content: "此投递的原文、事项和补充都将被删除，无法撤销。",
        success: (answer) => {
          if (!answer.confirm) return;
          try {
            if (!this._record(id)) return;
            this._client.purge(id);
            this._acknowledge("投递已永久删除");
            this._refresh();
            this.syncQuietly();
          } catch (error) {
            this._error(error);
          }
        },
      });
    },
    showDelivery(event) {
      const id = event.currentTarget.dataset.id;
      this._showTab("capture", { recordsOpen: false, currentCaptureId: id, captureResultAnchor: "" });
      this.setData({ captureResultAnchor: "capture-result" });
    },
    remove(event) {
      try {
        const id = event.currentTarget.dataset.id;
        if (!this._record(id)) return;
        this._client.remove(id);
        this._acknowledge("投递已移入最近删除");
        this._refresh();
        this.syncQuietly();
      } catch (error) {
        this._error(error);
      }
    },
    restore(event) {
      try {
        const id = event.currentTarget.dataset.id;
        if (!this._record(id)) return;
        this._client.restore(id);
        this._acknowledge("投递及事项已恢复");
        this._refresh();
        this.syncQuietly();
      } catch (error) {
        this._error(error);
      }
    },
  };
}

module.exports = { createBucketController };
