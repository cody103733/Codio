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
| What is in the menus: Settings sections and rows (labels, help, values, where each is kept, More options), tabs, Home pills, Search and Library filters, title page buttons, Music sections. Data in `menus/*.json`, per-app differences as `field@platform` and `only` | `src/menus.rs` (`{"fn": "menus", "args": {"platform": "tv"}}`) | all 4 apps |
| Podcasts: directory links, reading Apple's answers and RSS/Atom feeds, episode ids and labels, New episodes, listening progress | `src/podcast.rs` | all 4 apps |
| Music lookups: what to ask the music services (charts, MusicBrainz, Deezer, ListenBrainz, music addons) and what their answers mean (`musicRequest`, `musicParse`) | `src/musicweb.rs` | all 4 apps |
| Sync passcode: key, locking and unlocking the box, merge rules, the hidden entry (SYNC.md) | `src/vault.rs` | all 4 apps |
| Trailer picking (which TMDB entry and video, else the addon's trailer) | `src/trailer.rs` | all 4 apps |
| Sleep timer rules (choices, labels, when to stop) | `src/sleep.rs` | all 4 apps |
| "Are you still watching?" rule | `src/still.rs` | all 4 apps |
| Cleaning error-log lines (LOGGING.md) | `src/logclean.rs` | all 4 apps |

All functions are reached through one JSON call (`src/ffi.rs`): `{"fn": "rank", "args": {...}}` in,
`{"ok": ...}` or `{"error": "..."}` out.

## How the apps load it

The core is compiled to WebAssembly and wrapped in `android/assets/codio-core.js` (generated, committed), which sets
`window.CodioCore`:

- **Windows**: `windows/src/index.tsx` imports it (webpack alias `codio-core`) and waits for it before the app starts.
  `windows/src/autoplay/{quality,episode,core}.ts` call it.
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

## The engine

Codio's own engine replaces Stremio's web engine on every app (Android TV 1.25.0, Phone 1.19.0, iPhone 0.27.0, Windows
1.29.0). The rules are here (`account.rs`, `library.rs`, `autoplay.rs`, `rank.rs`, `player.rs`); the apps send the
requests, keep the files and drive the player:

- Android: `ui/Engine.java` (account, addons, settings, library) and `Playback.java` (sources, auto-play, progress).
- iPhone: `Store/NativeEngine.swift` and `Player/Playback.swift`.
- Windows: `windows/src/engine` (`engine.ts` account and library, `player.ts` progress, `transport.ts` what the screens
  read). Since Windows 1.30.0 it is the only engine there: the Windows app no longer contains Stremio Web.

The web page is opened once, on the first start, to hand over what it had saved (a copy stays in
`engine/web-backup.json`). To go back to it: Android Settings > Playback > More options > Engine, iPhone five taps on the
version line in Settings. Windows copies what the web engine had saved on the first start and leaves that untouched
(1.29.0 had an Engine switch too; 1.30.0 dropped it along with the web engine).

`test/android` plays a show from a test addon in an emulator (`.github/workflows/android-check.yml`);
`node test/windows/check.js` does the same with the Windows screens in Chromium, with a made-up account;
`.github/workflows/ios-sim.yml` starts the iPhone app twice in a simulator.
