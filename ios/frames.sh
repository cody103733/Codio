#!/bin/bash
# Temporary: opens the old and the new app in turn and records whether the page is painted.
set -uo pipefail
way=$1; name=$(xcrun simctl list devices available | grep -oE "iPhone [0-9]+ \(" | tail -1 | sed 's/ ($//')
id=$(xcrun simctl list devices available | grep -F "    $name (" | head -1 | grep -oE '[0-9A-F-]{36}'); n=0
boot() { xcrun simctl boot "$id"; xcrun simctl bootstatus "$id" -b >/dev/null; }
if [ "$way" = settled ]; then boot; sleep 150; fi
while [ $SECONDS -lt 1500 ]; do
  for app in new old; do
    if [ "$way" = fresh ]; then xcrun simctl shutdown "$id" 2>/dev/null; xcrun simctl erase "$id"; boot; else xcrun simctl uninstall "$id" study.lantern.reader; fi
    xcrun simctl install "$id" "/tmp/$app/Lantern.app"; log=/tmp/log.txt; : > $log; t=$SECONDS
    SIMCTL_CHILD_LANTERN_SELFTEST=frames xcrun simctl launch --terminate-running-process --stdout=$log --stderr=/tmp/err.txt "$id" study.lantern.reader >/dev/null
    while ! grep -q DONE $log && [ $((SECONDS - t)) -lt 200 ]; do sleep 0.5; done
    xcrun simctl io "$id" screenshot /tmp/s.png 2>/dev/null; n=$((n + 1))
    echo "RESULT $way $app $n: $(grep -E 'FRAMES|FAIL' $log | tr '\n' ' ') picture $(stat -f %z /tmp/s.png) bytes, $((SECONDS - t))s, load $(sysctl -n vm.loadavg)"
    xcrun simctl terminate "$id" study.lantern.reader
  done
done
