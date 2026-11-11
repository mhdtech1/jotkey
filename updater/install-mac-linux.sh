#!/bin/bash
# One-time setup: checks for Jotkey updates at login and every 6 hours.
# Run:  bash install-mac-linux.sh        Remove:  bash install-mac-linux.sh --remove
# macOS note: keep the Jotkey folder outside Desktop, Documents and Downloads (e.g. ~/jotkey);
# macOS blocks background jobs from those folders.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
SCRIPT="$HERE/update.sh"
chmod +x "$SCRIPT"
if [ "$(uname)" = "Darwin" ]; then
  PLIST="$HOME/Library/LaunchAgents/com.jotkey.updater.plist"
  launchctl unload "$PLIST" 2>/dev/null || true
  if [ "${1:-}" = "--remove" ]; then rm -f "$PLIST"; echo "Jotkey auto-update removed."; exit 0; fi
  case "$HERE" in "$HOME/Desktop"*|"$HOME/Documents"*|"$HOME/Downloads"*)
    echo "Move the Jotkey folder out of Desktop/Documents/Downloads first (e.g. to ~/jotkey), then load it again in Chrome." >&2; exit 1;;
  esac
  mkdir -p "$HOME/Library/LaunchAgents"
  cat > "$PLIST" <<PL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>com.jotkey.updater</string>
  <key>ProgramArguments</key><array><string>/bin/bash</string><string>$SCRIPT</string></array>
  <key>RunAtLoad</key><true/>
  <key>StartInterval</key><integer>21600</integer>
  <key>StandardOutPath</key><string>/tmp/jotkey-updater.log</string>
  <key>StandardErrorPath</key><string>/tmp/jotkey-updater.log</string>
</dict></plist>
PL
  launchctl load "$PLIST"
else
  LINE="0 */6 * * * /bin/bash \"$SCRIPT\" >/dev/null 2>&1 # jotkey-updater"
  BOOT="@reboot sleep 60; /bin/bash \"$SCRIPT\" >/dev/null 2>&1 # jotkey-updater"
  ( crontab -l 2>/dev/null | grep -v 'jotkey-updater' || true
    if [ "${1:-}" != "--remove" ]; then echo "$LINE"; echo "$BOOT"; fi ) | crontab -
  if [ "${1:-}" = "--remove" ]; then echo "Jotkey auto-update removed."; exit 0; fi
fi
echo "Jotkey auto-update is on. Checking now..."
/bin/bash "$SCRIPT" || true
