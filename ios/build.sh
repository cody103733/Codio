#!/bin/bash
# Builds Lantern for iPhone and iPad. Needs a Mac with Xcode and Go.
#   ios/build.sh device     makes out/Lantern-unsigned.ipa
#   ios/build.sh simulator  makes out/sim/Lantern.app, with the self-test in it
set -euo pipefail
cd "$(dirname "$0")/.."
kind=${1:-device} min=17.4 out=out cpu=arm64 goarch=arm64
# On an Intel Mac the simulator needs an Intel build. The build for a real iPhone is the same on any Mac.
if [ "$kind" != device ] && [ "$(uname -m)" = x86_64 ]; then cpu=x86_64 goarch=amd64; fi
if [ "$kind" = device ]; then sdk=iphoneos target=arm64-apple-ios$min; app=$out/Payload/Lantern.app; extra=()
else sdk=iphonesimulator target=$cpu-apple-ios$min-simulator; app=$out/sim/Lantern.app; extra=(ios/SelfTest.swift -D SELFTEST); fi
sys=$(xcrun --sdk $sdk --show-sdk-path)
work=$out/work-$kind; rm -rf "$app" "$work"; mkdir -p "$app" "$work"

CGO_ENABLED=1 GOOS=ios GOARCH=$goarch CC="$(xcrun --sdk $sdk -f clang)" \
  CGO_CFLAGS="-target $target -isysroot $sys" CGO_LDFLAGS="-target $target -isysroot $sys" \
  go build -trimpath -ldflags "-s -w ${BUILD_NUMBER:+-X main.version=1.0.$BUILD_NUMBER} -X main.program=$(python3 tools/release.py program)" -buildmode=c-archive -o "$work/liblantern.a" .

xcrun --sdk $sdk swiftc -swift-version 5 -O -parse-as-library -target $target -sdk "$sys" -module-name Lantern \
  -import-objc-header "$work/liblantern.h" ios/App.swift ios/Reader.swift ${extra[@]+"${extra[@]}"} \
  "$work/liblantern.a" -lresolv -framework CoreFoundation -framework Security -framework WebKit -framework UIKit \
  -o "$app/Lantern"
# A library that some iOS versions lack would stop the app from opening.
if xcrun otool -L "$app/Lantern" | tee /dev/stderr | grep -q libswiftWebKit; then echo "links libswiftWebKit"; exit 1; fi
if [ "$kind" = device ]; then xcrun strip -x "$app/Lantern"; fi

cp ios/Info.plist "$app/Info.plist"
mkdir -p "$work/Assets.xcassets/AppIcon.appiconset"
cp ios/icon/icon.png "$work/Assets.xcassets/AppIcon.appiconset/"
echo '{"images":[{"filename":"icon.png","idiom":"universal","platform":"ios","size":"1024x1024"}],"info":{"author":"xcode","version":1}}' > "$work/Assets.xcassets/AppIcon.appiconset/Contents.json"
xcrun actool "$work/Assets.xcassets" --compile "$app" --platform $sdk --minimum-deployment-target $min --app-icon AppIcon \
  --target-device iphone --target-device ipad --output-partial-info-plist "$work/icon.plist" > "$work/actool.txt" || { cat "$work/actool.txt"; exit 1; }
/usr/libexec/PlistBuddy -c "Merge $work/icon.plist" "$app/Info.plist"
/usr/libexec/PlistBuddy -c "Add :CFBundleSupportedPlatforms array" -c "Add :CFBundleSupportedPlatforms:0 string $([ "$kind" = device ] && echo iPhoneOS || echo iPhoneSimulator)" \
  -c "Add :DTPlatformName string $sdk" -c "Add :DTSDKName string $sdk$(xcrun --sdk $sdk --show-sdk-version)" -c "Add :DTPlatformVersion string $(xcrun --sdk $sdk --show-sdk-version)" "$app/Info.plist"
if [ -n "${BUILD_NUMBER:-}" ]; then /usr/libexec/PlistBuddy -c "Set :CFBundleVersion $BUILD_NUMBER" -c "Set :CFBundleShortVersionString 1.0.$BUILD_NUMBER" "$app/Info.plist"; fi
plutil -convert binary1 "$app/Info.plist"
printf 'APPL????' > "$app/PkgInfo"
if [ ! -d $out/small ]; then
  python3 -m venv $out/venv && $out/venv/bin/pip -q install zstandard==0.23.0
  rm -rf $out/small.tmp && $out/venv/bin/python tools/shrink.py $out/small.tmp data library-packs && mv $out/small.tmp $out/small
fi
# What is inside, so that the app can tell what a newer version changes (update_phone.go).
if [ -n "${BUILD_NUMBER:-}" ]; then python3 tools/release.py phone "1.0.$BUILD_NUMBER" > "$app/version.json"; fi
cp -R $out/small/data $out/small/dict "$app/"; cp -R $out/small/library-packs "$app/library"

if [ "$kind" = device ]; then
  (cd $out && rm -f Lantern-unsigned.ipa && zip -qry -9 Lantern-unsigned.ipa Payload)
  ls -l $out/Lantern-unsigned.ipa
else codesign -s - --force "$app"; fi
