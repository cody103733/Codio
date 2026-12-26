#!/usr/bin/env bash
# apply.sh <folder with libVLC's native libraries> <abi>...: puts libcodioand.so (codioand.c says why) between libvlc.so
# and Android's libmediandk.so. Needs clang and lld, no NDK: it is linked with stand-ins that only have the names in them.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
JNI="$(realpath "$1")"; shift
W="$(mktemp -d)"; trap 'rm -rf "$W"' EXIT
echo 'void AMediaCodec_flush(void) {}' > "$W/libmediandk.c"
echo 'void dlopen(void) {} void dlsym(void) {}' > "$W/libdl.c"
for abi in "$@"; do
  case "$abi" in
    armeabi-v7a) target=armv7a-linux-androideabi23 ;;
    arm64-v8a) target=aarch64-linux-android23 ;;
    x86) target=i686-linux-android23 ;;
    x86_64) target=x86_64-linux-android23 ;;
    *) echo "vlc-fix: unknown ABI $abi"; exit 1 ;;
  esac
  cc=(clang "--target=$target" -shared -nostdlib -fPIC -fuse-ld=lld)
  mkdir -p "$W/$abi"
  for l in libmediandk libdl; do "${cc[@]}" "-Wl,-soname,$l.so" "$W/$l.c" -o "$W/$abi/$l.so"; done
  "${cc[@]}" -O2 -Wall -Werror -fvisibility=hidden -s -Wl,-soname,libcodioand.so -Wl,-z,max-page-size=16384 -Wl,--no-undefined \
    -Wl,--no-as-needed "$HERE/codioand.c" "-L$W/$abi" -lmediandk -ldl -o "$JNI/$abi/libcodioand.so"
  python3 - "$JNI/$abi/libvlc.so" <<'PY'
import sys
b = bytearray(open(sys.argv[1], "rb").read())
i = b.rfind(b"\0libmediandk.so\0")  # the name it opens (an earlier one, in the 64-bit files, is the linker's)
if i < 0:
    sys.exit("vlc-fix: libvlc.so doesn't open libmediandk.so")
b[i + 1:i + 15] = b"libcodioand.so"
open(sys.argv[1], "wb").write(b)
PY
done
