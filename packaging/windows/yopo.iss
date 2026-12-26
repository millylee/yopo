; Yopo Windows preview, Inno Setup 6.4+. Only package a clean release stage.
#ifndef SourceRoot
  #error SourceRoot must point to the staged release
#endif
#ifndef ProductVersion
  #error ProductVersion is required
#endif
#ifndef ExtensionId
  #error ExtensionId must match the staged Chromium extension
#endif
#if Len(ExtensionId) != 32
  #error Invalid Chromium extension ID
#endif
#define SetupId "Yopo.Windows.Preview"
#define InstallDir "{localappdata}\Programs\Yopo"

[Setup]
AppId={#SetupId}
AppName=Yopo
AppVersion={#ProductVersion}
AppVerName=Yopo {#ProductVersion} {cm:Preview}
VersionInfoVersion={#ProductVersion}
OutputBaseFilename=Yopo-Setup-{#ProductVersion}-windows-x64
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0
PrivilegesRequired=lowest
DefaultDirName={#InstallDir}
UsePreviousAppDir=no
UsePreviousTasks=no
DisableDirPage=yes
DisableProgramGroupPage=yes
CloseApplications=no
RestartApplications=no
SetupIconFile={#SourceRoot}\yopo.ico
UninstallDisplayIcon={app}\yopo.exe
WizardStyle=modern
Compression=lzma2
SolidCompression=yes

LanguageDetectionMethod=none
ShowLanguageDialog=yes

[Languages]
Name: "cn"; MessagesFile: "compiler:Default.isl"
Name: "tw"; MessagesFile: "compiler:Default.isl"
Name: "en"; MessagesFile: "compiler:Default.isl"

[LangOptions]
cn.LanguageName=简体中文
cn.LanguageID=$0804
cn.LanguageCodePage=936
tw.LanguageName=繁體中文
tw.LanguageID=$0404
tw.LanguageCodePage=950
en.LanguageName=English
en.LanguageID=$0409

[Messages]
cn.SetupWindowTitle=安装 %1
tw.SetupWindowTitle=安裝 %1
en.SetupWindowTitle=Install %1
cn.SelectLanguageTitle=选择安装语言
tw.SelectLanguageTitle=選擇安裝語言
en.SelectLanguageTitle=Setup language
cn.SelectLanguageLabel=请选择安装语言。
tw.SelectLanguageLabel=請選擇安裝語言。
en.SelectLanguageLabel=Choose a language.
cn.WizardSelectTasks=接入浏览器
tw.WizardSelectTasks=接入瀏覽器
en.WizardSelectTasks=Connect browsers
cn.SelectTasksDesc=选择要连接到 Yopo 的浏览器
tw.SelectTasksDesc=選擇要連接至 Yopo 的瀏覽器
en.SelectTasksDesc=Choose browsers to connect to Yopo
cn.SelectTasksLabel2=仅为勾选的浏览器新增连接，原有注册会保留。安装结束后请按引导添加扩展。只使用导航页时可跳过。
tw.SelectTasksLabel2=僅為勾選的瀏覽器新增連線，會保留原有註冊。安裝結束後請依指引新增擴充功能。只使用導航頁時可略過。
en.SelectTasksLabel2=Only selected browsers will be registered. Existing registrations stay in place. Add the extension after installation or skip this for dashboard-only use.
cn.WizardReady=准备安装
tw.WizardReady=準備安裝
en.WizardReady=Ready to install
cn.ReadyLabel1=即将为当前用户安装 [name]。
tw.ReadyLabel1=即將為目前使用者安裝 [name]。
en.ReadyLabel1=Ready to install [name] for the current user.
cn.ReadyLabel2a=点击「安装」继续，或返回调整浏览器选项。
tw.ReadyLabel2a=按「安裝」繼續，或返回調整瀏覽器選項。
en.ReadyLabel2a=Click Install to continue or Back to change browser settings.
cn.ReadyMemoDir=安装位置
tw.ReadyMemoDir=安裝位置
en.ReadyMemoDir=Installation folder
cn.ReadyMemoTasks=附加选项
tw.ReadyMemoTasks=附加選項
en.ReadyMemoTasks=Additional options
cn.WizardPreparing=正在准备安装
tw.WizardPreparing=正在準備安裝
en.WizardPreparing=Preparing to install
cn.WizardInstalling=正在安装
tw.WizardInstalling=正在安裝
en.WizardInstalling=Installing
cn.InstallingLabel=正在安装 [name]，请稍候。
tw.InstallingLabel=正在安裝 [name]，請稍候。
en.InstallingLabel=Please wait while [name] is installed.
cn.FinishedHeadingLabel=Yopo 已安装
tw.FinishedHeadingLabel=Yopo 已安裝
en.FinishedHeadingLabel=Yopo is installed
cn.FinishedLabel=请按引导在浏览器中加载扩展。也可以稍后从开始菜单打开「Yopo 接入指南」。
tw.FinishedLabel=請依指引在瀏覽器中載入擴充功能。也可以稍後從開始功能表開啟「Yopo 接入指南」。
en.FinishedLabel=Follow the guide to load the extension. You can also open Yopo Browser Setup from the Start menu later.
cn.ClickFinish=点击「完成」退出安装程序。
tw.ClickFinish=按「完成」結束安裝程式。
en.ClickFinish=Click Finish to exit setup.
cn.ButtonBack=上一步(&B)
tw.ButtonBack=上一步(&B)
en.ButtonBack=&Back
cn.ButtonNext=下一步(&N)
tw.ButtonNext=下一步(&N)
en.ButtonNext=&Next
cn.ButtonInstall=安装(&I)
tw.ButtonInstall=安裝(&I)
en.ButtonInstall=&Install
cn.ButtonFinish=完成(&F)
tw.ButtonFinish=完成(&F)
en.ButtonFinish=&Finish
cn.ButtonCancel=取消
tw.ButtonCancel=取消
en.ButtonCancel=Cancel
cn.ExitSetupTitle=退出安装
tw.ExitSetupTitle=結束安裝
en.ExitSetupTitle=Exit setup
cn.ExitSetupMessage=安装尚未完成。确定退出安装程序吗？
tw.ExitSetupMessage=安裝尚未完成。確定結束安裝程式嗎？
en.ExitSetupMessage=Setup is incomplete. Exit now?
cn.ConfirmUninstall=确定卸载 %1 吗？Yopo 数据目录将保留。
tw.ConfirmUninstall=確定解除安裝 %1 嗎？將保留 Yopo 資料目錄。
en.ConfirmUninstall=Uninstall %1? The Yopo data folder will be retained.
cn.WizardUninstalling=正在卸载
tw.WizardUninstalling=正在解除安裝
en.WizardUninstalling=Uninstalling
cn.UninstallStatusLabel=正在卸载 %1，请稍候。
tw.UninstallStatusLabel=正在解除安裝 %1，請稍候。
en.UninstallStatusLabel=Removing %1. Please wait.
cn.UninstalledAll=已卸载 %1。
tw.UninstalledAll=已解除安裝 %1。
en.UninstalledAll=%1 was removed.

[CustomMessages]
cn.Preview=内测版
tw.Preview=內測版
en.Preview=Preview
cn.Register=注册浏览器连接
tw.Register=註冊瀏覽器連線
en.Register=Register browser connections
cn.Temporary=临时扩展
tw.Temporary=暫時擴充功能
en.Temporary=temporary add-on
cn.Desktop=创建桌面快捷方式
tw.Desktop=建立桌面捷徑
en.Desktop=Create a desktop shortcut
cn.Shortcuts=快捷方式
tw.Shortcuts=捷徑
en.Shortcuts=Shortcuts
cn.NewTab=新标签页
tw.NewTab=新分頁
en.NewTab=New tab
cn.NewTabOption=使用 Yopo 离线导航作为浏览器新标签页（需重新加载扩展）
tw.NewTabOption=使用 Yopo 離線導航作為瀏覽器新分頁（需重新載入擴充功能）
en.NewTabOption=Use the offline Yopo dashboard for new tabs (reload the extension)
cn.Guide=Yopo 接入指南
tw.Guide=Yopo 接入指南
en.Guide=Yopo Browser Setup
cn.OpenGuide=打开浏览器接入指南
tw.OpenGuide=開啟瀏覽器接入指南
en.OpenGuide=Open browser setup guide
cn.Detected=已检测到
tw.Detected=已偵測到
en.Detected=Detected
cn.InUse=Yopo 程序仍在使用或无法写入。请先暂停所连接的扩展，退出 Yopo 服务，关闭相关浏览器后重试。
tw.InUse=Yopo 程式仍在使用或無法寫入。請暫停已連接的擴充功能，結束 Yopo 服務，關閉相關瀏覽器後重試。
en.InUse=Yopo is running or not writable. Pause connected extensions, stop Yopo, close the relevant browsers and try again.
cn.Existing=已有其他 Yopo 注册或清单，原有设置已保留。请取消勾选该浏览器，或先按原安装方式完成迁移。
tw.Existing=已有其他 Yopo 註冊或資訊清單，已保留原設定。請取消勾選該瀏覽器，或先依原安裝方式完成移轉。
en.Existing=already has a Yopo registration or manifest. Existing settings have been kept. Deselect this browser or finish the migration first.
cn.Occupied=安装位置已被其他程序占用或已改变，未覆盖原文件。请核对目录后重试。
tw.Occupied=安裝位置已被其他程式占用或已變更，未覆寫原檔案。請核對目錄後重試。
en.Occupied=The installation path has changed or belongs to another program. No files were overwritten. Check the path and retry.
cn.NewTabFailed=无法设置新标签页，请先核对扩展是否在使用中。
tw.NewTabFailed=無法設定新分頁，請先確認擴充功能是否使用中。
en.NewTabFailed=Could not configure new tabs. Check whether the extension is in use.
cn.RegistrationFailed=无法注册本机服务，请检查权限和已有注册后重试。
tw.RegistrationFailed=無法註冊本機服務，請檢查權限和現有註冊後重試。
en.RegistrationFailed=Could not register the native host. Check permissions and existing registrations before retrying.

[Tasks]
Name: "chrome"; Description: "Google Chrome{code:Detected|Google\Chrome\Application\chrome.exe}"; GroupDescription: "{cm:Register}"; Flags: unchecked
Name: "edge"; Description: "Microsoft Edge{code:Detected|Microsoft\Edge\Application\msedge.exe}"; GroupDescription: "{cm:Register}"; Flags: unchecked
Name: "firefox"; Description: "Mozilla Firefox ({cm:Temporary}){code:Detected|Mozilla Firefox\firefox.exe}"; GroupDescription: "{cm:Register}"; Flags: unchecked
Name: "desktop"; Description: "{cm:Desktop}"; GroupDescription: "{cm:Shortcuts}"; Flags: unchecked
Name: "newtab"; Description: "{cm:NewTabOption}"; GroupDescription: "{cm:NewTab}"; Flags: unchecked

[Dirs]
Name: "{app}\native-hosts"

[Files]
Source: "{#SourceRoot}\extension-newtab.json"; Flags: dontcopy
Source: "{#SourceRoot}\firefox-mv3-newtab.json"; Flags: dontcopy
Source: "{#SourceRoot}\yopo.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#SourceRoot}\README.md"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#SourceRoot}\apps\extension\*"; DestDir: "{app}\apps\extension"; Flags: ignoreversion recursesubdirs
Source: "{#SourceRoot}\apps\firefox-mv3\*"; DestDir: "{app}\apps\firefox-mv3"; Flags: ignoreversion recursesubdirs
Source: "{#SourceRoot}\setup.html"; DestDir: "{app}"; Flags: ignoreversion; AfterInstall: RegisterHosts

[Icons]
Name: "{userprograms}\Yopo\Yopo"; Filename: "{app}\yopo.exe"; Parameters: "open"; WorkingDir: "{app}"; Check: not FileExists(ExpandConstant('{userprograms}\Yopo\Yopo.lnk'))
Name: "{userprograms}\Yopo\{cm:Guide}"; Filename: "{app}\setup.html"; IconFilename: "{app}\yopo.exe"; Check: not FileExists(ExpandConstant('{userprograms}\Yopo\{cm:Guide}.lnk'))
Name: "{userdesktop}\Yopo"; Filename: "{app}\yopo.exe"; Parameters: "open"; WorkingDir: "{app}"; Tasks: desktop; Check: not FileExists(ExpandConstant('{userdesktop}\Yopo.lnk'))

[Run]
Filename: "{app}\setup.html"; Description: "{cm:OpenGuide}"; Flags: postinstall shellexec nowait skipifsilent

[Code]
const
  UninstallKey = 'Software\Microsoft\Windows\CurrentVersion\Uninstall\{#SetupId}_is1';
  HostName = 'app.yopo.native';
  Owner = '{#SetupId}/v1';

type
  THost = record
    Browser, Key, Path: String;
    Manifest: AnsiString;
  end;
var
  Hosts: array[0..2] of THost;
  Added: array[0..2] of Boolean;
  Completed: Boolean;

function Detected(Param: String): String;
begin
  Result := '';
  if FileExists(ExpandConstant('{commonpf64}\') + Param) or
     FileExists(ExpandConstant('{commonpf32}\') + Param) or
     FileExists(ExpandConstant('{localappdata}\') + Param) or
     FileExists(ExpandConstant('{localappdata}\Programs\') + Param) then
    Result := '  ·  ' + CustomMessage('Detected');
end;

function IsLink(const Path: String): Boolean;
var
  Entry: TFindRec;
begin
  Result := False;
  if FindFirst(Path, Entry) then begin
    Result := (Entry.Attributes and $0400) <> 0; { FILE_ATTRIBUTE_REPARSE_POINT }
    FindClose(Entry);
  end;
end;

procedure DefineHost(Index: Integer; Browser, Vendor, Suffix, Allow: String);
begin
  Hosts[Index].Browser := Browser;
  Hosts[Index].Key := 'Software\' + Vendor + '\NativeMessagingHosts\' + HostName;
  Hosts[Index].Path := ExpandConstant('{app}\native-hosts\') + HostName + Suffix + '.json';
  { Windows resolves relative executable paths from each manifest directory.
    Keep the manifest ASCII and byte-stable, including under non-ASCII paths. }
  Hosts[Index].Manifest := AnsiString('{"name":"' + HostName +
    '","description":"Yopo Native Messaging Host","path":"..\\yopo.exe","type":"stdio",' + Allow + '}');
end;

procedure DefineHosts;
var
  Origins: String;
begin
  Origins := '"allowed_origins":["chrome-extension://{#ExtensionId}/"]';
  DefineHost(0, 'Chrome', 'Google\Chrome', '.Chrome', Origins);
  DefineHost(1, 'Edge', 'Microsoft\Edge', '.Edge', Origins);
  DefineHost(2, 'Firefox', 'Mozilla', '', '"allowed_extensions":["yopo@local.yopo.app"]');
end;

function Owned(const Host: THost): Boolean;
var
  Path, Marker: String;
  Values, Children: TArrayOfString;
  Body: AnsiString;
begin
  Result :=
    RegQueryStringValue(HKCU, Host.Key, 'YopoOwner', Marker) and (Marker = Owner) and
    RegQueryStringValue(HKCU, Host.Key, '', Path) and (CompareText(Path, Host.Path) = 0) and
    RegGetValueNames(HKCU, Host.Key, Values) and (GetArrayLength(Values) = 2) and
    RegGetSubkeyNames(HKCU, Host.Key, Children) and (GetArrayLength(Children) = 0) and
    not IsLink(Host.Path) and not IsLink(ExtractFileDir(Host.Path)) and
    LoadStringFromFile(Host.Path, Body) and (Body = Host.Manifest);
end;

function Conflict(const Host: THost): Boolean;
begin
  Result := not Owned(Host) and
    (RegKeyExists(HKCU32, Host.Key) or RegKeyExists(HKCU64, Host.Key) or
     RegKeyExists(HKLM32, Host.Key) or RegKeyExists(HKLM64, Host.Key) or
     FileExists(Host.Path) or DirExists(Host.Path) or IsLink(Host.Path));
end;

function RegistrationConflict: String;
var
  I: Integer;
begin
  Result := '';
  DefineHosts;
  for I := 0 to 2 do begin
    if WizardIsTaskSelected(Lowercase(Hosts[I].Browser)) and Conflict(Hosts[I]) then begin
      Result := Hosts[I].Browser + ' ' + CustomMessage('Existing');
      exit;
    end;
  end;
end;

function NextButtonClick(CurPageID: Integer): Boolean;
var
  Problem: String;
begin
  Result := True;
  if (CurPageID <> wpSelectTasks) or WizardSilent then exit;
  Problem := RegistrationConflict;
  if Problem <> '' then begin
    MsgBox(Problem, mbError, MB_OK);
    Result := False;
  end;
end;

function FreeToUpdate: Boolean;
var
  ExePath: String;
  Stream: TFileStream;
begin
  ExePath := ExpandConstant('{app}\yopo.exe');
  Result := True;
  if not FileExists(ExePath) then exit;
  try
    Stream := TFileStream.Create(ExePath, fmOpenReadWrite or fmShareExclusive);
    Stream.Free;
  except
    Result := False;
  end;
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  Folder, Previous: String;
begin
  Folder := ExpandConstant('{app}');
  if (CompareText(Folder, ExpandConstant('{#InstallDir}')) <> 0) or
    IsLink(Folder) or IsLink(Folder + '\native-hosts') or IsLink(Folder + '\apps') or
    IsLink(Folder + '\apps\extension') or IsLink(Folder + '\apps\firefox-mv3') or
    (DirExists(Folder) and
     (not RegQueryStringValue(HKCU, UninstallKey, 'InstallLocation', Previous) or
      (CompareText(RemoveBackslashUnlessRoot(Previous), Folder) <> 0))) then begin
    Result := CustomMessage('Occupied') + #13#10 + Folder;
    exit;
  end;
  if not FreeToUpdate then begin
    Result := CustomMessage('InUse');
    exit;
  end;
  Result := RegistrationConflict;
end;

procedure UnregisterHost(const Host: THost);
begin
  { An updated developer installation may have taken over the same host name. }
  if not Owned(Host) then exit;
  if not RegDeleteValue(HKCU, Host.Key, '') then exit;
  RegDeleteValue(HKCU, Host.Key, 'YopoOwner');
  RegDeleteKeyIfEmpty(HKCU, Host.Key);
  DeleteFile(Host.Path);
end;

function RegisterHost(const Host: THost): Boolean;
var
  Temp: String;
begin
  Result := False;
  Temp := ExpandConstant('{tmp}\') + Host.Browser + '.json';
  if Conflict(Host) or not SaveStringToFile(Temp, Host.Manifest, False) then exit;
  if not CopyFile(Temp, Host.Path, True) then exit;
  if not RegKeyExists(HKCU, Host.Key) and RegWriteStringValue(HKCU, Host.Key, 'YopoOwner', Owner) then begin
    if RegWriteStringValue(HKCU, Host.Key, '', Host.Path) then begin
      Result := True;
      exit;
    end;
    RegDeleteValue(HKCU, Host.Key, 'YopoOwner');
    RegDeleteKeyIfEmpty(HKCU, Host.Key);
  end;
  DeleteFile(Host.Path);
end;

procedure RegisterHosts;
var
  I: Integer;
begin
  if WizardIsTaskSelected('newtab') then begin
    ExtractTemporaryFile('extension-newtab.json');
    ExtractTemporaryFile('firefox-mv3-newtab.json');
    if not CopyFile(ExpandConstant('{tmp}\extension-newtab.json'), ExpandConstant('{app}\apps\extension\manifest.json'), False) or
       not CopyFile(ExpandConstant('{tmp}\firefox-mv3-newtab.json'), ExpandConstant('{app}\apps\firefox-mv3\manifest.json'), False) then
      RaiseException(CustomMessage('NewTabFailed'));
  end;
  for I := 0 to 2 do begin
    if WizardIsTaskSelected(Lowercase(Hosts[I].Browser)) and not Owned(Hosts[I]) then begin
      Added[I] := RegisterHost(Hosts[I]);
      if not Added[I] then
        RaiseException(Hosts[I].Browser + ' · ' + CustomMessage('RegistrationFailed'));
    end;
  end;
end;

procedure CurStepChanged(CurStep: TSetupStep);
begin
  if CurStep = ssPostInstall then Completed := True;
end;

procedure DeinitializeSetup;
var
  I: Integer;
begin
  if not Completed then
    for I := 0 to 2 do
      if Added[I] then UnregisterHost(Hosts[I]);
end;

function InitializeUninstall: Boolean;
begin
  Result := FreeToUpdate;
  if not Result then SuppressibleMsgBox(CustomMessage('InUse'), mbError, MB_OK, IDOK);
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
var
  I: Integer;
begin
  if CurUninstallStep = usUninstall then begin
    DefineHosts;
    for I := 0 to 2 do UnregisterHost(Hosts[I]);
  end;
end;
