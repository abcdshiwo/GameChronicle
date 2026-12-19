<#
.SYNOPSIS
    Syncs this fork with upstream ZeldaBreath/GameChronicle while preserving all
    fork additions under desktop/ and .github/workflows/.
#>
[CmdletBinding()]
param(
    [string]$UpstreamUrl = "https://github.com/ZeldaBreath/GameChronicle.git",
    [string]$Branch = "main",
    [switch]$Push
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
Set-Location $RepoRoot

$Dirty = git status --porcelain
if ($Dirty) {
    throw "Working tree has uncommitted changes. Commit or stash before syncing upstream."
}

$Remotes = git remote
if ($Remotes -notcontains "upstream") {
    git remote add upstream $UpstreamUrl
} else {
    git remote set-url upstream $UpstreamUrl
}

Write-Host "Fetching upstream ($UpstreamUrl)..." -ForegroundColor Yellow
git fetch upstream --tags

$Behind = (git rev-list --count "HEAD..upstream/$Branch").Trim()
if ([int]$Behind -eq 0) {
    Write-Host "Already up to date with upstream/$Branch." -ForegroundColor Green
    exit 0
}

Write-Host "Merging $Behind new commit(s) from upstream/$Branch..." -ForegroundColor Cyan
git merge "upstream/$Branch" --no-edit -m "chore(sync): merge upstream ZeldaBreath/GameChronicle $Branch"
if ($LASTEXITCODE -ne 0) {
    throw "git merge failed; please resolve conflicts manually."
}

Write-Host "Synced $Behind commit(s) cleanly." -ForegroundColor Green
git log -n 5 --oneline

if ($Push) {
    Write-Host "Pushing to origin/$Branch..." -ForegroundColor Yellow
    git push origin $Branch
}
