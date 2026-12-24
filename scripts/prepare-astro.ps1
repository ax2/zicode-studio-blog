#Requires -Version 7.4
[CmdletBinding()]
param(
  [Parameter(Mandatory)][string]$Destination,
  [Parameter(Mandatory)][string]$Bun,
  [string]$AstroArchive,
  [string]$PackageCache
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
if (!$IsWindows) { throw 'The production Astro fixture uses Windows x64 executables.' }

function Assert-Artifact([string]$Path, [string]$Algorithm, [string]$Expected) {
  $item = Get-Item -LiteralPath $Path
  if ($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
      (Get-FileHash -LiteralPath $item.FullName -Algorithm $Algorithm).Hash -ine $Expected) {
    throw ('Locked Astro fixture integrity failure: ' + $item.Name)
  }
}

if (![IO.Path]::IsPathFullyQualified($Destination)) { throw 'Use an absolute destination.' }
if (Test-Path -LiteralPath $Destination) { throw 'The destination must be new.' }
$fixture = Join-Path $PSScriptRoot '../native/fixtures/astro'
$production = Get-Content -LiteralPath (Join-Path $PSScriptRoot '../native/src/blog_workspace/astro_build.rs') -Raw
$pins = @{}
foreach ($artifact in 'BUN', 'LOCK', 'ASTRO', 'ESBUILD') {
  $definition = [regex]::Matches($production, ('(?m)^const ' + $artifact + ': &str = "([a-f0-9]{64})";\r?$'))
  if ($definition.Count -ne 1) { throw ('Cannot read the production pin: ' + $artifact) }
  $pins[$artifact] = $definition[0].Groups[1].Value
}
$archiveSha = 'ea617f62bbf0c11c4b4eef9a3046b9a70cca50d97965eb566d3c990acf549b4175d87526c54885e541e264fcb8ae27f353782da4cdf13f60df76690d5fd79946'
Assert-Artifact $Bun SHA256 $pins.BUN
Assert-Artifact (Join-Path $fixture 'bun.lock') SHA256 $pins.LOCK
if ($AstroArchive) { Assert-Artifact $AstroArchive SHA512 $archiveSha }
if ($PackageCache -and (![IO.Path]::IsPathFullyQualified($PackageCache) -or
    !(Test-Path -LiteralPath $PackageCache -PathType Container))) {
  throw 'Use an existing absolute runner-owned package cache.'
}

$root = (New-Item -ItemType Directory -Path $Destination).FullName
$tools = (New-Item -ItemType Directory -Path (Join-Path $root 'tool')).FullName
$archive = Join-Path $tools 'astro-5.16.6.tgz'
Copy-Item -LiteralPath (Join-Path $fixture 'package.json'), (Join-Path $fixture 'bun.lock') -Destination $root
$runtime = Join-Path $root 'bun.exe'
Copy-Item -LiteralPath $Bun -Destination $runtime
Assert-Artifact $runtime SHA256 $pins.BUN
if ($AstroArchive) {
  Copy-Item -LiteralPath $AstroArchive -Destination $archive
} else {
  Invoke-WebRequest -Uri 'https://registry.npmjs.org/astro/-/astro-5.16.6.tgz' -MaximumRedirection 0 -TimeoutSec 180 -OutFile $archive
}
Assert-Artifact $archive SHA512 $archiveSha

$cache = if ($PackageCache) { $PackageCache } else { (New-Item -ItemType Directory -Path (Join-Path $root '.npm-cache')).FullName }
$process = [Diagnostics.ProcessStartInfo]::new($runtime)
$process.WorkingDirectory = $root
$process.UseShellExecute = $false
$process.CreateNoWindow = $true
$process.Environment['BUN_TMPDIR'] = (New-Item -ItemType Directory -Path (Join-Path $root '.temp')).FullName
$process.Environment['BUN_INSTALL'] = (New-Item -ItemType Directory -Path (Join-Path $root '.bun')).FullName
foreach ($variable in 'GITHUB_OUTPUT','GITHUB_ENV','GITHUB_PATH','GITHUB_STATE','GITHUB_STEP_SUMMARY') {
  [void]$process.Environment.Remove($variable)
}
foreach ($argument in @('install', '--frozen-lockfile', '--ignore-scripts', '--linker', 'hoisted', '--backend', 'copyfile',
    ('--cache-dir=' + $cache), '--registry=https://registry.npmjs.org/')) {
  $process.ArgumentList.Add($argument)
}
for ($attempt = 1; $attempt -le 3; $attempt++) {
  $child = [Diagnostics.Process]::Start($process)
  try {
    $child.WaitForExit()
    if ($child.ExitCode -eq 0) { break }
    if ($attempt -eq 3) { throw 'Locked Astro package preparation failed.' }
    # On Windows an extracted package can be temporarily busy while moving to cache.
    Write-Warning 'Retrying the same frozen install after a short delay.'
    Start-Sleep -Seconds $attempt
  } finally { $child.Dispose() }
}

Assert-Artifact (Join-Path $root 'bun.lock') SHA256 $pins.LOCK
Assert-Artifact (Join-Path $root 'node_modules/astro/astro.js') SHA256 $pins.ASTRO
Assert-Artifact (Join-Path $root 'node_modules/@esbuild/win32-x64/esbuild.exe') SHA256 $pins.ESBUILD
Write-Output ('Locked Astro fixture prepared: ' + $root)
