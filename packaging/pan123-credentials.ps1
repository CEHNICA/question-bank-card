# 本机发版同步 123 云盘直链空间时，如果没设 PAN123_WEBDAV_USER / PAN123_WEBDAV_PASS，
# 回退读取本机 rclone 配置里的 123 云盘 WebDAV 远程（默认 [123pan]）。
# 凭据只写入当前进程环境变量供打包脚本使用，不向控制台输出。

function Find-Pan123RcloneConfig {
    param([string]$ConfigPath = '')

    $candidates = @()
    if ($ConfigPath) {
        $candidates += $ConfigPath
    } else {
        if ($env:APPDATA) { $candidates += (Join-Path $env:APPDATA 'rclone\rclone.conf') }
        if ($env:XDG_CONFIG_HOME) { $candidates += (Join-Path $env:XDG_CONFIG_HOME 'rclone\rclone.conf') }
        if ($env:USERPROFILE) { $candidates += (Join-Path $env:USERPROFILE '.config\rclone\rclone.conf') }
    }
    foreach ($candidate in $candidates) {
        if ($candidate -and (Test-Path -LiteralPath $candidate -PathType Leaf)) { return $candidate }
    }
    return $null
}

function Read-Pan123RcloneRemote {
    param(
        [Parameter(Mandatory = $true)][string]$ConfigPath,
        [string]$PreferredRemote = '123pan'
    )

    $sections = @{}
    $current = $null
    foreach ($raw in Get-Content -LiteralPath $ConfigPath -ErrorAction Stop) {
        $line = $raw.Trim()
        if (-not $line -or $line.StartsWith('#') -or $line.StartsWith(';')) { continue }
        if ($line -match '^\[(.+)\]$') {
            $current = $Matches[1].Trim()
            $sections[$current] = @{}
            continue
        }
        if ($null -eq $current) { continue }
        $index = $line.IndexOf('=')
        if ($index -lt 1) { continue }
        $key = $line.Substring(0, $index).Trim().ToLowerInvariant()
        $value = $line.Substring($index + 1).Trim()
        $sections[$current][$key] = $value
    }

    if ($sections.ContainsKey($PreferredRemote)) {
        $preferred = $sections[$PreferredRemote]
        if ($preferred['type'] -eq 'webdav' -and $preferred['user'] -and $preferred['pass']) {
            return $preferred
        }
    }
    foreach ($name in $sections.Keys) {
        $section = $sections[$name]
        if ($section['type'] -eq 'webdav' -and $section['url'] -match '123pan' -and $section['user'] -and $section['pass']) {
            return $section
        }
    }
    return $null
}

function Find-Pan123RcloneExecutable {
    $command = Get-Command rclone -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($command) { return $command.Source }

    $candidates = @()
    if ($env:LOCALAPPDATA) {
        $candidates += (Join-Path $env:LOCALAPPDATA 'Microsoft\WinGet\Links\rclone.exe')
        $packages = Join-Path $env:LOCALAPPDATA 'Microsoft\WinGet\Packages'
        if (Test-Path -LiteralPath $packages) {
            $found = Get-ChildItem -LiteralPath $packages -Directory -Filter 'Rclone.Rclone_*' -ErrorAction SilentlyContinue |
                ForEach-Object { Get-ChildItem -LiteralPath $_.FullName -Recurse -Filter 'rclone.exe' -ErrorAction SilentlyContinue } |
                Select-Object -First 1
            if ($found) { $candidates += $found.FullName }
        }
    }
    foreach ($candidate in $candidates) {
        if ($candidate -and (Test-Path -LiteralPath $candidate -PathType Leaf)) { return $candidate }
    }
    return $null
}

function Resolve-Pan123RclonePassword {
    param(
        [Parameter(Mandatory = $true)][string]$StoredValue,
        [string]$RcloneExe = ''
    )

    if (-not $RcloneExe) { $RcloneExe = Find-Pan123RcloneExecutable }
    if ($RcloneExe) {
        try {
            $revealed = & $RcloneExe reveal $StoredValue 2>$null
            if ($LASTEXITCODE -eq 0 -and $revealed) {
                return ([string]($revealed | Select-Object -First 1)).TrimEnd("`r", "`n")
            }
        } catch {
            # 不是 rclone obscure 密文或 rclone 执行失败时，按明文处理。
        }
    }
    return $StoredValue
}

function Import-Pan123RcloneCredentials {
    param(
        [string]$ConfigPath = '',
        [string]$RemoteName = '123pan',
        [string]$RcloneExe = ''
    )

    if ($env:PAN123_WEBDAV_USER -and $env:PAN123_WEBDAV_PASS) { return $true }

    $resolvedConfig = Find-Pan123RcloneConfig -ConfigPath $ConfigPath
    if (-not $resolvedConfig) { return $false }
    try {
        $remote = Read-Pan123RcloneRemote -ConfigPath $resolvedConfig -PreferredRemote $RemoteName
    } catch {
        return $false
    }
    if (-not $remote) { return $false }

    $user = [string]$remote['user']
    $password = Resolve-Pan123RclonePassword -StoredValue ([string]$remote['pass']) -RcloneExe $RcloneExe
    if (-not $user -or -not $password) { return $false }

    $env:PAN123_WEBDAV_USER = $user
    $env:PAN123_WEBDAV_PASS = $password
    if (-not $env:PAN123_WEBDAV_URL -and $remote['url']) { $env:PAN123_WEBDAV_URL = [string]$remote['url'] }
    return $true
}