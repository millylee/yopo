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

**三个渠道都能从 GitHub Actions 构建并提交更新。** 首次创建 Chrome 和 Edge 商店条目要经过各自的开发者后台，Firefox 可通过接口首次提交。自动化可以跟踪提交状态，商店仍决定是否通过审核、何时上架。

**当前进度**　[WXT 配置](../apps/extension/wxt.config.ts)和[构建检查](../scripts/verify-builds.mjs)已有四种本地产物。Windows 便携包、内测安装包和固定 ID 的内测副本均独立于商店发行。0.9.0 已准备[三语商店文案](store-listings.md)、[英文推广图](../scripts/marketing/README.md)及[构建工作流](../scripts/ci/README.md)。工作流不包含真实提审或商店凭据。

## 首发与后续更新

| 渠道 | 首次准备 | 后续自动化与审核 |
| --- | --- | --- |
| Chrome Web Store | [注册开发者](https://developer.chrome.com/docs/webstore/register)，启用两步验证。在开发者后台上传首版、填写商店资料和隐私声明，记录发布者 ID 和正式扩展 ID。 | [Chrome Web Store API v2](https://developer.chrome.com/docs/webstore/using-api) 支持 OAuth 2.0 或[关联服务账号](https://developer.chrome.com/docs/webstore/service-accounts)。上传递增版本的 ZIP，查验上传结果，调用 `publish` 提审，再用 `fetchStatus` 跟进审核。 |
| Microsoft Edge Add-ons | 在 Partner Center [注册 Edge 开发者](https://learn.microsoft.com/en-us/microsoft-edge/extensions/publish/create-dev-account)并完成首次发布。启用 Publish API，记录产品 ID、客户端 ID 与 API 密钥。产品 ID 与浏览器扩展 ID 分开保存。 | [Update REST API v1.1](https://learn.microsoft.com/en-us/microsoft-edge/extensions/update/api/using-addons-api) 可更新已发布条目。上传 ZIP，轮询上传操作，然后提交发布并轮询结果。`202 Accepted` 只说明已受理。 |
| Firefox AMO | [关联 Mozilla 账号并核对开发者协议](https://extensionworkshop.com/documentation/publish/submitting-an-add-on/)，申请 AMO JWT issuer 和 secret。首次公开提交需补齐商店元数据、正式 Gecko ID 和审核说明。 | [web-ext 8 及以上](https://extensionworkshop.com/documentation/develop/web-ext-command-reference/) 可通过 `web-ext sign --channel listed` 首次提交及更新，首版提供 `--amo-metadata`。自分发签名用 `unlisted`。两种渠道都会自动校验，仍可能[转人工审核或后续复审](https://extensionworkshop.com/documentation/publish/signing-and-distribution-overview/)。 |

## GitHub Actions 接入

- [x] 在无发布凭据的任务中用锁文件安装依赖，运行 `pnpm typecheck`、`pnpm test`、`pnpm --filter @yopo/extension build:all` 和 `pnpm verify:builds`。按[WXT 发布指南](https://wxt.dev/guide/essentials/publishing.html)分别打包 Chromium MV3 和 Firefox MV3，检查 ZIP 根目录的 manifest 与版本。不要打包整个开发目录、Windows 程序、内测公钥或个人数据。
- [ ] Firefox 一并提供[可复现构建的源码包](https://extensionworkshop.com/documentation/publish/source-code-submission/)，包含工作区依赖、品牌资源、锁文件和构建说明。在空目录解压重建并核对产物。正式 Gecko ID、Chrome 和 Edge 正式 ID 分别纳入对应的 Native Host 许可清单，验证现有绑定的迁移方案。
- [ ] 仅从受保护的发布标签或人工触发的可信版本提审。各渠道独立使用最小权限的发布凭据，按仓库套餐配置 [GitHub 环境审批](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments)。不支持审批时保留人工发布步骤。禁向外部 PR 暴露密钥，固定第三方 Action 的完整提交 SHA，令牌不进日志、缓存或制品。参见 [GitHub Actions 安全指南](https://docs.github.com/en/actions/reference/security/secure-use)。
- [ ] 先演练仅构建和校验，再用授权的正式账号分别提审。记录提交版本、渠道任务 ID 和审核结果。超时后先查状态，避免重复提交。商店文案、图片和隐私声明单独验收，不假定上传 ZIP 会同步更新这些资料。

## 三语与宣传图

- [x] 首批覆盖简体中文、繁体中文和英文。为扩展建立 `_locales/zh_CN`、`_locales/zh_TW`、`_locales/en` 的 `messages.json` 和默认语言，按[浏览器国际化规范](https://developer.chrome.com/docs/extensions/reference/api/i18n)检查名称、描述、弹窗、书签管理页与错误提示。导航页、接入指南和各商店的文案、隐私说明、截图说明分别校对。
- [x] 统一以英文制作推广素材。五张 1280 × 800 场景图展示空间切换、导航与公共收藏、重复项整理、批量移动和离线导航。首图注明 Windows 程序依赖，并配两张品牌宣传横幅。截图只含虚构数据。三语商店说明和题注单独维护。

| 渠道 | 图标与截图 | 宣传素材及本地化 |
| --- | --- | --- |
| [Chrome 商店素材规范](https://developer.chrome.com/docs/webstore/cws-dashboard-listing) | 图标 128 × 128，截图 1–5 张，1280 × 800 或 640 × 400。 | 可选小图 440 × 280、大图 1400 × 560，均可用 PNG 或 JPEG。截图可分语言，两种宣传图共用，本版选择简短英文文案。 |
| [Edge 商店素材规范](https://learn.microsoft.com/en-us/microsoft-edge/extensions/publish/publish-extension) | 每种语言的方形图标至少 128 × 128，推荐 300 × 300。截图选填，最多 6 张，1280 × 800 或 640 × 480。 | 可按语言分别提供小图 440 × 280、大图 1400 × 560，后者使用 PNG。各语言可复用相同素材。 |
| [Firefox AMO 素材指南](https://extensionworkshop.com/documentation/develop/create-an-appealing-listing/) | 图标准备 32 × 32 和 64 × 64，PNG 或 JPEG。截图推荐 1280 × 800，其他尺寸推荐 1.6∶1。 | 各语言共用一套截图，可翻译截图说明。本版共用英文图并提供三语题注。 |
