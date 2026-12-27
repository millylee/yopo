# Yopo 构建与验收

工作流入口为仓库根目录的 `.github/workflows/build.yml`。只需要读取仓库的权限。它不会创建 GitHub Release、调用商店提审接口或使用签名凭据。

| 触发方式 | 可下载的 Actions 制品 |
| --- | --- |
| PR、分支推送、普通版本标签 | 构建报告和 `SHA256SUMS` |
| 手动触发、受保护的版本标签 | 报告、四份扩展 ZIP、源码 ZIP、Windows 程序、便携包、内测安装器、英文商店素材 ZIP |
| 手动勾选 `experimental_cli`、受保护的版本标签 | 另有 Linux 与 macOS CLI 试验包和各自的校验值 |

标签必须是与组件版本一致的 `vX.Y.Z`。受保护标签由仓库规则决定，需要维护者另行配置。构建产物保留 14 天。安装器和程序均未签名，扩展压缩包也没有通过商店审核。

## 扩展源码重建

源码包来自构建提交的 Git 对象。解压到空目录，在包含 `pnpm-lock.yaml` 的目录运行以下命令。使用 Node.js 24、pnpm 10.11.1。

```powershell
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test
pnpm build:web
pnpm --filter @yopo/extension build:all
pnpm verify:builds
```

四份构建分别位于 `apps/extension/.output/{chrome-mv3,chrome-mv2,firefox-mv3,firefox-mv2}`，其中 Chrome MV3 也可供 Edge 使用。逐个比对 ZIP 内的相对文件名和内容。商店候选 ZIP 在根目录保留 `manifest.json`，不带内测公钥或默认新标签页接管。MV2 制品供兼容性验证使用。

## Windows 开发机

在干净的完整 Git 仓库中使用 Windows x64、Rust stable MSVC、Windows SDK、Inno Setup 6 及 Python 3.11 以上。在以上前端构建完成后运行以下命令。

```powershell
cargo clippy --locked --all-targets -- -D warnings
cargo test --locked
cargo build --locked --release
$env:YOPO_EXE = (Resolve-Path target/release/yopo.exe).Path
pnpm test:daemon
.\scripts\package.ps1 -SkipBuild
.\scripts\package-preview.ps1 -TargetDir target -SkipBuild
uv run --no-project --with 'playwright==1.66.0' python -m playwright install chromium
uv run --no-project --with 'playwright==1.66.0' python scripts/marketing/render.py --locale en
uv run --no-project python scripts/ci/artifacts.py --with-media
```

若开发机上的 `target/release/yopo.exe` 仍在运行，请用独立的干净检出，或统一指定新构建目录。例如 Cargo 和 `artifacts.py` 使用 `--target-dir target/v0.9.0`，两个打包脚本都传入 `-TargetDir target/v0.9.0`，测试路径同时指向该目录的 `release/yopo.exe`。打包脚本仅创建新的 `dist/ci`，发现旧目录时停止，避免把其他批次的文件混入本次报告。用于审查扩展的源码 ZIP 不含 Windows 内测公钥，构建 Windows 安装器需要完整仓库。

## 验收边界

安装器烟测只允许在空白的 GitHub 托管 Windows 机器上执行。检测到已有数据、注册、进程或程序目录会立即退出。测试以非交互方式安装，读取 Chrome、Edge 和 Firefox 的 Host 清单并按浏览器参数交换本机消息，保存一个虚构书签，两次重装验证新标签页从默认关闭到勾选启用、再取消，最后卸载并核对数据库保留。浏览器商店安装、人工授权、使用真实云服务和直接通过浏览器查找系统注册仍需另验。

非 Windows 试验包仅提供 CLI 和本机网页，建议用独立的数据目录及 `yopo serve` 试用。尚未提供这些平台的凭据存储、托盘或浏览器注册安装程序。
