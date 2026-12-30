# One-time setup for automatic Jotkey updates on Windows.
# Registers a small helper (native messaging host) that Chrome runs, with no window, when Chrome
# starts and every hour. It downloads new releases from GitHub; Jotkey switches to them once you
# haven't touched the keyboard or mouse for a minute.
#
# Easiest: Jotkey > Settings > Automatic updates gives you a command to paste into PowerShell.
# Or, from the Jotkey folder:  powershell -ExecutionPolicy Bypass -File updater\install-windows.ps1 -ExtensionId <id>
# To remove: add -Remove
param([string]$ExtensionId = '', [switch]$Remove)
$ErrorActionPreference = 'Stop'
$Dir = Split-Path -Parent $PSScriptRoot
$HostName = 'com.jotkey.updater'
$RegKey = "HKCU:\Software\Google\Chrome\NativeMessagingHosts\$HostName"
$HostManifest = Join-Path $PSScriptRoot "$HostName.json"

# Earlier versions used a scheduled task, which briefly flashed a window. Chrome runs updates now.
Unregister-ScheduledTask -TaskName 'Jotkey updater' -Confirm:$false -ErrorAction SilentlyContinue

if ($Remove) {
  Remove-Item $RegKey -Force -ErrorAction SilentlyContinue
  Remove-Item $HostManifest -Force -ErrorAction SilentlyContinue
  Write-Output 'Jotkey auto-update removed.'
  exit 0
}

if (-not $ExtensionId) {
  # Find Jotkey's ID: the unpacked extension whose folder is this one, in any Chrome profile.
  # A text search, because ConvertFrom-Json in Windows PowerShell 5.1 fails on large settings files.
  $want = $Dir.TrimEnd('\').ToLowerInvariant()
  $root = Join-Path $env:LOCALAPPDATA 'Google\Chrome\User Data'
  $best = [int]::MaxValue
  if (Test-Path $root) {
    foreach ($profile in Get-ChildItem $root -Directory) {
      foreach ($file in 'Secure Preferences', 'Preferences') {
        $p = Join-Path $profile.FullName $file
        if (-not (Test-Path -LiteralPath $p)) { continue }
        $text = Get-Content -LiteralPath $p -Raw
        foreach ($m in [regex]::Matches($text, '"([a-p]{32})":\{')) {
          $chunk = $text.Substring($m.Index, [Math]::Min(30000, $text.Length - $m.Index))
          $pm = [regex]::Match($chunk, '"path":"((?:[^"\\]|\\.)*)"')
          if (-not $pm.Success) { continue }
          $path = ($pm.Groups[1].Value -replace '\\\\', '\').TrimEnd('\').ToLowerInvariant()
          # Closest "path" after the ID wins, in case another entry has no path of its own.
          if ($path -eq $want -and $pm.Index -lt $best) { $ExtensionId = $m.Groups[1].Value; $best = $pm.Index }
        }
      }
    }
  }
}
if ($ExtensionId -notmatch '^[a-p]{32}$') {
  Write-Output "Couldn't find Jotkey's extension ID."
  Write-Output 'Open Jotkey > Settings > Automatic updates and use the command shown there.'
  exit 1
}

$json = @{
  name = $HostName
  description = 'Jotkey updater'
  path = (Join-Path $PSScriptRoot 'native-host.bat')
  type = 'stdio'
  allowed_origins = @("chrome-extension://$ExtensionId/")
} | ConvertTo-Json
[IO.File]::WriteAllText($HostManifest, $json, (New-Object Text.UTF8Encoding $false))
New-Item -Path $RegKey -Force | Out-Null
Set-Item -Path $RegKey -Value $HostManifest

Write-Output 'Done! Jotkey will now keep itself up to date.'
Write-Output 'Checking for an update now...'
& (Join-Path $PSScriptRoot 'update.ps1')
