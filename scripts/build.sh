#!/usr/bin/env bash
# Builds dist/jotkey-<version>.zip. Files sit inside a top-level "jotkey" folder, so unzipping a new
# version the same way as before overwrites the same folder Chrome loads from.
set -euo pipefail
cd "$(dirname "$0")/.."
VERSION=$(node -p "require('./manifest.json').version")
rm -rf dist/stage && mkdir -p dist/stage/jotkey
cp -R manifest.json background.js offscreen.html offscreen.js options.html options.css options.js popup.html popup.css popup.js src icons updater README.md dist/stage/jotkey/
# Stamp the version into the background script (see BUILD_VERSION there).
perl -pi -e "s/const BUILD_VERSION = 'dev';/const BUILD_VERSION = '$VERSION';/" dist/stage/jotkey/background.js
grep -q "const BUILD_VERSION = '$VERSION';" dist/stage/jotkey/background.js || { echo "Failed to stamp version" >&2; exit 1; }
OUT="dist/jotkey-$VERSION.zip"
rm -f "$OUT"
(cd dist/stage && zip -qr "../jotkey-$VERSION.zip" jotkey)
rm -rf dist/stage
echo "$OUT"
