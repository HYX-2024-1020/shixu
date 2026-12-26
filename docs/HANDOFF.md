# 拾序项目交接

源码版本 `0.4.0`（待发布）。接手先看当前 Git 分支、远端 `origin/main` 及开放 Issue/PR，再结合 [AGENTS.md](../AGENTS.md) 和 [贡献流程](../.github/CONTRIBUTING.md) 推进。部署、本机安装与微信审核状态需分别查证。[当前基线](current-baseline.md) · [文档导航](README.md) · [历史归档](archive/README.md) · [更新日志](CHANGELOG.md)

## 0.4.0 发布交接

- **ECS** 升级后核验 `/api/v4/capabilities`，确认 `shixu-cloud-tariff.timer` 已停用、对应服务无失败状态，并核对 `shixu-cloud-operations.timer` 下次执行时间及每日一致备份结果。
- **桌面端** 在同一发布提交构建 Windows x64 安装器，并从合入后的 main 手动运行 [Mac 构建工作流](../.github/workflows/release-mac.yml)，保持启动冒烟开启。14 天内下载 `shixu-macos-arm64` 与 `shixu-macos-x64`，比对 JSON 中的版本、提交、架构与字节数，运行 `shasum -a 256 -c 文件名.dmg.sha256` 后合并校验清单。Windows 使用 `v0.4.0`，Mac 单独发布到 `mac-v0.4.0`，保留 Windows 为 latest。
- **微信与网站** 微信上传、真机互通、审核和发布逐项记录。确认两端下载链接可用后再部署官网，Web 主应用另行发布并核对入口。

## 1. 项目定位与核心功能

拾序把个人的通知、想法和附件收进「桶」，整理成能在「世界」、截止日期视图和桌面看板中持续维护的事项。

- **收集与整理**：投递文本或附件、保存草稿和原文、提取来源、创建事项及围绕事项对话。入口在 `apps/web/src/bucket/BucketApp.tsx`，附件处理在 `apps/web/src/bucket/ingest.ts` 与 `apps/web/src/bucket/files.ts`，整理与对话分别在 `packages/shared/bucket-engine.mjs`、`apps/web/src/bucket/item-chat.ts`。
- **事项管理**：「世界」支持检索、分组、排序、完成、回收与恢复；DDL 解析日期、时刻和区间并展示推定结果。入口在 `apps/web/src/bucket/Results.tsx`、`apps/web/src/bucket/DDL.tsx`、`packages/shared/deadlines.mjs`。
- **Windows 看板与本机资料**：规划、短期/长期事项、独立资料库与悬浮窗口由 `apps/web/src/board/BoardApp.tsx`、`apps/desktop/board-window.cjs` 接入；资料存储、备份和软件更新见 `apps/desktop/storage.cjs`、`apps/desktop/backup.cjs`、`apps/desktop/update.cjs`。
- **微信与账号同步**：微信原生页面支持本机投递、原件与账号空间，连接同一账号可同步卡片与查看服务端任务。入口在 `apps/miniprogram/pages/index/index.js`、`apps/miniprogram/lib/local-workspace.js`、`apps/miniprogram/lib/sync-client.js`。详见 [小程序指南](../apps/miniprogram/README.md)。
- **服务端阅读与管理**：独立服务处理账号设备、原件、限额与费用、阅读任务和恢复；管理台提供用户、任务、备份、告警及运维视图。见 `apps/server/sync-multi-user.mjs`、`apps/server/reading/tasks.mjs`、`apps/server/reading/ledger.mjs`、`apps/web/src/admin/AdminApp.tsx`、`apps/server/admin-backend.mjs`。

## 2. 目录结构与模块地图

