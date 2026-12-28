# 浏览器商店发布待办

## 0.9.0 首次提审记录

2026-12-27 已通过三家开发者后台提交公开审核。上架状态以后台为准。请在已有条目更新版本，保留对应的浏览器 ID 和 [Native Messaging 注册](operations.md#从浏览器商店安装)。

| 渠道 | 标识与首次提交 | 核对入口 |
| --- | --- | --- |
| Chrome | `amgcoppimcnphahjpmimgonlleiflgdk`，审核通过后自动发布 | [Chrome 开发者后台](https://chrome.google.com/webstore/devconsole) |
| Edge | CRX ID `boekofglnhkncggdoiockcnokmbdfeci`，Store ID `0RDCKF782XVD`，Product ID `f4c2b25b-4861-4acf-b174-d8280a92266d` | [Partner Center](https://partner.microsoft.com/dashboard/microsoftedge/overview) |
| Firefox | Gecko ID `yopo@local.yopo.app`，桌面版，版本记录 `6934210`，文件 `5478213`，已附审核源码 | [AMO 版本管理](https://addons.mozilla.org/en-US/developers/addon/yopo-bookmark-spaces/versions/6934210) |

[官网](https://yopo.milly.me/)由 [pages 分支](https://github.com/millylee/yopo/tree/pages)发布。0.9.0 商店配套 ZIP 已交付审核，校验值见[下载清单](https://yopo.milly.me/downloads/SHA256SUMS.txt)。后续更新配套程序时另发新版本，保留已提交的下载及其校验值。Windows 内测安装器仍使用独立身份。

## 后续版本

**在已通过构建的 main 提交上打标签。** 先确认三个商店的首版已上架、凭据可用、现有版本没有待处理的审核。Edge 的更新接口只能操作已发布的产品。商店文案、推广素材和隐私申报随功能变化单独维护。

下面用 `v0.9.1` 举例。推送标签会公开发布，执行前确认提交和版本号。仅想试跑时请用下方的演练命令。

```powershell
git switch main
git pull --ff-only
git tag v0.9.1
git push origin refs/tags/v0.9.1
```

| 入口 | 结果 |
| --- | --- |
| PR 或分支推送 | 检查代码、集成、打包和安装，不访问商店环境 |
| 手动运行并填写 `rehearsal_tag` | 模拟指定版本的构建与附件清单，不写标签和 Release，不提审 |
| 推送 `v0.9.1-beta.1` 或 `v0.9.1-rc.1` | 发布 GitHub Pre-release，保留独立附件，不改变正式下载入口，不提审 |
| 推送 `v0.9.1` 等正式标签 | 发布 GitHub Release，生成更新说明、校验附件，分别提交 Chrome、Edge 和 Firefox |
| 指定正式标签并手动选择 `retry_store` | 从该版本已公开的原始附件只重试选定商店，不重建、不改 Release |

发布标签受 `Yopo release tags` 规则限制，只有仓库管理员可创建、修改和删除。保留已发布的标签，修复问题应发新版本。自动发布只接受主线历史中的受保护标签。三个数字均为 0 到 65535 的十进制整数，不补零，版本须晚于 0.9.0 及最新正式版。构建机在临时检出中将数字版本写入扩展、网页、Cargo.toml 和 Cargo.lock。预发布后缀保留在 GitHub 标签和发行记录中，例如 `v0.9.1-beta.1` 内部版本为 `0.9.1`。预发布包请在独立测试环境使用。

```powershell
# 安全演练。只构建，不发布
gh workflow run build.yml --ref main -f rehearsal_tag=v0.9.1-beta.1

# 确认该版本已发布且 Edge 更新确实失败后，再单独重试
gh workflow run build.yml --ref v0.9.1 -f retry_store=edge
```

### 凭据与权限

在仓库的 [Environments](https://github.com/millylee/yopo/settings/environments) 下配置对应渠道，只允许 `v*.*.*` 标签部署。普通分支和 PR 不使用这些环境。每个渠道使用独立作业。常规打标签不需要在本机保存商店密钥。

| 环境 | 配置项 | 来源 |
| --- | --- | --- |
| `store-chrome` | Variables 中的 `CWS_PUBLISHER_ID`、`CWS_AUTH_MODE=service-account`、`GOOGLE_WORKLOAD_IDENTITY_PROVIDER`、`GOOGLE_SERVICE_ACCOUNT` | [Google 身份联合](https://cloud.google.com/iam/docs/workload-identity-federation-with-deployment-pipelines)与 [Chrome 发布者绑定](https://developer.chrome.com/docs/webstore/service-accounts) |
| `store-edge` | Secrets 中的 `EDGE_CLIENT_ID`、`EDGE_API_KEY` | [Partner Center → Publish API](https://partner.microsoft.com/en-us/dashboard/microsoftedge/publishapi)，检查到期日，换钥后再验证旧密钥是否可撤销 |
| `store-firefox` | Secrets 中的 `AMO_JWT_ISSUER`、`AMO_JWT_SECRET` | [AMO Manage API Keys](https://addons.mozilla.org/en-US/developers/addon/api/key/)，使用对应的 JWT issuer 和 secret |

Google 默认走 OIDC 短期令牌，无需下载私钥。身份条件限定仓库及所有者数字 ID、`millylee/yopo`、`store-chrome`、正式标签和 `.github/workflows/build.yml`。迁移仓库或重命名工作流时必须同步核对 Google 的信任条件。仅给该仓库在专用服务账号上授予 Workload Identity User。Chrome 发布者的服务账号授权覆盖发布者下的其他条目，因此要保护有权推送标签的账号。

如改用 OAuth，在 Chrome 环境移除服务账号模式变量，再配置 `CWS_CLIENT_ID`、`CWS_CLIENT_SECRET` 和 `CWS_REFRESH_TOKEN` 三个 Secrets，范围为 `https://www.googleapis.com/auth/chromewebstore`。切勿把任何密钥粘贴进仓库、工作流、命令参数、聊天或构建日志。

### 归档和故障恢复

- 新版本的受保护标签会同时构建 Linux 和 macOS 的 x64、ARM64 四个桌面包。发布任务只接受同一次运行、同一提交和同一标签下的归档，校验后将它们纳入 Release 和统一的 `SHA256SUMS`。0.9.0 的历史附件保持原样。
- 正式下载固定使用 [Yopo-Windows-x64-Store.zip](https://github.com/millylee/yopo/releases/latest/download/Yopo-Windows-x64-Store.zip) 和 [SHA256SUMS](https://github.com/millylee/yopo/releases/latest/download/SHA256SUMS)，每个历史版保留在 [Releases](https://github.com/millylee/yopo/releases)。审核说明使用对应标签的下载地址。
- 创建 Release 前核对提交和标签。在草稿中上传全部附件，检查 GitHub 返回的 SHA-256 后公开。已有版本只读验证，不覆盖。若遇到未完成草稿，先核对原构建附件与校验值，补全前不要推送同名标签或覆盖已发布的附件。
- 提审只使用最新正式版。三个商店相互独立。缺少密钥或一个渠道失败不会删除 Release 或中断另外两家。可在 Actions 或 GitHub 提交状态中查看 `yopo/<tag>/<channel>`。成功表示商店已受理，公开时间由审核决定。
- 已成功的任务再次运行会跳过。Edge 如已拿到发布任务号，重跑只查询该任务。若在最终提审时断网且状态未知，流程会阻止再次发送。请先从对应开发者后台核对版本，保留回执。如确认商店没有收到提交，再由维护者对该提交的同名状态记录为失败，之后才单独重试。不得通过移动标签重发。
- 0.9.0 是用历史构建补建的 [Release](https://github.com/millylee/yopo/releases/tag/v0.9.0)，三家商店已有单独提审记录。后续工作流会拒绝提审 0.9.0。

## 首发与后续更新

| 渠道 | 首次准备 | 后续自动化与审核 |
| --- | --- | --- |
| Chrome Web Store | [注册开发者](https://developer.chrome.com/docs/webstore/register)，启用两步验证。在开发者后台上传首版、填写商店资料和隐私声明，记录发布者 ID 和正式扩展 ID。 | [Chrome Web Store API v2](https://developer.chrome.com/docs/webstore/using-api) 支持 OAuth 2.0 或[关联服务账号](https://developer.chrome.com/docs/webstore/service-accounts)。上传递增版本的 ZIP，查验上传结果，调用 `publish` 提审，再用 `fetchStatus` 跟进审核。 |
| Microsoft Edge Add-ons | 在 Partner Center [注册 Edge 开发者](https://learn.microsoft.com/en-us/microsoft-edge/extensions/publish/create-dev-account)并完成首次发布。启用 Publish API，记录产品 ID、客户端 ID 与 API 密钥。产品 ID 与浏览器扩展 ID 分开保存。 | [Update REST API v1.1](https://learn.microsoft.com/en-us/microsoft-edge/extensions/update/api/using-addons-api) 可更新已发布条目。上传 ZIP，轮询上传操作，然后提交发布并轮询结果。`202 Accepted` 只说明已受理。 |
| Firefox AMO | [关联 Mozilla 账号并核对开发者协议](https://extensionworkshop.com/documentation/publish/submitting-an-add-on/)，申请 AMO JWT issuer 和 secret。首次公开提交需补齐商店元数据、正式 Gecko ID 和审核说明。 | [web-ext 8 及以上](https://extensionworkshop.com/documentation/develop/web-ext-command-reference/) 可通过 `web-ext sign --channel listed` 首次提交及更新，首版提供 `--amo-metadata`。自分发签名用 `unlisted`。两种渠道都会自动校验，仍可能[转人工审核或后续复审](https://extensionworkshop.com/documentation/publish/signing-and-distribution-overview/)。 |

## GitHub Actions 接入

- [x] 在无发布凭据的任务中用锁文件安装依赖，运行 `pnpm typecheck`、`pnpm test`、`pnpm --filter @yopo/extension build:all` 和 `pnpm verify:builds`。按[WXT 发布指南](https://wxt.dev/guide/essentials/publishing.html)分别打包 Chromium MV3 和 Firefox MV3，检查 ZIP 根目录的 manifest 与版本。不要打包整个开发目录、Windows 程序、内测公钥或个人数据。
- [x] Firefox 一并提供[可复现构建的源码包](https://extensionworkshop.com/documentation/publish/source-code-submission/)，包含工作区依赖、品牌资源、锁文件和构建说明。在空目录解压重建并核对产物。正式 Gecko ID、Chrome 和 Edge 正式 ID 分别纳入对应的 Native Host 许可清单，验证现有绑定的迁移方案。
- [x] 仅从受保护的发布标签或人工触发的可信版本提审。各渠道独立使用最小权限的发布凭据，按仓库套餐配置 [GitHub 环境审批](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments)。不支持审批时保留人工发布步骤。禁向外部 PR 暴露密钥，固定第三方 Action 的完整提交 SHA，令牌不进日志、缓存或制品。参见 [GitHub Actions 安全指南](https://docs.github.com/en/actions/reference/security/secure-use)。
- [ ] 仅构建演练已通过。下一正式版本用授权账号分别提审。记录提交版本、渠道任务 ID 和审核结果。超时后先查状态，避免重复提交。商店文案、图片和隐私声明单独验收，不假定上传 ZIP 会同步更新这些资料。

## 三语与宣传图

- [x] 首批覆盖简体中文、繁体中文和英文。为扩展建立 `_locales/zh_CN`、`_locales/zh_TW`、`_locales/en` 的 `messages.json` 和默认语言，按[浏览器国际化规范](https://developer.chrome.com/docs/extensions/reference/api/i18n)检查名称、描述、弹窗、书签管理页与错误提示。导航页、接入指南和各商店的文案、隐私说明、截图说明分别校对。
- [x] 统一以英文制作推广素材。五张 1280 × 800 场景图展示空间切换、导航与公共收藏、重复项整理、批量移动和离线导航。首图注明 Windows 程序依赖，并配两张品牌宣传横幅。截图只含虚构数据。三语商店说明和题注单独维护。

| 渠道 | 图标与截图 | 宣传素材及本地化 |
| --- | --- | --- |
| [Chrome 商店素材规范](https://developer.chrome.com/docs/webstore/cws-dashboard-listing) | 图标 128 × 128，截图 1–5 张，1280 × 800 或 640 × 400。 | 可选小图 440 × 280、大图 1400 × 560，均可用 PNG 或 JPEG。截图可分语言，两种宣传图共用，本版选择简短英文文案。 |
| [Edge 商店素材规范](https://learn.microsoft.com/en-us/microsoft-edge/extensions/publish/publish-extension) | 每种语言的方形图标至少 128 × 128，推荐 300 × 300。截图选填，最多 6 张，1280 × 800 或 640 × 480。 | 可按语言分别提供小图 440 × 280、大图 1400 × 560，后者使用 PNG。各语言可复用相同素材。 |
| [Firefox AMO 素材指南](https://extensionworkshop.com/documentation/develop/create-an-appealing-listing/) | 图标准备 32 × 32 和 64 × 64，PNG 或 JPEG。截图推荐 1280 × 800，其他尺寸推荐 1.6∶1。 | 各语言共用一套截图，可翻译截图说明。本版共用英文图并提供三语题注。 |
