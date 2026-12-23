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
; 直接覆盖 _internal 里的运行时文件，不再先整目录删除：这样即使安装被中断，
; 磁盘上也不会出现「旧 exe + 残缺 _internal」的半残状态（会报
; Failed to start embedded python interpreter）。已经不再使用的旧模块顶多留在目录里，
; PyInstaller 只会加载内嵌清单中的文件，不影响运行。
; 仅清理历史版本曾随安装包放入程序目录的旧伴学副本；新插件运行时位于 {localappdata}\QuestionBankCard\plugins\。
Type: filesandordirs; Name: "{app}\companion"
; 被更新流程临时改名的旧可执行文件（防止安装期间被用户或 AI 助手误启动）。
Type: files; Name: "{app}\{#MyAppExeName}.updating"
Type: files; Name: "{app}\tiyouju.exe.updating"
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
Filename: "{app}\tiyouju.exe"; Parameters: "setup-agents --quiet"; Flags: runhidden waituntilterminated; StatusMsg: "正在为本机 AI 助手配置题有据技能与命令行..."; Check: IsInstallComplete
Filename: "{app}\{#MyAppExeName}"; Description: "启动 {#MyAppName}"; Flags: nowait postinstall skipifsilent; Check: IsInstallComplete
Filename: "{app}\{#MyAppExeName}"; Flags: nowait runasoriginaluser; Check: ShouldAutoRelaunch

[Code]
var
  AppWasRunningBeforeSetup: Boolean;
  InstallIncomplete: Boolean;
  SetupStarted: Boolean;
  SetupFinished: Boolean;

function MoveFileExW(lpExistingFileName, lpNewFileName: string; dwFlags: DWORD): BOOL;
  external 'MoveFileExW@kernel32.dll stdcall';

procedure ParkExecutable(const FileName: string);
var
  Source, Parked: string;
begin
  Source := ExpandConstant('{app}\') + FileName;
  Parked := Source + '.updating';
  if FileExists(Source) then begin
    DeleteFile(Parked);
    { MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH }
    MoveFileExW(Source, Parked, 1 or 8);
  end;
end;

procedure RestoreExecutable(const FileName: string);
var
  Source, Parked: string;
begin
  Source := ExpandConstant('{app}\') + FileName;
  Parked := Source + '.updating';
  if FileExists(Parked) and (not FileExists(Source)) then
    MoveFileExW(Parked, Source, 1 or 8);
end;

procedure DeinitializeSetup();
begin
  { 用户取消或安装失败：把临时改名的旧程序恢复回去，不影响继续使用。
    注意 app 常量在 ssInstall 之前尚未初始化，这里必须先看 SetupStarted。 }
  if SetupStarted and (not SetupFinished) then begin
    RestoreExecutable('{#MyAppExeName}');
    RestoreExecutable('tiyouju.exe');
  end;
end;

function IsInstallComplete(): Boolean;
begin
  Result := not InstallIncomplete;
end;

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
  InstallIncomplete := False;
  SetupStarted := False;
  SetupFinished := False;
  AppWasRunningBeforeSetup := IsMainAppRunning();
  StopRunningAppProcesses();
  Result := True;
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  StopRunningAppProcesses();
  Result := '';
end;

procedure VerifyInstalledRuntime();
var
  ResultCode: Integer;
begin
  if (not FileExists(ExpandConstant('{app}\{#MyAppExeName}'))) or
     (not FileExists(ExpandConstant('{app}\tiyouju.exe'))) or
     (not FileExists(ExpandConstant('{app}\_internal\base_library.zip'))) or
     (not FileExists(ExpandConstant('{app}\_internal\python312.dll'))) then begin
    InstallIncomplete := True;
  end else if (not Exec(ExpandConstant('{app}\tiyouju.exe'), '--version', '', SW_HIDE, ewWaitUntilTerminated, ResultCode)) or
              (ResultCode <> 0) then begin
    InstallIncomplete := True;
  end;
  if InstallIncomplete then
    MsgBox('题有据的程序文件没有完整写入，已停止自动启动，避免出现 Python 运行库错误。' + #13#10#13#10 +
           '你的题库数据没有被删除。请关闭杀毒软件拦截后重新运行安装包（覆盖安装即可）。',
           mbError, MB_OK);
end;

procedure CleanupParkedExecutables();
begin
  DeleteFile(ExpandConstant('{app}\{#MyAppExeName}.updating'));
  DeleteFile(ExpandConstant('{app}\tiyouju.exe.updating'));
end;

procedure CurStepChanged(CurStep: TSetupStep);
begin
  if CurStep = ssInstall then begin
    { 真正开始复制前才停车：此时 app 常量已可用，用户在向导里取消也还没动过程序。
      把旧入口改名，即使有人（或 AI 助手）在更新途中点桌面快捷方式，也不会
      启动一个正在被覆盖的旧程序；安装失败时由 DeinitializeSetup 恢复。 }
    ParkExecutable('{#MyAppExeName}');
    ParkExecutable('tiyouju.exe');
    SetupStarted := True;
  end;
  if CurStep = ssPostInstall then
    VerifyInstalledRuntime();
  if CurStep = ssDone then begin
    SetupFinished := True;
    CleanupParkedExecutables();
  end;
end;
