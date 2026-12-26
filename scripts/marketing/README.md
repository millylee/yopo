# 商店图片生成

在仓库根目录构建 Web 和 Chromium MV3，再用 Playwright 生成图片。适用于本地 Windows 与 GitHub Actions 的 Windows runner。需使用带有简体、繁体中文字体的 Chromium 环境，交付前人工检查字体和裁切。

```powershell
pnpm install --frozen-lockfile
pnpm build:web
pnpm --filter @yopo/extension build
uv run --with playwright python -m playwright install chromium
uv run scripts/marketing/render.py
```

已有对应 Chromium 时可设置 `YOPO_TEST_CHROMIUM` 指向浏览器程序，跳过下载步骤。可选参数 `--part web`、`--part extension`、`--part brand` 单独生成一组，或用 `--locale zh-CN`、`--locale zh-TW`、`--locale en` 限定截图语言。非默认产物路径可以通过 `--extension` 指向干净的 Chromium MV3 构建目录。不要使用开发源码目录或日常浏览器配置文件。

## 接入 GitHub Actions

在已准备 pnpm、Node、uv、Chromium 和构建产物的任务中运行 `uv run scripts/marketing/render.py`。收集 `dist/store-media/**/*.png` 和顶层两张宣传图。只上传图片供人工检查，不调用商店发布 API。首次安装构建与浏览器依赖需要网络，出图过程使用离线上下文。

| 输出 | 内容 |
| --- | --- |
| `{zh-CN,zh-TW,en}/01-library.png` | 个人与公共收藏，小章鱼品牌导航 |
| `{zh-CN,zh-TW,en}/02-organize.png` | 按路径核对两组重复网址，预选待整理的副本 |
| `{zh-CN,zh-TW,en}/03-manage.png` | 扩展管理页，勾选目录和单项，查看移动范围 |
| `{zh-CN,zh-TW,en}/04-newtab.png` | 深色离线导航页，取自 dashboard.html |
| `promo-440x280.png`、`marquee-1400x560.png` | 无文字宣传图，复用品牌 SVG 和工作、家庭符号 |

十二张页面截图为 1280 × 800 PNG。脚本读取编译后的原始页面，Web 只响应合成状态和构建资源，扩展在临时配置中仅保留 storage 权限，用测试 worker 提供只读数据。不会启动或连接真实 Native Host，不访问用户书签、云盘或外部网站。品牌图由本地 HTML 模板和定稿小章鱼生成。完整商店说明请参阅[三语草稿](../../docs/store-listings.md)。
