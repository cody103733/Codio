#!/usr/bin/env bash
# Builds Codio's shared core as WebAssembly and writes android/assets/codio-core.js, the one file every app loads
# (Windows through windows/assemble.js, Android TV and phone from android/assets, iPhone through ios/project.yml).
#
#   bash core/build.sh          needs Rust with the wasm32-unknown-unknown target (rustup target add wasm32-unknown-unknown)
#
# Run it after changing anything in core/, run `cargo test` in core/ too, and commit the regenerated file.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
cd "$HERE"
CARGO_PROFILE_RELEASE_PANIC=abort cargo build --release --target wasm32-unknown-unknown
WASM="$HERE/target/wasm32-unknown-unknown/release/codio_core.wasm"
# Smaller with Binaryen's wasm-opt (about 15 %), when it's there: on PATH, or from npm (`npx -p binaryen`).
# The features are the ones Rust's output already uses (the same as Stremio's own WebAssembly), so nothing new.
OPT="$HERE/target/codio_core.opt.wasm"
FEATURES="--enable-bulk-memory --enable-reference-types --enable-nontrapping-float-to-int --enable-sign-ext --enable-mutable-globals"
if command -v wasm-opt >/dev/null && wasm-opt -Oz $FEATURES "$WASM" -o "$OPT"; then WASM="$OPT"
elif npx -y -p binaryen wasm-opt -Oz $FEATURES "$WASM" -o "$OPT" 2>/dev/null; then WASM="$OPT"
else echo "core: wasm-opt not found, the file stays a bit bigger"
fi
OUT="$HERE/../android/assets/codio-core.js"
python3 - "$WASM" "$HERE/js/codio-core.template.js" "$OUT" <<'PY'
import base64, sys
wasm, template, out = sys.argv[1:4]
b64 = base64.b64encode(open(wasm, 'rb').read()).decode('ascii')
text = open(template, encoding='utf-8').read()
assert text.count('__WASM_BASE64__') == 1
open(out, 'w', encoding='utf-8').write(text.replace('__WASM_BASE64__', b64))
PY
echo "core: $(wc -c < "$WASM") bytes of WebAssembly -> $OUT"
