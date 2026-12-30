# Yopo 构建与验收

工作流入口为仓库根目录的 `.github/workflows/build.yml`。构建和测试只读仓库。独立的 Release 作业负责上传公开附件。各商店更新作业重新下载正式 Release 的文件，校验通过后才申请提审。详见[标签、凭据和重试](../../docs/store-release.md)。

| 触发方式 | 可下载的 Actions 制品 |
| --- | --- |
| PR、分支推送 | Windows 构建报告和 `SHA256SUMS`，以及下述四个桌面构建。分支推送另附 `yopo-windows-store` |
| 未受保护的版本标签 | Windows 构建报告和 `SHA256SUMS` |
| 手动构建、受保护的版本标签 | 报告、四份扩展 ZIP、源码、审核源码、Windows 程序、商店配套包、便携包、Inno Setup 安装器、英文素材 |
| 手动勾选 `experimental_cli`、填写演练版本或推送受保护的版本标签 | 另有 Linux 与 macOS 桌面包，分别提供 x64 和 ARM64 |

Actions 临时制品保留 14 天。受保护的新版本标签还会产生独立的 GitHub Release，公开附件不受 14 天期限约束。Windows 安装器和程序均未签名。商店 ZIP 为提审输入，正式签名版由各商店分发。

运行 `uv run --no-project python -m unittest discover -s scripts/ci -p "test_*.py"` 检查版本、附件、三家接口的模拟响应和重试保护。在 `main` 上手动运行工作流，填写 `rehearsal_tag` 可演练打包，不创建标签、Release 或商店提交。

### 浏览器同步回归

Windows 手动构建和受保护标签构建复用生成商店图片时安装的 Chromium，先在临时配置中验证卸载重装、绑定交接、目录合并、三端核对、离线回写、账户来源切换及多配置共享，再打包。任一脚本失败会阻止后续发布。各测试只使用合成数据，移除临时扩展的 Native Messaging 权限后由测试进程转发消息，不读取当前用户的浏览器注册。

账户来源切换使用模拟事件，未登录 Google。Chromium 和 Firefox 的跨浏览器测试还需要本机的 Firefox 和 GeckoDriver，运行方法见[扩展联调说明](../../apps/extension/README.md)。

## 发布一键安装清单

构建和商店提审都不会自动把任意提交推给已经安装的用户。`yopo update` 只接受维护者签过的官网清单。安装脚本通过 HTTPS 首次获取，用户可在执行前查看源码。SHA-256 校验与清单验签保护安装包，不能替代对初始脚本来源的信任，也不等同于平台代码签名或 Apple 公证。

在待发布提交的干净检出中使用 GitHub CLI、Python 3.11+ 和 Windows 上的 PowerShell 7.4+。签名机仅在本地使用当前 Windows 账号通过 DPAPI 解封 `%LOCALAPPDATA%\YopoRelease\install-v1.dpapi`。备份此账号的加密环境和密钥文件，禁止将它们复制到仓库或构建产物。现有公钥见 `packaging/install-public.pem`。轮换公钥前须确认已安装的客户端能验证新清单，切勿用新密钥直接替换线上清单。

1. 预览版用 `uv run --no-project python scripts/ci/collect_install.py --run <分支构建编号> --out work/candidate` 收集同一成功提交的五个包。正式版在最新正式标签的检出中将 `--run <分支构建编号>` 换为 `--latest`，从 Release 获取已校验的附件。临时目录每次都使用新路径。
2. 核对提交、文件名、摘要和安装脚本。运行 `./scripts/ci/sign-install.ps1 -Source pages -PackageDir work/candidate -OutputDir work/signed -PreviousManifest <现有清单路径>`。首次发布省略最后一个参数，正式版用 `-Source github`。序号使用签名时的 UTC Unix 秒，安装器拒绝旧序号。需要回退时先复验兼容性，用新序号签署确认可用的构建。
3. 预览包先发布到 `pages` 分支的 `downloads/desktop/<完整提交哈希>/`，只放五个归档。正式版使用固定的 Release 标签链接。确认可下载且 SHA-256 一致后，将两个 `scripts/install.*` 复制到网站根目录，把新清单放到 `install/manifest-v1.txt`。保持清单、Shell 引导脚本为 LF 无 BOM。不要覆盖已提交审核的文件。
4. 用 `curl -fsSL https://yopo.milly.me/install.sh | sh -s -- --verify-only` 检查 Unix 下载。在 Windows 将脚本下载到临时目录，审阅后用 `./install.ps1 -VerifyOnly` 检查。两者仅验签并校验下载，不写入安装路径。最后在临时用户环境验证安装、重装、诊断、升级、卸载和数据保留。

## 扩展源码重建

源码包来自构建提交的 Git 对象。发版时，四个版本文件采用与构建完全相同的标签版本。解压完整 `-source.zip` 到空目录，在包含 `pnpm-lock.yaml` 的目录运行以下命令。使用 Node.js 24、pnpm 10.11.1。精简的 `-amo-source.zip` 仅用于重建 Firefox，按其根目录的 [README](amo-build.md) 操作。

```powershell
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test
pnpm build:web
pnpm --filter @yopo/extension build:all
pnpm verify:builds
```

四份构建分别位于 `apps/extension/.output/{chrome-mv3,chrome-mv2,firefox-mv3,firefox-mv2}`，其中 Chrome MV3 也可供 Edge 使用。逐个比对 ZIP 内的相对文件名和内容。商店候选 ZIP 在根目录保留 `manifest.json`，不带固定扩展公钥，默认不接管新标签页。MV2 制品仅用于测试。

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

若开发机上的 `target/release/yopo.exe` 仍在运行，请用独立的干净检出，或统一指定新构建目录。例如 Cargo 和 `artifacts.py` 使用 `--target-dir target/candidate`，两个打包脚本都传入 `-TargetDir target/candidate`，测试路径同时指向该目录的 `release/yopo.exe`。打包脚本仅创建新的 `dist/ci`，发现已有目录时停止，避免把其他批次的文件混入本次报告。构建 Windows 安装器需要完整仓库，扩展审核源码 ZIP 不含所需的打包公钥。

## 验收边界

Windows 安装测试在空白的 GitHub 托管机器上执行。

- [一键安装测试](managed-smoke.ps1)使用本地签名清单和打包后的 CLI，检查三款浏览器的注册、服务启动、更新后恢复运行、卸载清理与数据库保留。它不访问官网发布渠道。
- [Inno Setup 测试](installer-smoke.ps1)检测到已有数据、注册、进程或程序目录会立即退出。测试以非交互方式安装，读取三款浏览器的 Host 清单，模拟浏览器交换本机消息，保存一个虚构书签。两次重装验证新标签页的启用与关闭，最后卸载并核对数据库保留。

浏览器商店安装、人工授权、使用真实云服务和直接通过浏览器查找系统注册仍需另验。

Linux 和 macOS 使用原生 runner 构建。每项任务在临时用户目录验证安装、重装、三款浏览器的宿主消息和卸载。测试用本机 WebDAV/S3 模拟服务以及专用钥匙串或 Secret Service。默认不在开发者桌面钥匙串中运行凭据测试。产物为 `yopo-unix-{linux,macos}-{x64,arm64}`，内含安装归档、报告和校验值。macOS 应用仅有临时签名。

发布演练和受保护标签构建均按精确文件名、版本、提交和 SHA-256 核对四份归档，再与 Windows 和扩展制品合并清单。缺少任何一份时停止发布。分支构建不创建 Release，也不触发商店提审。
