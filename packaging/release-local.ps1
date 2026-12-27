# 本机发版：校验已推送的标签 → 打包 → 上传并校验草稿附件 → 发布未签名版。
#
#   pwsh -NoProfile -File packaging/release-local.ps1                  # 用 version.py 里的版本
#   pwsh -NoProfile -File packaging/release-local.ps1 -Version 2.3.34
#   pwsh -NoProfile -File packaging/release-local.ps1 -SkipBuild       # 包已经打好了，只发
#
# 它不会改版本号、不会提交、不会打标签：那些仍然要你确认。

[CmdletBinding()]
param(
    [ValidatePattern('^\d+\.\d+(\.\d+){0,2}$')]
    [string]$Version = '',

    [switch]$SkipBuild,

    [string]$NotesFile = '',

    [switch]$Draft,

    [switch]$SkipPan123
)

$ErrorActionPreference = 'Stop'
$Repo = Split-Path -Parent $PSScriptRoot
$VenvPython = Join-Path $Repo 'backend\.venv\Scripts\python.exe'
$BuildVenvPython = Join-Path $Repo 'packaging\.build\venv\Scripts\python.exe'
$VersionFile = Join-Path $Repo 'backend\core\version.py'
$Repository = 'CEHNICA/question-bank-card'
. (Join-Path $PSScriptRoot 'release-github.ps1')

function Say([string]$text) { Write-Host "==> $text" -ForegroundColor Cyan }
function Fail([string]$text) { throw $text }

# ---------------------------------------------------------------- 前置条件

if (-not $Version) {
    $match = Select-String -Path $VersionFile -Pattern 'APP_VERSION\s*=\s*"([^"]+)"'
    if (-not $match) { Fail "读不到 $VersionFile 里的 APP_VERSION" }
    $Version = $match.Matches[0].Groups[1].Value
}
Say "准备发布 $Version"

$declared = (Select-String -Path $VersionFile -Pattern 'APP_VERSION\s*=\s*"([^"]+)"').Matches[0].Groups[1].Value
if ($declared -ne $Version) {
    Fail "backend/core/version.py 写的是 $declared，跟要发的 $Version 对不上。先改版本号再发。"
}

Set-Location $Repo
if (git status --porcelain) {
    Fail '工作区还有没提交的改动。发版的包必须对得上仓库里的提交，先提交再发。'
}
if (-not $NotesFile) {
    $NotesFile = Join-Path $Repo "docs\releases\release-notes-v$Version.md"
    if (-not (Test-Path $NotesFile)) { $NotesFile = Join-Path $Repo "docs\release-notes-v$Version.md" }
}
if (-not (Test-Path $NotesFile)) {
    Fail "找不到单版说明 $NotesFile（Release 正文就是它，缺了不能发）"
}
if (-not (Get-Command gh -ErrorAction SilentlyContinue)) { Fail '没装 GitHub CLI（gh），无法建 Release。' }
$head = git rev-parse HEAD
if ($LASTEXITCODE -ne 0) { Fail '无法读取当前 Git 提交。' }
$commit = $head.Trim()
Assert-GitHubReleaseTag -Repository $Repository -Tag "v$Version" -Commit $commit

Say "提交 $commit；说明文件 $([System.IO.Path]::GetFileName($NotesFile))"

# ---------------------------------------------------------------- 打包

if ($SkipBuild) {
    Say '跳过打包，用现有产物'
} else {
    Say "打包（约 3–5 分钟）"
    & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $Repo 'packaging\build.ps1') -Version $Version
    if ($LASTEXITCODE -ne 0) { Fail '打包失败，没有发任何东西。' }
}

$Installer = Join-Path $Repo "packaging\dist\installer\TiYouJu-Setup-$Version.exe"
if (-not (Test-Path $Installer)) { Fail "没找到安装包 $Installer" }

# ---------------------------------------------------------------- 组装附件

$EssentialsPython = if (Test-Path $BuildVenvPython) { $BuildVenvPython } elseif (Test-Path $VenvPython) { $VenvPython } else { 'python' }
Say '组装公开附件（便携版、源码包、技能包、校验清单）'
& $EssentialsPython (Join-Path $Repo 'packaging\make_release_essentials.py') $Version
if ($LASTEXITCODE -ne 0) { Fail '附件组装失败。' }

