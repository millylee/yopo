# Yopo 导航页

业务源码位于 `src/`，入口为 `src/main.tsx`。React 组件按书签、历史、编辑表单和同步设置划分。路由与本机主题偏好在 `useNavigation.ts`，轮询、提交和错误状态在 `useLibrary.ts`。读取列表时以节点 ID 区分同名书签，通过原有哈希地址恢复页面。

## 使用独立数据开发

在仓库根目录安装依赖并编译服务。以下示例使用单独的数据目录和非默认端口，避免开发时改动日常收藏。请不要在测试实例中配置生产同步目录。

```powershell
pnpm install --frozen-lockfile
cargo build --locked
$env:YOPO_PORT = '17322'
$env:YOPO_DATA_DIR = Join-Path $PWD 'work\web-dev'
.\target\debug\yopo.exe serve
```

另开一个 PowerShell 窗口，在仓库根目录执行以下命令。

```powershell
$env:YOPO_PORT = '17322'
pnpm dev:web
```

打开 http://127.0.0.1:5173/ 。代理只允许固定的本机 API 与品牌资源路径。Vite 页面与 Daemon 直出的页面端口不同，主题和布局偏好按来源分别保存。停止开发时在两个窗口分别按 Ctrl+C。

## 提交与验证

1. 修改源码后运行 `pnpm typecheck` 和 `pnpm test`。共享组件或协议改动还需检查扩展的四个目标。
2. 执行 `pnpm build:web`。把生成的 `index.html`、`app.js`、`styles.css` 和源码一起提交。这三个固定文件由现有 Rust 服务在编译时嵌入，勿手工修改。可用 `pnpm check:web` 复查。
3. 重新执行 `cargo build --locked` 后运行 `uv run tests/web_smoke.py`。该测试启动隔离服务、临时浏览器和回环存储模拟服务，检查重启后书签、空间、快照和配置的可用性。可用 `YOPO_TEST_CHROMIUM`、`YOPO_TEST_BIN` 指定浏览器与待测可执行文件。

导航页沿用原来的 `yopo.layout`、`yopo.theme`、`#space/<id>/<folder>`、`#sync`、`#trash` 和 `#history`。协议或服务端字段的变化应先在 `@yopo/protocol` 中更新，HTTP 行为在 `@yopo/sdk` 中维护。
