#!/bin/bash
# One-time setup for automatic Jotkey updates on Mac and Linux. After this, Jotkey updates itself:
#   - every time Chrome starts (Chrome runs the updater through a native messaging host),
#   - at login, and every 6 hours.
# Run from the Jotkey folder (Jotkey's Settings page shows this command with your ID filled in):
#   bash updater/install-mac-linux.sh <extension-id>
# To remove:  bash updater/install-mac-linux.sh --remove
# macOS note: keep the Jotkey folder outside Desktop, Documents and Downloads (e.g. ~/jotkey);
# macOS blocks background jobs from those folders.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
DIR="$(cd "$HERE/.." && pwd)"
SCRIPT="$HERE/update.sh"
HOSTNAME_NM="com.jotkey.updater"
REMOVE=0
ID=""
for a in "$@"; do
  case "$a" in
    --remove) REMOVE=1 ;;
    *) if [[ "$a" =~ ^[a-p]{32}$ ]]; then ID="$a"; else echo "Unknown argument: $a" >&2; exit 1; fi ;;
  esac
done
chmod +x "$SCRIPT" "$HERE/native-host.sh"

if [ "$(uname)" = "Darwin" ]; then
  BROWSER_DIRS=("$HOME/Library/Application Support/Google/Chrome" "$HOME/Library/Application Support/Chromium")
else
  BROWSER_DIRS=("$HOME/.config/google-chrome" "$HOME/.config/chromium")
fi

# 1. Scheduled checks: at login and every 6 hours.
if [ "$(uname)" = "Darwin" ]; then
  PLIST="$HOME/Library/LaunchAgents/com.jotkey.updater.plist"
  launchctl unload "$PLIST" 2>/dev/null || true
  if [ $REMOVE = 0 ]; then
    case "$DIR" in "$HOME/Desktop"*|"$HOME/Documents"*|"$HOME/Downloads"*)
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
    rm -f "$PLIST"
  fi
elif command -v crontab >/dev/null 2>&1; then
  LINE="0 */6 * * * /bin/bash \"$SCRIPT\" >/dev/null 2>&1 # jotkey-updater"
  BOOT="@reboot sleep 60; /bin/bash \"$SCRIPT\" >/dev/null 2>&1 # jotkey-updater"
  ( crontab -l 2>/dev/null | grep -v 'jotkey-updater' || true
    if [ $REMOVE = 0 ]; then echo "$LINE"; echo "$BOOT"; fi ) | crontab -
fi

if [ $REMOVE = 1 ]; then
  for b in "${BROWSER_DIRS[@]}"; do rm -f "$b/NativeMessagingHosts/$HOSTNAME_NM.json"; done
  echo "Jotkey auto-update removed."
  exit 0
fi
echo "Scheduled update checks: at login and every 6 hours."

# 2. Native messaging host, so Jotkey can update itself whenever Chrome starts.
if [ -z "$ID" ] && command -v perl >/dev/null 2>&1; then
  # Find Jotkey's ID: the unpacked extension whose folder is this one, in any Chrome profile.
  for b in "${BROWSER_DIRS[@]}"; do
    for p in "$b"/*/Preferences "$b"/*/"Secure Preferences"; do
      [ -f "$p" ] || continue
      found=$(JK_DIR="$DIR" perl -0777 -ne '
        my $want = $ENV{JK_DIR}; my @parts = split /"([a-p]{32})":\{/;
        for (my $i = 1; $i < @parts; $i += 2) {
          if ($parts[$i + 1] =~ /"path":"\Q$want\E\/?"/) { print $parts[$i]; exit; }
        }' "$p" 2>/dev/null || true)
      if [ -n "$found" ]; then ID="$found"; break 2; fi
    done
  done
fi
if [ -z "$ID" ]; then
  echo
  echo "Couldn't find Jotkey's extension ID, so updating when Chrome starts isn't set up yet."
  echo "Open Jotkey > Settings > Automatic updates and run the command shown there."
else
  esc_dir=$(printf %s "$HERE/native-host.sh" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g')
  wrote=0
  for b in "${BROWSER_DIRS[@]}"; do
    [ -d "$b" ] || continue
    mkdir -p "$b/NativeMessagingHosts"
    cat > "$b/NativeMessagingHosts/$HOSTNAME_NM.json" <<JSON
{
  "name": "$HOSTNAME_NM",
  "description": "Jotkey updater",
  "path": "$esc_dir",
  "type": "stdio",
  "allowed_origins": ["chrome-extension://$ID/"]
}
JSON
    wrote=1
  done
  if [ $wrote = 0 ]; then
    mkdir -p "${BROWSER_DIRS[0]}/NativeMessagingHosts"
    printf '{\n  "name": "%s",\n  "description": "Jotkey updater",\n  "path": "%s",\n  "type": "stdio",\n  "allowed_origins": ["chrome-extension://%s/"]\n}\n' \
      "$HOSTNAME_NM" "$esc_dir" "$ID" > "${BROWSER_DIRS[0]}/NativeMessagingHosts/$HOSTNAME_NM.json"
  fi
  echo "Jotkey will also update itself every time Chrome starts."
fi

echo "Checking for an update now..."
/bin/bash "$SCRIPT" || true
