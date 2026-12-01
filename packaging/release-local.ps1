# 本机发版：打包 → 组装附件 → 建 Release 并上传。
#
# 为什么不是靠 .github/workflows/release.yml：那条流水线要求 SignPath 签名凭证，
# 缺了会直接停手（``packaging/check_release_signing.ps1``），而目前发布的是「未签名版」。
# 所以每次发版实际都是人工在本机跑一遍 —— 这个脚本就是那几步，只是不再靠记忆拼命令。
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

    [switch]$Draft
)

$ErrorActionPreference = 'Stop'
$Repo = Split-Path -Parent $PSScriptRoot
$VenvPython = Join-Path $Repo 'backend\.venv\Scripts\python.exe'
$BuildVenvPython = Join-Path $Repo 'packaging\.build\venv\Scripts\python.exe'
$VersionFile = Join-Path $Repo 'backend\core\version.py'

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
$commit = (git rev-parse --short HEAD).Trim()
# 标签可以已经打好（commit → tag → push → 发版是正常顺序），但必须指向当前提交；
# 指向别处就说明版本号已经许给别的代码了，这时候发出去的包装的不是这一版。
if (git tag --list "v$Version") {
    $tagCommit = (git rev-list -n 1 "v$Version").Trim()
    if ($tagCommit -ne (git rev-parse HEAD).Trim()) {
        Fail "标签 v$Version 指向 $($tagCommit.Substring(0, 7))，不是当前提交 $commit。先确认标签该指向哪一版。"
    }
    Say "标签 v$Version 已经指向 $commit"
}
if (Get-Command gh -ErrorAction SilentlyContinue) {
    $existing = gh release view "v$Version" --json tagName --jq .tagName 2>$null
    if ($existing) {
        Fail "GitHub 上已经有 v$Version 的 Release。要重发先 gh release delete v$Version，别在半截上再叠一次。"
    }
}
if (-not $NotesFile) { $NotesFile = Join-Path $Repo "docs\release-notes-v$Version.md" }
if (-not (Test-Path $NotesFile)) {
    Fail "找不到单版说明 $NotesFile（Release 正文就是它，缺了不能发）"
}
if (-not (Get-Command gh -ErrorAction SilentlyContinue)) { Fail '没装 GitHub CLI（gh），无法建 Release。' }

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

Say '建 Release 并上传'
$createArgs = @('release', 'create', "v$Version", '--title', "题有据 $Version（未签名版）", '--notes-file', $NotesFile)
if ($Draft) { $createArgs += '--draft' }
& gh @createArgs
if ($LASTEXITCODE -ne 0) { Fail 'Release 创建失败（标签是不是已经发过了？）。' }

foreach ($file in $files) {
    & gh release upload "v$Version" $file.FullName --clobber
    if ($LASTEXITCODE -ne 0) { Fail "上传失败：$($file.Name)" }
}

$url = "https://github.com/CEHNICA/question-bank-card/releases/tag/v$Version"
Say "发布完成：$url"
Say "共 $($files.Count) 个附件，合计 $([math]::Round(($files | Measure-Object Length -Sum).Sum / 1MB, 1)) MB"

# 官网镜像的缓存自己刷一下（CI 里那一步在签名分支后面，本机路径不会经过它）。
try {
    $meta = Invoke-RestMethod -Uri 'https://tiyouju.com/api/latest-release?refresh=1' -TimeoutSec 20
    Say "官网已同步：$($meta.tag)"
} catch {
    Say "官网同步没成功（不影响发布）：$($_.Exception.Message)"
}

Write-Host ''
Write-Host "下一步：需要的话装到本机 ——" -ForegroundColor Yellow
Write-Host "  `$env:TIYOUJU_VERSION='$Version'; powershell -NoProfile -File install.ps1"
