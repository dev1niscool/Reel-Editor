#!/usr/bin/env bash
# Requires Node 24, Python 3.12, GCC, G++, nasm, make, curl and Perl.
set -euo pipefail
cd "$(dirname "$0")/.."
[[ "$(uname -sm)" == 'Linux x86_64' ]] || { echo 'Run on Linux x86_64.' >&2; exit 1; }
npm ci --ignore-scripts --no-audit --no-fund
python3 packaging/desktop.py prepare
bash packaging/ffmpeg/build.sh "$PWD/packaging/cache/ffmpeg"
python3 packaging/desktop.py package
