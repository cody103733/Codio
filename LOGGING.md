# Error log

Every Codio app keeps an error log that the person can share from **Settings > About > Error log**. It is there to
find out what went wrong (a source that won't play, a player error, a crash, music going quiet) without a cable or a
computer. It never leaves the device unless the person shares it.

## Where it lives

| App | Code | Kept in | Share |
| --- | --- | --- | --- |
| Android TV, Android phone | `android/src/com/codio/tv/ErrorLog.java`, `Log.java` | `codio-log.txt` + `codio-log.1.txt` (256 KB each) in the app's external files folder (`adb pull /sdcard/Android/data/com.codio.tv/files/codio-log.txt`) | Phone: Share, Copy, Clear. TV: "Get address" shows `http://<tv>:47632/log/<6 digits>`, open it in a browser on the same Wi-Fi (works 15 minutes, served by the Send to TV receiver); Clear is under More options |
| iPhone | `ios/Codio/Store/ErrorLog.swift` | the same two files in Application Support/Logs | Share (share sheet), Copy, Clear |
| Windows | `windows/src/routes/Codio/errorLog.ts` | localStorage `codio.errorLog`, about 200 KB | Enter copies; Copy, Save as file, Clear in the help pane |

## What goes in

- Crashes (Android's uncaught exceptions; iPhone's exceptions and crash signals).
- Android: everything the app logs at info, warning or error level (`com.codio.tv.Log` stands in for `android.util.Log`:
  use it, never `android.util.Log` directly, or the line is lost), the web engine's console errors, failed requests
  (`Net.getBytes`).
- iPhone: `clog(...)` lines (use it instead of `NSLog`), player and music errors, AVPlayer stalls and failures, sound
  interruptions and output changes (Bluetooth on/off), memory warnings, the web engine's errors.
- All apps: auto-play's progress (searching, starting, failed), the toasts the engine shows (a source failed, trying the
  next), how each video ended.

A line is `2026-12-23 17:30:01.123 E area: message`, level `E` (error), `W` (warning) or `I` (info). A line repeated
straight after itself is counted, not written again. A shared log starts with one line naming the app, its version and
the device.

## Cleaning (the same on every app)

Lines are cleaned **before** they are written, so the log never holds a secret, and the text that is shared is the
same text:

1. Links keep only their scheme and host: `https://torrentio.strem.fun/realdebrid=KEY/...` becomes
   `https://torrentio.strem.fun/…` (addon links and debrid links carry keys in their path or query). `user:pass@`
   is dropped. `magnet:`, `mailto:` and `data:` become `magnet:…` etc.
2. E-mail addresses become `…@…`.
3. `key=`, `apikey:`, `token=`, `authKey=`, `password`, `passcode`, `secret` values become `…`.
4. Any run of 16 or more letters, digits and `_-+=%` that has both a letter and a digit (keys, UUIDs, hashes, tokens)
   becomes `…`.
5. IPv4 addresses outside the home network (not 10.x, 172.16-31.x, 192.168.x, 127.x) become `x.x.x.x`.

One implementation for every app: Codio's shared core, `core/src/logclean.rs` (call `logClean`). It replaced the three
copies of these regular expressions on 2026-12-24 and gives the same output (checked on 20,000 random lines against
the old Windows version; its tests hold example lines). Windows holds lines logged before the core has loaded until it
has; Android keeps only plain words if the core library is missing.
