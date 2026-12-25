import { walletView } from "../../../../../../packages/shared/reading-view.mjs";

type CloudState = Awaited<
  ReturnType<NonNullable<Window["desktop"]>["cloud"]>
>;

export default function AccountOriginalsSection({
  state,
  mode,
  section,
  taskOriginals,
  fileNames,
  lastAction,
  busy,
  online,
  error,
  actionReceipt,
  used,
  action,
  notify,
  setError,
}: {
  state: CloudState | null;
  mode: "settings" | "tasks";
  section: string;
  taskOriginals: boolean;
  fileNames: Record<string, string>;
  lastAction: string;
  busy: boolean;
  online: boolean;
  error: string;
  actionReceipt: string;
  used: number;
  action: (name: string, value?: unknown, reload?: boolean) => Promise<void>;
  notify: (message: string) => void;
  setError: (message: string) => void;
}) {
  return (
    <>
      {state?.originalStorage && (
        <section
          className="connection-data"
          hidden={mode === "tasks" ? !taskOriginals : section !== "originals"}
        >
          <h3>云端原件</h3>
          {["downloadOriginal", "renewOriginal", "deleteOriginal"].includes(
            lastAction,
          ) && (
            <p role={error ? "alert" : "status"}>
              {busy ? "正在处理原件，请稍候…" : error || actionReceipt}
            </p>
          )}
          {!online && (
            <p role="status">离线，云端原件操作已暂停；本机副本仍可使用。</p>
          )}
          {state.originalStorage.hasMore && (
            <button
              disabled={busy || !online}
              onClick={() => void action("moreOriginals")}
            >
              更多原件
            </button>
          )}
          {state.localSaveNotice && (
            <p role="alert">{state.localSaveNotice}</p>
          )}
          <p>
            逻辑空间 {(state.originalStorage.usedBytes / 1048576).toFixed(2)} /{" "}
            {(state.originalStorage.limitBytes / 1048576).toFixed(0)} MiB ·
            上传预留{" "}
            {(state.originalStorage.reservedBytes / 1048576).toFixed(2)} MiB
          </p>
          <p>
            {state.originalNotice ||
              "保存30天，提前7天提醒，到期后7天待清理；本机副本独立保留。"}
          </p>
          {state.originalStorage.originals.map((f) => (
            <div key={f.packetId + ":" + f.id}>
              <p>
                <span title={f.name}>
                  {fileNames[f.packetId + "/" + f.id] || f.name}
                </span>{" "}
                ·{" "}
                {f.packetDeleted &&
                  "所属投递已删除，请先在最近删除中恢复投递 · "}
                {!f.packetDeleted &&
                  f.attachmentDeleted &&
                  "附件已移入最近删除，请从材料面板恢复附件后下载 · "}
                {!f.packetDeleted &&
                  f.unlinked &&
                  "此原件已无对应附件引用，无法下载，可删除云端副本释放空间 · "}
                {["deleted", "cleaned"].includes(f.state)
                  ? "云端已清除"
                  : f.mode === "temporary"
                    ? "临时整理，退出后需重传"
                    : f.state === "legacy_pending_notice"
                      ? "旧原件待确认期限"
                      : f.state === "pending_cleanup"
                        ? "已到期，待清理"
                        : "云端已保存"}
                {f.remind ? " · 请续期或下载保留" : ""}
                {f.expiresAt && f.mode === "retained"
                  ? ` · 到期 ${new Date(f.expiresAt).toLocaleDateString()}`
                  : ""}
              </p>
              {!["deleted", "cleaned"].includes(f.state) && (
                <>
                  {f.available && (
                    <button
                      disabled={busy || !online}
                      onClick={() => void action("downloadOriginal", f)}
                    >
                      下载到本机
                    </button>
                  )}
                  {f.mode === "retained" &&
                    !f.packetDeleted &&
                    !f.attachmentDeleted &&
                    !f.unlinked && (
                      <button
                        disabled={busy || !online}
                        onClick={() => void action("renewOriginal", f)}
                      >
                        续期30天
                      </button>
                    )}
                  <button
                    disabled={busy || !online}
                    onClick={() => {
                      if (
                        confirm(
                          "删除云端原件将停止对应任务，本机副本保留。继续？",
                        )
                      )
                        void action("deleteOriginal", {
                          ...f,
                          stopTask: true,
                        });
                    }}
                  >
                    删除云端原件
                  </button>
                </>
              )}
            </div>
          ))}
        </section>
      )}
      <section
        className="connection-data"
        hidden={mode !== "settings" || section !== "ai"}
      >
        <h3>服务端 AI</h3>
        {state?.account?.aiAvailability && (
          <p role="status">
            {state.account.aiAvailability.available
              ? "当前可以使用AI"
              : (
                  {
                    ADMIN_PAUSED:
                      "管理员已暂停AI，已有资料和费用保留；恢复后请主动继续任务。",
                    MAINTENANCE: "服务维护中，查看和手动管理资料仍可使用。",
                    AI_DISABLED: "AI服务当前关闭。",
                    PERSONAL_BUDGET: "个人可用额度不足。",
                    SERVICE_UNAVAILABLE: "暂时无法核对服务状态。",
                  } as Record<string, string>
                )[state.account.aiAvailability.reason] ||
                "AI暂不可用，请核对权限和费用状态。"}
          </p>
        )}
        <p>
          {state?.account?.reading
            ? walletView(state.account.wallet)
            : !state?.base
              ? "未激活"
              : !state.account
                ? "状态尚未刷新"
                : !state.account.ai.enabled
                  ? "服务端暂未启用"
                  : used >= state.account.ai.dailyLimit
                    ? "今日额度已用完；记录和同步仍可用"
                    : `今日 ${used} / ${state.account.ai.dailyLimit} 次（UTC 零点重置）`}
        </p>
        <p>
          密钥和模型由服务端管理；使用 AI
          时，相关文字和图像区域会发送给模型服务商。请核对整理结果中的来源与未读范围。
        </p>
        <details>
          <summary>支持的文件格式与读取边界</summary>
          <p>
            密钥和模型由服务端管理。使用 AI
            时，相关文字及安全读取的图像区域会发送给模型服务商。
            服务端启用新版读取后支持 TXT、CSV、DOCX、XLSX、PDF 文字层与
            ZIP、明确编码的RAR4/RAR5、7z（含已实现的solid共享块）
            内支持的材料，保留包内路径。启用 Office 图像能力后，DOCX/XLSX
            中实际引用的图片原图按区域读取，保留段落或工作表/单元格锚点；裁剪、变换、形状、图表、嵌入对象和页面布局仍列为未读。图像事项另经依据核对并共用累计费用，XLSX
            公式仅用已有缓存值，不重新计算。启用图像能力时支持JPEG/JPG（含EXIF方向校正）和静态PNG（8/16位、1/2/4位灰度或调色板及Adam7交错；16位规范化为8位模型图像），按区域送模型并保留坐标；识别文字与日期需对照原图核对。GIF支持按帧合成后逐区域读取并显示帧序与时间，循环只展开一遍，纯文本/交互扩展及非方形像素尚未支持。WebP支持无损/有损及逐帧动画（严格编码终态，ICC/EXIF等元数据尚未支持）。服务端另行启用页面视觉能力后，PDF含扫描页按页和区域读取并保留页码、108dpi坐标与接续进度；支持的批注/表单保存值与外观也保留来源；缺少必要字体/资源、渲染告警及未支持外观仍明确未读，不把文字层当作视觉已读。其他图片及嵌套归档尚未读取。
            加密、多卷、RAR4编码不明的名称及部分旧特性暂不支持。资料经过服务器和服务商，统一密钥不代表没有隐私风险。
          </p>
        </details>
      </section>
      <section
        className="connection-data"
        hidden={mode !== "settings" || section !== "backup"}
      >
        <h3>本机备份</h3>
        <button
          disabled={busy || !!state?.base}
          onClick={async () => {
            try {
              await window.flushDesktopDraft?.();
              await window.flushBoardDraft?.();
              notify(await window.desktop!.backup("export"));
            } catch (e) {
              setError((e as Error).message);
            }
          }}
        >
          备份全部资料（含草稿、最近删除与原件）
        </button>
        <button
          disabled={busy || !!state?.base}
          onClick={async () => {
            try {
              const result = await window.desktop!.backup("import");
              notify(result);
              if (result.startsWith("恢复完成")) location.reload();
            } catch (e) {
              setError((e as Error).message);
            }
          }}
        >
          从备份恢复
        </button>
        <p>
          切回本机空间后可备份或恢复本机资料；账号服务器由管理员独立备份。
        </p>
      </section>
    </>
  );
}
