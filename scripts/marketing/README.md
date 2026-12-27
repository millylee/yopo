# 商店图片生成

在仓库根目录构建 Web 和 Chromium MV3，再用 Playwright 生成英文商店素材。应用继续支持三语。对外使用英文界面、英文样例书签与英文宣传语，避免混入其他语言的历史输出。

```powershell
pnpm install --frozen-lockfile
pnpm build:web
pnpm --filter @yopo/extension build
uv run --with playwright python -m playwright install chromium
uv run scripts/marketing/render.py --locale en
```

已有对应 Chromium 时可设置 `YOPO_TEST_CHROMIUM` 指向浏览器程序，跳过下载步骤。可选参数 `--part web`、`--part extension`、`--part brand` 单独生成一组，或用 `--locale zh-CN`、`--locale zh-TW`、`--locale en` 限定截图语言。非默认产物路径可以通过 `--extension` 指向干净的 Chromium MV3 构建目录。不要使用开发源码目录或日常浏览器配置文件。

## 接入 GitHub Actions

默认生成 `dist/store-media/en/` 与 `dist/yopo-<版本>-store-en.zip`。只将下表中的七个文件纳入英文 ZIP。其他语言参数仅供界面回归，不进入对外素材包。首次安装工具和浏览器需要网络，出图过程使用离线上下文，不调用商店发布 API。

| 输出 | 内容 |
| --- | --- |
| `00-switch.png` | 真实扩展弹窗与工作、家庭工具栏切换示意，说明 Windows 配套程序要求 |
| `01-library.png` | 个人与公共收藏，小章鱼品牌导航 |
| `02-organize.png` | 按路径核对两组重复网址，预选待整理的副本 |
| `03-manage.png` | 扩展管理页，勾选目录和单项，查看移动范围 |
| `04-newtab.png` | 深色离线导航页，取自 dashboard.html |
| `promo-440x280.png`、`marquee-1400x560.png` | 英文宣传图，复用定稿小章鱼、品牌字标和工作、家庭图形 |

五张场景图均为 1280 × 800 PNG。首图用独立模板展示两组示意链接，其右侧嵌入编译后的弹窗。其余四张为原页面截图。Web 只响应合成状态和构建资源，扩展在临时配置中仅保留 storage 权限，用测试 worker 提供只读数据。不启动或连接真实 Native Host，不访问用户书签、云盘或外部网站。可见文字会检查中文残留，另需人工核对排版。完整商店说明请参阅[三语草稿](../../docs/store-listings.md)。
