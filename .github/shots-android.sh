#!/usr/bin/env bash
# Opens Music's four parts in the phone and TV apps on the emulator and saves pictures into out/.
set -u
mkdir -p out
shot() { sleep "${2:-3}"; adb exec-out screencap -p > "out/$1.png"; }
size=$(adb shell wm size | grep -oE '[0-9]+x[0-9]+' | tail -1)
W=${size%x*}; H=${size#*x}
adb shell settings put global hide_error_dialogs 1
adb shell settings put secure immersive_mode_confirmations confirmed
adb install -r apk/Codio-Phone-9.9.9.apk
adb shell pm grant com.codio.phone android.permission.POST_NOTIFICATIONS || true
adb shell am start -n com.codio.phone/com.codio.tv.MainActivity
sleep 60
adb shell input tap $((W/2)) $((H * 94 / 100))
shot android-phone-music-open 15
adb shell uiautomator dump /sdcard/u.xml >/dev/null
b=$(adb shell cat /sdcard/u.xml | grep -oE 'class="android.widget.EditText"[^>]*bounds="[^"]*"' | grep -oE '\]\[[0-9]+,[0-9]+' | grep -oE '[0-9]+$' | head -1)
D=$(adb shell wm density | grep -oE '[0-9]+' | tail -1)
Y=$((b + 26 * D / 160)); echo "segments at $Y"
for i in 0 1 2 3; do adb shell input tap $((W/8 + i*W/4)) $Y; shot android-phone-music-$i 9; done
adb shell input tap $((W/3)) $((b - 18 * D / 160)); sleep 1; adb shell input text news; shot android-phone-music-search 6
adb logcat -d | grep -A12 "FATAL EXCEPTION" > out/crash-phone.txt
adb shell am force-stop com.codio.phone

adb install -r apk/Codio-AndroidTV-9.9.9.apk
adb shell am start -n com.codio.tv/.MainActivity
sleep 60
key() { adb shell input keyevent "$1"; sleep 1; }
key DPAD_UP; key DPAD_UP
for i in 1 2 3 4; do key DPAD_RIGHT; done
key DPAD_CENTER; shot android-tv-music-open 15
key DPAD_DOWN; for i in 1 2 3 4; do key DPAD_LEFT; done
for i in 0 1 2 3; do key DPAD_CENTER; shot android-tv-music-$i 9; key DPAD_RIGHT; done
adb logcat -d | grep -A12 "FATAL EXCEPTION" > out/crash-tv.txt
exit 0
