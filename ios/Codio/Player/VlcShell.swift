import Foundation
import VLCKit
import UIKit

/// Plays video with VLC and speaks the same protocol as Stremio's Windows shell (mpv over WebView2 IPC),
/// so the Codio web player (Stremio's ShellVideo) drives it unchanged: auto-play, source fallback,
/// Skip Intro and progress saving all keep working. Ported from the Android TV app's VlcShell.
final class VlcShell: NSObject, VLCMediaPlayerDelegate {
    /// Sends a signal (name, argument) to the web page.
    var signal: ((String, Any) -> Void)?
    /// Told when playback starts or stops (keeps the screen awake, shows the video layer).
    var onActiveChanged: ((Bool) -> Void)?
    /// A new video is loading (the native player resets its state).
    var onLoad: (() -> Void)?
    /// The video plays but has only sound VLC can't decode here (the format's name).
    var onNoSound: ((String) -> Void)?
    /// When the viewer last picked a subtitle themselves (automatic picks are ignored unless enabled).
    var userPickAt = Date.distantPast
    /// The viewer's audio language (a setting code like "eng").
    var preferredAudio: () -> String = { "eng" }
    /// The viewer (or their saved choice for this video) picked the audio track: leave it alone.
    var audioPicked = false

    /// Settings > Subtitles is Automatic for the current profile.
    var subsAuto: () -> Bool = { false }
    /// The profile's subtitle look, "size|text colour|background colour" (Store.subtitleStyle).
    var subtitleStyle: () -> String = { "" }

    /// Replaced when the subtitle look changes: VLC only reads it when the player starts (like VLC's own app).
    private var player: VLCMediaPlayer
    private var builtStyle = ""
    private var observed = Set<String>()
    private var lastValues: [String: Any] = [:]

    private var active = false
    private var started = false
    private var wantPause = false
    private var pauseAskedAt = Date.distantPast
    private var volume: Int32 = 100
    private var muted = false
    private var lengthMs: Int32 = 0
    private var timeMs: Int32 = 0
    private var lastTimeSent = Date.distantPast
    private var lastProgressAt = Date()
    private var buffering = false
    private var stallTimer: Timer?
    /// Pictures VLC had shown at the last look, and how many looks in a row found new ones (startStallTimer).
    private var shownPictures = 0
    private var movingLooks = 0
    /// The last seek, until the picture moves again (the error log notes how long that took).
    private var seekAt: Date?
    private var loadAt = Date.distantPast
    /// Resume point still to jump to. VLCKit 4's :start-time option blocks seeking back before it,
    /// so a resumed video opens from 0 and jumps here once it plays.
    private var pendingStartMs: Int32 = 0
    private var startTriedAt = Date.distantPast
    /// Times the player's volume was found off and set back during this video (checkSound).
    private var soundFixes = 0
    /// For the error log: whether the start was noted, the pause for loading going on now, and this video's totals.
    private var startNoted = false
    /// The audio track pickAudio asked VLC for in this video.
    private var askedTrack: String?
    /// Subtitles were turned on in this video. Until then they stay off, also when the file marks some as default or
    /// forced: VLC starts those by itself.
    private var wantsText = false
    private var stallAt: Date?
    private var stallBytes = 0
    private var stalls = 0
    private var stalledFor = 0.0
    /// Picture-in-picture: VLC draws through this, and it hands iOS's mini player window back to us.
    let pip = PiPBridge()
    /// True while the mini player is showing.
    private(set) var inPiP = false

