#!/bin/bash
# Downloads the latest Jotkey release from GitHub into this extension folder.
# Jotkey notices the newer files within a minute and reloads itself.
set -euo pipefail
REPO="mhdtech1/jotkey"
API="${JOTKEY_API:-https://api.github.com}"   # overridable for testing
WEB="${JOTKEY_WEB:-https://github.com}"
DIR="$(cd "$(dirname "$0")/.." && pwd)"

ver_gt() { # is $1 > $2 ?
  local IFS=.; local a=($1) b=($2) i
  for i in 0 1 2 3; do
    local x=${a[i]:-0} y=${b[i]:-0}
    if ((10#$x > 10#$y)); then return 0; fi
    if ((10#$x < 10#$y)); then return 1; fi
  done
  return 1
}

current=$(sed -n 's/.*"version"[^"]*"\([^"]*\)".*/\1/p' "$DIR/manifest.json" | head -1)
tag=$(curl -fsSL -H "User-Agent: jotkey-updater" "$API/repos/$REPO/releases/latest" | sed -n 's/.*"tag_name"[^"]*"\([^"]*\)".*/\1/p' | head -1)
latest=${tag#v}
if [ -z "$latest" ]; then echo "Couldn't read the latest release." >&2; exit 1; fi
if ! ver_gt "$latest" "$current"; then echo "Jotkey $current is up to date."; exit 0; fi

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
curl -fsSL -o "$tmp/jotkey.zip" "$WEB/$REPO/releases/download/$tag/jotkey.zip"
mkdir "$tmp/x"
unzip -q -o "$tmp/jotkey.zip" -d "$tmp/x"
# Copy everything except manifest.json first, so Chrome never reloads onto half-copied files.
src="$tmp/x"
[ -f "$src/manifest.json" ] || src="$tmp/x/jotkey"   # releases keep files in a "jotkey" folder
[ -f "$src/manifest.json" ] || { echo "Downloaded zip has no manifest.json" >&2; exit 1; }
mv "$src/manifest.json" "$tmp/manifest.json"
cp -R "$src/." "$DIR/"
cp "$tmp/manifest.json" "$DIR/manifest.json"
chmod +x "$DIR/updater/"*.sh 2>/dev/null || true
echo "Updated Jotkey $current -> $latest"
