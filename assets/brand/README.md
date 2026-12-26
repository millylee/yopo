# Yopo 品牌资源

定稿为带薄荷绿软书签、猫咪嘴的小章鱼和第一版 Round 横标。此目录仅收录定稿，SVG 中的字形已转为路径，无需安装字体。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="yopo-round-dark.svg">
  <img src="yopo-round-light.svg" alt="Yopo Round 横标" width="180" height="50">
</picture>

## 选用文件

| 位置 | 矢量源文件 | 透明 PNG |
| --- | --- | --- |
| 浅色导航栏，深色字 | [yopo-round-light.svg](yopo-round-light.svg) | [2160 × 600](yopo-round-light.png) |
| 深色导航栏，浅色字 | [yopo-round-dark.svg](yopo-round-dark.svg) | [2160 × 600](yopo-round-dark.png) |
| 扩展、标签页、托盘等方形图标位 | [yopo-pip.svg](yopo-pip.svg) | [16](yopo-pip-16.png) · [32](yopo-pip-32.png) · [48](yopo-pip-48.png) · [128](yopo-pip-128.png) · [256](yopo-pip-256.png) · [512](yopo-pip-512.png) px |

Windows 程序与安装器共用 [yopo.ico](yopo.ico)。它包含 16、32、48、128 和 256 px 五种尺寸，保留了定稿 PNG 的透明通道。Windows 构建会将它嵌入 `yopo.exe`。如果更换定稿 PNG，在项目根目录运行 `node scripts/generate-icon.mjs` 重新生成 ICO。

## 导航页左上角

横标建议从 **32 px 高**开始试用，宽度按 3.6∶1 自动计算。文件名的 `light` 和 `dark` 指所在页面的背景主题。若页面允许手动切换主题，按应用当前主题选图。

以下示例假设构建时已将本目录的图片发布到 `/brand/`，并且页面跟随系统主题。

```html
<a href="/">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="/brand/yopo-round-dark.svg">
    <img src="/brand/yopo-round-light.svg" alt="Yopo 首页" height="32">
  </picture>
</a>
```

Web 和扩展构建时从本目录取用资源，避免在不同客户端维护多份原稿。若同一页面需要内联多个 SVG，应为各实例的渐变 ID 添加独立前缀。直接用 `<img>` 引用可省去这一步。
