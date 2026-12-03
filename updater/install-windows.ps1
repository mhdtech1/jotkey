# One-time setup for automatic Jotkey updates on Windows. After this, Jotkey updates itself:
#   - every time Chrome starts (Chrome runs the updater through a native messaging host),
#   - when you sign in to Windows, and every 6 hours.
# Run from the Jotkey folder (Jotkey's Settings page shows this command with your ID filled in):
#   powershell -ExecutionPolicy Bypass -File updater\install-windows.ps1 -ExtensionId <id>
# To remove: add -Remove
param([string]$ExtensionId = '', [switch]$Remove)
$ErrorActionPreference = 'Stop'
$Dir = Split-Path -Parent $PSScriptRoot
$HostName = 'com.jotkey.updater'
$RegKey = "HKCU:\Software\Google\Chrome\NativeMessagingHosts\$HostName"
$HostManifest = Join-Path $PSScriptRoot "$HostName.json"

if ($Remove) {
  Unregister-ScheduledTask -TaskName 'Jotkey updater' -Confirm:$false -ErrorAction SilentlyContinue
  Remove-Item $RegKey -Force -ErrorAction SilentlyContinue
  Remove-Item $HostManifest -Force -ErrorAction SilentlyContinue
  Write-Output 'Jotkey auto-update removed.'
  exit 0
}

# 1. Scheduled task: at sign-in and every 6 hours.
$script = Join-Path $PSScriptRoot 'update.ps1'
$user = "$env:USERDOMAIN\$env:USERNAME"
$action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$script`""
$triggers = @(
  (New-ScheduledTaskTrigger -AtLogOn -User $user),
  (New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Hours 6))
)
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -DontStopIfGoingOnBatteries -AllowStartIfOnBatteries
Register-ScheduledTask -TaskName 'Jotkey updater' -Action $action -Trigger $triggers -Settings $settings -User $user `
  -Description 'Keeps the Jotkey Chrome extension up to date from GitHub releases.' -Force | Out-Null
Write-Output 'Scheduled update checks: at sign-in and every 6 hours.'

# 2. Native messaging host, so Jotkey can update itself whenever Chrome starts.
if (-not $ExtensionId) {
  # Find Jotkey's ID: the unpacked extension whose folder is this one, in any Chrome profile.
  $want = $Dir.TrimEnd('\').ToLowerInvariant()
  $root = Join-Path $env:LOCALAPPDATA 'Google\Chrome\User Data'
  if (Test-Path $root) {
    foreach ($profile in Get-ChildItem $root -Directory) {
      foreach ($file in 'Secure Preferences', 'Preferences') {
        $p = Join-Path $profile.FullName $file
        if (-not (Test-Path $p)) { continue }
        try { $prefs = Get-Content $p -Raw | ConvertFrom-Json } catch { continue }
        if (-not $prefs.extensions -or -not $prefs.extensions.settings) { continue }
        foreach ($prop in $prefs.extensions.settings.PSObject.Properties) {
          $path = $prop.Value.path
          if ($path -and $path.TrimEnd('\').ToLowerInvariant() -eq $want) { $ExtensionId = $prop.Name }
        }
      }
    }
  }
}
if ($ExtensionId -notmatch '^[a-p]{32}$') {
  Write-Output ''
  Write-Output "Couldn't find Jotkey's extension ID, so updating when Chrome starts isn't set up yet."
  Write-Output 'Open Jotkey > Settings > Automatic updates and run the command shown there.'
} else {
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
  Write-Output 'Jotkey will also update itself every time Chrome starts.'
}

Write-Output 'Checking for an update now...'
& $script
