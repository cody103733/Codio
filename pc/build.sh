#!/bin/bash
# Makes the Lantern folder for a Windows computer. Runs on Windows (Git Bash) and on Linux.
#   pc/build.sh VERSION OUT        OUT/Lantern is the folder
# GOOS=linux makes one for the tests on Linux.
set -euo pipefail
cd "$(dirname "$0")/.."
ver=$1 out=$2/Lantern; export GOOS=${GOOS:-windows} GOARCH=amd64 CGO_ENABLED=0
py=python3; python3 -c '' 2>/dev/null || py=python
rm -rf "$out"; mkdir -p "$out/source"
flags="-s -w -X main.version=$ver -X main.program=$($py tools/release.py program | tr -d '\r')"
[ "$GOOS" = windows ] && flags="-H windowsgui $flags"
go build -trimpath -ldflags "$flags" -o "$out/Lantern.exe" .
cp -R web data README.txt LICENSES.txt "$out/"; cp -R library-packs "$out/library"
git archive HEAD | tar -x -C "$out/source" --exclude='data/*' --exclude='library-packs/*' --exclude=data --exclude=library-packs
$py tools/release.py pc "$out" "$ver" > "$out.json"; mv "$out.json" "$out/version.json"
du -sh "$out"
