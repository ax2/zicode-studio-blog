# Run this copy inside the independent blog repository. No desktop launcher is required.
[CmdletBinding()]
param(
    [ValidateRange(1024, 65535)][int]$Port = 5191,
    [ValidateRange(0, 65535)][int]$SitePort = 0,
    [string]$Workspace,
    [string]$Delivery,
    [string]$LiveOrigin,
    [string]$SettingsGithub,
    [string[]]$Site = @(),
    [string[]]$GitHubSite = @(),
    [switch]$Info,
    [switch]$AstroDirect,
    [switch]$Hugo
)
$ErrorActionPreference = 'Stop'
$entry = Join-Path $PSScriptRoot 'standalone/start.mjs'
$node = Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
$runtime = if ($node) { $node.Source } else { Join-Path $PSScriptRoot '../../tooling/node22/node-v22.20.0-win-x64/node.exe' }
if (!(Test-Path -LiteralPath $runtime -PathType Leaf)) { throw 'Install Node.js 22 or newer.' }
$options = @($entry, '--dev', '--port', "$Port", '--site-port', "$SitePort")
if ($Info) { $options += '--info' }
if ($Workspace) { $options += @('--workspace', [IO.Path]::GetFullPath($Workspace)) }
if ($LiveOrigin) { $options += @('--live-origin', $LiveOrigin) }
if ($SettingsGithub) { $options += @('--settings-github', $SettingsGithub) }
if ($Delivery) { $options += @('--delivery', [IO.Path]::GetFullPath($Delivery)) }
foreach ($path in $Site) { $options += @('--site', [IO.Path]::GetFullPath($path)) }
foreach ($path in $GitHubSite) { $options += @('--github-site', [IO.Path]::GetFullPath($path)) }
if ($AstroDirect) { $options += @('--astro-direct', (Join-Path $PSScriptRoot '.cache/standalone-engines/astro-fixed')) }
if ($Hugo) { $options += @('--hugo', (Join-Path $PSScriptRoot '.cache/standalone-engines/hugo.exe')) }
& $runtime @options
if ($LASTEXITCODE) { throw "ZiCode Studio Blog stopped with code $LASTEXITCODE" }
