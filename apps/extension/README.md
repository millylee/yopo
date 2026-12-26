# Yopo 书签空间扩展

WXT + TypeScript + React。书签操作由 `@yopo/bookmark-core` 处理，通过 `@yopo/sdk` 调用本机服务。弹窗和 Web 使用 `@yopo/ui` 及 `@yopo/protocol`。在仓库根目录使用 Node.js 24 和 pnpm 10 执行 `pnpm install --frozen-lockfile`、`pnpm build:all`。只需要 Chrome 时可执行 `pnpm build:extension`。

| 目标 | 构建目录（相对本目录） | 运行范围 |
| --- | --- | --- |
| Chrome / Edge MV3 | `.output/chrome-mv3` | 134+，构建后复制到本目录供旧版同路径加载 |
| Firefox MV3 | `.output/firefox-mv3` | 桌面版 140+，推荐 Firefox 目标 |
| Firefox MV2 | `.output/firefox-mv2` | 桌面版 140+，使用相同 Gecko ID |
| Chromium MV2 | `.output/chrome-mv2` | 仅仍支持 MV2 且有 Chromium 134+ 书签 API 的兼容内核 |

不要在已安装的浏览器中卸载重装或改用其他加载目录。对于未打包 Chrome 扩展，路径变化可能带来不同的 ID 和本地存储区域。现有 `worker.mjs` 为旧工作线程路径保留兼容入口。新代码在 `src` 中，根目录下的 manifest、background.js、popup.html 等文件由 `pnpm stage:chrome` 生成。不要手动编辑产物。

开发时可运行 `pnpm --filter @yopo/extension dev` 或 `pnpm --filter @yopo/extension dev:firefox`。请使用独立的测试配置文件和测试服务，开发目录的 ID 可能不在已注册的 Host 白名单中。

## Windows 本地试用

1. 完成上述前端构建后，在仓库根目录运行 `cargo build --release --locked`。若使用包含 `yopo.exe` 的分发包，可以跳过构建。
2. 先用空白测试配置文件试用。在 `chrome://extensions` 或 `edge://extensions` 打开开发者模式，选择“加载已解压的扩展程序”，指向包含本文件和 `manifest.json` 的目录。复制扩展 ID。
3. 在仓库或分发包根目录运行以下命令。Edge 用户将 `Chrome` 改为 `Edge`，使用相应浏览器显示的 ID。

```powershell
./scripts/register-host.ps1 -Browser Chrome -ExtensionId <扩展ID>
```

注册脚本只为当前用户注册 `app.yopo.native`，可加 `-WhatIf` 预览。修改可执行文件位置或扩展 ID 前先用原参数加 `-Unregister` 注销。实际 ID 要替换整个 `<扩展ID>`，不保留尖括号。

4. 点击「连接服务并预览」。本机与账户书签在同一份列表显示，按来源标记。仅接入能唯一配对的可写目录。使用账户书签需单独勾选确认，浏览器可能将账户侧移动同步到其他设备。建议同一套账户书签只在一个配置文件接管。
5. 选择初始空间和要导入的顶层条目，确认「备份并启用」。未选项固定，跨来源疑似副本留在原位，不自动删除。已绑定一个来源时通过「接入新增书签」追加，沿用当前空间和原映射。切换后两套目录分别保存自己的子树。

Firefox 使用 `.\scripts\register-host.ps1 -Browser Firefox`。需要 0.2.0 的 Rust 可执行文件，使用 `-Executable` 可指定其路径。通过 `about:debugging#/runtime/this-firefox` 临时载入一个 Firefox 构建的 manifest.json。未签名版本仅用于测试，关闭 Firefox 前请确认待同步队列为空并导出备份。工具栏和其他书签使用 Places GUID 匹配。分隔符和包含分隔符的文件夹不能导入。启用前请核对 Firefox Sync。

## 数据与操作

