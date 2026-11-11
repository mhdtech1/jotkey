# One-time setup: checks for Jotkey updates when you sign in and every 6 hours.
# Run from this folder:  powershell -ExecutionPolicy Bypass -File install-windows.ps1
# To remove:             Unregister-ScheduledTask -TaskName 'Jotkey updater' -Confirm:$false
$ErrorActionPreference = 'Stop'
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
Write-Output 'Jotkey auto-update is on. Checking now...'
& $script
