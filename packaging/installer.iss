#define MyAppName "题有据"
#define MyLegacyAppName "题库题卡版"
#define MyAppExeName "QuestionBankCard.exe"

#ifndef AppVersion
  #define AppVersion "1.3.0"
#endif

#ifndef SourceDir
  #error SourceDir must point to the audited PyInstaller onedir bundle.
#endif

#ifndef OutputDir
  #define OutputDir "dist\installer"
#endif

[Setup]
AppId={{8C1BC21C-A8B7-4E81-9E25-59032D0967D8}
AppName={#MyAppName}
AppVersion={#AppVersion}
AppVerName={#MyAppName} {#AppVersion}
AppPublisher=CEHNICA
AppPublisherURL=https://github.com/CEHNICA/question-bank-card
AppSupportURL=https://github.com/CEHNICA/question-bank-card/issues
AppUpdatesURL=https://github.com/CEHNICA/question-bank-card/releases
DefaultDirName={localappdata}\Programs\QuestionBankCard
DefaultGroupName={#MyAppName}
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
PrivilegesRequiredOverridesAllowed=
SetupArchitecture=x64
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0
OutputDir={#OutputDir}
OutputBaseFilename=TiYouJu-Setup-{#AppVersion}
SetupIconFile=..\assets\app.ico
LicenseFile=..\LICENSE
UninstallDisplayIcon={app}\{#MyAppExeName}
UninstallDisplayName={#MyAppName}
Compression=lzma2/ultra64
SolidCompression=yes
WizardStyle=modern
CloseApplications=force
CloseApplicationsFilter={#MyAppExeName},tiyouju.exe,tiyouju-companion.exe
RestartApplications=no
SetupLogging=yes
UsePreviousAppDir=yes
; 品牌改名后不要沿用旧版“题库题卡版”的开始菜单分组。
UsePreviousGroup=no
ChangesAssociations=no
ChangesEnvironment=yes
AllowNetworkDrive=no
VersionInfoVersion={#AppVersion}
VersionInfoDescription={#MyAppName} 安装程序
VersionInfoProductName={#MyAppName}
VersionInfoProductVersion={#AppVersion}
VersionInfoCompany=CEHNICA
VersionInfoCopyright=Copyright (c) 2026 CEHNICA and contributors

[Languages]
Name: "chinesesimplified"; MessagesFile: "compiler:Languages\ChineseSimplified.isl"

[Dirs]
; 用户数据与用户自行安装的插件程序均独立于主程序目录，卸载或覆盖升级都不会删除。
Name: "{localappdata}\QuestionBankCard"; Flags: uninsneveruninstall
Name: "{localappdata}\QuestionBankCard\plugins"; Flags: uninsneveruninstall

[InstallDelete]
; 升级前移除旧的 PyInstaller 运行时，避免已删除的模块残留。
; 绝不触碰 {localappdata}\QuestionBankCard 下的题库、插件（plugins\）和用户文件。
Type: filesandordirs; Name: "{app}\_internal"
; 仅清理历史版本曾随安装包放入程序目录的旧伴学副本；新插件运行时位于 {localappdata}\QuestionBankCard\plugins\。
Type: filesandordirs; Name: "{app}\companion"
Type: files; Name: "{app}\{#MyAppExeName}"
Type: files; Name: "{app}\tiyouju.exe"
Type: files; Name: "{app}\INSTALLATION-NOTICE.txt"
Type: files; Name: "{app}\THIRD_PARTY_NOTICES.txt"
Type: files; Name: "{app}\LICENSE"
Type: filesandordirs; Name: "{app}\THIRD_PARTY_LICENSES"
Type: files; Name: "{app}\CORRESPONDING_SOURCE.txt"
; 同一 AppId 覆盖升级时清理旧品牌快捷方式，用户数据和程序内部路径保持不变。
Type: files; Name: "{userdesktop}\{#MyLegacyAppName}.lnk"
; 源码版创建器曾把快捷方式直接放在开始菜单根目录。
Type: files; Name: "{userprograms}\{#MyLegacyAppName}.lnk"
; v1.1.0 安装器在旧品牌分组内创建的三个快捷方式。
Type: files; Name: "{userprograms}\{#MyLegacyAppName}\{#MyLegacyAppName}.lnk"
Type: files; Name: "{userprograms}\{#MyLegacyAppName}\配置 API.lnk"
Type: files; Name: "{userprograms}\{#MyLegacyAppName}\卸载 {#MyLegacyAppName}.lnk"
; v1.2.0 曾在新品牌分组中暴露独立配置程序；升级后收回软件内设置。
Type: files; Name: "{group}\配置 API.lnk"
; 只有旧分组已经为空时才移除目录，保留用户自行放入的其他内容。
Type: dirifempty; Name: "{userprograms}\{#MyLegacyAppName}"

[Files]
; SourceDir 必须在 build.ps1 中先经 audit_bundle.py 审计。
Source: "{#SourceDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Tasks]
; AI 安装后再询问图标偏好；手动安装时也由用户自行勾选。
Name: "desktopicon"; Description: "在桌面显示题有据图标"; Flags: unchecked

[Icons]
Name: "{userdesktop}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"; WorkingDir: "{app}"; IconFilename: "{app}\{#MyAppExeName}"; Tasks: desktopicon
Name: "{group}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"; WorkingDir: "{app}"; IconFilename: "{app}\{#MyAppExeName}"
Name: "{group}\卸载 {#MyAppName}"; Filename: "{uninstallexe}"

[Run]
Filename: "{app}\tiyouju.exe"; Parameters: "setup-agents --quiet"; Flags: runhidden waituntilterminated; StatusMsg: "正在为本机 AI 助手配置题有据技能与命令行..."
Filename: "{app}\{#MyAppExeName}"; Description: "启动 {#MyAppName}"; Flags: nowait postinstall skipifsilent
Filename: "{app}\{#MyAppExeName}"; Flags: nowait runasoriginaluser; Check: ShouldAutoRelaunch

[Code]
var
  AppWasRunningBeforeSetup: Boolean;

procedure StopRunningAppProcesses();
var
  ResultCode: Integer;
begin
  { 不要加 /T：从应用内拉起安装程序时，/T 会把安装程序自己作为子进程一并杀掉。 }
  Exec(
    ExpandConstant('{sys}\taskkill.exe'),
    '/F /IM {#MyAppExeName} /IM tiyouju.exe /IM tiyouju-companion.exe',
    '',
    SW_HIDE,
    ewWaitUntilTerminated,
    ResultCode
  );
end;

function ShouldAutoRelaunch(): Boolean;
begin
  Result := (ExpandConstant('{param:AUTOSTART|0}') = '1') or (WizardSilent and AppWasRunningBeforeSetup);
end;

function IsMainAppRunning(): Boolean;
var
  ResultCode: Integer;
begin
  Result :=
    Exec(
      ExpandConstant('{cmd}'),
      '/C tasklist /NH /FI "IMAGENAME eq {#MyAppExeName}" | findstr /I "{#MyAppExeName}" >nul',
      '',
      SW_HIDE,
      ewWaitUntilTerminated,
      ResultCode
    ) and (ResultCode = 0);
end;

function InitializeSetup(): Boolean;
begin
  AppWasRunningBeforeSetup := IsMainAppRunning();
  StopRunningAppProcesses();
  Result := True;
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  StopRunningAppProcesses();
  Result := '';
end;
