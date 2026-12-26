# 拾序 Mac 版

运行拾序需要 macOS 13 或更新版本。[0.4.0 发行说明](../releases/macos-0.4.0.md) 对应的安装包待发布。发布后从 [Mac 专用发行页](https://github.com/HYX-2024-1020/shixu/releases/tag/mac-v0.4.0) 下载对应芯片的 DMG，核对 SHA-256 后再安装。

在 Mac 上从源码构建需要 Node.js 24 和 npm。

```bash
npm ci
npm run desktop:pack:mac
```

打开下载的磁盘映像或本地构建的 `release/` 目录中的 DMG，把「拾序」拖到「应用程序」，然后从 Finder 打开。Apple M 系列使用文件名以 `-mac-arm64.dmg` 结尾的安装包，Intel Mac 使用 `-mac-x64.dmg`。Apple Silicon 启动 Intel 版会使用 Rosetta，并可能显示 Intel 芯片 App 的支持提示。当前构建采用临时签名，未获 Apple 公证。

桶、世界、DDL、悬浮看板、压缩包读取、账号空间和备份共用桌面端功能。关闭主窗口后，点按 Dock 或菜单栏图标即可返回。按 ⌘Q 保存草稿并退出，按 ⌘⌥B 打开看板。本机资料保存在 `~/Library/Application Support/ShixuDesktop`。

Mac 使用账号服务的 HTTPS 入口。登录后在账号设备列表中会显示为「这台 Mac」或自定义设备名，与 Windows 共用三个桌面设备名额。升级时用新版安装包替换「应用程序」中的拾序。

开发时可运行 `npm run desktop:start`。验证 Apple Silicon 安装包生成的应用：

```bash
SHIXU_PACKAGED_EXE="$PWD/release/mac-arm64/拾序.app/Contents/MacOS/拾序" \
  node scripts/desktop/desktop-mac-smoke.mjs
```
