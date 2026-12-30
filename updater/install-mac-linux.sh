#!/bin/bash
# One-time setup for automatic Jotkey updates on Mac and Linux.
# Registers a small helper (native messaging host) that Chrome runs when Chrome starts and every hour.
# It downloads new releases from GitHub; Jotkey switches to them once you haven't touched the
# keyboard or mouse for a minute.
#
# Easiest: Jotkey > Settings > Automatic updates gives you a command to paste into Terminal.
# Or, from the Jotkey folder:  bash updater/install-mac-linux.sh <extension-id>
# To remove:                   bash updater/install-mac-linux.sh --remove
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
DIR="$(cd "$HERE/.." && pwd)"
HOSTNAME_NM="com.jotkey.updater"
REMOVE=0
ID=""
for a in "$@"; do
  case "$a" in
    --remove) REMOVE=1 ;;
    *) if [[ "$a" =~ ^[a-p]{32}$ ]]; then ID="$a"; else echo "Unknown argument: $a" >&2; exit 1; fi ;;
  esac
done
chmod +x "$HERE/update.sh" "$HERE/native-host.sh"

if [ "$(uname)" = "Darwin" ]; then
  BROWSER_DIRS=("$HOME/Library/Application Support/Google/Chrome" "$HOME/Library/Application Support/Chromium")
else
  BROWSER_DIRS=("$HOME/.config/google-chrome" "$HOME/.config/chromium")
fi

# Earlier versions also used a launch agent (Mac) or cron job (Linux). Chrome runs updates now.
if [ "$(uname)" = "Darwin" ]; then
  PLIST="$HOME/Library/LaunchAgents/com.jotkey.updater.plist"
  if [ -f "$PLIST" ]; then launchctl unload "$PLIST" 2>/dev/null || true; rm -f "$PLIST"; fi
elif command -v crontab >/dev/null 2>&1 && crontab -l 2>/dev/null | grep -q 'jotkey-updater'; then
  crontab -l 2>/dev/null | grep -v 'jotkey-updater' | crontab - || true
fi

if [ $REMOVE = 1 ]; then
  for b in "${BROWSER_DIRS[@]}"; do rm -f "$b/NativeMessagingHosts/$HOSTNAME_NM.json"; done
  echo "Jotkey auto-update removed."
  exit 0
fi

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
  echo "Couldn't find Jotkey's extension ID."
  echo "Open Jotkey > Settings > Automatic updates and use the command shown there."
  exit 1
fi

host_path=$(printf %s "$HERE/native-host.sh" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g')
write_host() {
  mkdir -p "$1/NativeMessagingHosts"
  printf '{\n  "name": "%s",\n  "description": "Jotkey updater",\n  "path": "%s",\n  "type": "stdio",\n  "allowed_origins": ["chrome-extension://%s/"]\n}\n' \
    "$HOSTNAME_NM" "$host_path" "$ID" > "$1/NativeMessagingHosts/$HOSTNAME_NM.json"
}
wrote=0
for b in "${BROWSER_DIRS[@]}"; do
  if [ -d "$b" ]; then write_host "$b"; wrote=1; fi
done
if [ $wrote = 0 ]; then write_host "${BROWSER_DIRS[0]}"; fi

echo "Done! Jotkey will now keep itself up to date."
echo "Checking for an update now..."
/bin/bash "$HERE/update.sh" || true