    init(view: UIView) {
        player = VLCMediaPlayer()
        super.init()
        pip.view = view
        pip.onPause = { [weak self] p in self?.setProp("pause", p) }
        pip.onState = { [weak self] on in self?.inPiP = on }
        attach(player)
        // Leaving the app while a video plays: carry on in the mini player (Settings can turn this off).
        let nc = NotificationCenter.default
        nc.addObserver(forName: UIApplication.willResignActiveNotification, object: nil, queue: .main) { [weak self] _ in
            guard let self = self, self.active, self.started, !self.wantPause,
                  UserDefaults.standard.object(forKey: "pip_auto") as? Bool ?? true else { return }
            self.pip.window?.startPictureInPicture()
        }
        nc.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main) { [weak self] _ in
            guard let self = self, self.inPiP else { return }
            self.pip.window?.stopPictureInPicture() // back in Codio: the video goes back to full screen
        }
    }

    private func attach(_ p: VLCMediaPlayer) {
        pip.player = p
        p.delegate = self
        p.drawable = pip
    }

    /// VLC options for the profile's subtitle size, colour and background ("size|#RRGGBBAA|#RRGGBBAA").
    static func subtitleOptions(_ style: String) -> [String] {
        let parts = style.split(separator: "|", omittingEmptySubsequences: false).map(String.init)
        func rgba(_ c: String, _ rgb: Int, _ alpha: Int) -> (Int, Int) {
            let h = c.hasPrefix("#") ? String(c.dropFirst()) : c
            guard h.count == 6 || h.count == 8, let v = Int(h.prefix(6), radix: 16) else { return (rgb, alpha) }
            return (v, h.count == 8 ? Int(h.suffix(2), radix: 16) ?? 255 : 255)
        }
        let size = max(10, min(500, Int(parts.first ?? "") ?? 100))
        let text = rgba(parts.count > 1 ? parts[1] : "", 0xFFFFFF, 255)
        let back = rgba(parts.count > 2 ? parts[2] : "", 0, 0)
        var o = ["--sub-text-scale=\(size)",
                 "--freetype-color=\(text.0)", "--freetype-opacity=\(text.1)",
                 "--freetype-background-color=\(back.0)", "--freetype-background-opacity=\(back.1)"]
        if back.1 > 0 { o.append("--freetype-outline-thickness=0") } // the box does the outline's job
        return o
    }

    /// Starts a new VLC player with the profile's subtitle look if it changed. Between videos only.
    private func applySubtitleStyle() {
        let style = subtitleStyle()
        guard !style.isEmpty, style != builtStyle, !inPiP else { return }
        builtStyle = style
        let old = player
        old.delegate = nil
        old.stop()
        let fresh = VLCMediaPlayer(options: VlcShell.subtitleOptions(style))
        player = fresh
        attach(fresh)
        old.drawable = nil
        clog("subtitles: \(style)", area: "player")
    }

    // MARK: VLCMediaPlayerDelegate (VLCKit 4)

    private func onMain(_ f: @escaping () -> Void) {
        if Thread.isMainThread { f() } else { DispatchQueue.main.async(execute: f) }
    }
    func mediaPlayerStateChanged(_ newState: VLCMediaPlayerState) { onMain { self.stateChanged() } }
    func mediaPlayerTimeChanged(_ aNotification: Notification) { onMain { self.timeChanged() } }
    func mediaPlayerTrackAdded(_ trackId: String, with trackType: VLCMedia.TrackType) {
        onMain {
            if trackType == .audio { self.pickAudio() }
            if trackType == .text { self.keepTextOff() }
            self.sendTracks()
            self.sendSelection()
        }
    }
    func mediaPlayerTrackSelected(_ trackType: VLCMedia.TrackType, selectedId: String, unselectedId: String) {
        onMain {
            if trackType == .text { self.keepTextOff() }
            self.sendSelection()
        }
    }
    func mediaPlayerLengthChanged(_ length: Int64) {
        onMain {
            if length > 0, self.lengthMs <= 0 {
                self.lengthMs = Int32(clamping: length)
                self.forward("duration", Double(length) / 1000)
            }
        }
    }

    private static func ms(_ t: VLCTime?) -> Int32 { t?.intValue ?? 0 }
    /// Seconds to VLC milliseconds without trapping on odd values (NaN, huge numbers from a bad file).
    static func msOf(_ seconds: Double) -> Int32 {
        guard seconds.isFinite else { return 0 }
        return Int32(clamping: Int64(max(-2e9, min(2e9, seconds * 1000))))
    }
    private var audio: VLCAudio? { player.audio }
    private var lengthNow: Int32 { VlcShell.ms(player.media?.length) }

    // MARK: - web UI -> VLC

    func handle(method: String, params: Any?) {
        switch method {
        case "mpv-observe-prop":
            if let name = params as? String { observe(name) }
        case "mpv-set-prop":
            if let a = params as? [Any], a.count >= 2, let name = a[0] as? String { setProp(name, a[1]) }
        case "mpv-command":
            if let a = params as? [Any] { command(a.map { "\($0)" }) }
        default:
            break
        }
    }

    private func observe(_ name: String) {
        observed.insert(name)
        switch name {
        // ShellVideo waits for mpv-version before it loads anything.
        case "mpv-version": forward(name, "mpv 0.40.0 (VLCKit)")
        case "ffmpeg-version": forward(name, "VLCKit")
        case "volume": forward(name, Double(volume))
        case "speed": forward(name, 1.0)
        case "sub-scale": forward(name, 1.0)
        case "sub-pos": forward(name, 100.0)
        case "sub-delay": forward(name, 0.0)
        default:
            if let v = lastValues[name] { forward(name, v) }
        }
    }

    private static func truthy(_ v: Any) -> Bool {
        if let b = v as? Bool { return b }
        if let n = v as? NSNumber { return n.doubleValue != 0 }
        let s = "\(v)"
        return s == "yes" || s == "true"
    }

    private static func num(_ v: Any, _ fallback: Double) -> Double {
        if let n = v as? NSNumber { return n.doubleValue }
        return Double("\(v)") ?? fallback
    }

    private static func trackId(_ v: Any) -> Int32 {
        if v is NSNull { return -1 }
        let s = "\(v)"
        if s == "no" || s == "false" { return -1 }
        return Int32(Double(s) ?? -1)
    }

    private func setProp(_ name: String, _ value: Any) {
        if value is NSNull { return }
        switch name {
        case "pause":
            wantPause = VlcShell.truthy(value)
            if wantPause { stallAt = nil }
            pauseAskedAt = Date()
            // Not asking VLC whether it plays first: right after a pause it still says yes, and a quick Play was lost.
            if started { if wantPause { player.pause() } else { player.play() } }
            forward("pause", wantPause)
        case "time-pos":
            let s = VlcShell.num(value, -1)
            guard s.isFinite, s >= 0 else { return }
            timeMs = VlcShell.msOf(s)
            clearPendingStart()
            noteSeek()
            player.time = VLCTime(int: timeMs)
            forward("seeking", false)
            forward("time-pos", s)
        case "speed":
            let r = VlcShell.num(value, 1)
            if r.isFinite, r > 0 { player.rate = Float(r) }
            forward("speed", r)
        case "volume":
            let v = VlcShell.num(value, 100)
            volume = Int32(max(0, min(200, v.isFinite ? v.rounded() : 100)))
            if !muted { audio?.volume = volume }
            forward("volume", Double(volume))
        case "mute":
            muted = VlcShell.truthy(value)
            audio?.volume = muted ? 0 : volume
        case "aid":
            let id = Int(VlcShell.trackId(value))
            let tracks = player.audioTracks
            if id >= 1, id <= tracks.count {
                // A pick in another language while one in the viewer's language exists was made on purpose
                // (the menu, or the track saved for this video): keep it.
                let pref = preferredAudio()
                let list = tracks.map { (lang: $0.language, name: $0.trackName as String?) }
                if AudioLang.trackCode(lang: list[id - 1].lang, name: list[id - 1].name) != pref,
                   AudioLang.best(list, preferred: pref, current: nil) != nil {
                    audioPicked = true
                }
                tracks[id - 1].isSelectedExclusively = true
            }
            sendSelection()
        case "sid":
            let id = VlcShell.trackId(value)
            // Subtitles stay off unless the viewer turns them on: the web player would otherwise switch them on by itself.
            let auto = Date().timeIntervalSince(userPickAt) > 4
            if id >= 0, auto, !subsAuto() {
                sendSelection()
                return
            }
            let tracks = player.textTracks
            wantsText = id >= 1 && Int(id) <= tracks.count
            if wantsText { tracks[Int(id) - 1].isSelectedExclusively = true } else { player.deselectAllTextTracks() }
            sendSelection()
        case "sub-delay":
            let s = VlcShell.num(value, 0)
            guard s.isFinite, abs(s) < 3600 else { return }
            player.currentVideoSubTitleDelay = Int(s * 1_000_000)
            forward("sub-delay", s)
        default:
            break // hwdec, vo, subtitle colours, ...: VLC is set up once
        }
    }

    private func command(_ cmd: [String]) {
        guard let name = cmd.first else { return }
        switch name {
        case "loadfile":
            if cmd.count > 1 { load(cmd) }
        case "stop":
            stopPlayback()
        case "sub-add":
            if cmd.count > 1, let url = URL(string: cmd[1]) {
                wantsText = true
                _ = player.addPlaybackSlave(url, type: .subtitle, enforce: true)
            }
        case "audio-add":
            if cmd.count > 1, let url = URL(string: cmd[1]) { _ = player.addPlaybackSlave(url, type: .audio, enforce: false) }
        case "seek":
            if cmd.count > 1 {
                let s = VlcShell.num(cmd[1], 0)
                guard s.isFinite else { return }
                let absolute = cmd.count > 2 && cmd[2].hasPrefix("absolute")
                clearPendingStart()
                noteSeek()
                let current = Int64(VlcShell.ms(player.time))
                let target = absolute ? Int64(VlcShell.msOf(s)) : current + Int64(VlcShell.msOf(abs(s))) * (s < 0 ? -1 : 1)
                player.time = VLCTime(int: Int32(clamping: max(0, target)))
            }
        default:
            break
        }
    }

    private func load(_ cmd: [String]) {
        guard let url = URL(string: cmd[1]) else { return }
        var startAt = 0.0
        for a in cmd.dropFirst(2) {
            if let r = a.range(of: "start=") {
                startAt = Double(a[r.upperBound...].replacingOccurrences(of: "+", with: "")) ?? 0
                if !startAt.isFinite { startAt = 0 }
            }
        }
        active = true
        started = false
        wantPause = false
        timeMs = 0
        lengthMs = 0
        shownPictures = 0
        movingLooks = 0
        seekAt = nil
        lastValues.removeAll()
        audioPicked = false
        wantsText = false
        onLoad?()
        loadAt = Date()
        applySubtitleStyle()
        guard let media = VLCMedia(url: url) else { return }
        // A shorter buffer than the TV app (8 s) so the picture starts sooner on a phone.
        media.addOption(":network-caching=3000")
        media.addOption(":file-caching=3000")
        pendingStartMs = startAt > 0 ? VlcShell.msOf(startAt) : 0
        soundFixes = 0
        startNoted = false
        askedTrack = nil
        stallAt = nil
        stalls = 0
        stalledFor = 0
        SoundSession.ensurePlayback("a video")
        player.media = media
        player.play()
        clog("loadfile" + (startAt > 0 ? " from \(startAt)s" : ""), area: "player")
        setBuffering(true)
        forward("pause", false)
        onActiveChanged?(true)
        startStallTimer()
    }

    private func jumpToStart() {
        startTriedAt = Date()
        player.time = VLCTime(int: pendingStartMs)
    }

    private func clearPendingStart() {
        guard pendingStartMs > 0 else { return }
        pendingStartMs = 0
        if started { audio?.volume = muted ? 0 : volume }
    }

    private func stopPlayback() {
        let was = active
        active = false
        started = false
        stallTimer?.invalidate()
        stallTimer = nil
        if was {
            noteTotals()
            if inPiP { pip.window?.stopPictureInPicture() }
            player.stop()
            onActiveChanged?(false)
        }
    }

    private func noteSeek() {
        seekAt = Date()
        movingLooks = 0
        shownPictures = picturesNow
    }

    private var picturesNow: Int { Int(player.media?.statistics.displayedPictures ?? 0) }

    /// VLC's clock can stay silent for a while after a seek although the picture already moves. New pictures at two
    /// looks in a row (one alone is only the frame shown while seeking) mean the video plays.
    private func lookAtPictures() {
        guard started, !wantPause, pendingStartMs == 0 else { return }
        let n = picturesNow
        movingLooks = n > shownPictures ? movingLooks + 1 : 0
        shownPictures = n
        if movingLooks >= 2 { moving("picture") }
    }

    private func moving(_ sign: String) {
        lastProgressAt = Date()
        if let at = seekAt {
            seekAt = nil
            clog(String(format: "playing again %.1f s after the seek (%@)", Date().timeIntervalSince(at), sign), area: "player")
            stallAt = nil
        }
        noteMoving()
        if buffering { setBuffering(false) }
    }

    /// VLC gives no buffer percentage, so "buffering" means: not paused, and neither the clock nor the picture moves.
    private func startStallTimer() {
        stallTimer?.invalidate()
        lastProgressAt = Date()
        stallTimer = Timer.scheduledTimer(withTimeInterval: 0.25, repeats: true) { [weak self] _ in
            guard let self = self, self.active else { return }
            self.lookAtPictures()
            self.checkSound()
            if self.started, !self.wantPause, Date().timeIntervalSince(self.lastProgressAt) > 1.2 {
                self.noteStall()
                self.setBuffering(true)
            }
        }
    }

    private var bytesNow: Int { Int(player.media?.statistics.readBytes ?? 0) }

    /// Megabits per second. While a video waits for data VLC reads as fast as it can, so this is the connection's speed.
    private static func speed(_ bytes: Int, _ seconds: Double) -> String {
        String(format: "%.1f Mbit/s", Double(max(0, bytes)) * 8 / 1_000_000 / max(0.1, seconds))
    }

    private func noteStall() {
        guard startNoted, stallAt == nil, seekAt == nil else { return }
        stallAt = lastProgressAt
        stallBytes = bytesNow
    }

    /// The video moves: note how long the start, or the pause for loading that just ended, took.
    private func noteMoving() {
        if !startNoted, pendingStartMs == 0 {
            startNoted = true
            let took = Date().timeIntervalSince(loadAt)
            clog(String(format: "first moved %.1f s after loading, read at ", took) + VlcShell.speed(bytesNow, took), area: "player")
        }
        guard let at = stallAt else { return }
        stallAt = nil
        let took = Date().timeIntervalSince(at)
        stalls += 1
        stalledFor += took
        // A bad connection stalls all the time: the first ones are written out, the rest are in the total.
        if stalls <= 20 {
            clog(String(format: "stopped to load for %.1f s at %d s, read at ", took, timeMs / 1000)
                + VlcShell.speed(bytesNow - stallBytes, took), "W", area: "player")
        }
    }

    /// One line when a video ends or is closed.
    private func noteTotals() {
        guard startNoted, let st = player.media?.statistics else { return }
        startNoted = false
        clog(String(format: "stopped to load %d times, %.1f s in all; ", stalls, stalledFor)
            + "pictures shown \(st.displayedPictures), lost \(st.lostPictures); sound pieces lost \(st.lostAudioBuffers)", area: "player")
    }

    /// The sound hold for Resume, a track change or iOS can leave VLC's volume off while the picture plays:
    /// once the hold is over, the volume is what the viewer set.
    private func checkSound() {
        guard started, pendingStartMs == 0, !muted, soundFixes < 5, let a = audio, a.volume >= 0, a.volume != volume else { return }
        soundFixes += 1
        clog("player volume was \(a.volume), set back to \(volume) (\(SoundSession.summary))", "W", area: "player")
        a.volume = volume
    }

    private func setBuffering(_ b: Bool) {
        if buffering == b, lastValues["paused-for-cache"] != nil { return }
        buffering = b
        forward("paused-for-cache", b)
    }

    // MARK: - VLC -> web UI

    private func stateChanged() {
        pip.window?.invalidatePlaybackState()
        switch player.state {
        case .opening:
            if !started { setBuffering(true) }
        case .playing:
            onPlaying()
        case .paused:
            // VLC answers late: a pause already taken back by a quick Play must not show as paused.
            if !started || (!wantPause && Date().timeIntervalSince(pauseAskedAt) < 1.5) { break }
            wantPause = true
            forward("pause", true)
        case .stopped:
            // The previous video stopping right after a new one loads is not the new one ending.
            if Date().timeIntervalSince(loadAt) > 1.5 { ended(error: false) }
        case .error:
            ended(error: true)
        default:
            break
        }
    }

    private func timeChanged() {
        let ms = VlcShell.ms(player.time)
        if lengthMs <= 0, lengthNow > 0 {
            let len = lengthNow
            lengthMs = len
            forward("duration", Double(len) / 1000)
        }
        if pendingStartMs > 0 {
            if !started { onPlaying() }
            // Keep the spinner up and the clock hidden until the jump to the resume point lands.
            // A jump lands on the keyframe before the spot, which can be several seconds early in some files:
            // asking again then makes the picture jump back every second with the sound held. Close enough is landed.
            if ms >= pendingStartMs - min(15000, pendingStartMs / 2) || Date().timeIntervalSince(loadAt) > 20 {
                clearPendingStart()
            } else {
                // VLC can drop a jump made before the stream is ready: ask again each second.
                if Date().timeIntervalSince(startTriedAt) > 1 { jumpToStart() }
                lastProgressAt = Date()
                return
            }
        }
        if ms != timeMs {
            timeMs = ms
            if !started { onPlaying() }
            moving("clock")
        }
        if Date().timeIntervalSince(lastTimeSent) >= 0.25 {
            lastTimeSent = Date()
            forward("time-pos", Double(ms) / 1000)
        }
    }

    private func onPlaying() {
        let first = !started
        started = true
        // Paused while it was still loading, or VLC's answer to an earlier Play comes in late: the last tap counts.
        // Later than that, something outside Codio's buttons (the system) started it again.
        if !first, wantPause, Date().timeIntervalSince(pauseAskedAt) > 1.5 { wantPause = false }
        forward("pause", wantPause)
        if first {
            if pendingStartMs > 0 { jumpToStart() }
            audio?.volume = muted || pendingStartMs > 0 ? 0 : volume
            pickAudio()
            keepTextOff()
            let names = player.audioTracks.map { ($0.isSelected ? "*" : "") + $0.trackName }
            clog("audio tracks: \(names.isEmpty ? "none" : names.joined(separator: " | ")); sound \(SoundSession.summary)", area: "player")
            sendTracks()
            sendSelection()
            let size = player.videoSize
            if size.width > 0 {
                forward("video-params", ["w": Int(size.width), "h": Int(size.height), "dw": Int(size.width), "dh": Int(size.height)])
            }
            if lengthMs <= 0, lengthNow > 0 {
            let len = lengthNow
                lengthMs = len
                forward("duration", Double(len) / 1000)
            }
            if wantPause { player.pause() }
            // The tracks come in one by one: look once they are all there.
            let load = loadAt
            DispatchQueue.main.asyncAfter(deadline: .now() + 2) { [weak self] in
                guard let self = self, self.active, self.started, self.loadAt == load else { return }
                self.checkSoundPlays()
            }
        }
    }

    /// VLCKit is built without the Dolby TrueHD (MLP) decoder: such a track is silent. Checked in
    /// .github/workflows/ios-sound.yml, which fails once a newer VLCKit has it.
    private static func canPlay(_ t: VLCMediaPlayer.Track) -> Bool {
        let codec = t.codecName().lowercased()
        return !codec.contains("truehd") && !codec.contains("mlp")
    }

    private func checkSoundPlays() {
        let tracks = player.audioTracks
        guard !tracks.isEmpty, !tracks.contains(where: { VlcShell.canPlay($0) && !AudioLang.isExtra($0.trackName) }) else { return }
        clog("no sound VLC can play: \(tracks.map { $0.codecName() }.joined(separator: ", "))", "W", area: "player")
        onNoSound?("Dolby TrueHD")
    }

    private func ended(error: Bool) {
        guard active else { return }
        active = false
        stallTimer?.invalidate()
        stallTimer = nil
        var reason = "eof"
        var err: [String: Any]?
        if error || !started {
            reason = "error"
            err = ["message": "This stream could not be opened.", "critical": true, "code": 83]
        } else if lengthMs > 0 && timeMs < lengthMs - 15000 {
            reason = "error"
            err = ["message": "Playback stopped unexpectedly.", "critical": false, "code": 81]
        }
        if error && started {
            err = ["message": "Playback stopped unexpectedly.", "critical": false, "code": 81]
        }
        noteTotals()
        clog("end-file: \(reason) at \(timeMs)/\(lengthMs)", area: "player")
        started = false
        onActiveChanged?(false)
        forward("eof-reached", reason == "eof")
        var o: [String: Any] = ["reason": reason]
        if let err = err { o["error"] = err }
        signal?("mpv-event-ended", o)
    }

    /// mpv numbers tracks from 1 within each type; VLCKit 4 lists them in arrays, so id = position + 1.
    private static func selectedId(_ tracks: [VLCMediaPlayer.Track]) -> Any {
        if let i = tracks.firstIndex(where: { $0.isSelected }) { return i + 1 }
        return "no"
    }

    /// Plays the audio track in the viewer's language, wherever it sits in the file (VLC takes the first or
    /// the one flagged default, which is often another language).
    private func pickAudio() {
        guard active, !audioPicked else { return }
        let tracks = player.audioTracks
        guard !tracks.isEmpty else { return }
        let list = tracks.map { (lang: $0.language, name: $0.trackName as String?) }
        let current = tracks.firstIndex { $0.isSelected }
        // Only among the tracks VLC has a decoder for: a file with TrueHD usually has Dolby Digital beside it.
        let ok = tracks.indices.filter { VlcShell.canPlay(tracks[$0]) }
        var pick = AudioLang.best(ok.map { list[$0] }, preferred: preferredAudio(), current: ok.firstIndex { $0 == current }).map { ok[$0] }
        if pick == nil, let c = current, !ok.contains(c) { pick = ok.first { !AudioLang.isExtra(list[$0].name) } }
        guard let i = pick, i != current else { return }
        // VLC reports the choice a moment later: choosing the same track again meanwhile would restart its sound.
        if current == nil, tracks[i].trackId == askedTrack { return }
        askedTrack = tracks[i].trackId
        tracks[i].isSelectedExclusively = true
        clog("audio track \(i + 1) (\(tracks[i].trackName))", area: "player")
    }

    private func keepTextOff() {
        guard active, !wantsText, player.textTracks.contains(where: { $0.isSelected }) else { return }
        player.deselectAllTextTracks()
        clog("the file's own subtitles kept off", area: "player")
    }

    private func sendSelection() {
        forward("aid", VlcShell.selectedId(player.audioTracks))
        forward("sid", VlcShell.selectedId(player.textTracks))
        forward("vid", VlcShell.selectedId(player.videoTracks))
    }

    static let noSoundNote = " (TrueHD, no sound on iPhone)"

    private func sendTracks() {
        var out: [[String: Any]] = []
        func add(_ type: String, _ tracks: [VLCMediaPlayer.Track]) {
            for (i, tr) in tracks.enumerated() {
                var t: [String: Any] = ["id": i + 1, "type": type, "external": false, "selected": tr.isSelected]
                if !tr.trackName.isEmpty { t["title"] = tr.trackName }
                if type == "audio", !VlcShell.canPlay(tr) { t["title"] = (tr.trackName.isEmpty ? "TrueHD" : tr.trackName) + VlcShell.noSoundNote }
                // The player picks audio by language code, so send the code even when the file only names it.
                if let code = AudioLang.trackCode(lang: tr.language, name: tr.trackName) {
                    t["lang"] = code
                } else if let l = tr.language, !l.isEmpty {
                    t["lang"] = l
                } else if let open = tr.trackName.lastIndex(of: "["), let close = tr.trackName.lastIndex(of: "]"), open < close {
                    t["lang"] = String(tr.trackName[tr.trackName.index(after: open)..<close])
                }
                out.append(t)
            }
        }
        add("video", player.videoTracks)
        add("audio", player.audioTracks)
        add("sub", player.textTracks)
        forward("track-list", out)
    }

    private func forward(_ name: String, _ data: Any) {
        lastValues[name] = data
        guard observed.contains(name) else { return }
        signal?("mpv-prop-change", ["name": name, "data": data])
    }
}

