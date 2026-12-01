function Assert-GitHubReleaseTag {
    param(
        [Parameter(Mandatory)][string]$Repository,
        [Parameter(Mandatory)][string]$Tag,
        [Parameter(Mandatory)][string]$Commit
    )

    $PSNativeCommandUseErrorActionPreference = $false
    $ref = & gh api "repos/$Repository/git/ref/tags/$Tag"
    if ($LASTEXITCODE -ne 0) {
        throw "无法核对远端标签 $Tag。请先确认它已推送到 $Repository。"
    }
    $target = ($ref | ConvertFrom-Json).object
    while ($target.type -eq 'tag') {
        $annotated = & gh api "repos/$Repository/git/tags/$($target.sha)"
        if ($LASTEXITCODE -ne 0) { throw "无法读取远端附注标签 $Tag。" }
        $target = ($annotated | ConvertFrom-Json).object
    }
    if ($target.type -ne 'commit' -or $target.sha -ne $Commit) {
        throw "远端标签 $Tag 指向 $($target.sha)，当前构建来自 $Commit。"
    }
}

function Publish-GitHubRelease {
    param(
        [Parameter(Mandatory)][string]$Repository,
        [Parameter(Mandatory)][string]$Version,
        [Parameter(Mandatory)][string]$Commit,
        [Parameter(Mandatory)][string]$Title,
        [Parameter(Mandatory)][string]$NotesFile,
        [Parameter(Mandatory)][string]$AssetDirectory,
        [switch]$Draft
    )

    $PSNativeCommandUseErrorActionPreference = $false
    $tag = "v$Version"
    Assert-GitHubReleaseTag -Repository $Repository -Tag $tag -Commit $Commit
    $files = @(Get-ChildItem -LiteralPath $AssetDirectory -File -ErrorAction Stop)
    $names = @($files.Name)
    foreach ($required in @("TiYouJu-Setup-$Version.exe", 'SHA256SUMS.txt')) {
        if ($required -notin $names) { throw "发布附件缺少 $required。" }
    }

    $existing = & gh release view $tag --repo $Repository --json isDraft 2>$null
    if ($LASTEXITCODE -eq 0) {
        if (-not ($existing | ConvertFrom-Json).isDraft) {
            throw "$tag 已公开发布，现有发布及附件保留。"
        }
        & gh release edit $tag --repo $Repository --title $Title --notes-file $NotesFile
        if ($LASTEXITCODE -ne 0) { throw "更新 $tag 草稿失败。" }
    } else {
        & gh release create $tag --repo $Repository --draft --verify-tag --title $Title --notes-file $NotesFile
        if ($LASTEXITCODE -ne 0) { throw "创建 $tag 草稿失败。" }
    }

    $paths = @($files.FullName)
    & gh release upload $tag @paths --repo $Repository --clobber
    if ($LASTEXITCODE -ne 0) { throw "$tag 附件上传失败，发布保留为草稿。" }

    $verified = & gh release view $tag --repo $Repository --json 'isDraft,assets'
    if ($LASTEXITCODE -ne 0) { throw "无法回读 $tag 的附件。" }
    $release = $verified | ConvertFrom-Json
    if (-not $release.isDraft) { throw "$tag 已被公开，停止修改。" }
    $byName = @{}
    foreach ($asset in $release.assets) { $byName[$asset.name] = $asset }
    if ($byName.Count -ne $files.Count) { throw "$tag 的草稿附件数量与本地不一致。" }
    foreach ($file in $files) {
        $asset = $byName[$file.Name]
        $digest = (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
        if (-not $asset -or $asset.state -ne 'uploaded' -or $asset.size -ne $file.Length -or $asset.digest -ne "sha256:$digest") {
            throw "$tag 的附件 $($file.Name) 校验失败，发布保留为草稿。"
        }
    }

    if ($Draft) {
        Write-Host "$tag 附件已校验，保留为草稿。"
        return
    }
    Assert-GitHubReleaseTag -Repository $Repository -Tag $tag -Commit $Commit
    & gh release edit $tag --repo $Repository --draft=false
    if ($LASTEXITCODE -ne 0) { throw "$tag 发布失败。" }
}
