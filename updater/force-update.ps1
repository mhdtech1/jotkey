# Force-update Jotkey on Windows, whatever version you have, and turn on automatic updates.
# Paste into PowerShell:
#   irm https://raw.githubusercontent.com/mhdtech1/jotkey/main/updater/force-update.ps1 | iex
# It finds every Jotkey folder loaded in Chrome, installs the latest release into it (your snippets
# are kept: they live in Chrome, not in the folder), then registers the auto-update helper.
& {  # own scope: nothing leaks into your PowerShell window
  $ErrorActionPreference = 'Stop'
  $ProgressPreference = 'SilentlyContinue'
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
  $Repo = 'mhdtech1/jotkey'
  $Web = if ($env:JOTKEY_WEB) { $env:JOTKEY_WEB } else { 'https://github.com' }

  function Get-JotkeyVersion($dir) { (Get-Content -LiteralPath (Join-Path $dir 'manifest.json') -Raw | ConvertFrom-Json).version }

  # 1. Find Jotkey folders from Chrome's profiles: every recorded extension folder whose manifest says Jotkey.
  $root = Join-Path $env:LOCALAPPDATA 'Google\Chrome\User Data'
  $found = @{}   # folder -> @{ id; dist }
  if (Test-Path -LiteralPath $root) {
    foreach ($profile in Get-ChildItem -LiteralPath $root -Directory) {
      foreach ($file in 'Secure Preferences', 'Preferences') {
        $p = Join-Path $profile.FullName $file
        if (-not (Test-Path -LiteralPath $p)) { continue }
        $text = Get-Content -LiteralPath $p -Raw
        foreach ($m in [regex]::Matches($text, '"([a-p]{32})":\{')) {
          $chunk = $text.Substring($m.Index, [Math]::Min(30000, $text.Length - $m.Index))
          $pm = [regex]::Match($chunk, '"path":"((?:[^"\\]|\\.)*)"')
          if (-not $pm.Success) { continue }
          $dir = $pm.Groups[1].Value -replace '\\\\', '\'
          $man = Join-Path $dir 'manifest.json'
          if (-not [IO.Path]::IsPathRooted($dir) -or -not (Test-Path -LiteralPath $man)) { continue }
          if ((Get-Content -LiteralPath $man -Raw) -notmatch '"short_name"\s*:\s*"Jotkey"') { continue }
          $key = $dir.TrimEnd('\', '/')
          if (-not $found.ContainsKey($key) -or $pm.Index -lt $found[$key].dist) { $found[$key] = @{ id = $m.Groups[1].Value; dist = $pm.Index } }
        }
      }
    }
  }
  if ($found.Count -eq 0) {
    Write-Output "Couldn't find Jotkey in Chrome. Open chrome://extensions, make sure Jotkey is loaded, wait a few seconds, then run this again."
    return
  }

  # 2. Download the latest release once.
  $tmp = Join-Path ([IO.Path]::GetTempPath()) ('jotkey-' + [guid]::NewGuid())
  New-Item -ItemType Directory $tmp | Out-Null
  try {
    $zip = Join-Path $tmp 'jotkey.zip'
    Invoke-WebRequest "$Web/$Repo/releases/latest/download/jotkey.zip" -OutFile $zip -UseBasicParsing
    $src = Join-Path $tmp 'x'
    Expand-Archive $zip -DestinationPath $src -Force
    if (-not (Test-Path (Join-Path $src 'manifest.json'))) { $src = Join-Path $src 'jotkey' }
    $latest = Get-JotkeyVersion $src

    # 3. Install into each Jotkey folder (manifest.json last, so Chrome never sees half-copied files).
    foreach ($dir in $found.Keys) {
      $before = Get-JotkeyVersion $dir
      Get-ChildItem $src -Recurse -File | Where-Object { $_.FullName -ne (Join-Path $src 'manifest.json') } | ForEach-Object {
        $dest = Join-Path $dir $_.FullName.Substring($src.Length + 1)
        New-Item -ItemType Directory -Force (Split-Path $dest) | Out-Null
        Copy-Item $_.FullName $dest -Force
      }
      Copy-Item (Join-Path $src 'manifest.json') (Join-Path $dir 'manifest.json') -Force
      Write-Output "Jotkey in $dir`: $before -> $latest"

      # 4. Turn on automatic updates (Windows only; the installer writes to the Windows registry).
      if (-not ($IsLinux -or $IsMacOS)) {
        $installer = Join-Path $dir 'updater\install-windows.ps1'
        & (Get-Process -Id $PID).Path -NoProfile -ExecutionPolicy Bypass -File $installer -ExtensionId $found[$dir].id |
          Where-Object { $_ -notmatch '^(Checking for an update now|Jotkey [\d.]+ is up to date)' }
      }
    }
    Write-Output ''
    Write-Output 'All set. Jotkey switches to the new version within a minute (or click reload on its card in chrome://extensions).'
  } finally {
    Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
  }
}
