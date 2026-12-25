# 当前版本基线

更新日期：2026-12-26。本页汇总当前各端真实基线与活跃入口；部署、本机安装与微信审核状态须分别核实，不以源码提交代替生产验收。

## 各端当前基线

| 模块 | 当前基线 | 核心入口与说明 |
| --- | --- | --- |
| **主线源码** | 包版本 **0.3.33**（`main`，已完成 2026-12-26 全面重构） | 唯一主仓库 `shixu/`，单向分层 `packages/{contracts,domain,sync-core,reading-core,client-core,design-tokens,shared}` + `apps/{web,desktop,miniprogram,server,website}`，全仓 0 循环依赖并启用 CI 架构门禁。 |
| **Windows / macOS 桌面端** | Windows 公开发布 **[v0.3.33](https://github.com/HYX-2024-1020/shixu/releases/latest)**（主线已含 macOS 桌面支持与元数据/原件分离） | 含桌面四视图看板、按需原件读取（列表 0 B 原件读取）、统一工作区租约与 IPC 命令表校验；详见 [Windows 0.3.33 说明](releases/windows-0.3.33.md) 与 [Windows 指南](guides/windows.md)。 |
| **微信小程序** | 已上传开发版 **0.3.31**（`bf0251e`；主线已重构控制器与增量渲染） | 备案与代码审核流程由 [#133](https://github.com/HYX-2024-1020/shixu/issues/133) 与真机反馈 [#135](https://github.com/HYX-2024-1020/shixu/issues/135) 跟踪；详见 [小程序指南](../apps/miniprogram/README.md)。 |
| **阿里云服务与管理台** | 现网 **0.3.30**（主线已瘦身去商业核账并完成 SQL 批量化与模块化） | 主线采用个人自用轻量用量统计 + 可配日/月预算与调用熔断；现网实际部署另行跟踪，详见 [同步部署说明](../deploy/sync/README.md)。 |
| **拾序官网** | 现网实机截图版 | 公开地址 [https://www.shixunote.top/](https://www.shixunote.top/)，静态源码位于 `apps/website/`，CI 由 `npm run site:check` 校验。 |
| **纯浏览器模式** | 主入口 `/`（保留纯浏览器直填 DeepSeek Key 与本地 ZIP 导出） | 原独立 `admin-test/` 入口与 v1 个人服务已于 2026-12-26 退役收敛。 |

## 活跃跟踪与开发约定

- **活跃业务 Issue**：[#69](https://github.com/HYX-2024-1020/shixu/issues/69)（分阶段实施总清单）、[#133](https://github.com/HYX-2024-1020/shixu/issues/133)（小程序首次发布）、[#135](https://github.com/HYX-2024-1020/shixu/issues/135)（小程序真机反馈）。
- **日常开发入口**：先读 [AGENTS.md](../AGENTS.md)、[CONTRIBUTING.md](../.github/CONTRIBUTING.md) 与 [单仓开发与基线检查](guides/local-workspace.md)，在唯一主仓 `shixu/` 从最新 `origin/main` 建立专用任务分支推进。
- **核心架构不变量**：
  - 保留同步与阅读任务的错误码、继续/取消/超时/部分完成恢复语义与独立账本安全门禁。
  - DDL 日期与时刻推定始终以保存的录入日为基准，保留明确时刻、日期区间与人工覆盖。
  - 共享产物通过 `npm run mini:build` 同源生成并由 `npm run mini:check` 校验。

## 历史记录归档

历次整改、三轮集中验收、平台承担结案、看板迭代与 B/C/D 阶段专项证据均已统一归档至 [docs/archive/](archive/README.md)，供追溯查证。

[文档导航](README.md) · [架构与目录](architecture.md) · [双端能力基线](client-parity.md) · [开发指南](guides/development.md)
