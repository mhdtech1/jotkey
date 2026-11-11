#!/usr/bin/env bash
# Builds dist/jotkey-<version>.zip containing only the files the extension needs.
set -euo pipefail
cd "$(dirname "$0")/.."
VERSION=$(node -p "require('./manifest.json').version")
mkdir -p dist
OUT="dist/jotkey-$VERSION.zip"
rm -f "$OUT"
zip -qr "$OUT" manifest.json background.js offscreen.html offscreen.js options.html options.css options.js popup.html popup.css popup.js src icons updater README.md
echo "$OUT"
