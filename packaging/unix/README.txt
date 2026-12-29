Yopo 桌面预览版 · macOS / Linux

用日常浏览器所在的账号打开终端，无需 sudo。可以先在浏览器中查看
https://yopo.milly.me/install.sh，再运行下面一行。

  curl -fsSL https://yopo.milly.me/install.sh | sh

脚本通过 OpenSSL 验证发布清单的签名，核对安装包 SHA-256，然后安装、启动
本机服务并打开导航页。只想校验下载时，把末尾的 sh 换成 sh -s -- --verify-only。
使用 sh -s -- --no-open 可在首次安装时跳过启动和打开网页。

如果已手动下载并校验 tar.gz，解压后进入目录运行 ./install.sh，再运行
~/.local/bin/yopo open。两种方式都会为当前用户注册 Chrome、Edge 和 Firefox
稳定版的本机通信程序。浏览器扩展需另行安装，只用导航页无需扩展。
连接扩展前请导出浏览器书签备份，避免两个扩展同时管理同一批书签。

macOS   可在访达中打开 ~/Applications/Yopo.app。此包仅有临时签名，
        未通过 Apple 公证，系统可能阻止首次启动。
Linux   也可从应用菜单启动。需要桌面浏览器、xdg-open 或 gio open、
        libssl3 和 libdbus-1-3。

WebDAV 和 S3 同步需要已解锁的用户凭据存储。macOS 使用系统钥匙串，Linux
需要桌面会话的 D-Bus 和 Secret Service（例如 GNOME Keyring）。没有解锁
凭据存储时仍可管理本地书签。更换设备、账号或移动数据目录后请重新输入同步凭据。

日常命令

找不到 yopo 时，可用 ~/.local/bin/yopo 代替，或在当前终端运行
export PATH="$HOME/.local/bin:$PATH"。安装器不会改动 shell 配置。

  yopo open       启动或复用服务并打开导航页
  yopo doctor     检查本机注册、服务与环境
  yopo start      仅启动后台服务
  yopo status     查看服务状态
  yopo restart    重启当前安装的服务
  yopo stop       停止服务
  yopo update     下载校验后更新
  yopo uninstall  卸载当前用户的程序和未被修改的注册文件

升级前请完成同步，导出备份并退出已连接的浏览器。旧版没有 update 时，
先用原程序执行 stop，再重新运行安装命令。也可用新包内的 ./install.sh
升级、用 ./uninstall.sh 卸载。请保持原有 HOME、XDG 及浏览器目录配置。
发现同名文件冲突或无法确定运行中程序的归属时，先检查原来的安装位置。
开发者可运行 ./install.sh --chrome-id ID --edge-id ID。首次省略时采用商店 ID，
升级时沿用已注册的 ID。Firefox 使用固定 ID。

卸载保留本机书签、设置、备份及系统凭据。请在浏览器内单独移除扩展。
默认数据目录如下。

  macOS   ~/Library/Application Support/Yopo
  Linux   ~/.local/share/Yopo（设置了 XDG_DATA_HOME 时为 $XDG_DATA_HOME/Yopo）

浏览器注册目录依据
https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging
https://learn.microsoft.com/en-us/microsoft-edge/extensions/developer-guide/native-messaging
https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/Native_manifests
