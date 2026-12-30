#!/bin/bash
# Force-update Jotkey on Mac/Linux, whatever version you have, and turn on automatic updates.
# Paste into Terminal:
#   curl -fsSL https://raw.githubusercontent.com/mhdtech1/jotkey/main/updater/force-update.sh | bash
# It finds every Jotkey folder loaded in Chrome, installs the latest release into it (your snippets
# are kept: they live in Chrome, not in the folder), then registers the auto-update helper.
set -euo pipefail
REPO="mhdtech1/jotkey"
WEB="${JOTKEY_WEB:-https://github.com}"

# 1. Find Jotkey folders from Chrome's profiles: every recorded extension folder whose manifest says Jotkey.
dirs=()
for f in "$HOME/Library/Application Support/Google/Chrome"/*/*Preferences \
         "$HOME/Library/Application Support/Chromium"/*/*Preferences \
         "$HOME/.config/google-chrome"/*/*Preferences "$HOME/.config/chromium"/*/*Preferences; do
  [ -f "$f" ] || continue
  while IFS= read -r d; do
    [ -n "$d" ] && [ -f "$d/manifest.json" ] || continue
    grep -Eq '"short_name"[[:space:]]*:[[:space:]]*"Jotkey"' "$d/manifest.json" || continue
    case " ${dirs[*]-} " in *" $d "*) ;; *) dirs+=("$d") ;; esac
  done < <(perl -0777 -ne 'while (/"path":"(\/[^"]+)"/g) { print "$1\n" }' "$f" 2>/dev/null)
done
if [ ${#dirs[@]} -eq 0 ]; then
  echo "Couldn't find Jotkey in Chrome. Open chrome://extensions, make sure Jotkey is loaded, wait a few seconds, then run this again."
  exit 1
fi

# 2. Download the latest release once.
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
curl -fsSL -o "$tmp/jotkey.zip" "$WEB/$REPO/releases/latest/download/jotkey.zip"
mkdir "$tmp/x"
unzip -q -o "$tmp/jotkey.zip" -d "$tmp/x"
src="$tmp/x"; [ -f "$src/manifest.json" ] || src="$tmp/x/jotkey"
version() { sed -n 's/.*"version"[^"]*"\([^"]*\)".*/\1/p' "$1/manifest.json" | head -1; }
latest=$(version "$src")

# 3. Install into each folder (manifest.json last), then 4. turn on automatic updates.
for d in "${dirs[@]}"; do
  before=$(version "$d")
  mkdir -p "$tmp/stage" && cp -R "$src/." "$tmp/stage/" && mv "$tmp/stage/manifest.json" "$tmp/manifest.json"
  cp -R "$tmp/stage/." "$d/" && cp "$tmp/manifest.json" "$d/manifest.json" && rm -rf "$tmp/stage"
  echo "Jotkey in $d: $before -> $latest"
  bash "$d/updater/install-mac-linux.sh" 2>&1 | grep -Ev '^(Checking for an update now|Jotkey [0-9.]+ is up to date)' || true
done
echo
echo "All set. Jotkey switches to the new version within a minute (or click reload on its card in chrome://extensions)."
