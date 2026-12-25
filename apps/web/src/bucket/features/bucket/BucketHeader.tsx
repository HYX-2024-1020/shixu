import { Palette } from "lucide-react";

export interface CloudUsageSummary {
  daySpentMicro: number;
  personalRemainingMicro: number;
  siteRemainingMicro: number;
  sampledAt: number | string;
}

export default function BucketHeader({
  workspace,
  visibleCount,
  apiKey,
  cloudReady,
  cloudActive,
  cloudUsage,
  settingsOpen,
  onOpenSkins,
  onToggleSettings,
  onOpenBoard,
  onGoWorkspace,
}: {
  workspace: string;
  visibleCount: number;
  apiKey: string;
  cloudReady: boolean;
  cloudActive: boolean;
  cloudUsage?: CloudUsageSummary | null;
  settingsOpen: boolean;
  onOpenSkins: () => void;
  onToggleSettings: () => void;
  onOpenBoard: () => void;
  onGoWorkspace: (target: "capture" | "results" | "ddl" | "board") => void;
}) {
  return (
    <header className="bucket-header">
      <a href={import.meta.env.BASE_URL} className="bucket-brand">
        <span>拾</span>
        拾序<small>SHIXU</small>
      </a>
      <button
        className="skin-market-entry"
        onClick={onOpenSkins}
        aria-label="打开皮肤市场"
      >
        <Palette size={16} />
        <span>皮肤市场</span>
      </button>
      <button
        className="bucket-settings"
        aria-label="连接与设置"
        aria-expanded={settingsOpen}
        onClick={onToggleSettings}
      >
        <i className={apiKey || cloudReady ? "status-live" : ""} />
        <span>
          {new Date()
            .toLocaleDateString("en-US", { month: "2-digit", day: "2-digit" })
            .replace("/", "·")}{" "}
          {new Date()
            .toLocaleDateString("en-US", { weekday: "short" })
            .toUpperCase()}{" "}
          · {apiKey || cloudReady ? "AI ON" : "AI OFF"}
        </span>
        {cloudActive && (
          <small
            className="header-quota"
            title={
              cloudUsage
                ? `北京时间当日账本已结算用量；个人为累计钱包余额，全站为日/月预算较小可用额，已扣在途与费用不明预留，并非供应商余额。更新于${new Date(cloudUsage.sampledAt).toLocaleTimeString("zh-CN", { timeZone: "Asia/Shanghai" })}。`
                : "无法读取真实账本，请联网后刷新"
            }
          >
            {cloudUsage
              ? `今日已用 ¥${(cloudUsage.daySpentMicro / 1000000).toFixed(4)} · 个人剩余 ¥${(cloudUsage.personalRemainingMicro / 1000000).toFixed(2)} · 全站可用 ¥${(cloudUsage.siteRemainingMicro / 1000000).toFixed(2)}`
              : "额度暂不可用"}
          </small>
        )}
      </button>
      <nav className="workspace-nav" aria-label="主工作区">
        <button
          aria-label="看板"
          aria-pressed={workspace === "board"}
          onClick={onOpenBoard}
        >
          <span>看板</span>
          <span className="nav-count">▦</span>
        </button>
        <button
          aria-label="投递桶"
          aria-pressed={workspace === "capture"}
          onClick={() => onGoWorkspace("capture")}
        >
          <span>桶</span>
          <span className="nav-count">{visibleCount}</span>
        </button>
        <button
          aria-label="整理结果"
          aria-pressed={workspace === "results"}
          onClick={() => onGoWorkspace("results")}
        >
          <span>世界</span>
          <span className="nav-count">✦</span>
        </button>
        <button
          aria-label="DDL"
          aria-pressed={workspace === "ddl"}
          onClick={() => onGoWorkspace("ddl")}
        >
          <span>DDL</span>
          <span className="nav-count">◷</span>
        </button>
      </nav>
    </header>
  );
}
