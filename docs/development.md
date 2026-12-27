# 从源码运行 Yopo

以下命令在 Windows x64 的 PowerShell 中从仓库根目录运行。只想使用已发布的程序时，可直接看[安装与接入](operations.md#从浏览器商店安装)。

## 本机服务

准备 Rust stable、MSVC C++ 构建工具和 Windows SDK。仓库已包含编译好的导航页资源，单独构建本机服务可以跳过 Node.js。

```powershell
cargo build --release --locked
.\target\release\yopo.exe open
```

`open` 启动或复用本机服务并打开导航页。使用 `serve` 在前台运行，`status` 查看地址，`stop` 退出。默认地址为 `http://127.0.0.1:17321/`。

**开发页写入的是它所连接的书签库。** 若本机已有日常使用的 Yopo，请先按 [Web 开发说明](../apps/web/README.md#使用独立数据开发)设置独立的数据目录和端口，使用测试配置文件。避免覆盖正在运行的 `yopo.exe`，编译时可以另指定 `--target-dir`。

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

修改导航页后先执行 `pnpm build:web`，再编译 Rust 并重新启动新程序。正在运行的服务会继续使用原来嵌入的资源。

[导航页](../apps/web/README.md)使用 React、TypeScript 和 Vite，[扩展](../apps/extension/README.md)使用 WXT 和 React。两者共用 `packages/ui`、`packages/sdk` 和 `packages/protocol`。原生书签切换与恢复逻辑在 `packages/bookmark-core`。详见[工作区边界](architecture.md#pnpm-工作区边界)。

## 加载浏览器扩展

1. 执行 `pnpm build:all`，在浏览器中新建测试配置文件。
2. 在 Chrome 或 Edge 的扩展管理页开启开发者模式，加载已解压的 `apps/extension`，复制扩展 ID。已有开发版继续使用同一目录，路径变化可能导致扩展 ID 和本地存储变化。
3. 在仓库根目录按浏览器注册。下面以 Chrome 为例，Edge 使用 `-Browser Edge`。加 `-WhatIf` 可预览操作，使用自定义构建路径时传入 `-Executable` 和程序绝对路径。

```powershell
$chromeId = Read-Host '当前加载的 Chrome 扩展 ID'
.\scripts\register-host.ps1 -Browser Chrome -ExtensionId $chromeId
```

Firefox 使用 `.\scripts\register-host.ps1 -Browser Firefox` 注册，在 `about:debugging#/runtime/this-firefox` 临时载入 `apps/extension/.output/firefox-mv3/manifest.json`。兼容性测试可改用 MV2，两个版本共用同一 ID。临时扩展会随 Firefox 退出而卸载。

注册后按[接入步骤](operations.md#开发者加载)预览测试目录并验证切换。商店版与开发版之间的迁移请看[恢复与迁移](operations.md#恢复与迁移)。

## 本地检查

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

服务集成测试默认使用 debug 构建。完成扩展构建后，可运行 `uv run apps/extension/tests/chromium_smoke.py`，通过 `YOPO_TEST_CHROMIUM` 指定测试浏览器。测试使用独立配置文件和临时数据库。其他目标与跨浏览器测试见[扩展说明](../apps/extension/README.md)。

## 打包与发布

- `.\scripts\package.ps1` 构建便携包，验证内嵌导航页和五档图标。编译时如需避开运行中的程序，请传入独立的 `-TargetDir`。
- `.\scripts\package-preview.ps1` 使用 Inno Setup 6 生成[内测安装包](operations.md#内测安装包)，可通过 `-Compiler` 指定 `ISCC.exe`。内测 ID 只写入独立副本，商店版使用各渠道的正式 ID。
- [构建与验收](../scripts/ci/README.md) · [版本发布](store-release.md) · [桌面签名](signing.md) · [英文商店素材](../scripts/marketing/README.md) · [品牌资源](../assets/brand/README.md)