| 类别 | 路径 | 维护职责 |
| --- | --- | --- |
| 前端与渲染器 | `apps/web/index.html` → `apps/web/src/main.tsx` | 默认加载 `src/bucket/BucketApp.tsx`（含 `features/{bucket,results,account}/*` 及二级视图懒加载分包，保留纯浏览器直填 DeepSeek Key 模式与本地 ZIP 导出）；`?board=1` 进看板 `src/board/BoardApp.tsx`；独立管理台 `apps/web/admin/`。 |
| 桌面主进程 | `apps/desktop/main.cjs`、`apps/desktop/preload.cjs`、`apps/web/src/desktop.d.ts` | Windows / macOS 双平台 Electron 主进程，接入 `DesktopCommandRegistry` IPC 校验与统一工作区租约；账号空间拆分为 `accounts.cjs` / `accounts-jobs.cjs` / `accounts-actions.cjs`；本机与云端默认仅传元数据，原件经 `readAttachment` 按需读取。 |
| 分层共享包 | `packages/{contracts,domain,sync-core,reading-core,client-core,design-tokens,shared}/` | 单向分层零循环共享层：协议与扩展注册表、领域规则与 DDL、原子 `applyBatch` 与分页缓存、阅读状态机、跨端视图投影与设计令牌生成；由 `check-architecture.mjs --strict` 门禁守护。 |
| 微信小程序 | `apps/miniprogram/app.js`、`app.json`、`pages/index/index.{js,wxml}`、`controllers/` | 入口页面收敛至 ~350 行并拆为 7 个 `controllers/` 模块；统一过滤系统记录并采用活跃 Tab 增量 `setData`；样式与动效由 `packages/design-tokens` 单向构建。 |
| 服务端与阅读 | `apps/server/{sync-server,sync-multi-user,sync-http,sync-auth-routes,tenant-pool,reading-runtime,admin-backend,admin-alerts}.mjs`、`apps/server/reading/` | v2/v3/v4 账号同步与阅读运行时（LRU `TenantPool`、`createPageCache`、轻量个人用量与可配日/月预算）；`reading/` 拆为 `task-{validation,publisher,reader,action}.mjs`、`route-views.mjs`、`reader-utils.mjs`、`png-codec.mjs`。 |
| 官网与部署 | `apps/website/public/index.html`；`deploy/{sync,windows,website,env}/` | 静态官网、服务端自包含发行部署、Windows 管理台启动、env 模板与发布回归测试。 |
| 工程脚本与测试 | `scripts/{build,check,desktop,ops,reading}/`、`tests/{e2e,fixtures}/` | 单向构建打包、严格架构/文档/性能基准门禁、4 分片并行 Windows 桌面冒烟、云端运维与 Playwright E2E。 |
| 工具链配置 | `package.json`、`vite.config.ts`、`tsconfig.json`、`playwright.config.ts`、`.github/workflows/ci.yml` | npm 脚本、Windows/macOS Electron 打包、构建配置、TS 严格模式、E2E 与并行 CI 门禁。 |

**禁止手动修改的自动生成产物**

| 产物 | 修改来源与再生成命令 |
| --- | --- |
| `apps/miniprogram/lib/generated/`、`apps/miniprogram/pages/index/index.wxss`、`apps/server/generated/ai-core.mjs`、`apps/desktop/generated/` | 修改 `packages/shared/`、桌面或微信样式源后运行 `npm run mini:build` 并随源提交，通过 `npm run mini:check`（完整映射见 `scripts/build/build-miniprogram.mjs`）。 |
| `apps/server/reading/generated-native/`、`generated-webp/`、`generated-pdf-visual/` | 分别运行 `npm run reading:archive:build`、`reading:webp:build`、`reading:pdf:visual:build` 生成。 |
| `dist/`、`release/` | 构建输出目录，禁止手改，不提交进 Git。 |

## 3. 核心架构与数据流

**链路一：保存一条投递。** 提交先持久化再清输入与草稿；桌面端渲染器经 `apps/desktop/preload.cjs` IPC 交主进程校验后由 `AccountWorkspace` 写入当前空间，不直接打开桌面资料文件。

```mermaid
flowchart TD
  A["桶：文字与附件"] --> B["BucketApp.submit：创建 pending Packet"]
  B --> C["save → saveMany → store.putPackets"]
  C -->|浏览器| D["IndexedDB"]
  C -->|Windows| E["preload：store IPC 和空间凭据"]
  E --> F["main：校验请求，交给 AccountWorkspace"]
  F --> G["当前空间的桌面存储"]
  D --> H["保存完成后更新界面、清空草稿"]
  G --> H
```

**链路二：v4 云端账号整理。** 本地先保存任务请求，经同步提交/接续 `ReadingTasks`，服务端按窗口读取、校验覆盖并记录个人轻量用量与可配日/月预算/单任务调用熔断（不再因回执缺失或静态价格过期锁死日常使用），客户端轮询同步回写并刷新。

## 4. 环境、常用命令与配置

