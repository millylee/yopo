Yopo 桌面版 · macOS / Linux

安装与启动

在终端进入解压后的目录，以日常使用浏览器的账号运行 ./install.sh，无需 sudo。
请保留安装包，卸载时需要其中的两个脚本。安装只为当前用户注册 Chrome、
Edge 和 Firefox 稳定版的本机通信程序。浏览器扩展需另行从对应商店安装。
只用本机导航页时，无需扩展。连接扩展前，请先导出一份浏览器书签备份。

macOS   在访达中打开 ~/Applications/Yopo.app。
        此包仅有临时签名，尚未通过 Apple 公证。系统可能阻止首次启动，
        请先核对下载来源和发布的 SHA-256 校验值。

Linux   从应用菜单启动 Yopo，或在终端运行 ~/.local/bin/yopo open。
        需要桌面浏览器、xdg-open 或 gio open、libssl3 和 libdbus-1-3。

WebDAV 和 S3 同步需要已解锁的用户凭据存储。macOS 使用系统钥匙串，Linux
需要桌面会话的 D-Bus 和 Secret Service（例如 GNOME Keyring）。没有解锁
凭据存储时仍可管理本地书签。更换设备、用户或移动数据目录后请重新输入同步凭据。

升级与卸载

先退出已连接的浏览器，再停止本机服务。按系统运行下面一条命令。

  macOS   ~/Applications/Yopo.app/Contents/MacOS/yopo stop
  Linux   ~/.local/bin/yopo stop

升级时，在新包的解压目录再次运行 ./install.sh。开发者加载的扩展可使用
./install.sh --chrome-id ID --edge-id ID 分别指定 Chrome 或 Edge 的扩展 ID，
省略的选项使用相应商店的 ID。Firefox 使用固定 ID。请保持安装时的目录配置。
若遇到同名文件冲突，先核对文件来源并备份。脚本不会覆盖外部或改过的文件。

卸载时，在解压目录运行 ./uninstall.sh。浏览器扩展请在浏览器中单独移除。
卸载保留书签、设置和系统凭据。默认数据目录如下。

  macOS   ~/Library/Application Support/Yopo
  Linux   ~/.local/share/Yopo（设置了 XDG_DATA_HOME 时为 $XDG_DATA_HOME/Yopo）

浏览器注册目录依据
https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging
https://learn.microsoft.com/en-us/microsoft-edge/extensions/developer-guide/native-messaging
https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/Native_manifests
