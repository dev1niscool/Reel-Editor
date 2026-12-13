#!/usr/bin/env bash
# Apple silicon. Requires Node 24, Python 3.12 and Xcode command line tools.
set -euo pipefail
cd "$(dirname "$0")/.."
[[ "$(uname -sm)" == 'Darwin arm64' ]] || { echo 'Run on an Apple silicon Mac.' >&2; exit 1; }
npm ci --ignore-scripts --no-audit --no-fund
python3 packaging/desktop.py prepare
bash packaging/ffmpeg/build.sh "$PWD/packaging/cache/ffmpeg"
python3 packaging/desktop.py package
