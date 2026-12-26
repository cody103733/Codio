#!/bin/bash
# build.sh <libvlc-all.aar> <out.aar>: puts libcodioand.so (see codioand.c) between libVLC and Android's MediaCodec.
# Needs clang and lld, no NDK: the two libraries it is linked with are stand-ins with the names in them.
set -e
IN=$(realpath "$1") OUT=$(realpath -m "$2") HERE=$(cd "$(dirname "$0")" && pwd) W=$(mktemp -d)
cd "$W"
echo 'void AMediaCodec_flush(void){}' > libmediandk.c
echo 'void dlopen(void){} void dlsym(void){}' > libdl.c
unzip -q "$IN" -d aar
for t in armeabi-v7a:armv7a-linux-androideabi23 arm64-v8a:aarch64-linux-android23 x86:i686-linux-android23 x86_64:x86_64-linux-android23; do
  a=${t%:*} C="clang --target=${t#*:} -shared -nostdlib -fPIC -fuse-ld=lld"
  mkdir -p stub/$a
  for l in libmediandk libdl; do $C -Wl,-soname,$l.so $l.c -o stub/$a/$l.so; done
  $C -O2 -Wall -fvisibility=hidden -s -Wl,-soname,libcodioand.so -Wl,-z,max-page-size=16384 -Wl,--no-undefined -Wl,--no-as-needed \
    "$HERE/codioand.c" -Lstub/$a -lmediandk -ldl -o aar/jni/$a/libcodioand.so
  python3 - aar/jni/$a/libvlc.so <<'P'
import sys
b = bytearray(open(sys.argv[1], "rb").read())
i = b.rfind(b"\0libmediandk.so\0")  # the name it opens (an earlier one, in the 64-bit files, is the linker's)
assert i > 0
b[i + 1:i + 15] = b"libcodioand.so"
open(sys.argv[1], "wb").write(b)
P
done
rm -f "$OUT"; (cd aar && zip -qr0 "$OUT" .)
rm -rf "$W"