/// What VLC draws into, and the bridge to iOS picture-in-picture (VLCKit 4).
final class PiPBridge: NSObject, VLCDrawable, VLCPictureInPictureDrawable, VLCPictureInPictureMediaControlling {
    weak var view: UIView?
    weak var player: VLCMediaPlayer?
    var window: VLCPictureInPictureWindowControlling?
    var onPause: ((Bool) -> Void)?
    var onState: ((Bool) -> Void)?

    // VLCDrawable: VLC adds its video view here.
    func addSubview(_ v: UIView) {
        guard let host = view else { return }
        v.frame = host.bounds
        v.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        host.addSubview(v)
    }

    func bounds() -> CGRect { view?.bounds ?? .zero }

    // VLCPictureInPictureDrawable
    func mediaController() -> VLCPictureInPictureMediaControlling! { self }

    // The header has no nullability notes, so Swift sees these as implicitly unwrapped / optional.
    func pictureInPictureReady() -> ((VLCPictureInPictureWindowControlling?) -> Void)! {
        return { [weak self] w in
            guard let w = w else { return }
            self?.window = w
            w.stateChangeEventHandler = { started in
                DispatchQueue.main.async { self?.onState?(started) }
            }
        }
    }

    // VLCPictureInPictureMediaControlling: the mini player's own buttons.
    func play() { DispatchQueue.main.async { self.onPause?(false) } }
    func pause() { DispatchQueue.main.async { self.onPause?(true) } }

    func seek(by offset: Int64, completion: (() -> Void)!) {
        guard let p = player else { completion?(); return }
        let t = Int64(p.time.intValue) + offset
        p.time = VLCTime(int: Int32(clamping: max(0, t)))
        completion?()
    }

    func mediaLength() -> Int64 { Int64(player?.media?.length.intValue ?? 0) }
    func mediaTime() -> Int64 { Int64(player?.time.intValue ?? 0) }
    func isMediaSeekable() -> Bool { player?.isSeekable ?? false }
    func isMediaPlaying() -> Bool { player?.isPlaying ?? false }
}
