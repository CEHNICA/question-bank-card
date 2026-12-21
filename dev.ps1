<#
.SYNOPSIS
    题有据的开发环境入口。一条命令装好、跑检查、跑测试、打包、发布。

.DESCRIPTION
    这个项目只有一个人长期维护，工具链必须「一条命令就能走完」，
    免得每次开发都靠记忆拼命令、拼错一步就出事。

        .\dev.ps1 setup      装好开发环境（Python 虚拟环境 + 前端工具）
        .\dev.ps1 check      跑全部检查（规范 + 类型 + 三组测试）
        .\dev.ps1 test       只跑测试
        .\dev.ps1 lint       只跑代码规范检查
        .\dev.ps1 format     自动修能自动修的（规范 + 格式）
        .\dev.ps1 type       只跑类型检查
        .\dev.ps1 run        起一个本地开发实例（用临时数据，不碰真数据）
        .\dev.ps1 build      打出安装包和免安装包
        .\dev.ps1 release    发一个新版本（改版本号、打包、提交、打标签、发 Release）

.PARAMETER Task
    要做的事：setup / check / test / lint / format / type / run / build / release

.PARAMETER Version
    release 时用的版本号，例如 1.26.28

.EXAMPLE
    .\dev.ps1 setup
    .\dev.ps1 check
#>
[CmdletBinding()]
param(
  [ValidateSet("setup", "check", "test", "lint", "format", "type", "run", "build", "release")]
  [string]$Task = "check",
  [string]$Version = ""
)

$ErrorActionPreference = "Stop"
$Repo = Split-Path -Parent $MyInvocation.MyCommand.Path
$Venv = Join-Path $Repo "backend\.venv"
$VenvPython = Join-Path $Venv "Scripts\python.exe"
$BuildPython = Join-Path $Repo "packaging\.build\venv\Scripts\python.exe"

# Windows 的控制台默认编码装不下中文，pip 的输出会直接崩在这一步。
# 打包脚本也是这么设的（packaging/build.ps1 里的 PYTHONUTF8）。
$env:PYTHONUTF8 = "1"
$env:PYTHONIOENCODING = "utf-8"

function Say([string]$Message) {
  Write-Host "==> $Message" -ForegroundColor Cyan
}

function Fail([string]$Message) {
  Write-Host "!!! $Message" -ForegroundColor Red
  exit 1
}

function Have([string]$Path) { return (Test-Path $Path) }

function Invoke-Step([string]$Label, [scriptblock]$Action) {
  Say $Label
  & $Action
  if ($LASTEXITCODE -ne 0) { Fail "$Label 失败（退出码 $LASTEXITCODE）" }
}

function Get-Python {
  if (Have $VenvPython) { return $VenvPython }
  if (Have $BuildPython) { return $BuildPython }
  Fail "没找到 Python。先跑：.\dev.ps1 setup"
}

