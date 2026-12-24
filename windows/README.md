# Codio for Windows

The Windows version of Codio: Codio's own screens, player and engine. Since 1.30.0 it contains no Stremio Web code; it
still signs in to a Stremio account and reads Stremio-style addons, like the other Codio apps.

- `src/index.tsx`: starts the error log, the shared core (`../core`, Rust as WebAssembly, the same file the Android and
  iPhone apps load: `../android/assets/codio-core.js`) and the app.
- `src/app/`: the app around the pages: the page stack (`Pages.tsx`, lower pages stay open under the one on top), the
  bridge to the desktop window (`shell.ts`), full screen, toasts, Back.
- `src/engine/`: Codio's engine (account, addons, library, sources, progress; rules in `../core`) and the hooks the
  screens follow it with (`index.tsx`: `useModel`, `useProfile`, `useMetaDetails`).
- `src/routes/Codio/`: the screens (Home, For You, Movies, Shows, Music, Library, Search, Settings, a title's page, ...).
  Their look is in `Codio.less`; the colours and words come from [DESIGN.md](../DESIGN.md), the menus from
  `../core/menus` (`menus.ts`).
- `src/player/`: the player: `video.ts` drives mpv in Codio.exe (or a `<video>` element in a browser, for the page
  checks), `Controls.tsx` and `panels.tsx` are the controls and menus, `useTracks.ts` picks sound and subtitles.
- `src/autoplay/`: Smart auto-play's settings and source queue (ranking is in the shared core).
- `desktop/`: Codio.exe (the window: WebView2 for the interface, libmpv for video, see
  [desktop/shell/README.md](desktop/shell/README.md)), the small local server that serves the interface on
  127.0.0.1:11471 and keeps downloads (`codio-web.js` and friends, run on an unmodified Node.js), and the installer.

Build: `pnpm install --frozen-lockfile` and `pnpm build` here (the result is `build/`); `pnpm types` checks the types.
`node ../test/windows/check.js [folder]` then plays the pages in Chromium against a made-up account and addon, and can
save pictures of them. `desktop/package.ps1` makes the installer on Windows; `.github/workflows/windows.yml` does it all
and publishes a release when the version in `desktop/shell/Cargo.toml` is new.

There is no streaming server. Only http(s) sources (debrid and HTTP addons) are played, and they go straight to mpv.