在主仓库 `shixu/` 执行命令，需要 **Node.js 24.x、npm、Git**（Windows PowerShell 5 默认禁 `.ps1` 时使用 `npm.cmd` 或 `node`）。[开发指南](guides/development.md)

| 目的 | 命令 |
| --- | --- |
| 开发与预览 | `npm ci`、`npm run dev`（5173）、`npm run build`、`npm run preview`（4173） |
| 静态与门禁 | `npm run check`、`node scripts/check/check-architecture.mjs --strict`、`npm run mini:check`、`node scripts/build/build-reading-parser.mjs --check`、`node scripts/check/check-docs.mjs`、`npm run site:check` |
| 核心测试 | `npm test`、`node --test packages/*/*.test.mjs scripts/check/check-architecture.test.mjs scripts/desktop/run-desktop-shard.test.mjs apps/server/tenant-pool.test.mjs`、`npm run test:server`、`npm run test:sync`、`npm run test:sync:release`、`npm run test:desktop`、`node --test deploy/windows/*.test.mjs`、`node --test apps/server/reading/*.test.mjs`、`npm run test:e2e` |
| 桌面与打包 | `npm run desktop:build`、`npm run desktop:start`、`npm run desktop:pack`、`npm run desktop:pack:mac`、`npm run test:desktop:ui` |
| 微信构建 | `npm run mini:build`、`npm run mini:check`、`npm run mini:compile`（需 `WECHAT_COMPILER_DIR`） |
| 后端启动 | `sync:start`/`sync:accounts`/`sync:reading`（8788 v2/v3/v4）、`admin:start`（8789 管理台） |

**环境文件约束**：网页与桌面本机开发无需密钥；服务通过 `--env-file-if-exists` 读取对应 `.env*`（示例模板位于 `deploy/env/`）。非回环绑定必须配置 HTTPS 来源与合规口令/密钥；v4 需绝对路径 `SYNC_V4_CONFIG` 且资料与账本目录隔离；所有 `VITE_*` 变量均为公开构建配置。

## 5. 代码规范与避坑清单

- **语言与格式**：前端严格 TS（组件 `PascalCase`、Hook `use*`）；共享与服务端用 ESM `.mjs`，Electron 主进程/预加载用 `.cjs`；遵循 `.editorconfig`（UTF-8、LF、2 空格），不顺手重排历史文件。
- **状态与错误语义**：保留 `apps/server/sync-store.mjs`、`apps/server/reading/tasks.mjs` 与 `apps/web/src/bucket/error-message.ts` 的错误码与恢复语义；DDL 推定必须以保存的录入日为基准（`packages/shared/deadline-date.mjs`、`deadline-time.mjs`）。
- **已完成的首轮模块化与架构门禁**：2026-12-26 全面重构已完成 `apps/miniprogram/pages/index/index.js`（3,578 → 352 行）、`apps/server/reading/tasks.mjs`（1,785 → 885 行）、`apps/desktop/accounts.cjs`（1,301 → 450 行）以及 `BucketApp.tsx` / `Results.tsx` / `AccountConnection.tsx` 的拆分与懒加载分包，全仓实现 0 循环依赖并接入 CI `check-architecture.mjs --strict`。后续新增功能请按 `packages/*` 单向分层与 `apps/*/features|controllers` 约定归口，避免重新堆叠巨石文件。
- **维护时切勿误删或误判的逻辑**：
  - **归档构建器自哈希**：`scripts/build/build-reading-archive.mjs` 以脚本自身哈希判断缓存命中，修改脚本会正常触发一次工具重建，勿手改缓存凭据。
  - **旧数据向后兼容**：`apps/web/src/bucket/Results.tsx` 保留 `packetId:index` 回退；`apps/web/src/bucket/store.ts` 保留 WebKit 写字节 / 读旧 Blob 与桌面按需读取 `readAttachmentBlob` 兼容。
  - **四项 Electron 间接依赖**（`boolean@3.2.0`、`glob@7.2.3`、`inflight@1.0.6`、`rimraf@2.6.3`）：来自 `electron-builder`，保持锁版本。

维护参考：[桌面产品计划](desktop-product-plan.md) · [桌面实现](desktop-implementation.md) · [Windows 发行记录](https://github.com/HYX-2024-1020/shixu/releases/latest) · [Windows 0.4.0](releases/windows-0.4.0.md) · [Mac 0.4.0](releases/macos-0.4.0.md) · [拾序官网](https://www.shixunote.top/)
