# Codio core

Codio's shared logic, written once in Rust and used by all four apps (Windows, Android TV, Android phone, iPhone).
Each app keeps its own screens and player; the core holds the rules behind them, so a fix here reaches every app.

## What is in it

| Piece | File | Used by |
|---|---|---|
| Source ranking for auto-play (quality order, instant first, bitrate limit, Dolby Vision, language, episode check) | `src/rank.rs` | all 4 apps |
| Does a source fit the episode / show it was found for | `src/episode.rs` | all 4 apps |
| Addons that don't answer: who is waited for, when they are asked again | `src/health.rs` | all 4 apps |
| Watching the source while it plays: stopped, too slow, a better match | `src/watch.rs` | all 4 apps |
| Audio language of a source | `src/language.rs` | all 4 apps |
| Quality, size and debrid cache state from a source's text | `src/quality.rs` | all 4 apps |
| Picking what to download | `src/download.rs` | Windows (phones and iPhone: next) |
| What is in the menus: Settings sections and rows (labels, help, values, where each is kept, More options), tabs, Home pills, Search and Library filters, title page buttons, Music sections. Data in `menus/*.json`, per-app differences as `field@platform` and `only` | `src/menus.rs` (`{"fn": "menus", "args": {"platform": "tv"}}`) | all 4 apps |
| Podcasts: directory links, reading Apple's answers and RSS/Atom feeds, episode ids and labels, New episodes, listening progress | `src/podcast.rs` | all 4 apps |
| Music lookups: what to ask the music services (charts, MusicBrainz, Deezer, ListenBrainz, music addons) and what their answers mean (`musicRequest`, `musicParse`) | `src/musicweb.rs` | all 4 apps |
| Sync passcode: key, locking and unlocking the box, merge rules, the hidden entry (SYNC.md) | `src/vault.rs` | all 4 apps |
| Trailer picking (which TMDB entry and video, else the addon's trailer) | `src/trailer.rs` | all 4 apps |
| Searching by topic ("christmas movies"): reading the words, finding titles in the movie data (`topicSearch`) | `src/topic.rs`, `src/titles.rs` (the data file), `src/encoder.rs` (the small model for words that are no tag), made by `titles/` | all 4 apps |
| Music by mood ("rainy day jazz", "like Norah Jones") and artists and albums picked from what you play and heart (`musicMood`, `musicForYou`) | `src/tunes.rs`, on the music data made by `tunes/` | all 4 apps |
| For You and "More like this": taste from everything watched and rated, picking from the movie data file | `src/foryou.rs` | all 4 apps |
| Star ratings: the control's steps and words, when to ask "How was it?", joining two devices' lists | `src/rating.rs` | all 4 apps |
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

`regex-lite` keeps the file small but is slow, and the Fire TV is the slowest device. The checks that run on every
source (quality, size, cache state, Dolby Vision, episode tags, subtitle words) are hand-written byte scanners in
`src/scan.rs`, `quality.rs`, `episode.rs` and `language.rs`; the regexes they replaced are kept in `src/oracle` and the
`same_as_regex` tests check that both answer the same on tens of thousands of real and random texts. Elsewhere keep
regexes behind a cheap `has_any(...)` check. On a PC in WebAssembly, ranking 3,500 sources for an episode takes about
50 ms (it was about 300 ms before the scanners) and 100 sources about 2 ms. The language check only runs on the
sources that can still make the list.

Release builds use `opt-level = "s"`: `opt-level = 3` was about 10 % faster at ranking but made the WebAssembly 22 %
bigger (1.66 MB instead of 1.37 MB), which every app loads at start.

### Calls while a video plays

- `sourceWatch` {state, dtMs, time, duration, paused, picked, ideal, settings} -> {state, do, message}: send it every two
  seconds. `do` is "have" (look through the sources you have for a better one), "ask" (ask the addons again first),
  "slow" (go to a lighter file) or "lost" (the picture stands still, go on with the next one).
- `sourceSwitch` {mode: better/lighter/next, streams, playing, ...} -> {ideal, pick, rest, capMbps}: where to go.
- `sourceProbe` {status, type, total}: does the address really give a video (checked before switching to it).
- `matchTracks` {before, after, aid, sid}: the same sound and subtitles in the new file.

### Sound, subtitles and the next episode (src/tracks.rs, src/episode.rs)

- `subtitleRequests` {addons, type, id, stream}: the addresses to ask for a video's subtitles.
- `subtitleRows` {answers, languages}: their answers as menu rows, the viewer's languages (`subtitleLanguages`) first.
- `rememberTracks` {saved, kind, id, tracks, addon}: what the viewer picked in the menu, to keep for the show.
- `recallTracks` {saved, tracks, aid, rows, auto, settings}: that choice (or what Automatic subtitles turn on) in another file: tracks to select, or an addon's subtitles.
- `nextVideo` {videos, videoId, now}: the next episode's id, once it is out (null before that, and after the last one).

### Addons that don't answer (src/health.rs)

The app keeps `state` (start with `{}`), sends it with every call, takes the new one from the answer and writes it to
disk when `save` is true. `now` and `ms` are milliseconds.

- `addonPlan` {state, urls, must, peers, now} -> {state, plan, save}: per request "ask" (and wait), "check" (send it, wait
  for nothing) or "skip".
- `addonHeard` {state, url, name, ok, ms, now} -> {state, save, notice}: after every addon request.
- `addonChecks` {state, addons, all, now} -> {state, urls, save}: what to ask again in the background.
- `addonsDown` {state, now} -> {address: text}: the lines on the Addons page.

### Ranking calls

- `rank` {streams, settings, options}: auto-play's list, best first.
- `rankLists` {lists, settings, options} -> {ranked, keep}: the same ranking for several addons' lists as they arrive.
  `keep[n]` are the places in `lists[n]` worth keeping; send just those next time and only the new addon's list in
  full. Same result as `rank` on all the sources (one exception, a link two addons both give, is explained in
  `rank.rs`).
- `sourceRows` {streams, ranked}: the Sources list, auto-play's picks first.
- `describe` {text}: quality, sizeGB, cached, uncached, `video` (the picture badge: Dolby Vision, HDR10+, HDR10, HLG,
  HDR) and `videoBase` (what a Dolby Vision source shows as without its Dolby Vision layer).
- `qualities`: the qualities best first with the words the apps show (`short` "4K", `choice` "4K (2160p)", `hint`).

From JavaScript, `CodioCore.rank`, `.rankLists` and `.sourceRows` send short numbers in place of the long links (and
only the first 8 characters of each address) and put the links back in the answer, so a big list costs little to send.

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
