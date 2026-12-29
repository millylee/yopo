# 从源码运行 Yopo

以下命令在仓库根目录执行。日常使用请按[安装与接入](operations.md#安装本机程序)操作。一键安装会自动注册浏览器的本机通信程序，商店扩展需另行安装。管理安装、升级和卸载见[使用指南](operations.md#管理本机服务)。

## 本机服务

仓库包含已构建的导航页资源，单独编译 Rust 服务可以跳过 Node.js。**开发页会直接写入所连接的书签库。** 请在新终端中用独立数据目录和空闲端口试跑，勿连接日常使用的同步目录。

### Windows

准备 Rust stable、MSVC C++ 构建工具和 Windows SDK。在 PowerShell 中执行以下命令。

```powershell
cargo build --release --locked
$env:YOPO_DATA_DIR = Join-Path $env:TEMP ("yopo-dev-" + [guid]::NewGuid().ToString("N"))
$env:YOPO_PORT = '0'
.\target\release\yopo.exe open
.\target\release\yopo.exe status
```

试用结束后在同一终端运行 `.\target\release\yopo.exe stop`。若编译目录里的程序正在使用，可通过 Cargo 的 `--target-dir` 指定单独的构建目录，后续命令也要指向该目录中的程序。

### macOS 与 Linux

使用 Rust stable 和系统编译工具。macOS 需要 Xcode 命令行工具。Ubuntu 24.04 的构建依赖包括 `build-essential pkg-config libssl-dev libdbus-1-dev`。指定的数据目录须归当前用户所有，权限为 700。

```sh
cargo build --release --locked
export YOPO_DATA_DIR="$(mktemp -d)" YOPO_PORT=0
./target/release/yopo open
./target/release/yopo status
```

试用结束后在同一终端执行 `./target/release/yopo stop`。手动测试同步凭据时请使用隔离的系统登录会话，避免写入日常使用的钥匙串或 Secret Service。

### 查看运行状态

`YOPO_PORT=0` 让系统分配空闲端口。`open` 启动或复用服务，输出实际地址并打开浏览器。没有桌面环境可改用 `serve` 在前台运行。导航页右上角的「设置」显示连接状态和服务版本，无需托盘。开发时可用 `status` 查看服务，用 `doctor` 检查当前程序和浏览器的注册关系。源码构建不包含一键安装记录。

## 前端工作区

使用 Node.js 24 和 pnpm 10.11.1。在根目录运行 `pnpm install --frozen-lockfile`。

| 命令 | 用途 |
| --- | --- |
| `pnpm dev:web` | 启动 Vite 开发服务器，默认访问 `http://127.0.0.1:5173/`，代理到本机服务 |
| `pnpm build:web` | 构建导航页并更新嵌入 Rust 的 HTML、JS、CSS |
| `pnpm check:web` | 校验已提交的页面资源，不覆盖它们 |
| `pnpm build:extension` | 构建 Chromium MV3 扩展，更新固定加载路径 |
| `pnpm build` | 构建导航页和 Chromium MV3 扩展 |
| `pnpm build:all` | 构建导航页、四种扩展目标并校验输出 |

用 Vite 调试时，按[使用独立数据开发](../apps/web/README.md#使用独立数据开发)为服务和代理指定同一端口。修改导航页后先执行 `pnpm build:web`，再编译 Rust 并重新启动新程序。正在运行的服务会继续使用原来嵌入的资源。

[导航页](../apps/web/README.md)使用 React、TypeScript 和 Vite，[扩展](../apps/extension/README.md)使用 WXT 和 React。两者共用 `packages/ui`、`packages/sdk` 和 `packages/protocol`。原生书签切换与恢复逻辑在 `packages/bookmark-core`。详见[工作区边界](architecture.md#pnpm-工作区边界)。

## 加载浏览器扩展

执行 `pnpm build:all`，在独立的浏览器配置文件中查看扩展界面。

- **Chrome 或 Edge**　在扩展管理页打开开发者模式，加载已解压的 `apps/extension` 目录。修改源码并重新构建后，从同一目录重新加载，以便复用测试数据。
- **Firefox**　在 `about:debugging#/runtime/this-firefox` 选择「临时载入附加组件」，打开 `apps/extension/.output/firefox-mv3/manifest.json`。临时扩展会在 Firefox 退出时卸载。

一键安装为商店扩展配置本机通信。单独加载开发构建不会自动连接刚编译的测试服务，浏览器中的扩展仍可能访问当前系统账号已注册的程序。**要联调原生书签，请用下方的隔离测试。** 这些测试使用临时浏览器配置和测试程序，不需要更改系统注册。

## 本地检查

准备 Node.js 24、pnpm 10.11.1、Rust stable 和 uv，先按[前端工作区](#前端工作区)安装依赖。以下检查使用 debug 构建。

```powershell
cargo build --locked
cargo test --locked
cargo clippy --locked --all-targets -- -D warnings
pnpm typecheck
pnpm test
pnpm check:web
pnpm test:daemon
```

完成扩展构建后，安装测试用的 Chromium，再运行导航页和扩展联调。

```powershell
uv run --with playwright python -m playwright install chromium
uv run tests/web_smoke.py
uv run apps/extension/tests/chromium_smoke.py
```

可通过 `YOPO_EXE` 为 Node.js 测试指定本机程序，通过 `YOPO_TEST_BIN` 和 `YOPO_TEST_CHROMIUM` 为 Python 测试指定程序及浏览器。导航页测试会关闭托盘并检查设置入口和配置保留。其他目标见[导航页验证](navigation.md#从源码验证)及[扩展测试](../apps/extension/README.md#测试)。

macOS 或 Linux 上另可运行以下检查，第一条使用前面编译的 release 程序。

```sh
YOPO_TEST_BIN="$PWD/target/release/yopo" uv run --no-project python tests/unix_runtime.py
uv run --no-project python tests/unix_install.py
```

## 打包与发布

- Windows 在 PowerShell 运行 `.\scripts\package.ps1` 构建便携包，校验内嵌导航页和五档图标。可用 `-TargetDir` 指定独立构建目录。
- macOS 和 Linux 在干净的检出中用 Python 3.11+ 执行 `uv run --no-project python scripts/ci/artifacts.py --unix`。打包使用当前架构的 release 构建，归档、报告和校验文件位于新建的 `dist/ci`。
- [构建与验收](../scripts/ci/README.md) · [一键安装清单](../scripts/ci/README.md#发布一键安装清单) · [版本发布](store-release.md) · [桌面签名](signing.md) · [英文商店素材](../scripts/marketing/README.md) · [品牌资源](../assets/brand/README.md)
