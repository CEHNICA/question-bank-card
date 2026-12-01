# 发布前只看配置是否齐备，不请求签名服务、不输出凭据。
#
# 两种结果，都往 GITHUB_OUTPUT 里写清楚：后续签名步骤按 enabled 决定跑不跑。
#   enabled=true  —— SignPath 凭证齐备，照常签名，签完必须校验通过才发布；
#   enabled=false —— 没有凭证，按「未签名版」发布，标题和说明里写明未签名。
#
# 以前这里缺凭证就直接 throw：每个 v* 标签都留一条红色运行记录，而实际发布的
# 一直是本机手工打的未签名包 —— 「永远失败但确实在发版」比两种明确状态都糟。
$ErrorActionPreference = 'Stop'

if ([string]::IsNullOrWhiteSpace($env:GITHUB_OUTPUT)) {
    throw '缺少 GITHUB_OUTPUT，无法向后续签名步骤传递配置。'
}

$missing = @('SIGNPATH_API_TOKEN', 'SIGNPATH_ORG_ID') | Where-Object {
    [string]::IsNullOrWhiteSpace([Environment]::GetEnvironmentVariable($_))
}
if ($missing) {
    "enabled=false" >> $env:GITHUB_OUTPUT
    "project_slug=" >> $env:GITHUB_OUTPUT
    "policy_slug=" >> $env:GITHUB_OUTPUT
    Write-Warning "未配置 SignPath 凭证（缺 $($missing -join ', ')），本次发布未签名版本。"
    Write-Host '未签名版不会冒充已签名发行版：Release 标题与说明都会注明「未签名」。'
    exit 0
}

$projectSlug = @($env:SIGNPATH_PROJECT_SEC, $env:SIGNPATH_PROJECT_VAR, 'question-bank-card') |
    Where-Object { -not [string]::IsNullOrWhiteSpace($_) } | Select-Object -First 1
$policySlug = @($env:SIGNPATH_POLICY_SEC, $env:SIGNPATH_POLICY_VAR, 'release-signing') |
    Where-Object { -not [string]::IsNullOrWhiteSpace($_) } | Select-Object -First 1
foreach ($slug in @($projectSlug, $policySlug)) {
    if ($slug -notmatch '^[A-Za-z0-9_-]+$') {
        throw 'SignPath 项目或策略标识格式不正确。'
    }
}
"enabled=true" >> $env:GITHUB_OUTPUT
"project_slug=$projectSlug" >> $env:GITHUB_OUTPUT
"policy_slug=$policySlug" >> $env:GITHUB_OUTPUT
Write-Host '签名配置已齐备，后续签名与证书验证必须全部通过才可发布。'
