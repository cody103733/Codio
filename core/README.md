# Codio core

Codio's shared logic, written once in Rust and used by all four apps (Windows, Android TV, Android phone, iPhone).
Each app keeps its own screens and player; the core holds the rules behind them, so a fix here reaches every app.

## What is in it

| Piece | File | Used by |
|---|---|---|
| Source ranking for auto-play (quality order, instant first, bitrate limit, Dolby Vision, language, episode check) | `src/rank.rs` | all 4 apps |
| Does a source fit the episode / show it was found for | `src/episode.rs` | all 4 apps |
| Audio language of a source | `src/language.rs` | all 4 apps |
| Quality, size and debrid cache state from a source's text | `src/quality.rs` | all 4 apps |
| Picking what to download | `src/download.rs` | Windows (phones and iPhone: next) |

All functions are reached through one JSON call (`src/ffi.rs`): `{"fn": "rank", "args": {...}}` in,
`{"ok": ...}` or `{"error": "..."}` out.

## How the apps load it

The core is compiled to WebAssembly and wrapped in `android/assets/codio-core.js` (generated, committed), which sets
`window.CodioCore`:

- **Windows**: `windows/assemble.js` copies it to `src/common/AutoPlay/codio-core.js`; `index.js` waits for it before
  the app starts. `web/src/common/AutoPlay/{quality,episode,core}.ts` call it.
- **Android TV / phone**: `MainActivity.buildShim()` puts it in the engine page before `codio-android.js`, whose
  `__codioRank` calls it. `web/codio-build/patch-bundle.py` ("shared core ranking") makes the engine's
  `rankStreams` ask `__codioRank` first.
- **iPhone**: `Engine.shimSource()` does the same (resource listed in `ios/project.yml`).

It needs the same WebAssembly features as the engine's own `stremio_core_web_bg.wasm` (plus sign extension, which is
older), so any device that runs Codio runs it.

## Changing it

```
cd core
cargo test                 # rules and edge cases
bash build.sh              # rebuilds android/assets/codio-core.js (needs: rustup target add wasm32-unknown-unknown)
```

Commit the regenerated `android/assets/codio-core.js` with the change. The Windows CI runs `cargo test`.

Keep regexes behind a cheap `has_any(...)` check: `regex-lite` keeps the file small (about 340 KB) but is slow, and
the Fire TV is the slowest device. Ranking 100 sources takes about 4 ms in WebAssembly on a PC.

## Next pieces

1. Download picking on the phones and iPhone (they still have their own copies in Java and Swift).
2. Auto-play's player side: skip debrid "not cached" placeholder videos and fall back to the next source mid-play.
3. Resume / next-episode rules, then recommendations, music queues and sync.
4. Native builds (a JNI library on Android, a static library on iPhone) so the native screens can call the core without
   the hidden web engine, and then the engine itself can go.
