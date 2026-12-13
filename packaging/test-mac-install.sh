#!/usr/bin/env bash
# Verify the actual DMG in a throwaway directory, leaving /Applications alone.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
WORK="$(mktemp -d -t reel-mac-test)"
MNT="$WORK/volume"
cleanup() {
  if [ -d "$MNT" ]; then hdiutil detach "$MNT" -quiet || return; fi
  rm -rf "$WORK"
}
trap cleanup EXIT
mkdir "$MNT"
hdiutil attach -nobrowse -readonly -mountpoint "$MNT" "$1" >/dev/null
APP="$WORK/Installed apps/Reel Editor.app"
mkdir -p "$WORK/Installed apps"
ditto "$MNT/Reel Editor.app" "$APP"
codesign --verify --deep --strict "$APP"
node "$HERE/smoke.cjs" "$APP/Contents/MacOS/Reel Editor"
