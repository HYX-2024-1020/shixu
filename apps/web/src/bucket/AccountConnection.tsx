import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { allPackets } from "./store";
import { readableFileName } from "./file-display";
import { errorMessage } from "./error-message";
import SoftwareUpdate from "./SoftwareUpdate";
import AccountOriginalsSection from "./features/account/AccountOriginalsSection";
import AccountTasksSection from "./features/account/AccountTasksSection";
type State = Awaited<ReturnType<NonNullable<Window["desktop"]>["cloud"]>>;
export default function AccountConnection({
  canSwitch,
  onClose,
  onSyncSettled,
  notify,
  mode = "settings",
  conflictPacket,
}: {
  conflictPacket?: string;
  mode?: "settings" | "tasks";
  canSwitch: () => boolean;
  onClose: () => void;
  onSyncSettled?: () => Promise<boolean>;
  notify: (message: string) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [section, setSection] = useState(conflictPacket ? "sync" : "account");
  const [taskOriginals, setTaskOriginals] = useState(false);
  const [fileNames, setFileNames] = useState<Record<string, string>>({});
  const [invite, setInvite] = useState(""),
    [username, setUsername] = useState(""),
    [password, setPassword] = useState(""),
    [newPassword, setNewPassword] = useState(""),
    [currentPassword, setCurrentPassword] = useState(""),
    [showAccountForm, setShowAccountForm] = useState(false),
    [authMode, setAuthMode] = useState<"login" | "register">("login"),
    [lastAction, setLastAction] = useState(""),
    [actionReceipt, setActionReceipt] = useState(""),
    [deviceName, setDeviceName] = useState(
      window.desktop?.platform === "darwin" ? "这台 Mac" : "这台 Windows",
    ),
    [state, setState] = useState<State | null>(null),
    [discovering, setDiscovering] = useState(true),
    [connectionFailed, setConnectionFailed] = useState(false),
    [busy, setBusy] = useState(false),
    [online, setOnline] = useState(navigator.onLine),
    [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    void allPackets()
      .then((rows) => {
        if (active)
          setFileNames(
            Object.fromEntries(
              rows.flatMap((p) =>
                p.attachments.map((a) => [
                  p.id + "/" + a.id,
                  readableFileName(a, p),
                ]),
              ),
            ),
          );
      })
      .catch(() => {
        if (active) setFileNames({});
      });
    return () => {
      active = false;
    };
  }, [state?.base, state?.originalStorage]);
  useEffect(() => {
    const connected = () => setOnline(true),
      disconnected = () => setOnline(false);
    window.addEventListener("online", connected);
    window.addEventListener("offline", disconnected);
    return () => {
      window.removeEventListener("online", connected);
      window.removeEventListener("offline", disconnected);
    };
  }, []);
  useEffect(() => {
    ref.current?.showModal();
    void discoverConnection();
    return () => ref.current?.close();
  }, []);
  async function discoverConnection() {
    setDiscovering(true);
    setConnectionFailed(false);
    setError("");
    try {
      const value = await window.desktop!.cloud("capabilities");
      setState(value);
      if (
        value.base &&
        value.materialUseNotice &&
        !value.materialConsentAccepted
      )
        setSection("consent");
      setUsername(value.account?.authentication?.username || "");
    } catch (e) {
      setConnectionFailed(true);
      setError(errorMessage(e));
      try {
        setState(await window.desktop!.cloud("status"));
      } catch {
        /* Local controls remain available. */
      }
    } finally {
      setDiscovering(false);
    }
  }
  async function action(name: string, value?: unknown, reload = false) {
    setBusy(true);
    setLastAction(name);
    setError("");
    setActionReceipt("");
    try {
      if (
        !online &&
        [
          "moreOriginals",
          "downloadOriginal",
          "renewOriginal",
          "deleteOriginal",
        ].includes(name)
      )
        throw Error("离线时不能操作云端原件；联网后刷新再操作");
      if (reload) {
        if (!canSwitch()) throw Error("请等待当前投递或对话完成");
        await window.flushDesktopDraft?.();
        await window.flushBoardDraft?.();
      }
      const next = await window.desktop!.cloud(name, value);
      setState(next);
      if (
        ["register", "login", "claim", "password", "local", "resume"].includes(
          name,
        )
      ) {
        setInvite("");
        setPassword("");
        setNewPassword("");
        setCurrentPassword("");
      }
      if (reload) location.reload();
      setActionReceipt(
        (
          {
            downloadOriginal: next.originalDownload
              ? next.originalDownload.saved
                ? `原件已校验并保存至：${next.originalDownload.path}`
                : "已取消另存；原件仍保留在本机材料缓存中。"
              : "原件已校验并保存到本机，可从材料面板打开或另存。",
            renewOriginal: "已延长30天，下方到期时间已更新。",
            deleteOriginal: "云端原件已删除，本机副本保留。",
            materialConsent: "资料用途确认已保存。",
          } as Record<string, string>
        )[name] || "",
      );
    } catch (e) {
      setError(errorMessage(e));
      try {
        setState(await window.desktop!.cloud("status"));
      } catch {
        /* Keep the original action error and local state. */
      }
    } finally {
      if (name === "sync") await onSyncSettled?.().catch(() => {});
      setBusy(false);
    }
  }
  const authError = ["login", "register", "claim"].includes(lastAction)
    ? error
    : "";
  const authHint = !online
    ? "当前离线；联网后再登录或注册，本机资料仍可使用。"
    : !username.trim()
      ? "请输入账号名称。"
      : !password
        ? `请输入${authMode === "register" ? "注册" : "登录"}密码。`
        : authMode === "register" && password.length < 8
          ? "注册密码至少8位。"
          : authMode === "register" && !invite.trim()
            ? "首次注册需要邀请码；已有账号请切换到账号登录。"
            : "";
  const today = new Date().toISOString().slice(0, 10);
  const used =
    state?.account?.ai.usage.find((u) => u.day === today)?.requests || 0;
  return (
    <dialog
      ref={ref}
      aria-label={mode === "tasks" ? "整理任务" : "账号与设置"}
      className="bucket-dialog"
      onCancel={onClose}
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          const r = e.currentTarget.getBoundingClientRect();
          if (
            e.clientX < r.left ||
            e.clientX > r.right ||
            e.clientY < r.top ||
            e.clientY > r.bottom
          )
            onClose();
        }
      }}
    >
      <header>
        <div>
          <span className="dialog-kicker">拾序朋友内测</span>
          <h2>
            {mode === "tasks"
              ? "整理任务"
              : state?.activation === "active"
                ? "账号与设置"
                : "登录拾序"}
          </h2>
        </div>
        <button
          aria-label={mode === "tasks" ? "关闭整理任务" : "关闭设置"}
          onClick={onClose}
        >
          <X size={20} />
        </button>
      </header>
      {mode === "settings" && (
        <nav className="settings-tabs" aria-label="设置分区">
          {[
            ["account", "账号"],
            ["consent", "用途与期限"],
            ["devices", "设备与密码"],
            ["sync", "同步"],
            ["originals", "云端原件"],
            ["ai", "AI与用量"],
            ["backup", "本机备份"],
            ...(window.desktop?.update ? [["update", "软件更新"]] : []),
          ].map(([id, label]) => (
            <button
              key={id}
              aria-pressed={section === id}
              onClick={() => setSection(id)}
            >
              {label}
            </button>
          ))}
        </nav>
      )}
      {mode === "settings" && section === "update" && <SoftwareUpdate />}
      {mode === "tasks" && (
        <div className="result-controls">
          <button
            disabled={busy}
            onClick={() => void action("sync", { force: true })}
          >
            刷新任务
          </button>
          <button onClick={() => setTaskOriginals(!taskOriginals)}>
            {taskOriginals ? "返回整理任务" : "管理云端原件"}
          </button>
        </div>
      )}
      <section
        className="connection-data"
        hidden={mode !== "settings" || section !== "account"}
      >
        <h3>
          {state?.activation === "active"
            ? `已登录 · ${state.account?.authentication?.username || "当前账号"}`
            : "账号登录与注册"}
        </h3>
        <p className="account-purpose">
          连接后资料同步至服务器；选择 AI 整理或事项对话时，相关材料会发送至
          DeepSeek。
        </p>
        <p>
          {state?.activation === "invalid"
            ? state?.capabilities?.features.registration
              ? "设备授权失效，本地缓存保留；请使用账号密码重新登录。"
              : "设备授权失效，本地缓存保留；请联系管理员恢复。"
            : state?.base
              ? `当前账号：${state.account?.authentication?.username || "已激活账号"}。此设备凭证已保存，日常使用无需重复登录。`
              : "当前使用本机资料；无需激活也能记录、查看和手动管理事项。"}
        </p>
        {connectionFailed ? (
          <div className="account-feedback" role="alert">
            <p>
              暂时无法连接账号服务；本机资料仍可使用。请检查网络，恢复连接后重试。
            </p>
            <p>{error}</p>
            <button
              disabled={discovering || busy}
              onClick={() => void discoverConnection()}
            >
              重试连接方式
            </button>
          </div>
        ) : discovering ? (
          <p role="status">正在读取账号连接方式…</p>
        ) : state?.capabilities?.features.registration ? (
          state.activation === "active" && !showAccountForm ? (
            <button disabled={busy} onClick={() => setShowAccountForm(true)}>
              切换账号
            </button>
          ) : (
            <div className="account-access">
              {state.activation === "active" && (
                <button
                  disabled={busy}
                  onClick={() => setShowAccountForm(false)}
                >
                  保留当前账号
                </button>
              )}
              <div className="account-modes" aria-label="账号操作">
                <button
                  type="button"
                  disabled={busy}
                  aria-pressed={authMode === "login"}
                  onClick={() => {
                    setAuthMode("login");
                    setError("");
                  }}
                >
                  已有账号登录
                </button>
                <button
                  type="button"
                  disabled={busy}
                  aria-pressed={authMode === "register"}
                  onClick={() => {
                    setAuthMode("register");
                    setError("");
                  }}
                >
                  首次注册
                </button>
              </div>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (busy || authHint) return;
                  void action(
                    authMode,
                    {
                      username: username.trim(),
                      password,
                      deviceName,
                      ...(authMode === "register"
                        ? { invite: invite.trim() }
                        : {}),
                    },
                    true,
                  );
                }}
              >
                <label>
                  账号名称
                  <input
                    aria-label="账号名称"
                    value={username}
                    disabled={busy}
                    onChange={(e) => setUsername(e.target.value)}
                    maxLength={20}
                    autoComplete="username"
                  />
                </label>
                <label>
                  {authMode === "register" ? "注册密码" : "登录密码"}
                  <input
                    aria-label={
                      authMode === "register" ? "注册密码" : "登录密码"
                    }
                    type="password"
                    value={password}
                    disabled={busy}
                    onChange={(e) => setPassword(e.target.value)}
                    autoComplete={
                      authMode === "register"
                        ? "new-password"
                        : "current-password"
                    }
                  />
                </label>
                {authMode === "register" && (
                  <label>
                    注册邀请码
                    <input
                      aria-label="注册邀请码"
                      type="password"
                      value={invite}
                      disabled={busy}
                      onChange={(e) => setInvite(e.target.value)}
                      autoComplete="off"
                    />
                  </label>
                )}
                <details>
                  <summary>本机设备名称（可选）</summary>
                  <label>
                    设备名称
                    <input
                      aria-label="设备名称"
                      value={deviceName}
                      disabled={busy}
                      onChange={(e) => setDeviceName(e.target.value)}
                      maxLength={80}
                    />
                  </label>
                </details>
                <p
                  id="account-action-hint"
                  className="account-feedback"
                  aria-live="polite"
                >
                  {busy && ["login", "register"].includes(lastAction)
                    ? authMode === "register"
                      ? "正在注册并连接云空间…"
                      : "正在登录并连接云空间…"
                    : authHint ||
                      (authMode === "login"
                        ? "已有账号只需账号和密码，不需要邀请码。"
                        : "同一账号最多 3 台桌面设备和 1 个微信身份。")}
                </p>
                {authError && (
                  <p className="account-feedback" role="alert">
                    {authError}；输入与本机资料保留，请核对后重试。
                  </p>
                )}
                <button
                  className="bucket-primary"
                  type="submit"
                  disabled={busy || !!authHint}
                  aria-describedby="account-action-hint"
                >
                  {authMode === "register" ? "注册新账号" : "账号登录"}
                </button>
              </form>
              {state.account?.authentication?.claimed === false && (
                <button
                  disabled={busy || !username || password.length < 8}
                  onClick={() => void action("claim", { username, password })}
                >
                  为旧账号补设账号密码
                </button>
              )}
              {state.loginDevices?.map((device) => (
                <div key={device.id}>
                  <p>
                    {device.name} · {device.kind} · 槽位 {device.slot} ·
                    最近活跃 {new Date(device.lastSeen).toLocaleString()}
                  </p>
                  <button
                    disabled={busy || !password}
                    onClick={() => {
                      if (
                        confirm(
                          "替换后这台旧设备将立即失去云端访问权限，本地副本保留。继续？",
                        )
                      )
                        void action(
                          "login",
                          {
                            username,
                            password,
                            deviceName,
                            replaceBindingId: device.id,
                          },
                          true,
                        );
                    }}
                  >
                    替换这台设备并登录
                  </button>
                </div>
              ))}
            </div>
          )
        ) : !state ? (
          <p role="status">正在读取账号连接方式…</p>
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void action("activate", { invite }, true);
            }}
          >
            <label>
              邀请码
              <input
                aria-label="邀请码"
                type="password"
                autoComplete="off"
                value={invite}
                onChange={(e) => setInvite(e.target.value)}
                required
                maxLength={100}
              />
            </label>
            <button
              className="bucket-primary"
              disabled={busy || !invite.trim()}
            >
              激活此设备
            </button>
          </form>
        )}
        {!state?.base &&
          !state?.capabilities?.features.registration && (
            <button
              disabled={busy}
              onClick={() => void action("resume", undefined, true)}
            >
              返回已激活账号
            </button>
          )}
        {!!state &&
          !connectionFailed &&
          !discovering &&
          !state.capabilities?.features.registration && (
            <p>
              一个邀请码绑定一台桌面设备和一个微信身份。换机或重装后丢失凭证，请联系管理员重置。
            </p>
          )}
      </section>
      <div>
        {!!state?.materialUseNotice && (
          <section
            className="connection-data"
            hidden={mode !== "settings" || section !== "consent"}
          >
            <h3>资料用途与保存期限</h3>
            <p>{state.materialUseNotice.text}</p>
            <label className="consent-check">
              <input
                type="checkbox"
                checked={!!state.materialPurposeAccepted}
                disabled={busy}
                onChange={(e) =>
                  void action("materialConsent", {
                    kind: "purpose",
                    accepted: e.target.checked,
                  })
                }
              />
              我同意在主动使用AI时，将相关材料用于读取、整理与事项对话
            </label>
            <label className="consent-check">
              <input
                type="checkbox"
                checked={!!state.materialRetentionAccepted}
                disabled={busy}
                onChange={(e) =>
                  void action("materialConsent", {
                    kind: "retention",
                    accepted: e.target.checked,
                  })
                }
              />
              我已了解原件保存30天、到期前7天提醒及到期后7天清理规则；原件到期不删除卡片
            </label>
            <p className="quiet">
              确认后才能发送资料进行AI整理或对话；查看和手动管理本机资料不受影响。
            </p>
            {lastAction === "materialConsent" && (
              <p role="status">
                {busy ? "正在保存确认…" : error || actionReceipt}
              </p>
            )}
          </section>
        )}
        {!!state?.account?.authentication?.claimed && (
          <section
            className="connection-data"
            hidden={mode !== "settings" || section !== "devices"}
          >
            <h3>设备与密码</h3>
            {state.account?.authentication?.passwordChangeRequired && (
              <p role="alert">
                请先将管理员签发的临时密码改为自己的新密码，再同步和使用
                AI。临时密码只能建立一次登录；当前设备凭据已保存。
              </p>
            )}
            {state.devices?.map((device) => (
              <div key={device.id}>
                <p>
                  {device.name} · {device.kind} · 槽位 {device.slot} · 最近活跃{" "}
                  {new Date(device.lastSeen).toLocaleString()}
                </p>
                <button
                  disabled={busy}
                  onClick={() => {
                    if (
                      confirm(
                        "撤销后该设备不能继续访问云端，本地副本保留。继续？",
                      )
                    )
                      void action("revokeDevice", { id: device.id });
                  }}
                >
                  撤销设备
                </button>
              </div>
            ))}
            <label>
              当前密码
              <input
                aria-label="当前密码"
                type="password"
                value={currentPassword}
                disabled={busy}
                onChange={(e) => setCurrentPassword(e.target.value)}
                autoComplete="current-password"
              />
            </label>
            <label>
              新密码
              <input
                aria-label="新密码"
                type="password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                autoComplete="new-password"
              />
            </label>
            <p>
              {busy && lastAction === "password"
                ? "正在修改密码…"
                : !currentPassword
                  ? "请输入当前密码；临时登录时填写管理员签发的临时密码。"
                  : newPassword.length < 8
                    ? "新密码至少8位。"
                    : "修改后全部设备需重新登录；本机资料保留。"}
            </p>
            {lastAction === "password" && error && (
              <p className="account-feedback" role="alert">
                {error}
              </p>
            )}
            <button
              disabled={busy || !currentPassword || newPassword.length < 8}
              onClick={() =>
                void action("password", {
                  oldPassword: currentPassword,
                  newPassword,
                  revokeAll: true,
                })
              }
            >
              修改密码并撤销全部设备
            </button>
          </section>
        )}
        <section
          className="connection-data"
          hidden={mode !== "settings" || section !== "sync"}
        >
          <h3>同步</h3>
          <p>
            {state?.base
              ? `${state.pending} 个操作待同步 · ${state.conflicts.length} 个冲突或失败待处理${state.error ? " · 暂时未连接，队列保留" : " · 云空间已打开"}`
              : "本机空间，不自动上传"}
          </p>
          {state?.base && (
            <>
              <button
                disabled={busy}
                onClick={() => void action("sync", { force: true })}
              >
                立即同步
              </button>
              <button
                disabled={busy}
                onClick={() => void action("local", undefined, true)}
              >
                切回本机资料
              </button>
            </>
          )}
          <p>
            激活会打开独立账号空间；原本机投递和草稿保留。同步会将云空间的原文、事项和原件上传到我们的服务器。
          </p>
          {conflictPacket && !state?.conflicts.some(c => c.id === conflictPacket) && <p role="status">这张卡当前没有待处理冲突，可关闭后继续操作。</p>}
          {state?.conflicts.filter(c => !conflictPacket || c.id === conflictPacket).map((c) => (
            <div key={c.id}>
              <p>
                {[
                  "REVISION_CONFLICT",
                  "DELETED",
                  "PURGED",
                  "NOT_DELETED",
                ].includes(c.code || "")
                  ? "同步冲突"
                  : "材料未能同步，后续独立投递仍可继续"}
                ：{c.text.slice(0, 80)}
              </p>
              <p>云端版本与本机待传修改不同，系统已保留两边，未自动覆盖。另存副本会保留本机原文和附件引用，云端原卡不变；采用云端会放弃本次待传修改，已有云端内容保留；恢复草稿适合修改后重新投递，不会自动再次调用AI。</p>
              <button
                disabled={busy}
                onClick={() =>
                  void action("recoverFailedDraft", { id: c.id }, true)
                }
              >
                恢复为草稿后修改
              </button>
              <button
                disabled={busy}
                onClick={() => void action("resolve", { id: c.id, keep: true })}
              >
                另存本机副本
              </button>
              <button
                disabled={busy}
                onClick={() =>
                  void action("resolve", { id: c.id, keep: false })
                }
              >
                放弃本次待传修改，采用云端版本
              </button>
            </div>
          ))}
        </section>
        <AccountOriginalsSection
          state={state}
          mode={mode}
          section={section}
          taskOriginals={taskOriginals}
          fileNames={fileNames}
          lastAction={lastAction}
          busy={busy}
          online={online}
          error={error}
          actionReceipt={actionReceipt}
          used={used}
          action={action}
          notify={notify}
          setError={setError}
        />
        <AccountTasksSection
          state={state}
          mode={mode}
          taskOriginals={taskOriginals}
          busy={busy}
          action={action}
        />
        {!connectionFailed &&
          !authError &&
          !(lastAction === "password" && error) &&
          (error || state?.error) && (
            <p role="alert">
              {error || state?.error}；本地资料与待同步操作保留。
            </p>
          )}
      </div>
    </dialog>
  );
}
