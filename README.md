<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/brand/yopo-round-dark.svg">
  <img src="assets/brand/yopo-round-light.svg" alt="Yopo" width="180" height="50">
</picture>

# Yopo

Yopo 是一个本地优先的多空间书签管理和网址导航工具。安装扩展后，用户可以让浏览器自带的书签栏随空间切换，在公司使用工作书签，回家切换到家庭书签。无需扩展也能通过本地 Web 服务浏览和管理收藏，配置 WebDAV 或 S3 兼容存储。

首版采用[原生书签移动模式](docs/architecture.md#原生书签切换)。切换时将原空间条目收进浏览器的 Yopo 目录，再把目标空间条目移入书签栏。非激活空间的书签仍可在书签管理器中搜索到。

**0.2.0 预览版**　当前面向 Windows x64。导航页嵌入 Rust 程序。扩展使用 WXT、TypeScript 和 React，支持 Chrome / Edge MV3、Firefox MV3 / MV2。Chromium MV2 仅为兼容构建。首次接入请先用测试配置文件验证往返切换，并在浏览器中导出原有书签。

**已有 Chrome 用户**　保持原加载路径，构建后在扩展管理页点 Yopo 的「重新加载」。请勿卸载或改为加载 `.output` 目录，避免浏览器分配新的扩展 ID。0.2 保留原有 Native Host 名称、SQLite 数据和扩展本地存储键。详见[升级说明](docs/operations.md#从旧版升级)。

## 本地运行

从源码构建需要 Rust stable、MSVC C++ 构建工具和 Windows SDK。仅运行导航页和 Daemon 可以跳过 Node.js。扩展推荐 Node.js 24、pnpm 10。

```powershell
cargo build --release --locked
.\target\release\yopo.exe open
```

也可以直接双击已构建的 `yopo.exe`。默认入口为 [本地导航页](http://127.0.0.1:17321/)。使用 `serve` 前台运行，`status` 查看地址，`stop` 主动退出。初始空间为工作和家庭。未配置存储时，所有内容保存在本机。

## 浏览器扩展

```powershell
pnpm install --frozen-lockfile
pnpm build:all
```

日常只开发 Chrome 时运行 `pnpm build`。两个命令都会将正式 Chrome MV3 产物更新到 `apps/extension`。完整 Windows 分发包可用 `.\scripts\package.ps1` 生成。

1. 在 Chrome 或 Edge 的扩展管理页开启开发者模式，选择「加载已解压的扩展程序」，打开 `apps/extension`，复制显示的扩展 ID。
2. 在项目根目录运行下方命令。将占位内容替换成实际的 32 位 ID。Edge 改用 `-Browser Edge`。脚本只为当前系统用户和指定扩展注册 Native Host。加 `-WhatIf` 仅预览，加 `-Unregister` 注销。
3. 打开小章鱼弹窗，连接服务并预览。选择初始空间和需要随空间切换的条目，未勾选项固定在书签栏。点击「备份并启用」后再切换。

```powershell
.\scripts\register-host.ps1 -Browser Chrome -ExtensionId '替换为实际扩展ID'
```

Firefox 使用 `.\scripts\register-host.ps1 -Browser Firefox` 注册新版 Host，在 `about:debugging#/runtime/this-firefox` 临时加载 `apps/extension/.output/firefox-mv3/manifest.json` 或 MV2 对应文件。同一配置文件只能选择一个版本。详见[目标矩阵和测试方法](apps/extension/README.md)。

Chrome 优先使用本机书签。接入账户书签或 Firefox 书签前请核对浏览器自身的同步设置，避免所有空间和切换操作被同步到其他设备。跨空间拖动会暂停并要求核对。不要手动清空 Yopo 管理目录。

## 同步与验证

在「同步设置 → 默认存储」中填一次已有的 WebDAV 目录地址或 S3 连接信息，点击「保存并自动同步」。已有和新建空间默认跟随。另一台设备配置相同位置就能发现已同步空间，无需手动填写空间 ID。

坚果云请使用专用文件夹，例如 `https://dav.jianguoyun.com/dav/Yopo/`。只填根目录时可点击「使用 Yopo 子目录」初始化。参见[坚果云配置和诊断](docs/operations.md#坚果云)。

可在「空间设置」中单独设为仅本地或指定独立存储。开启默认同步前请先排除私人空间。0.1.0 已配置的独立远端会保留。详见[运行、备份与恢复说明](docs/operations.md)。远端文件含明文网址和标题，应使用私有目录或存储桶。

```powershell
cargo build --locked
cargo test --locked
cargo clippy --locked --all-targets -- -D warnings
pnpm typecheck
pnpm test
pnpm test:daemon
```

集成测试需要 Node.js 22+，默认运行 debug 构建。可选的隔离 Chromium 联调用 `uv run apps/extension/tests/chromium_smoke.py`，可通过 `YOPO_TEST_CHROMIUM` 指定测试浏览器。测试使用全新配置文件和独立数据库，替代系统的宿主查找路径，无需注册。

| 入口 | 内容 |
| --- | --- |
| [架构设计](docs/architecture.md) | 产品范围、服务边界、启动流程、空间与同步模型 |
| [原生书签切换](docs/architecture.md#原生书签切换) | 书签栏管理范围、离线变更与浏览器账户同步 |
| [待讨论的问题](docs/architecture.md#下一轮设计讨论) | 固定项、空间发现、并发冲突和新标签页接入 |
| [品牌资源](assets/brand/README.md) | 小章鱼图标、Round 横标、深浅色主题与尺寸 |
