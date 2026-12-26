# 拾序 Shixu

拾序是面向学生和个人的事务与资料整理工具：把通知、截图、附件和零散想法丢进「桶」，在「世界」管理事项，在「DDL」跟进截止日期，在「看板」规划短期与长期任务。

**[下载 Windows 最新版](https://github.com/HYX-2024-1020/shixu/releases/latest) · [Mac 0.4.0 下载页（待发布）](https://github.com/HYX-2024-1020/shixu/releases/tag/mac-v0.4.0) · [拾序官网](https://www.shixunote.top/) · [网页体验版](https://hyx-2024-1020.github.io/shixu/) · [Windows 使用指南](docs/guides/windows.md)**

## Windows / Mac **0.4.0**（待发布）

- **桶与世界**：文字与文件投递、按需读取与预览原件、分组、搜索、星标、拖动排序、回收与恢复。
- **DDL 视图**：支持日期与时刻区间、录入日基准推定与人工核对。
- **桌面看板**：多份规划、短期/长期事项、独立资料库，以及小条/窄栏/面板/DDL 四视图悬浮窗口。
- **跨端与同步**：本机资料备份恢复、账号空间同步、受限隔离阅读与防限流软件更新检查。

安装与升级说明见 [Windows 0.4.0 发行说明](docs/releases/windows-0.4.0.md) · [Mac 0.4.0 发行说明](docs/releases/macos-0.4.0.md) · [更新日志](docs/CHANGELOG.md) · [反馈问题](https://github.com/HYX-2024-1020/shixu/issues/new/choose)。

## 仓库结构

```text
shixu/
├── apps/
│   ├── web/           # 前端主应用（桶 / 世界 / DDL / 看板 / 管理台）
│   ├── desktop/       # Windows / Mac Electron 主进程、IPC、原件、备份与看板窗
│   ├── miniprogram/   # 微信小程序原生工程
│   ├── server/        # 同步服务、v4 云端阅读运行时、隔离代理、账本与管理服务
│   └── website/       # 拾序静态官网（shixunote.top）
├── packages/          # 分层共享包（协议、领域规则、同步、阅读、客户端、设计令牌与共享工具）
├── deploy/            # 阿里云服务、官网、Windows 管理台部署脚本与 env 模板
├── scripts/           # 分层工程脚本（build / check / desktop / ops / reading）
├── tests/             # Playwright 端到端测试（e2e）与隔离夹具（fixtures）
└── docs/              # 文档导航、架构说明、指南、发行说明与历史归档
```

## 快速开始

需要 Node.js **24.x** 与 npm：

```bash
npm ci
npm run dev            # 网页开发（http://localhost:5173）
npm run desktop:start  # Windows / Mac 桌面端
```

在 Mac 上运行 `npm run desktop:pack:mac` 可生成 Apple Silicon 和 Intel 的 DMG。安装与调试见 [Mac 使用指南](docs/guides/macos.md)。

## 文档与合规

- **工程与开发**：[文档导航](docs/README.md) · [架构与目录](docs/architecture.md) · [项目交接](docs/HANDOFF.md) · [开发指南](docs/guides/development.md) · [贡献流程](.github/CONTRIBUTING.md)
- **端与部署**：[微信小程序指南](apps/miniprogram/README.md) · [同步与云端部署](deploy/sync/README.md) · [统一管理控制台](docs/e-admin-ui/README.md)
- **隐私、安全与许可**：[隐私与数据](docs/PRIVACY.md) · [安全报告](.github/SECURITY.md) · [社区行为准则](.github/CODE_OF_CONDUCT.md) · [第三方声明](docs/THIRD_PARTY_NOTICES.md) · [MIT License](LICENSE)
