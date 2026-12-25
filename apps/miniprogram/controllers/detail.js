const { makeId } = require("../lib/sync-client");
const { KINDS, localDay, itemsFor, statePatch } = require("../lib/world");
const {
  parseDeadline,
  absoluteItem,
  setDeadline,
  readingView,
  processingView,
  sourceLocation,
} = require("../lib/generated/desktop");

function createDetailController({ wx, Date }) {
  return {
    _presentDetail(row) {
      if (!row) return null;
      const { meta, search, ...view } = row;
      const sourceText = row.sourceText.slice(0, 20000);
      // Only omit the built-in copy of the input. Other sources carry their own names.
      const sources = row.sources
        .filter((source) => source.id !== "input" || source.text !== row.sourceText)
        .slice(0, 10)
        .map((source) => ({ ...source, text: (source.text || "").slice(0, 2000) }));
      return {
        ...view,
        sourceText,
        sources,
        additions: row.additions
          .slice(-20)
          .map((a) => ({ ...a, text: a.text.slice(0, 2000) })),
        chat: row.chat.slice(-16),
        history: row.history.slice(-20).map((h) => ({
          ...h,
          before: String(h.before || "").slice(0, 1000),
          after: String(h.after || "").slice(0, 1000),
        })),
      };
    },
    _detail(id) {
      const row = itemsFor(this._client.records()).find((r) => r.id === id);
      if (!row) return null;
      const record = this._record(row.packetId),
        p = record.data;
      return {
        ...row,
        sourceText: p.text || "",
        sources: p.sources || [],
        reading: readingView(p.readingCoverage),
        processing: processingView(p.processingCoverage),
        attachments: (p.attachments || []).filter((file) => !file.deletedAt),
        evidence: (row.item.evidence || []).map((e) => ({
          ...e,
          name:
            sourceLocation(p.readingCoverage, e.sourceId) ||
            ((p.sources || []).find((s) => s.id === e.sourceId) || {}).name ||
            e.sourceId,
        })),
        facts: row.item.facts || [],
        nextSteps: row.item.nextSteps || [],
        uncertainties: row.item.uncertainties || [],
        additions: row.meta.additions || [],
        history: row.meta.history || [],
        chat: row.meta.chat || [],
        checked: (row.meta.checkins || []).includes(localDay()),
      };
    },
    openMaterials(event) {
      this.openItem(event);
      if (this.data.selected?.id === event.currentTarget.dataset.id)
        this.jumpToMaterials();
    },
    jumpToMaterials() {
      this.setData({ detailAnchor: "" }, () =>
        this.setData({ detailAnchor: "detail-materials" }),
      );
    },
    openItem(event) {
      if (this._blockDragTap()) return;
      const selected = this._presentDetail(this._detail(event.currentTarget.dataset.id));
      if (!selected) return this._error(Error("事项已更新，请刷新后再试"));
      this.setData({
        selected,
        editing: false,
        addition: "",
        chatInput: "",
        detailAnchor: "",
        detailScrollTop: 0,
        error: "",
        notice: "",
      });
    },
    closeItem() {
      this.setData({ selected: null, editing: false });
    },
    _editFields(row) {
      return {
        editing: true,
        editTitle: row.item.title,
        editSummary: row.item.summary || "",
        editGroup: row.group,
        editDate: row.startDate ? row.timeLabel.replace(" → ", " 至 ") : row.date,
        editTime: row.startDate ? "" : row.time,
        editKind: Object.keys(KINDS).indexOf(row.kind),
      };
    },
    _beginEditState(row) {
      const fields = this._editFields(row);
      this._editingBaseline = { fields, item: JSON.stringify(row.item), group: row.group, id: row.id };
      return fields;
    },
    beginEdit() {
      const row = this.data.selected;
      if (row && !row.deleted)
        this.setData({ ...this._beginEditState(row), error: "", notice: "", detailAnchor: "", detailScrollTop: 0 });
    },
    onEdit(event) {
      const field = event.currentTarget.dataset.field;
      if (
        [
          "editTitle",
          "editSummary",
          "editGroup",
          "editDate",
          "editTime",
          "addition",
          "manualTitle",
          "chatInput",
        ].includes(field)
      )
        this.setData({ [field]: event.detail.value });
    },
    onEditKind(event) {
      this.setData({ editKind: Number(event.detail.value) });
    },
    cancelEdit() {
      this.setData({ editing: false, error: "", notice: "" });
    },
    saveEdit() {
      try {
        const row = this._detail(this.data.selected?.id);
        if (!row || row.deleted) throw Error("事项已更新，请重新打开");
        const record = this._record(row.packetId),
          title = this.data.editTitle.trim(),
          group = this.data.editGroup.trim(),
          baseline = this._editingBaseline?.id === row.id ? this._editingBaseline : null;
        if (baseline && (baseline.item !== JSON.stringify(row.item) || baseline.group !== row.group))
          throw Error("事项已在另一处更新。请复制未保存的文字，再取消并重新编辑");
        if (!title || title.length > 150) throw Error("标题应为 1 至 150 字");
        const kind = Object.keys(KINDS)[this.data.editKind];
        if (!kind) throw Error("请选择事项类型");
        const date = this.data.editDate.trim(),
          time = this.data.editTime.trim(),
          initial = baseline?.fields || this._editFields(row),
          dateChanged = date !== initial.editDate || time !== initial.editTime;
        if (dateChanged && time && !date) throw Error("填写时刻时也请填写截止日期");
        const previous = record.data.result.items[row.index];
        const fields = absoluteItem(
          { ...previous, title, summary: this.data.editSummary.trim(), kind }, localDay(),
        );
        let next = { ...previous, title: fields.title, summary: fields.summary, kind };
        if (dateChanged) {
          const due = date ? parseDeadline(date, localDay(), time) : null;
          if (date && !due) throw Error("没能识别截止时间，请核对日期或时刻");
          next = setDeadline(next, due, record.data.captureDate);
        }
        const history = [
          ...(row.meta.history || []),
          ...["title", "summary", "kind", "due"]
            .filter(
              (field) =>
                JSON.stringify(next[field]) !== JSON.stringify(previous[field]),
            )
            .map((field) => ({
              at: new Date().toISOString(),
              field,
              before: JSON.stringify(previous[field]),
              after: JSON.stringify(next[field]),
              source: "手动编辑",
            })),
        ];
        const result = {
          ...record.data.result,
          items: record.data.result.items.map((item, i) =>
            i === row.index ? next : item,
          ),
        };
        if (JSON.stringify(previous) === JSON.stringify(next) && group === row.group) {
          this.cancelEdit();
          this._acknowledge("事项没有改动");
          return;
        }
        const patch = statePatch(record.data, row, {
          group,
          history,
          corrected: true,
        });
        this._client.put(row.packetId, { ...patch, result });
        this.setData({ editing: false });
        this._refresh();
        this._syncCardChanges();
        this._acknowledge("修改已保存");
      } catch (error) {
        this._error(error);
      }
    },
    addNote() {
      try {
        const row = this._detail(this.data.selected.id),
          text = this.data.addition.trim();
        if (!text) throw Error("请先写下补充内容");
        this._changeItem(row.id, {
          additions: [
            ...(row.meta.additions || []),
            { id: makeId(), text, at: new Date().toISOString() },
          ],
        });
        this.setData({ addition: "" });
        this._acknowledge("补充已保存");
      } catch (error) {
        this._error(error);
      }
    },
    copySource() {
      if (this.data.selected) this._copyText(this._record(this.data.selected.packetId)?.data?.text);
    },
    copyRecord(event) {
      const row = this._record(event.currentTarget.dataset.id);
      if (row) this._copyText(row.data?.text);
    },
    _copyText(text) {
      if (!text?.trim()) return this._error(Error("没有可复制的文字"));
      if (!wx.setClipboardData) return this._error(Error("当前微信环境无法访问剪贴板"));
      wx.setClipboardData({
        data: text,
        fail: () => this._error(Error("未能复制，请长按文字手动复制")),
      });
    },
    chatWithItem() {
      const row = this.data.selected,
        text = this.data.chatInput.trim();
      if (row && text) return this._startJob("chat", row.packetId, row.id, text);
    },
  };
}

module.exports = { createDetailController };
