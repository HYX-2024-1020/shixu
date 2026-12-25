const { makeId } = require("../lib/sync-client");
const { localDay, itemsFor, worldView, statePatch } = require("../lib/world");
const {
  mergeCardOrder,
  deadlineCountdown,
  deadlineTone,
  parseDeadline,
  absoluteItem,
  habitCheckin,
} = require("../lib/generated/desktop");
const { ddlLists } = require("../lib/touch-order");
const { FILTERS, dateInfo } = require("./shared");

function createWorldController({ wx, Date, setTimeout, clearTimeout }) {
  return {
    _ddlPatch(records) {
      const clock = new Date();
      const day = `${clock.getFullYear()}-${String(clock.getMonth() + 1).padStart(2, "0")}-${String(clock.getDate()).padStart(2, "0")}`;
      const clockText = `${String(clock.getHours()).padStart(2, "0")}:${String(clock.getMinutes()).padStart(2, "0")}`;
      const ddl = ddlLists(
        itemsFor(records),
        day,
        clockText,
        this.data.ddlDays[this.data.ddlIndex],
      );
      for (const [urgency, rows] of Object.entries(ddl)) {
        for (const row of rows) row.urgency = urgency;
      }
      const ddlCard = (row, index) => {
        const card = this._cardView(row, index);
        const countdown = deadlineCountdown(
          card.date || "",
          day,
          card.time || "",
          clockText,
          !!card.done,
        );
        return {
          ...card,
          deadlineTone: deadlineTone(card.date || "", day, !!card.done),
          countdown: countdown.label,
          countdownStatus: countdown.status,
        };
      };
      return {
        ddlOverdue: ddl.overdue.slice(0, this.data.ddlLimit).map(ddlCard),
        ddlUnsure: ddl.unsure.slice(0, this.data.ddlLimit).map(ddlCard),
        ddlDone: ddl.done.slice(0, this.data.ddlLimit).map(ddlCard),
        ddlSections: [
          {
            title: "今天截止",
            rows: ddl.today.slice(0, this.data.ddlLimit).map(ddlCard),
          },
          {
            title: `未来 ${this.data.ddlDays[this.data.ddlIndex]} 天`,
            rows: ddl.soon.slice(0, this.data.ddlLimit).map(ddlCard),
          },
          {
            title: `${this.data.ddlDays[this.data.ddlIndex]} 天之后`,
            rows: ddl.later.slice(0, this.data.ddlLimit).map(ddlCard),
          },
        ].flatMap((section) =>
          [...new Set(section.rows.map((row) => row.date))].map((date) => ({
            title: `${section.title} · ${date || "日期待确认"}`,
            rows: section.rows.filter((row) => row.date === date),
          })),
        ),
        ddlCount:
          ddl.overdue.length +
          ddl.today.length +
          ddl.soon.length +
          ddl.later.length +
          ddl.unsure.length,
        ddlToday: ddl.today.length,
        ddlHasMore: Object.values(ddl).some(
          (rows) => rows.length > this.data.ddlLimit,
        ),
        ddlOverdueTotal: ddl.overdue.length,
        ddlUnsureTotal: ddl.unsure.length,
        ddlDoneTotal: ddl.done.length,
      };
    },
    _worldPatch(view) {
      return {
        groupChoices: ["全部分组", ...view.groups],
        groupIndex: view.groups.indexOf(this.data.group) + 1,
        categories: view.categories,
        items: view.items.map(this._cardView),
        sections: this.data.grouped ? view.sections.map((section) => ({
          ...section,
          items: section.items.map(this._cardView),
        })) : [],
        matched: view.matched,
        itemCount: view.total,
        activeCount: view.active,
        doneCount: view.done,
        groups: view.groups,
        filterActive: !!(
          this.data.query.trim() ||
          this.data.kind !== "all" ||
          this.data.dateFilter !== "all" ||
          this.data.starOnly ||
          this.data.group
        ),
      };
    },
    _refreshWorld() {
      if (!this._client) return;
      this._setChanged(this._worldPatch(worldView(this._client.records(), this.data)));
    },
    _cardView(row, index = 0) {
      const { item, meta, search, ...view } = row;
      const now = new Date();
      const countdown = deadlineCountdown(
        row.date || "",
        localDay(),
        row.time || "",
        `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`,
        !!row.done,
      );
      return {
        ...view,
        shadowIndex: index % 3,
        compactTimeLabel: (row.timeLabel || "").replace(
          new RegExp(`${now.getFullYear()}-`, "g"),
          "",
        ),
        countdown: countdown.label,
        countdownStatus: countdown.status,
        title: row.title.slice(0, 150),
        summary: row.summary,
      };
    },
    selectCardCategory(event) {
      const kind = event.currentTarget.dataset.kind;
      const kindIndex = this.data.kindKeys.indexOf(kind);
      if (kindIndex < 0) return;
      this.setData({ kind, kindIndex, expandedCardId: "", limit: 60 });
      this._refresh();
    },
    onCardAction(event) {
      if (this._drag || (this._dragJustEndedAt && Date.now() - this._dragJustEndedAt < 350)) return;
      const { action, id } = event.currentTarget.dataset;
      if (action === "toggleCard") {
        this.onCardActionStart();
        return this.toggleCard(event);
      }
      const allowed = [
        "toggleStar",
        "toggleDone",
        "openItem",
        "openMaterials",
        "confirmRemoveItem",
        "restoreItem",
        "verifyDdl",
      ];
      if (!allowed.includes(action)) return;
      const row = this._detail(id);
      if (
        !row ||
        (row.deleted &&
          ["toggleStar", "toggleDone", "confirmRemoveItem"].includes(action))
      )
        return;
      this.onCardActionStart();
      return this[action](event);
    },
    toggleCard(event) {
      if (this._blockDragTap()) return;
      const id = event.currentTarget.dataset.id;
      this.setData({ expandedCardId: this.data.expandedCardId === id ? "" : id });
    },
    loadMoreDdl() {
      this.setData({ ddlLimit: this.data.ddlLimit + 60 });
      this._refresh();
    },
    setDdlWindow(event) {
      this.setData({
        ddlIndex: Math.max(0, Math.min(4, Number(event.detail.value))),
      });
      this._refresh();
    },
    previewDdlWindow(event) {
      this.setData({
        ddlIndex: Math.max(0, Math.min(4, Number(event.detail.value))),
      });
    },
    chooseDdlWindow(event) {
      this.setDdlWindow({ detail: { value: event.currentTarget.dataset.index } });
    },
    toggleDdl(event) {
      const field = event.currentTarget.dataset.field;
      if (
        ["ddlShowOverdue", "ddlShowUnsure", "ddlShowDone", "ddlAddOpen"].includes(
          field,
        )
      )
        this.setData({ [field]: !this.data[field] });
    },
    onDdlField(event) {
      const field = event.currentTarget.dataset.field;
      if (["ddlTitle", "ddlDate", "ddlTime", "ddlRequirements"].includes(field))
        this.setData({ [field]: event.detail.value });
    },
    verifyDdl(event) {
      if (this._drag || this._completionLock) return;
      try {
        const row = this._presentDetail(
          this._detail(event.currentTarget.dataset.id),
        );
        if (!row || row.deleted) throw Error("事项已更新，请重新打开");
        this.setData({
          selected: row,
          addition: "",
          error: "",
          notice: "",
          detailAnchor: "",
          detailScrollTop: 0,
          ...this._beginEditState(row),
        });
      } catch (error) {
        this._error(error);
      }
    },
    addDdl() {
      try {
        const title = this.data.ddlTitle.trim();
        if (!title) throw new Error("请填写事项标题");
        const date = this.data.ddlDate.trim(), time = this.data.ddlTime.trim();
        if (time && !date) throw Error("填写时刻时也请填写截止日期");
        let due = null;
        if (date) {
          try {
            due = parseDeadline(date, localDay(), time);
          } catch (error) {
            if (time) throw error;
          }
        }
        if (time && !due) throw Error("没能识别截止时间，请核对日期或时刻");
        const id = makeId(),
          itemId = makeId(),
          text = `${title}；截止 ${this.data.ddlDate} ${this.data.ddlTime}；${this.data.ddlRequirements}`;
        const item = absoluteItem(
          {
            kind: "task",
            title,
            summary: this.data.ddlRequirements.trim(),
            facts: [],
            nextSteps: [],
            uncertainties: due ? [] : [`时间待确认：${this.data.ddlDate}`],
            due,
            evidence: [{ sourceId: "manual", quote: text }],
            sourceIds: ["manual"],
          },
          localDay(),
        );
        this._client.put(id, {
          id,
          text,
          sources: [{ id: "manual", name: "我的补充", text }],
          attachments: [],
          ...dateInfo(new Date()),

          status: "ready",
          result: { summary: "手动补充 DDL", items: [item], warnings: [] },
          itemIds: [itemId],
          itemState: { [itemId]: { origin: "manual", corrected: true } },
          doneIds: [],
          error: "",
        });
        this.setData({
          ddlTitle: "",
          ddlDate: "",
          ddlTime: "",
          ddlRequirements: "",
          ddlAddOpen: false,
        });
        this._refresh();
        this.syncQuietly();
        this._acknowledge(due ? "DDL 已添加" : "DDL 已添加，日期待确认");
      } catch (error) {
        this._error(error);
      }
    },
    onQuery(event) {
      clearTimeout(this._queryTimer);
      this.setData({ query: event.detail.value, limit: 60 });
      this._queryTimer = setTimeout(() => {
        this._queryTimer = null;
        this._refreshWorld();
      }, 160);
    },
    clearSearch() {
      clearTimeout(this._queryTimer);
      this._queryTimer = null;
      this.setData({ query: "", limit: 60 });
      this._refreshWorld();
    },
    resetWorldFilters() {
      clearTimeout(this._queryTimer);
      this._queryTimer = null;
      this.setData({
        query: "",
        kind: "all",
        kindIndex: 0,
        dateFilter: "all",
        dateIndex: 0,
        starOnly: false,
        group: "",
        limit: 60,
        filtersOpen: false,
        expandedCardId: "",
      });
      this._refreshWorld();
    },
    chooseScope(event) {
      const scope = ["active", "done", "trash"][Number(event.detail.value)];
      if (scope) this.setScope({ currentTarget: { dataset: { scope } } });
    },
    chooseGroup(event) {
      const index = Number(event.detail.value);
      if (!Number.isInteger(index) || index < 0 || index >= this.data.groupChoices.length) return;
      this.setData({ group: index === 0 ? "" : this.data.groupChoices[index], limit: 60 });
      this._refreshWorld();
    },
    setScope(event) {
      const scope = event.currentTarget.dataset.scope;
      if (!["active", "done", "trash"].includes(scope)) return;
      this.setData({
        scope,
        scopeIndex: ["active", "done", "trash"].indexOf(scope),
        kind: "all",
        kindIndex: 0,
        group: "",
        expandedCardId: "",
        limit: 60,
      });
      this._refresh();
    },
    toggleFilters() {
      this.setData({ filtersOpen: !this.data.filtersOpen });
    },
    setKind(event) {
      const i = Number(event.detail.value);
      this.setData({ kindIndex: i, kind: this.data.kindKeys[i], limit: 60 });
      this._refreshWorld();
    },
    setSort(event) {
      const i = Number(event.detail.value),
        sort = this.data.sortKeys[i];
      try {
        wx.setStorageSync(FILTERS, { sort });
        this.setData({ sortIndex: i, sort });
        this._refreshWorld();
      } catch (error) {
        this._error(error);
      }
    },
    setDate(event) {
      const i = Number(event.detail.value);
      this.setData({
        dateIndex: i,
        dateFilter: this.data.dateKeys[i],
        limit: 60,
      });
      this._refreshWorld();
    },
    toggleStarFilter() {
      this.setData({ starOnly: !this.data.starOnly, limit: 60 });
      this._refreshWorld();
    },
    toggleGrouped() {
      this.setData({ grouped: !this.data.grouped });
      this._refreshWorld();
    },
    setGroup(event) {
      this.setData({ group: event.currentTarget.dataset.group, limit: 60 });
      this._refresh();
    },
    loadMore() {
      this.setData({ limit: this.data.limit + 60 });
      this._refresh();
    },
    _changeItem(id, changes, deferRefresh = false) {
      const row = itemsFor(this._client.records()).find((r) => r.id === id);
      if (!row || row.packetDeleted) throw new Error("请先恢复整次投递");
      const patch = statePatch(this._record(row.packetId).data, row, changes);
      this._client.put(row.packetId, patch);
      if (
        this.data.selected &&
        this.data.selected.id === id &&
        patch.itemIds[row.index] !== id
      )
        this.setData({
          selected: { ...this.data.selected, id: patch.itemIds[row.index] },
        });
      if (!deferRefresh) this._refresh();
      this._syncCardChanges();
    },
    async toggleDone(event) {
      if (this._blockDragTap()) return;
      if (this._completionLock) return;
      this._completionLock = true;
      try {
        const row = this._detail(event.currentTarget.dataset.id);
        if (!row || row.deleted) return;
        // Persist first: a missed animation or interrupted page must not lose the action.
        this._changeItem(
          row.id,
          row.kind === "habit"
            ? habitCheckin(row.meta, localDay())
            : {
                status: row.done ? "active" : "done",
                completedAt: row.done ? "" : new Date().toISOString(),
              },
          true,
        );
        this.setData({ checkingId: row.id });
        await new Promise((resolve) => setTimeout(resolve, 180));
        if (row.kind !== "habit" && !this.data.selected && this.data.tab !== "capture") {
          this.setData({ leavingId: row.id });
          await new Promise((resolve) => setTimeout(resolve, 160));
        }
        this._acknowledge(row.kind === "habit"
          ? row.checked ? "已撤销今日打卡" : "今日打卡已记录"
          : row.done ? "已移回待处理" : "已标记完成");
      } catch (error) {
        this._error(error);
      } finally {
        this.setData({ checkingId: "", leavingId: "" });
        this._completionLock = false;
        this._refresh();
      }
    },
    toggleStar(event) {
      if (this._blockDragTap()) return;
      try {
        const row = this._detail(event.currentTarget.dataset.id);
        if (!row || row.deleted) throw Error("事项已更新，请刷新后再试");
        this._changeItem(row.id, { starred: !row.starred });
        this._acknowledge(row.starred ? "已取消星标" : "已添加星标");
      } catch (error) {
        this._error(error);
      }
    },
    togglePin(event) {
      try {
        const row = this._detail(event.currentTarget.dataset.id);
        if (this._blockDragTap()) return;
        wx.setStorageSync(FILTERS, { sort: "priority" });
        this.setData({ sort: "priority", sortIndex: 0 });
        this._changeItem(row.id, { pinned: !row.pinned });
        this.setData({
          error: "",
          notice: row.pinned ? "已取消置顶" : "已置顶，世界已切换为优先处理",
        });
      } catch (error) {
        this._error(error);
      }
    },
    progressItem(event) {
      try {
        const row = this._detail(event.currentTarget.dataset.id);
        this._changeItem(row.id, {
          status: row.progress ? "active" : "progress",
        });
      } catch (error) {
        this._error(error);
      }
    },
    confirmRemoveItem(event) {
      if (this._blockDragTap()) return;
      wx.showModal({
        title: "将这项移入最近删除？",
        content: "可以在世界的最近删除中恢复，原文及其他事项会保留。",
        success: (answer) => {
          if (answer.confirm) this.removeItem(event);
        },
      });
    },
    removeItem(event) {
      try {
        this._changeItem(event.currentTarget.dataset.id, {
          deletedAt: new Date().toISOString(),
        });
        this.closeItem();
        this._acknowledge("已移入最近删除");
      } catch (error) {
        this._error(error);
      }
    },
    restoreItem(event) {
      try {
        const row = this._detail(event.currentTarget.dataset.id);
        if (row.packetDeleted) this._client.restore(row.packetId);
        else this._changeItem(row.id, { deletedAt: "" });
        this._acknowledge(row.packetDeleted ? "整次投递已恢复" : "事项已恢复");
        this._refresh();
        this._syncCardChanges();
      } catch (error) {
        this._error(error);
      }
    },
    checkin(event) {
      return this.toggleDone(event);
    },
    purgeItem(event) {
      const id = event.currentTarget.dataset.id,
        row = this._detail(id);
      if (!row || !row.deleted) return;
      wx.showModal({
        title: "永久删除这张事项卡片？",
        content:
          "无法撤销。整次投递的原文和其他事项仍保留；删除整次投递请在投递记录中操作。",
        success: (answer) => {
          if (!answer.confirm) return;
          try {
            if (row.packetDeleted)
              throw new Error("请在投递记录中恢复整次投递后单独删除卡片");
            this._changeItem(id, { purgedAt: new Date().toISOString() });
            this.closeItem();
          } catch (error) {
            this._error(error);
          }
        },
      });
    },
    moveItem(event) {
      try {
        const id = event.currentTarget.dataset.id,
          direction = Number(event.currentTarget.dataset.direction);
        const full = worldView(this._client.records(), {
          scope: this.data.scope,
          sort: "custom",
          limit: Number.MAX_SAFE_INTEGER,
        }).items;
        const visible = worldView(this._client.records(), {
          ...this.data,
          sort: "custom",
          limit: Number.MAX_SAFE_INTEGER,
        }).items;
        const row = visible.find((r) => r.id === id),
          siblings = this.data.grouped
            ? visible.filter((r) => r.group === row.group)
            : visible;
        const index = siblings.findIndex((r) => r.id === id),
          target = index + direction;
        if (target < 0 || target >= siblings.length) return;
        [siblings[index], siblings[target]] = [siblings[target], siblings[index]];
        // mergeCardOrder needs the original visible slots, independent of the reordered copy.
        const reordered = mergeCardOrder(
          full.map((r) => r.id),
          full
            .filter((r) => siblings.some((s) => s.id === r.id))
            .map((r) => r.id),
          siblings.map((r) => r.id),
        );
        const packetPatches = new Map();
        reordered.forEach((itemId, order) => {
          const moved = full.find((r) => r.id === itemId),
            previous = packetPatches.get(moved.packetId) || {},
            packet = this._record(moved.packetId).data;
          const patch = statePatch(
            {
              ...packet,
              ...previous,
              itemState: { ...packet.itemState, ...previous.itemState },
            },
            moved,
            { order },
          );
          packetPatches.set(moved.packetId, {
            ...patch,
            itemState: { ...previous.itemState, ...patch.itemState },
          });
        });
        for (const [packetId, patch] of packetPatches)
          this._client.put(packetId, patch);
        this.setData({ sort: "custom", sortIndex: 4 });
        wx.setStorageSync(FILTERS, { sort: "custom" });
        this._refresh();
        this.syncQuietly();
      } catch (error) {
        this._refresh();
        this._error(error);
      }
    },
    createManual(event) {
      const id = event.currentTarget.dataset.id;
      wx.showModal({
        title: "手动记成事项",
        editable: true,
        placeholderText: "输入事项标题",
        success: (answer) => {
          if (!answer.confirm) return;
          if (!answer.content?.trim()) return this._error(Error("请填写事项标题"));
          try {
            const row = this._record(id);
            if (!row || row.deletedAt) throw new Error("请先恢复投递");
            const item = {
              kind: "task",
              title: answer.content.trim().slice(0, 150),
              summary: row.data.text,
              facts: [],
              nextSteps: [],
              uncertainties: [],
              evidence: [],
              sourceIds: (row.data.sources || []).map((s) => s.id),
              due: null,
            };
            const result = row.data.result || {
                summary: "手动记录",
                items: [],
                warnings: [],
              },
              itemId = makeId();
            this._client.put(id, {
              result: { ...result, items: [...result.items, item] },
              itemIds: [
                ...(row.data.itemIds ||
                  result.items.map((_, i) => `${id}_item_${i}`)),
                itemId,
              ],
              itemState: { [itemId]: { origin: "manual" } },
              status: "ready",
              updatedAt: new Date().toISOString(),
            });
            this._refresh();
            this.syncQuietly();
            this._acknowledge("事项已创建，可在世界查看");
          } catch (error) {
            this._error(error);
          }
        },
      });
    },
  };
}

module.exports = { createWorldController };