$Assets = Join-Path $Repo "packaging\dist\releases\$Version-public"
$files = @(Get-ChildItem $Assets -File)
if ($files.Count -eq 0) { Fail "附件目录是空的：$Assets" }

# 上传前自己先核一遍：安装包的 SHA-256 必须和 SHA256SUMS.txt 里写的一致。
$sumsPath = Join-Path $Assets 'SHA256SUMS.txt'
$expected = (Select-String -Path $sumsPath -Pattern ([regex]::Escape("TiYouJu-Setup-$Version.exe"))).Line
$actual = (Get-FileHash $Installer -Algorithm SHA256).Hash.ToLower()
if ($expected -notlike "*$actual*") { Fail "安装包 SHA-256 与 SHA256SUMS.txt 不一致：$actual" }
Say "SHA-256 核对通过：$actual"

# ---------------------------------------------------------------- 发 Release

# 正式发布前先同步大包到 123 云盘直链空间，避免公开 Release 后短时间内回落慢速 R2
# （优先环境变量，缺失时回退 rclone [123pan] 配置；仍未配置则自动跳过；失败不阻断正式发布）。
if (-not $Draft -and -not $SkipPan123) {
    $uploadScript = Join-Path $Repo 'packaging\upload-123pan.py'
    if (Test-Path $uploadScript) {
        try {
            . (Join-Path $PSScriptRoot 'pan123-credentials.ps1')
            $pan123Source = '环境变量'
            if ((-not $env:PAN123_WEBDAV_USER -or -not $env:PAN123_WEBDAV_PASS) -and (Import-Pan123RcloneCredentials)) {
                $pan123Source = 'rclone 配置 [123pan]'
            }
            if ($env:PAN123_WEBDAV_USER -and $env:PAN123_WEBDAV_PASS) {
                Say "同步安装包到 123 云盘直链空间（凭据来源：$pan123Source）"
            } else {
                Say '同步安装包到 123 云盘直链空间（未配置 WebDAV 环境变量或 rclone [123pan] 凭据，将自动跳过）'
            }
            & $EssentialsPython $uploadScript --release-dir $Assets --installer-only --keep-versions 3 --retries 2 --skip-if-unconfigured
            if ($LASTEXITCODE -ne 0) {
                Say "123 云盘同步失败（退出码 $LASTEXITCODE，不影响发布，官网会自动回落 R2）。"
            }
        } catch {
            Say "123 云盘同步异常（不影响发布，官网会自动回落 R2）：$($_.Exception.Message)"
        }
    }
}

Say '上传并校验 Release 草稿附件'
Publish-GitHubRelease -Repository $Repository -Version $Version -Commit $commit `
    -Title "题有据 $Version（未签名版）" -NotesFile $NotesFile -AssetDirectory $Assets -Draft:$Draft

$url = "https://github.com/$Repository/releases/tag/v$Version"
if ($Draft) {
    Say "草稿已更新：$url"
    return
}
Say "发布完成：$url"
Say "共 $($files.Count) 个附件，合计 $([math]::Round(($files | Measure-Object Length -Sum).Sum / 1MB, 1)) MB"

# 官网镜像的缓存自己刷一下（CI 里那一步在签名分支后面，本机路径不会经过它）。
try {
    $meta = Invoke-RestMethod -Uri 'https://tiyouju.com/api/latest-release?refresh=1' -TimeoutSec 20
    Say "官网已同步：$($meta.tag)"
    foreach ($cnPath in @('/download/installer?source=cn', '/download/skill?source=cn')) {
        try {
            & curl.exe -sS -I -m 15 "https://tiyouju.com$cnPath" | Out-Null
        } catch {
            # 预热失败不影响发布
        }
    }
} catch {
    Say "官网同步没成功（不影响发布）：$($_.Exception.Message)"
}

Write-Host ''
Write-Host "下一步：需要的话装到本机 ——" -ForegroundColor Yellow
Write-Host "  `$env:TIYOUJU_VERSION='$Version'; powershell -NoProfile -File install.ps1"
