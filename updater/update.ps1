# Downloads the latest Jotkey release from GitHub into this extension folder.
# Jotkey notices the newer files within a minute and reloads itself.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue' # the progress bar makes downloads very slow in Windows PowerShell
# Windows PowerShell 5.1 often has TLS 1.2 off by default, and GitHub requires it.
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
$Repo = 'mhdtech1/jotkey'
$Api = if ($env:JOTKEY_API) { $env:JOTKEY_API } else { 'https://api.github.com' }   # overridable for testing
$Web = if ($env:JOTKEY_WEB) { $env:JOTKEY_WEB } else { 'https://github.com' }
$Dir = Split-Path -Parent $PSScriptRoot
$current = (Get-Content (Join-Path $Dir 'manifest.json') -Raw | ConvertFrom-Json).version
$release = Invoke-RestMethod "$Api/repos/$Repo/releases/latest" -Headers @{ 'User-Agent' = 'jotkey-updater' }
$latest = $release.tag_name.TrimStart('v')
if ([version]$latest -le [version]$current) { Write-Output "Jotkey $current is up to date."; exit 0 }

$tmp = Join-Path ([IO.Path]::GetTempPath()) ('jotkey-' + [guid]::NewGuid())
New-Item -ItemType Directory $tmp | Out-Null
try {
  $zip = Join-Path $tmp 'jotkey.zip'
  Invoke-WebRequest "$Web/$Repo/releases/download/$($release.tag_name)/jotkey.zip" -OutFile $zip -UseBasicParsing
  $src = Join-Path $tmp 'x'
  Expand-Archive $zip -DestinationPath $src -Force
  if (-not (Test-Path (Join-Path $src 'manifest.json'))) { $src = Join-Path $src 'jotkey' }  # releases keep files in a "jotkey" folder
  if (-not (Test-Path (Join-Path $src 'manifest.json'))) { throw 'Downloaded zip has no manifest.json' }
  # Copy everything except manifest.json first, so Chrome never reloads onto half-copied files.
  Get-ChildItem $src -Recurse -File | Where-Object { $_.FullName -ne (Join-Path $src 'manifest.json') } | ForEach-Object {
    $dest = Join-Path $Dir $_.FullName.Substring($src.Length + 1)
    New-Item -ItemType Directory -Force (Split-Path $dest) | Out-Null
    Copy-Item $_.FullName $dest -Force
  }
  Copy-Item (Join-Path $src 'manifest.json') (Join-Path $Dir 'manifest.json') -Force
  Write-Output "Updated Jotkey $current -> $latest"
} finally {
  Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
}
