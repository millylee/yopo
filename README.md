<p align="center">
  <a href="https://yopo.milly.me/">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="assets/brand/yopo-round-dark.svg">
      <img src="assets/brand/yopo-round-light.svg" alt="Yopo" width="216" height="60">
    </picture>
  </a>
</p>

<h1 align="center">一条书签栏，多个空间</h1>

<p align="center">
  Yopo 是本地优先的书签管理器。Chrome、Edge 和 Firefox 可以共用一套收藏，独立切换原生书签栏。
</p>

<p align="center">
  <a href="https://yopo.milly.me/">体验空间切换</a> ·
  <a href="https://yopo.milly.me/#install"><strong>一键安装桌面预览版</strong></a> ·
  <a href="https://yopo.milly.me/#manual">手动下载</a> ·
  <a href="#快速上手">快速上手</a> ·
  <a href="#产品界面">产品界面</a> ·
  <a href="#工作原理">工作原理</a> ·
  <a href="https://github.com/millylee/yopo/releases">历史版本</a>
</p>

![Yopo 本机导航页。工作空间显示项目协作、团队知识库和开发工具，公共空间中的日历、邮箱和随手记始终可见。](docs/images/library.png)

## 设计理念

上班时，书签栏里是项目看板、接口文档和团队知识库。回到家，切到「家庭」，同一条书签栏就换成了相册、食谱和观影清单。每天都要用的日历和邮箱，放进「公共空间」就能一直留在手边。

- **沿用熟悉的操作。** 继续用 <kbd>Ctrl</kbd> + <kbd>D</kbd> 收藏网页，或直接把链接拖到书签栏。要存到另一个空间时，打开小章鱼，选择空间和文件夹。
- **改动前看清范围。** 首次接入时，由你选择哪些书签跟着切换。未选中的原有书签留在当前浏览器。批量移动和恢复快照前，都可以先预览会发生的变化。
- **先在本机用，需要时再同步。** 同一台电脑上的浏览器可以共享书签库，无需注册 Yopo 账号。想在另一台设备上继续使用时，可连接自己的 WebDAV 或 S3 兼容存储。

## 快速上手

浏览器扩展支持 Chrome 134+、Edge 134+ 和 Firefox 桌面版 140+。导航页和扩展提供简体中文、繁體中文和 English。

### 一键安装桌面预览版

