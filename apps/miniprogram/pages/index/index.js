const { CONNECTION } = require("../../lib/accounts");
const { KINDS } = require("../../lib/world");
const { BUILTIN_SKINS, SKIN_MOTIONS, parseSkinCollection } = require("../../lib/generated/desktop");
const { createTouchOrder } = require("../../lib/touch-order");
const { SKINS, FILTERS, DRAFT } = require("../../controllers/shared");
const { createBucketController } = require("../../controllers/bucket");
const { createWorldController } = require("../../controllers/world");
const { createDetailController } = require("../../controllers/detail");
const { createSyncController } = require("../../controllers/sync");
const { createAccountController } = require("../../controllers/account");
const { createSkinController } = require("../../controllers/skin");

// Resolve platform globals in the Page realm, including the clock and timers.
const runtime = {
  wx,
  Date,
  setTimeout: (...args) => setTimeout(...args),
  clearTimeout: (timer) => clearTimeout(timer),
};

Page({
  ...createTouchOrder(wx),
  ...createBucketController(runtime),
  ...createWorldController(runtime),
  ...createDetailController(runtime),
  ...createSyncController(runtime),
  ...createAccountController(runtime),
  ...createSkinController(runtime),
  data: {
    materialUseNotice: null,
    materialConsentAccepted: false,
    taskPreview: null,
    tab: "capture",
    dragId: "",
    dragView: null,
    dragGhost: null,
    dragSettling: false,
    dragScrollTop: 0,
    dragNotice: "",
    ddlDays: [1, 3, 7, 14, 30],
    ddlIndex: 2,
    ddlLimit: 60,
    ddlHasMore: false,
    ddlOverdue: [],
    ddlSections: [],
    ddlUnsure: [],
    ddlDone: [],
    ddlCount: 0,
    ddlToday: 0,
    ddlShowOverdue: false,
    ddlShowUnsure: false,
    ddlShowDone: false,
    ddlAddOpen: false,
    ddlTitle: "",
    ddlDate: "",
    ddlTime: "",
    ddlRequirements: "",
    editTime: "",
    settingsReturnTab: "capture",
    draft: "",
    draftFiles: [],
    originalPreview: null,
    filesBusy: false,
    pendingFiles: 0,
    rows: [],
    recordPage: 0,
    recordTotal: 0,
    count: 0,
    pending: 0,
    conflicts: 0,
    serverUrl: "",
    password: "",
    connected: false,
    accountAiState: "未激活",
    accountAiQuota: "",
    activationState: "未激活",
    connecting: false,
    syncing: false,
    refreshingWorld: false,
    syncStatus: "",
    savedAccount: false,
    organizingPacketId: "",
    aiChecking: false,
    showAiGuide: false,
    error: "",
    notice: "",
    showDeleted: false,
    expandedId: "",
    expandedCardId: "",
    detailAnchor: "",
    detailScrollTop: 0,
    updateReady: false,
    scope: "active",
    scopeLabels: ["待处理", "完成 / 归档", "最近删除"],
    scopeIndex: 0,
    filtersOpen: false,
    query: "",
    filterActive: false,
    kind: "all",
    sort: "priority",
    dateFilter: "all",
    starOnly: false,
    grouped: false,
    group: "",
    items: [],
    sections: [],
    matched: 0,
    itemCount: 0,
    activeCount: 0,
    doneCount: 0,
    groups: [],
    limit: 60,
    kinds: ["全部类型", ...Object.values(KINDS)],
    kindKeys: ["all", ...Object.keys(KINDS)],
    kindIndex: 0,
    editKinds: Object.values(KINDS),
    sorts: ["优先处理", "日期", "重要程度", "最新创建", "手动排序"],
    sortKeys: ["priority", "date", "importance", "created", "custom"],
    sortIndex: 0,
    dates: ["全部日期", "今天", "已逾期", "未来七天"],
    dateKeys: ["all", "today", "overdue", "week"],
    dateIndex: 0,
    selected: null,
    editing: false,
    editTitle: "",
    editSummary: "",
    editGroup: "",
    editDate: "",
    editKind: 0,
    addition: "",
    manualTitle: "",
    manualKind: 0,
    recordsOpen: false,
    currentCaptureId: "",
    currentRows: [],
    captureResultAnchor: "",
    localMode: true,
    localCount: 0,
    skinOpen: false,
    skins: [],
    activeSkin: BUILTIN_SKINS[0],
    previewSkin: BUILTIN_SKINS[0],
    skinMessage: BUILTIN_SKINS[0].hello,
    skinAnimating: false,
    foxHomeReady: false,
    foxPreviewReady: false,
    bunnyPlaying: false,
    bunnyPosition: "",
    skinEditor: false,
    skinImageBusy: false,
    skinForm: {},
    skinFormPreview: "",
    motionLabels: Object.values(SKIN_MOTIONS),
    motionKeys: Object.keys(SKIN_MOTIONS),
    motionIndex: 0,
    capabilities: {
      textSync: false,
      aiOrganize: false,
      attachments: false,
      wechatLogin: false,
    },
    jobs: [],
    chatInput: "",
    jobBusy: false,
    accountUsername: "",
    accountPassword: "",
    accountNewPassword: "",
    loginDevices: [],
    accountDevices: [],
    accountAction: "",
    credentialMode: "login",
    showAccountForm: false,
    switchAccountOpen: false,
    activeAccountName: "",
    authExpired: false,
    passwordChangeRequired: false,
    passwordAccounts: false,
    legacyAccountActivation: false,
    accountProbeChecking: false,
    accountProbeError: "",
    accountClaimed: false,
    jobLabels: {
      submitting: "正在提交",
      queued: "等待整理",
      running: "正在整理",
      applying: "正在保存结果",
      done: "已完成",
      error: "未完成",
      conflict: "有新修改，请核对结果",
      interrupted: "已中断，请核对后重试",
      paused: "已暂停",
      cancelled: "已停止",
      partial: "已收下部分",
      purged: "已清除",
    },
  },
  onLoad() {
    try {
      this._skinCollection = parseSkinCollection(
        wx.getStorageSync(SKINS) || null,
      );
      this._loadSkins();
      const filters = wx.getStorageSync(FILTERS);
      if (filters && this.data.sortKeys.includes(filters.sort))
        this.setData({
          sort: filters.sort,
          sortIndex: this.data.sortKeys.indexOf(filters.sort),
        });
      const savedDraft = wx.getStorageSync(DRAFT);
      this._draftId =
        savedDraft && typeof savedDraft === "object" ? savedDraft.id : null;
      this.setData({
        draft:
          typeof savedDraft === "string"
            ? savedDraft
            : (savedDraft && savedDraft.text) || "",
      });
      const connection = wx.getStorageSync(CONNECTION);
      if (
        connection &&
        connection.protocolVersion === 3 &&
        connection.base &&
        connection.token &&
        wx.getStorageSync(CONNECTION + ":active") !== false
      )
        this._activate(connection);
      else this._activateLocal();
    } catch (error) {
      this._error(error);
    }
    this._network = (result) => {
      this.setData({ offline: !result.isConnected });
      if (result.isConnected && this._visible) this.syncQuietly();
    };
    wx.onNetworkStatusChange(this._network);
    wx.setInnerAudioOption?.({ obeyMuteSwitch: false, mixWithOther: true });
    this._prepareSkinAudio();
  },
  onShow() {
    this._visible = true;
    this.setData({ updateReady: getApp().globalData.updateReady });
    this._refresh();
    this.syncQuietly();
    clearInterval(this._timer);
    this._timer = setInterval(() => {
      const minute = Math.floor(Date.now() / 60000);
      this.syncQuietly();
      if (minute !== this._lastRefreshMinute) {
        if (this._syncing) this._refreshDirty = true;
        else this._queueRefresh();
      }
    }, 15000);
  },
  onHide() {
    this._visible = false;
    this.cancelDrag();
    clearInterval(this._timer);
    clearTimeout(this._queryTimer);
    this._queryTimer = null;
    this._stopSkinInteraction();
  },
  onUnload() {
    this._unloaded = true;
    this._visible = false;
    this.cancelDrag();
    clearInterval(this._timer);
    clearTimeout(this._queryTimer);
    this._queryTimer = null;
    this._disposeSkin();
    if (this._network) wx.offNetworkStatusChange(this._network);
  },
  _error(error, { session = true } = {}) {
    if (session && this._connection &&
      (error.status === 401 || ["UNAUTHORIZED", "ACCOUNT_DISABLED"].includes(error.code))
    )
      this.setData({
        authExpired: true,
        activationState: "设备授权已失效，请重新登录",
        accountAiState: "设备授权失效，本地资料仍保留",
      });
    const message = error.message || "操作未完成，请稍后重试";
    this.setData({ error: message, notice: "" });
    if (!this.data.selected && !this.data.recordsOpen && !this.data.skinOpen)
      wx.showToast?.({ title: message, icon: "none", duration: 2600 });
  },
  _acknowledge(message) {
    this.setData({ notice: message, error: "" });
    wx.showToast?.({ title: message, icon: "none", duration: 1500 });
  },
  switchTab(event) {
    this.cancelDrag();
    clearTimeout(this._queryTimer);
    this._queryTimer = null;
    const target = event.currentTarget.dataset.tab;
    if (target === "settings") {
      if (this.data.tab === "settings") return this.closeSettings();
      this.setData({ settingsReturnTab: this.data.tab });
    }
    this._stopSkinInteraction();
    this._showTab(target, { notice: "", error: "", expandedCardId: "" });
    if (target === "settings") void this.probeAccountCapabilities();
    if (["settings", "world"].includes(target)) this.syncQuietly();
  },
  _showTab(tab, patch = {}) {
    const previous = this.data.tab;
    if (previous === tab) {
      this.setData(patch);
      return this._refresh();
    }
    this._workspaceScrollByTab ||= {};
    const position = this._scrollTop || 0;
    this._workspaceScrollByTab[previous] = position;
    this.setData({ ...patch, tab, foxHomeReady: false, captureResultAnchor: "", dragScrollTop: position }, () =>
      this.setData({ dragScrollTop: this._workspaceScrollByTab[tab] || 0 }),
    );
    this._refresh();
  },
  closeSettings() {
    const tab = this.data.settingsReturnTab || "capture";
    this._showTab(tab, { error: "", notice: "" });
  },
  stopTap() {},
  applyUpdate() {
    if (this.data.syncing || this.data.connecting || this.data.filesBusy) {
      wx.showToast({ title: "正在同步，稍后再更新", icon: "none" });
      return;
    }
    try {
      wx.setStorageSync(this._draftKey(), {
        id: this._draftId || null,
        text: this.data.draft,
      });
    } catch (error) {
      this._error(new Error("草稿保存失败，请先复制保留内容"));
      return;
    }
    wx.showModal({
      title: "更新拾序",
      content: this.data.pending
        ? "草稿和未同步操作已保存在本机，重启后继续同步。"
        : "草稿已保存，重启后使用新版本。",
      success: (result) => {
        if (!result.confirm || !getApp().updateManager) return;
        if (this.data.syncing || this.data.connecting || this.data.filesBusy) {
          wx.showToast({ title: "正在同步，稍后再更新", icon: "none" });
          return;
        }
        getApp().updateManager.applyUpdate();
      },
    });
  },
});
