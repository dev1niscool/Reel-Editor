#!/usr/bin/env bash
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
mkdir "$WORK/Installed apps"
tar -xzf "$1" -C "$WORK/Installed apps"
node "$HERE/smoke.cjs" "$WORK/Installed apps/reel-editor/reel-editor"
