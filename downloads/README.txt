Yopo 0.9.0 | Windows x64 | Store companion
==========================================

For new installations on Windows x64 only. This portable package is unsigned.
It does not install, sideload or update browser extensions. Install Yopo from
your browser's official store. Do not use the Preview installer alongside it.
If you already manage bookmarks with Yopo, finish pending changes, export
a migration backup in the old extension and pause it before changing IDs.
Never run two copies of the extension on the same bookmark tree.

1. Export a copy of your original bookmarks with your browser. Extract this
   entire folder to a permanent location on your computer.
2. Open PowerShell in the folder containing yopo.exe. Review the registration
   script. Connect only browsers you choose, as your normal Windows user.
   For Chrome and Edge use the exact ID of Yopo from the official listing.
   Never enter another extension's ID. An ID authorizes access to the local
   bookmark service. The two store IDs may differ.
3. Choose only the relevant command. To preview it first, add -WhatIf.

   Chrome 134 or later
   .\scripts\register-host.ps1 -Browser Chrome -ExtensionId (Read-Host "Yopo Chrome Web Store ID")

   Edge 134 or later
   .\scripts\register-host.ps1 -Browser Edge -ExtensionId (Read-Host "Yopo Edge Add-ons ID")

   Firefox desktop 140 or later
   .\scripts\register-host.ps1 -Browser Firefox

4. Run .\yopo.exe open to open the local library. Use the extension to check
   the connection, preview and choose bookmarks, then back up and enable.
   Use a new browser profile and sample folders for your first test.
   Do not enable provider sync or link checks unless you intend to use them.

All registered browsers use the same program and Windows user data directory.
If the script reports an existing registration, stop. Do not remove it by hand.
If local policies do not permit the script to run, contact support or your
administrator. Do not disable security controls.

To disconnect, finish pending changes, export a backup and pause Yopo.
Run the matching registration command again with -Unregister and the same ID.
Run .\yopo.exe stop before moving the application. Unregistering preserves
browser bookmarks, the database, sync settings and local backups. Your data
in %LOCALAPPDATA%\Yopo and any cloud copies remain separate from this folder.

简体中文
仅适用于 Windows x64 商店扩展。先导出原生书签，将整个目录解压到固定位置。
在 yopo.exe 所在目录打开 PowerShell，按上方步骤为所选浏览器注册。Chrome 和
Edge 只填各自官方商店中 Yopo 的扩展 ID。Firefox 使用固定 ID。遇到旧版注册冲突
请停止操作。已有用户先完成同步，导出原扩展迁移备份并暂停旧扩展。请勿让两个
扩展同时管理同一书签树。运行 yopo.exe 后，在扩展中检测连接、预览并备份后启用。

繁體中文
僅適用於 Windows x64 商店擴充功能。先匯出原生書籤，將整個資料夾解壓縮到固定位置。
在 yopo.exe 所在資料夾開啟 PowerShell，按上方步驟為選定的瀏覽器註冊。Chrome 和
Edge 只填各自官方商店中 Yopo 的擴充功能 ID。Firefox 使用固定 ID。遇到舊版註冊衝突
請停止操作。既有使用者請先完成同步、匯出移轉備份並暫停舊版。請勿讓兩個擴充功能
同時管理相同的書籤。執行 yopo.exe 後，在擴充功能中檢查連線、預覽並備份後啟用。