用平时打开浏览器的账号运行与你的系统对应的一行命令。脚本会校验发布清单签名和安装包，安装本机程序，注册 Chrome、Edge 和 Firefox 的商店扩展 ID，然后打开[本机导航页](http://127.0.0.1:17321/)。浏览器扩展需要单独安装。

**Windows x64**　打开 PowerShell，先[查看安装脚本](https://yopo.milly.me/install.ps1)。Windows 程序尚未签名。

```powershell
irm https://yopo.milly.me/install.ps1 | iex
```

**macOS 和 Linux**　打开终端，先[查看安装脚本](https://yopo.milly.me/install.sh)。支持 Apple Silicon、Intel Mac，以及 x64 和 ARM64 Linux。macOS 应用使用临时签名，未经 Apple 公证。Linux 云同步需要已解锁的 Secret Service。

```sh
curl -fsSL https://yopo.milly.me/install.sh | sh
```

也可以[手动下载安装包](https://yopo.milly.me/#manual)。已在使用 Yopo 的用户请先完成同步、导出迁移备份，再查看[升级说明](docs/operations.md#从旧版升级)。遇到旧版注册冲突时，请先检查原安装位置。

<details>
<summary>Windows x64 正式版 0.9.0 与旧版安装说明</summary>

下载 [0.9.0 配套程序 ZIP](https://yopo.milly.me/downloads/Yopo-0.9.0-Windows-x64-Store.zip)，解压到固定目录，双击 `yopo.exe`。要连接浏览器，请按[旧版安装指南](https://yopo.milly.me/#legacy)手动注册。此版本仍从左侧栏进入「同步设置」。

</details>

### 先试用导航页

试着在「工作」和「家庭」各添加一个网址，再把常用的日历放进「公共空间」，看看两边分别显示哪些书签。

单独使用导航页无需安装扩展，也不会读取浏览器原有的书签。在这里点选空间只改变页面显示的内容。

新版[书签导航](docs/navigation.md)支持自定义卡片、常用排序和网页封面。在右上角打开「设置」，可以配置 WebDAV 或 S3、管理空间、切换语言和外观。

### 让浏览器书签栏跟着切换

1. **先备份。** 从浏览器的书签管理器导出一份 HTML 备份，再在书签栏新建一个测试文件夹，放入两个网址。
2. **连接扩展。** 从 [Chrome 应用商店安装 Yopo](https://chromewebstore.google.com/detail/yopo/amgcoppimcnphahjpmimgonlleiflgdk)。Edge 和 Firefox 扩展仍在审核中。各浏览器共用同一个本机程序。
3. **选择书签。** 点击扩展栏里的小章鱼，选择「连接服务并预览」。把初始空间设为「工作」，只勾选测试文件夹，再点「备份并启用」。
4. **切换空间。** 在扩展里切到「家庭」，测试文件夹会收进浏览器的 Yopo 目录。切回「工作」，文件夹和里面的两个网址就会按原来的顺序回来。

> [!NOTE]
> 如果已有旧扩展，请先暂停它，避免两份扩展同时管理同一批书签。开发者可按[手动加载说明](docs/operations.md#开发者加载)试用解压版。商店版的注册信息不适用于开发者加载的扩展，`Yopo-Setup` 仅供内测。

### 管理一键安装的程序

打开新终端即可使用以下命令。在 macOS 和 Linux 上找不到 `yopo` 时，可用 `~/.local/bin/yopo` 代替。详见[桌面程序管理与手动安装说明](https://yopo.milly.me/#setup)。

| 命令 | 用途 |
| --- | --- |
| `yopo open` | 启动或复用服务，打开导航页 |
| `yopo doctor` | 检查安装、浏览器注册和服务状态 |
| `yopo start`、`yopo stop`、`yopo restart` | 启动、停止或重启服务 |
| `yopo update` | 校验并安装新版 |
| `yopo uninstall` | 卸载程序，保留书签和设置。浏览器扩展需单独移除 |

## 产品界面

整理收藏时，可以先预览整批书签的去向，遇到重复网址再按目录选择保留哪一份。即使本机服务已退出，扩展的离线导航仍能显示最近保存在当前浏览器里的收藏。

| 空间切换示意 | 批量移动预览 |
| :---: | :---: |
| [![工作与家庭空间都保留日历，右侧为扩展弹窗](docs/images/switch.png)](docs/images/switch.png) | [![在管理书签页勾选项目协作文件夹和单项书签，预览移往公共空间](docs/images/manage.png)](docs/images/manage.png) |
| **重复网址比对** | **深色离线导航** |
| [![两个空间中指向同一地址的书签及各自的目录路径](docs/images/organize.png)](docs/images/organize.png) | [![深色离线导航页中的家庭空间与公共收藏](docs/images/offline.png)](docs/images/offline.png) |

## 工作原理

![Yopo 架构图。各浏览器的扩展通过 Native Messaging 连接本机服务，导航页通过本机 HTTP 访问同一服务。数据保存在 SQLite，可选同步到 WebDAV 或 S3。](docs/images/architecture.svg)

浏览器扩展负责读写原生书签，通过浏览器按需启动的通信进程（Native Host）唤醒本机服务。导航页直接连接同一个服务。两个入口共用一份书签库和同步设置。

例如，你可以让 Chrome 显示「工作」，让 Edge 显示「家庭」。在 Chrome 里把一个链接放进「公共空间」，Edge 的书签栏也能看到它。这里的「公共」指的是你自己的各个空间共享。

**切换后，原来的书签还在吗？** 它们仍保存在浏览器里，可以通过书签管理器搜到。切换空间不提供隐私隔离，浏览器自身的账号同步也可能把移动操作传到其他设备。

**怎样在两台电脑上同步？** 在两台电脑的「同步设置」中填入同一个 WebDAV 目录或 S3 存储桶，新空间会跟随默认设置。启用前可把不想上传的空间设为「仅本地」。同步文件包含标题、目录和完整网址，请使用私有目录或存储桶。

## 更多文档

- [原生收藏与拖放](docs/operations.md#原生收藏与拖放) · [批量移动](docs/operations.md#批量移动收藏) · [离线导航](docs/operations.md#离线导航与新标签页)
- [配置同步](docs/operations.md#一次配置默认同步) · [坚果云](docs/operations.md#坚果云) · [浏览器账号同步变化](docs/operations.md#关闭-google-书签同步后) · [备份与恢复](docs/operations.md#恢复与迁移)
- [架构设计](docs/architecture.md) · [从源码构建](docs/development.md) · [路线图](docs/roadmap.md)

[官网](https://yopo.milly.me/) · [隐私政策](https://yopo.milly.me/#privacy) · [Issues](https://github.com/millylee/yopo/issues) · [BSD 2-Clause](LICENSE)
