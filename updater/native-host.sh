#!/bin/bash
# Jotkey native messaging host (Mac/Linux). Chrome starts this when Jotkey asks for an update check,
# e.g. every time Chrome starts. Protocol: 4-byte little-endian length + UTF-8 JSON, both directions.
# Never write anything else to stdout: it would corrupt the reply.
export LC_ALL=C
DIR="$(cd "$(dirname "$0")/.." && pwd)"

# Read exactly N bytes (dd bs=1 never reads past the message, unlike buffered tools).
len=$(dd bs=1 count=4 2>/dev/null | od -An -tu4 | tr -d ' \n')
[ -n "$len" ] || exit 0
msg=$(dd bs=1 count="$len" 2>/dev/null)

json_str() { # JSON-escape stdin into a quoted string
  printf '"'
  sed -e 's/\\/\\\\/g' -e 's/"/\\"/g' -e 's/\t/\\t/g' -e 's/\r//g' | awk 'NR>1{printf "\\n"} {printf "%s", $0}'
  printf '"'
}
reply() {
  local s="$1" n
  n=$(printf %s "$s" | wc -c | tr -d ' ')
  printf "$(printf '\\%03o\\%03o\\%03o\\%03o' $((n & 255)) $(((n >> 8) & 255)) $(((n >> 16) & 255)) $(((n >> 24) & 255)))"
  printf %s "$s"
}
version() { sed -n 's/.*"version"[^"]*"\([^"]*\)".*/\1/p' "$DIR/manifest.json" | head -1; }

os=linux; [ "$(uname)" = "Darwin" ] && os=mac
before=$(version)
case "$msg" in
  *'"action":"update"'*) ;;
  *) reply "{\"ok\":true,\"version\":\"$before\",\"folder\":$(printf %s "$DIR" | json_str),\"os\":\"$os\"}"; exit 0 ;;
esac

log=$(bash "$DIR/updater/update.sh" 2>&1)
rc=$?
after=$(version)
if [ $rc -eq 0 ]; then
  updated=false; [ "$after" != "$before" ] && updated=true
  reply "{\"ok\":true,\"updated\":$updated,\"from\":\"$before\",\"to\":\"$after\",\"log\":$(printf %s "$log" | json_str)}"
else
  reply "{\"ok\":false,\"from\":\"$before\",\"error\":$(printf %s "$log" | json_str)}"
fi
