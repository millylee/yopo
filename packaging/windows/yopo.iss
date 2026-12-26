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
AppVerName=Yopo {#ProductVersion} 内测版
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

[Messages]
SetupWindowTitle=安装 %1
WizardSelectTasks=接入浏览器
SelectTasksDesc=选择要连接到 Yopo 的浏览器
SelectTasksLabel2=仅为勾选的浏览器新增连接，原有注册会保留。安装结束后请按引导添加扩展。只使用导航页时可跳过。
WizardReady=准备安装
ReadyLabel1=即将为当前用户安装 [name]。
ReadyLabel2a=点击「安装」继续，或返回调整浏览器选项。
ReadyMemoDir=安装位置
ReadyMemoTasks=附加选项
WizardPreparing=正在准备安装
WizardInstalling=正在安装
InstallingLabel=正在安装 [name]，请稍候。
FinishedHeadingLabel=Yopo 已安装
FinishedLabel=请按引导在浏览器中加载扩展。也可以稍后从开始菜单打开「Yopo 接入指南」。
ClickFinish=点击「完成」退出安装程序。
ButtonBack=上一步(&B)
ButtonNext=下一步(&N)
ButtonInstall=安装(&I)
ButtonFinish=完成(&F)
ButtonCancel=取消

[Tasks]
Name: "chrome"; Description: "Google Chrome{code:Detected|Google\Chrome\Application\chrome.exe}"; GroupDescription: "注册浏览器连接"; Flags: unchecked
Name: "edge"; Description: "Microsoft Edge{code:Detected|Microsoft\Edge\Application\msedge.exe}"; GroupDescription: "注册浏览器连接"; Flags: unchecked
Name: "firefox"; Description: "Mozilla Firefox（临时扩展）{code:Detected|Mozilla Firefox\firefox.exe}"; GroupDescription: "注册浏览器连接"; Flags: unchecked
Name: "desktop"; Description: "创建桌面快捷方式"; GroupDescription: "快捷方式"; Flags: unchecked
Name: "newtab"; Description: "使用 Yopo 离线导航作为浏览器新标签页（需重新加载扩展）"; GroupDescription: "新标签页"; Flags: unchecked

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
Name: "{userprograms}\Yopo\Yopo 接入指南"; Filename: "{app}\setup.html"; IconFilename: "{app}\yopo.exe"; Check: not FileExists(ExpandConstant('{userprograms}\Yopo\Yopo 接入指南.lnk'))
Name: "{userdesktop}\Yopo"; Filename: "{app}\yopo.exe"; Parameters: "open"; WorkingDir: "{app}"; Tasks: desktop; Check: not FileExists(ExpandConstant('{userdesktop}\Yopo.lnk'))

[Run]
Filename: "{app}\setup.html"; Description: "打开浏览器接入指南"; Flags: postinstall shellexec nowait skipifsilent

[Code]
const
  UninstallKey = 'Software\Microsoft\Windows\CurrentVersion\Uninstall\{#SetupId}_is1';
  HostName = 'app.yopo.native';
  Owner = '{#SetupId}/v1';
  InUse = 'Yopo 程序仍在使用或无法写入。请先暂停所连接的扩展，退出 Yopo 服务，关闭相关浏览器后重试。';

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
    Result := '  ·  已检测到';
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
      Result := Hosts[I].Browser + ' 已有其他 Yopo 注册或清单，原有设置已保留。请取消勾选该浏览器，或先按原安装方式完成迁移。';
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
    Result := '安装位置已被其他程序占用或已改变，未覆盖原文件。请核对目录后重试。' + #13#10 + Folder;
    exit;
  end;
  if not FreeToUpdate then begin
    Result := InUse;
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
      RaiseException('无法设置新标签页，请先核对扩展是否在使用中。');
  end;
  for I := 0 to 2 do begin
    if WizardIsTaskSelected(Lowercase(Hosts[I].Browser)) and not Owned(Hosts[I]) then begin
      Added[I] := RegisterHost(Hosts[I]);
      if not Added[I] then
        RaiseException('无法为 ' + Hosts[I].Browser + ' 注册本机服务，请检查权限和已有注册后重试。');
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
  if not Result then SuppressibleMsgBox(InUse, mbError, MB_OK, IDOK);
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
