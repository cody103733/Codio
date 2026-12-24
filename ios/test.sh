#!/bin/bash
# Runs the simulator build on a simulated iPhone or iPad and takes pictures.
#   ios/test.sh "iPhone 17" out/shots
set -uo pipefail
cd "$(dirname "$0")/.."
name=$1 shots=$2; mkdir -p "$shots"
id=$(xcrun simctl list devices available | grep -F "    $name (" | head -1 | grep -oE '[0-9A-F-]{36}')
[ -n "$id" ] || { echo "FAIL no simulator $name"; xcrun simctl list devices available; exit 1; }
xcrun simctl boot "$id"; xcrun simctl bootstatus "$id" -b >/dev/null
sleep 120 # a simulated phone that has just started is busy for a while with its own first-start work
xcrun simctl install "$id" out/sim/Lantern.app
data=$(mktemp -d); for z in data/*.zip; do unzip -qo "$z" 'books.json' 'bsb/43/3.json' 'bsb/19/117.json' -d "$data" 2>/dev/null; done
DIR=$data node test/mock_esv.mjs 8801 & mock=$!
site=$(mktemp -d); node test/update_site.mjs 8802 "$site" & web=$!; pwd > "$site/root.txt"; ver=$(python3 -c "import json; print(json.load(open('out/sim/Lantern.app/version.json'))['version'])")
trap 'kill $mock $web; xcrun simctl shutdown "$id"' EXIT
play() { # mode, seconds
  : > "$shots/log-$1.txt"
  SIMCTL_CHILD_LANTERN_SELFTEST=$1 SIMCTL_CHILD_LANTERN_ESV_BASE=${3:-} SIMCTL_CHILD_LANTERN_UPDATE_URL=${4:-http://127.0.0.1:1/} xcrun simctl launch --terminate-running-process --stdout="$PWD/$shots/log-$1.txt" --stderr="$PWD/$shots/err-$1.txt" "$id" study.lantern.reader || { echo "FAIL the app did not open"; tail -5 "$shots/err-$1.txt"; return 1; }
  local seen=0 end=$((SECONDS + $2))
  while [ $SECONDS -lt $end ]; do
    while IFS= read -r line; do
      seen=$((seen + 1)); echo "$line"
      case $line in
        SHOT*) xcrun simctl io "$id" screenshot "$shots/${line#SHOT }.png" 2>/dev/null; sips -Z 1300 -s format jpeg "$shots/${line#SHOT }.png" --out "$shots/${line#SHOT }.jpg" >/dev/null ;;
        PDF*) cp "${line#PDF }/print.pdf" "$shots/" ;;
        LEAVE) sleep 0.2; xcrun simctl launch "$id" com.apple.Preferences >/dev/null; sleep 5; xcrun simctl launch "$id" study.lantern.reader >/dev/null ;;
        DONE) return 0 ;;
      esac
    done < <(tail -n +$((seen + 1)) "$shots/log-$1.txt")
    if grep -q "Library not loaded" "$shots/err-$1.txt" 2>/dev/null; then echo "FAIL the app cannot start"; break; fi
    sleep 0.3
  done
  echo "FAIL $1 did not finish"; tail -20 "$shots/err-$1.txt"; xcrun simctl io "$id" screenshot "$shots/stuck-$1.png"; return 1
}
# Offers a version one or more higher, in which FILE has TEXT added, or with "core" another program.
offer() { # step, file, text
  rm -rf "$site/files"; mkdir -p "$site/files/$(dirname "$2")"; { cat "$2"; echo "$3"; } > "$site/files/$2"
  python3 - "$1" "$2" "$site" "${ver%.*}.$((${ver##*.} + $1))" "${4:-}" <<'PY'
import hashlib, json, os, subprocess, sys
step, file, site, ver, core = sys.argv[1:]
l = json.loads(subprocess.check_output(['python3', 'tools/release.py', 'phone', ver, 'ab' * 20, f'lantern-app/Lantern-{ver}.ipa']))
b = open(f'{site}/files/{file}', 'rb').read()
for f in l['files']:
    if f['path'] == file: f.update(sum=hashlib.sha256(b).hexdigest(), size=len(b))
if core: l['program'] = 'another'
json.dump(l, open(site + '/new', 'w')); os.rename(site + '/new', site + '/update.json')
PY
}
here=http://127.0.0.1:8802/
{ play first 600 http://127.0.0.1:8801; play again 180
  offer 1 web/app.css '#home{--mark:one}'; play update 240 "" $here; play updated 180
  offer 2 web/theme.js 'throw new Error("broken")' core; play core 180 "" $here
  offer 3 web/index.html '<script>document.body.remove()</script>'; play broken 240 "" $here; play blank 60; play blank 60; play updated 180; } | tee "$shots/result.txt"
! grep -q FAIL "$shots/result.txt"