双来源下，账户目录完整消失且本机快照匹配时仍可切换本机书签。出现身份不明、目录不完整或未完成的事务时暂停。仅绑定账户时仍可[预览迁移到本机](../../docs/operations.md#关闭-google-书签同步后)。不要卸载扩展或重新接管原有固定项。

- 当前空间仅属于此配置文件。切换时移动原生顶层节点及其子树，固定项保持在栏内。非激活空间保存在“其他书签 → Yopo”，仍可搜索。若已有同名目录，将新建带后缀的独立目录。目录按 ID 绑定，手动改目录名称不会重命名服务端空间。
- 在管理范围内直接编辑书签会记录到扩展本地队列。原生条目缺失时先暂停核对，明确确认后才移入 Yopo 回收站。单批超过 50 个缺失节点、删除管理目录、跨空间拖动或无法判定的并发编辑将暂停自动写入。请先核对原生目录和导出备份，尽量恢复到原位置后再尝试同步。
- 书签网址限不含登录信息的 HTTP(S)。含不支持网址的原有目录建议留作固定项。管理范围内新增不支持的条目会暂停同步，需要先移出该条目。不要启用其他会同时改写同一书签树的同步工具。
- 从其他设备收到的明确回收操作会将原生节点移到“本机存档”。恢复相应逻辑条目后会创建新原生节点，存档保留。扩展不调用原生书签删除接口。
- 首次接管和空间切换前，完整书签栏快照（含固定项）会保存到本机服务的 `native-backups`。这些快照仅用于本机恢复，不会作为空间数据上传。扩展内“导出备份”可下载本机配置、快照与待确认操作的 JSON，包含私人网址，请妥善保管。尚无自动导入该 JSON 的界面。
- 手动退出服务后，扩展保留本地操作并尝试交给 Native Host 收件箱。点击“立即同步”可重新唤醒服务。卸载扩展前请让所有待确认批次完成同步，并导出备份。扩展卸载后，原生目录保留，浏览器内的 ID 映射和本地队列会丢失。

## 测试

在仓库根目录执行以下命令。

```powershell
pnpm typecheck
pnpm test
pnpm verify:builds
uv run apps/extension/tests/scope_change_smoke.py
uv run apps/extension/tests/unified_smoke.py
```

测试使用内存书签树和模拟本地服务，覆盖顶层移动前后中断、并发编辑、根目录缺失、收件箱重试、删除确认与跨端更新。

双来源测试在隔离 Chromium 中加载正式弹窗和后台代码，使用模拟的本机/账户目录及 Native Host。它可以验证来源变化时程序执行的请求与移动，但不登录 Google，也不验证 Google 云端的实际传播时序。

另有可选的隔离 Chromium 联调，需要 Python、Playwright 和 Chromium。请先用 `cargo build` 编译调试版。

```powershell
uv run --with playwright python -m playwright install chromium
uv run apps/extension/tests/chromium_smoke.py
```

可用 `YOPO_TEST_BIN` 和 `YOPO_TEST_CHROMIUM` 指定程序路径。测试复制可执行文件到仓库的临时目录，在独立配置文件中实际操作浏览器、扩展和 SQLite，通过标准输入输出交换 Native Messaging 消息帧。测试绕过系统注册表查找并关闭长连接通知，验证接入、原生切换、离线收件箱和恢复。它不会操作日常使用的浏览器配置文件。

如有旧版纯扩展目录副本，把 `YOPO_OLD_EXTENSION` 指向其中包含 0.1.x manifest 的目录，再运行 `uv run apps/extension/tests/chromium_upgrade.py`。它在临时目录内生成暂停状态及离线记录，原路径更新后对比全部存储键、扩展 ID 和原生书签 ID。

Firefox 联调需指定 `YOPO_TEST_FIREFOX` 和 `YOPO_GECKODRIVER`，再运行 `uv run apps/extension/tests/firefox_smoke.py`。两种 Manifest 分别运行在临时配置中，原生通信由测试夹具模拟。另用 `pnpm test:daemon` 验证真实 Firefox 参数及消息帧处理。
