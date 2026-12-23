#!/bin/bash
# Runs the simulator build on a simulated iPhone or iPad and takes pictures.
#   ios/test.sh "iPhone 17" out/shots
set -uo pipefail
cd "$(dirname "$0")/.."
name=$1 shots=$2; mkdir -p "$shots"
id=$(xcrun simctl list devices available | grep -F "    $name (" | head -1 | grep -oE '[0-9A-F-]{36}')
[ -n "$id" ] || { echo "FAIL no simulator $name"; xcrun simctl list devices available; exit 1; }
xcrun simctl boot "$id"; xcrun simctl bootstatus "$id" -b >/dev/null
xcrun simctl install "$id" out/sim/Lantern.app
data=$(mktemp -d); for z in data/*.zip; do unzip -qo "$z" 'books.json' 'bsb/43/3.json' 'bsb/19/117.json' -d "$data" 2>/dev/null; done
DIR=$data node test/mock_esv.mjs 8801 & mock=$!
trap 'kill $mock; xcrun simctl shutdown "$id"' EXIT
if [ -n "${WARM:-}" ]; then # open the app once, so the simulated phone's own first-start work is over before the test
  xcrun simctl launch "$id" study.lantern.reader; sleep "$WARM"; xcrun simctl io "$id" screenshot "$shots/warm.png" 2>/dev/null; xcrun simctl terminate "$id" study.lantern.reader; xcrun simctl uninstall "$id" study.lantern.reader; xcrun simctl install "$id" out/sim/Lantern.app; uptime
fi
play() { # mode, seconds
  : > "$shots/log-$1.txt"
  SIMCTL_CHILD_LANTERN_SELFTEST=$1 SIMCTL_CHILD_LANTERN_ESV_BASE=${3:-} xcrun simctl launch --terminate-running-process --stdout="$PWD/$shots/log-$1.txt" --stderr="$PWD/$shots/err-$1.txt" "$id" study.lantern.reader || { echo "FAIL the app did not open"; tail -5 "$shots/err-$1.txt"; return 1; }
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
{ play first 600 http://127.0.0.1:8801; play again 180; } | tee "$shots/result.txt"
! grep -q FAIL "$shots/result.txt"
