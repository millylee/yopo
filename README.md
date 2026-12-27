<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/brand/yopo-round-dark.svg">
  <img src="assets/brand/yopo-round-light.svg" alt="Yopo" width="180" height="50">
</picture>

# Yopo

[Windows 商店配套程序](https://github.com/millylee/yopo/releases/latest/download/Yopo-Windows-x64-Store.zip) · [安装说明](https://yopo.milly.me/#setup) · [历史版本和校验值](https://github.com/millylee/yopo/releases) · [维护者发布指南](docs/store-release.md)

Yopo 是一个本地优先的多空间书签管理和网址导航工具。安装扩展后，用户可以让浏览器自带的书签栏随空间切换，在公司使用工作书签，回家切换到家庭书签。无需扩展也能通过本地 Web 服务浏览和管理收藏，配置 WebDAV 或 S3 兼容存储。

首版采用[原生书签移动模式](docs/architecture.md#原生书签切换)。切换时将原空间条目收进浏览器的 Yopo 目录，再把目标空间条目移入书签栏。非激活空间的书签仍可在书签管理器中搜索到。

**扩展和本机服务 0.9.0**　当前面向 Windows x64。导航页嵌入 Rust 程序。扩展使用 WXT、TypeScript 和 React，支持 Chrome / Edge MV3、Firefox MV3 / MV2。Chromium MV2 仅为兼容构建。首次接入请先用测试配置文件验证往返切换，并在浏览器中导出原有书签。

**升级提醒**　先备份并暂停扩展，保持原加载路径，升级本机服务后在扩展管理页点「重新加载」。请勿卸载或改为加载 `.output` 目录，避免浏览器分配新的扩展 ID。共用同一远端书签库的设备请一起升级。包含公共空间的共享文件使用 v2 格式，旧版会停止同步。详见[升级说明](docs/operations.md#从旧版升级)。

## 0.9.0 内测

Windows 已提供恢复预览、逐项核对同步冲突、空间外观与可撤销归档、快捷收藏、重复项整理、离线导航、新标签页选项和托盘。导航页、扩展、托盘和安装引导支持简体中文、繁體中文和英文。未识别的底层诊断可能保留原文。先读[验收步骤](docs/operations.md#首次验收)和[恢复与迁移](docs/operations.md#恢复与迁移)。

若从开发版升级，请留在原路径。Windows 内测安装器使用单独的扩展 ID。已接入的用户切换到该 ID 前，先在原扩展导出完整迁移备份并停用旧端。当前程序和安装器均未签名。macOS 和 Linux 只提供可选的实验性 CLI 构建任务。

## 公共空间与书签管理

**原生收藏**　如果 Ctrl+D 存到了 Yopo 管理目录，点小章鱼核对原路径，再选加入目标空间或留在本机存档。把原有托管目录拖入其他空间后，可以在弹窗确认，也可以先拖回原位。见[原生收藏与拖放](docs/operations.md#原生收藏与拖放)。

每个浏览器可以独立选择工作、家庭或其他空间。公共空间里的书签始终留在书签栏上，所有已接入的浏览器共享同一棵树。这里的「公共」只表示跨空间共享，默认存储决定是否同步到其他设备。

- **扩展**　打开「管理书签 → 旧固定项」，勾选网址或文件夹，选择「公共空间」或个人空间，再预览并确认。升级不会自动上传原有固定项。仅选子项时，父目录与未选内容仍在原处。
- **导航页**　进入空间，点击「批量管理」。可搜索、全选、反选，再将条目按原顺序移动到目标根目录。选中文件夹会包含整棵子树。详情见[批量移动收藏](docs/operations.md#批量移动收藏)。
- **多浏览器**　同一系统用户可为不同浏览器分别注册同一个 `yopo.exe`。浏览器启动各自的通信进程，它们连接同一个本地服务。只需配置一次默认 WebDAV 或 S3。同机浏览器即使没有配置云存储，也能共享托管书签。

## 本地运行

从源码构建需要 Rust stable、MSVC C++ 构建工具和 Windows SDK。已提交可供 Rust 直接嵌入的页面文件，仅编译 Daemon 可以跳过 Node.js。前端开发推荐 Node.js 24、pnpm 10。

```powershell
cargo build --release --locked
.\target\release\yopo.exe open
```

也可以直接双击已构建的 `yopo.exe`。默认入口为 [本地导航页](http://127.0.0.1:17321/)。使用 `serve` 前台运行，`status` 查看地址，`stop` 主动退出。初始空间为工作、家庭和公共空间。未配置存储时，Yopo 将内容保存在本机。

## 前端工作区

`apps/web` 是 React + TypeScript + Vite 导航页，`apps/extension` 是 WXT 扩展。二者复用 `packages/ui`、`packages/sdk` 和 `packages/protocol`。扩展还使用 `packages/bookmark-core` 实现原生书签切换和恢复。

在项目根目录执行 `pnpm install --frozen-lockfile`。本地开发先启动 Daemon，再运行 `pnpm dev:web` 打开 http://127.0.0.1:5173/ 。开发服务器仅代理本机的状态、命令和品牌资源，默认连接 17321 端口。**开发页上的写操作会修改所连接的数据库**。隔离开发请参阅 [Web 使用说明](apps/web/README.md)。

| 命令 | 范围 |
| --- | --- |
| `pnpm build:web` | 构建导航页并更新三个 Rust 嵌入文件 |
| `pnpm check:web` | 重新构建并检查已提交的嵌入文件是否同步，不覆盖它们 |
| `pnpm build:extension` | 仅构建并更新稳定路径下的 Chrome MV3 扩展 |
| `pnpm build` | 导航页和 Chrome MV3 |
| `pnpm build:all` | 导航页、四种扩展及其构建校验 |

修改 Web 后，先运行 `pnpm build:web` 再编译 Rust，使新的可执行文件内嵌最新页面。已启动的服务继续使用其编译时的版本。

## 浏览器扩展

```powershell
pnpm install --frozen-lockfile
pnpm build:all
```

已有开发版用户使用 `.\scripts\package.ps1` 生成便携包，保留原扩展路径。打包会验证内嵌网页和五档小章鱼图标。

首次试用可用 Inno Setup 6 生成[当前用户安装包](docs/operations.md#内测安装包)，已用 6.7.4 编译。运行 `.\scripts\package-preview.ps1`，可用 `-Compiler` 指定 ISCC.exe。安装器按选择注册 Host，附离线接入指南。新用户还需在浏览器里手动加载一次扩展。内测版固定 ID 只写入隔离的副本，不修改开发版清单。商店发布时需要按各渠道的正式 ID 重新配置。

1. 在 Chrome 或 Edge 的扩展管理页开启开发者模式，选择「加载已解压的扩展程序」，打开 `apps/extension`，复制显示的扩展 ID。
2. 在项目根目录运行下方命令。将占位内容替换成实际的 32 位 ID。Edge 改用 `-Browser Edge`。脚本只为当前系统用户和指定扩展注册 Native Host。加 `-WhatIf` 仅预览，加 `-Unregister` 注销。
3. 打开小章鱼弹窗，连接服务并预览。选择初始空间和需要随空间切换的条目，未勾选项固定在书签栏。点击「备份并启用」后再切换。

```powershell
.\scripts\register-host.ps1 -Browser Chrome -ExtensionId '替换为实际扩展ID'
```

Firefox 使用 `.\scripts\register-host.ps1 -Browser Firefox` 注册新版 Host，在 `about:debugging#/runtime/this-firefox` 临时加载 `apps/extension/.output/firefox-mv3/manifest.json` 或 MV2 对应文件。同一配置文件只能选择一个版本。详见[目标矩阵和测试方法](apps/extension/README.md)。

Chrome 和 Edge 将可用的本机与账户条目放在同一份预览中。授权后只需选择空间。已绑定一套目录时，点击「接入新增书签」可以追加另一套，无需重装。已存在的疑似副本保留原位，Yopo 不自动清理。账户侧移动可能由浏览器同步到其他设备，详见[同步开关与恢复](docs/operations.md#关闭-google-书签同步后)。请勿手动清空 Yopo 管理目录。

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
pnpm check:web
pnpm test:daemon
uv run tests/web_smoke.py
```

集成测试需要 Node.js 22+，默认运行 debug 构建。可选的隔离 Chromium 联调用 `uv run apps/extension/tests/chromium_smoke.py`，可通过 `YOPO_TEST_CHROMIUM` 指定测试浏览器。测试使用全新配置文件和独立数据库，替代系统的宿主查找路径，无需注册。

| 入口 | 内容 |
| --- | --- |
| [架构设计](docs/architecture.md) | 产品范围、服务边界、启动流程、空间与同步模型 |
| [原生书签切换](docs/architecture.md#原生书签切换) | 书签栏管理范围、离线变更与浏览器账户同步 |
| [原生收藏与拖放](docs/operations.md#原生收藏与拖放) | Ctrl+D 目录选择、拖入书签栏、误存恢复和私有边界 |
| [待办与验收](docs/roadmap.md) | Xmarks 等方案调研、拖放回归矩阵和三阶段分发计划 |
| [商店发布待办](docs/store-release.md) | 三语上架草稿、英文推广图、各商店提审与更新要求 |
| [英文商店素材](scripts/marketing/README.md) | 5 张产品场景图、2 张宣传图及可重复执行的生成命令 |
| [构建与验收](scripts/ci/README.md) | GitHub Actions、制品清单与独立环境测试 |
| [桌面签名](docs/signing.md) | Windows、macOS 与 Linux 的免费选项及适用边界 |
| [待讨论的问题](docs/architecture.md#下一轮设计讨论) | 存储切换、并发冲突和新标签页接入 |
| [品牌资源](assets/brand/README.md) | 小章鱼图标、Round 横标、深浅色主题与尺寸 |
