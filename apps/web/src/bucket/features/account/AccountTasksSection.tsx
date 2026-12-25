import {
  reuseView,
  pdfProgressView,
  imageProgressView,
  mergeProgressView,
} from "../../../../../../packages/shared/reading-view.mjs";

type CloudState = Awaited<
  ReturnType<NonNullable<Window["desktop"]>["cloud"]>
>;

export default function AccountTasksSection({
  state,
  mode,
  taskOriginals,
  busy,
  action,
}: {
  state: CloudState | null;
  mode: "settings" | "tasks";
  taskOriginals: boolean;
  busy: boolean;
  action: (name: string, value?: unknown, reload?: boolean) => Promise<void>;
}) {
  return (
    <>
      {mode === "tasks" && !state?.account?.reading && (
        <p role="status">
          当前没有云端整理任务；连接账号后可在这里查看和主动继续。原有投递仍可从世界的整理记录查看。
        </p>
      )}
      {!!state?.account?.reading && (
        <section
          className="connection-data"
          hidden={mode !== "tasks" || taskOriginals}
        >
          <h3>整理任务</h3>
          <p>
            停止保留有效付费块；继续需原件一致。清除任务不会退回已消费额度。
          </p>
          {state.jobs?.map((task) => (
            <div key={task.id}>
              <p>
                {task.disposition
                  ? task.disposition === "kept"
                    ? "已保留为普通卡"
                    : "已选择删除（恢复后按普通卡管理）"
                  : (
                      {
                        queued: "排队中",
                        running: "处理中",
                        applying: "发布中",
                        paused: "已暂停",
                        cancelled: "已停止",
                        interrupted: "已中断",
                        done: "已发布",
                        partial: "已收下部分",
                        purged: "已清除",
                      } as Record<string, string>
                    )[task.state] || "需核对"}{" "}
                · 本任务已调用 {task.calls || 0} 次
                {reuseView(task.reusedBlocks) &&
                  ` · ${reuseView(task.reusedBlocks)}`}
                {mergeProgressView(
                  task.phase,
                  task.completedMergeBatches,
                  task.completedVisualBatches,
                  task.completedAssociationBatches,
                ) &&
                  ` · ${mergeProgressView(task.phase, task.completedMergeBatches, task.completedVisualBatches, task.completedAssociationBatches)}`}
                {pdfProgressView(task.readingSummary) &&
                  ` · ${pdfProgressView(task.readingSummary)}`}
                {imageProgressView(task.readingSummary) &&
                  ` · ${imageProgressView(task.readingSummary)}`}
                {typeof task.rootCalls === "number" && (
                  <>
                    {" "}
                    · 该投递累计 {task.rootCalls} 次 · 活跃{" "}
                    {task.rootActiveSeconds || 0} 秒
                  </>
                )}
                {task.error}
              </p>
              {task.diagnostic && (
                <details>
                  <summary>处理报告 · {task.diagnostic.id}</summary>
                  <p>
                    {new Date(task.diagnostic.at).toLocaleString("zh-CN", {
                      timeZone: "Asia/Shanghai",
                    })}
                    （北京时间） · 版本 {task.diagnostic.version}
                  </p>
                  <p>
                    阶段 {task.diagnostic.phase} · 错误 {task.diagnostic.code}
                    。资料和累计费用保留，可将报告编号提供给管理员。
                  </p>
                </details>
              )}
              {task.hasPreview && (
                <button
                  disabled={busy}
                  onClick={() => void action("taskPreview", { id: task.id })}
                >
                  查看已完成内容
                </button>
              )}
              {task.actions
                ?.filter((a) => a !== "purge")
                .map((a) => (
                  <button
                    key={a}
                    disabled={busy}
                    onClick={() =>
                      void action("taskAction", { id: task.id, action: a })
                    }
                  >
                    {a === "stop"
                      ? "停止"
                      : a === "accept-partial"
                        ? "收下有效部分"
                        : a === "remaining"
                          ? "完成剩余材料"
                          : "继续"}
                  </button>
                ))}
              {task.actions?.includes("purge") && (
                <button
                  disabled={busy}
                  onClick={() => {
                    if (
                      confirm(
                        "清除任务将丢弃可复用块，已发布事项和已消费额度保留。继续？",
                      )
                    )
                      void action("taskAction", {
                        id: task.id,
                        action: "purge",
                      });
                  }}
                >
                  清除任务
                </button>
              )}
            </div>
          ))}
        </section>
      )}
      {state?.taskPreview && (
        <section
          className="connection-data"
          hidden={mode !== "tasks" || taskOriginals}
        >
          <h3>已完成内容（只读）</h3>
          <p>
            {state.taskPreview.published
              ? "对应任务的原始整理结果；卡片中的人工修改另行保留。"
              : "尚未保存到世界或 DDL；可在核对后收下有效部分。"}
          </p>
          {state.taskPreview.items.map((item) => (
            <div key={item.previewKey}>
              <strong>{item.title}</strong>
              <p>{item.summary}</p>
              {item.due && (
                <p>
                  截止：{item.due.date} {item.due.time}
                </p>
              )}
              <details>
                <summary>依据与细节</summary>
                {item.facts?.map((text, i) => (
                  <p key={`f${i}`}>{text}</p>
                ))}
                {item.nextSteps?.map((text, i) => (
                  <p key={`s${i}`}>下一步：{text}</p>
                ))}
                {item.uncertainties?.map((text, i) => (
                  <p key={`u${i}`}>待核对：{text}</p>
                ))}
                {item.evidence?.map((evidence, i) => (
                  <p key={`e${i}`}>
                    {evidence.name}：{evidence.quote || "已保留来源定位"}
                  </p>
                ))}
              </details>
            </div>
          ))}
          {!state.taskPreview.items.length && (
            <p>暂无已通过依据核对的可预览内容。</p>
          )}
          {state.taskPreview.nextOffset !== null && (
            <button
              disabled={busy}
              onClick={() =>
                void action("taskPreview", {
                  id: state.taskPreview!.taskId,
                  offset: state.taskPreview!.nextOffset,
                })
              }
            >
              下一页预览
            </button>
          )}
        </section>
      )}
    </>
  );
}