switch ($Task) {
  "setup" {
    Say "装 Python 开发环境（backend\.venv）"
    if (-not (Have $VenvPython)) {
      Invoke-Step "创建虚拟环境" { & python -m venv (Join-Path $Repo "backend\.venv") }
    }
    Invoke-Step "装运行期依赖" { & $VenvPython -m pip install --disable-pip-version-check -q -r (Join-Path $Repo "backend\requirements.lock.txt") }
    Invoke-Step "装开发期工具" { & $VenvPython -m pip install --disable-pip-version-check -q -r (Join-Path $Repo "backend\requirements-dev.txt") }
    if (Get-Command npm -ErrorAction SilentlyContinue) {
      Invoke-Step "装前端工具（eslint / prettier）" { & npm install --no-audit --no-fund --prefix $Repo }
    } else {
      Say "没找到 npm —— 前端检查这步跳过（运行期不需要它）"
    }
    Say "好了。开发命令：.\dev.ps1 check"
  }

  "lint" {
    $python = Get-Python
    Invoke-Step "ruff（代码规范）" { & $python -m ruff check (Join-Path $Repo "backend") (Join-Path $Repo "tools") }
    Invoke-Step "ruff（格式）" { & $python -m ruff format --check (Join-Path $Repo "backend") (Join-Path $Repo "tools") }
    if (Get-Command npm -ErrorAction SilentlyContinue) {
      Invoke-Step "eslint（前端规范）" { & npm run --prefix $Repo lint }
    }
  }

  "format" {
    $python = Get-Python
    Invoke-Step "ruff 自动修" { & $python -m ruff check --fix (Join-Path $Repo "backend") (Join-Path $Repo "tools") }
    Invoke-Step "ruff 格式化" { & $python -m ruff format (Join-Path $Repo "backend") (Join-Path $Repo "tools") }
    # 前端不整体过 prettier：这一版的测试大量按源码文本断言，格式一变就红一片。
    # 要格式化单个新文件用：npm run format -- frontend/xxx.js
    Say "改完了。跑一次测试确认没改坏：.\dev.ps1 test"
  }

  "type" {
    $python = Get-Python
    Invoke-Step "mypy（后端类型检查）" { & $python -m mypy --config-file (Join-Path $Repo "pyproject.toml") (Join-Path $Repo "backend\core") }
    if (Get-Command npm -ErrorAction SilentlyContinue) {
      Invoke-Step "tsc（前端类型检查）" { & npm run --prefix $Repo typecheck }
    }
  }

  "test" {
    $python = Get-Python
    Invoke-Step "后台测试" { & $python (Join-Path $Repo "backend\manage.py") test core }
    Invoke-Step "前端测试" { & node --test (Join-Path $Repo "frontend\test_*.js") }
    Invoke-Step "桌面外壳测试" {
      Push-Location $Repo
      try { & $python -m unittest test_launcher test_backup test_app_window test_credential_dialog test_packaging test_assistant_setup test_create_shortcut test_dev_script } finally { Pop-Location }
    }
  }

  "check" {
    # 三个子任务各是一个独立进程。它们的退出码必须看 ——
    # 以前不看，有一次前端测试红了 3 条，这里照样打印「全过了」，
    # 老师看着「全过了」就以为没事了。失败就要说出来，不能骗人。
    & $MyInvocation.MyCommand.Path -Task lint
    if ($LASTEXITCODE -ne 0) { Fail "代码规范检查没过" }
    & $MyInvocation.MyCommand.Path -Task type
    if ($LASTEXITCODE -ne 0) { Fail "类型检查没过" }
    & $MyInvocation.MyCommand.Path -Task test
    if ($LASTEXITCODE -ne 0) { Fail "测试没过" }
    Say "全过了。"
  }

  "run" {
    $python = Get-Python
    Say "起本地开发实例（数据放在 backend\data，不碰真数据）"
    $companionRepo = Join-Path (Split-Path -Parent $Repo) "tiyouju-companion"
    $companionDataRoot = Join-Path $Repo "backend\data\plugins\tiyouju-companion\data"
    $env:QB_PLUGINS_ROOT = Join-Path $Repo "backend\plugins"
    $companionProc = $null
    $pluginStateFile = Join-Path $Repo "backend\data\plugins\state.json"
    $companionEnabledInState = $false
    if (Test-Path $pluginStateFile) {
      try {
        $pState = Get-Content -LiteralPath $pluginStateFile -Raw -Encoding UTF8 | ConvertFrom-Json
        $companionEnabledInState = [bool]($pState.enabled.'tiyouju-companion')
      } catch { $companionEnabledInState = $false }
    }
    if ($companionEnabledInState -and (Test-Path (Join-Path $companionRepo "tiyouju_companion\__main__.py")) -and (-not $env:QB_COMPANION_URL)) {
      New-Item -ItemType Directory -Path $companionDataRoot -Force | Out-Null
      $token = [guid]::NewGuid().ToString("N") + [guid]::NewGuid().ToString("N")
      $compPort = 8799
      $env:TIYOUJU_COMPANION_TOKEN = $token
      $env:QB_COMPANION_URL = "http://127.0.0.1:$compPort"
      $env:QB_COMPANION_TOKEN = $token
      Say "检测到已启用闭源伴学插件，自动拉起本地 Sidecar（端口 $compPort，开发监控已开启）"
      $companionProc = Start-Process -FilePath $python -WorkingDirectory $companionRepo -ArgumentList @("-m", "tiyouju_companion", "--host", "127.0.0.1", "--port", "$compPort", "--data-root", $companionDataRoot, "--dev-monitor") -NoNewWindow -PassThru
    }
    try {
      $env:QB_SERVER_PORT = "8768"
      $env:QB_LAN_DYNAMIC = "1"
      & $python (Join-Path $Repo "backend\manage.py") runserver 127.0.0.1:8768
    } finally {
      if ($null -ne $companionProc -and -not $companionProc.HasExited) {
        Stop-Process -Id $companionProc.Id -Force -ErrorAction SilentlyContinue
      }
    }
  }

  "build" {
    if (-not $Version) { $Version = (Select-String -Path (Join-Path $Repo "backend\core\version.py") -Pattern 'APP_VERSION = "(.*)"').Matches[0].Groups[1].Value }
    Invoke-Step "打包 $Version" { & powershell -NoProfile -File (Join-Path $Repo "packaging\build.ps1") -Version $Version }
  }

  "release" {
    if (-not $Version) { Fail "发版要带版本号：.\dev.ps1 release -Version 1.26.28" }
    & $MyInvocation.MyCommand.Path -Task check
    & $MyInvocation.MyCommand.Path -Task build -Version $Version
    Say "打包好了。剩下的（提交、打标签、发 Release）见 docs\开发环境.md"
  }
}
