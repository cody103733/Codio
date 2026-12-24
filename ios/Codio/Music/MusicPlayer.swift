import AVFoundation
import Combine
import MediaPlayer
import UIKit

/// The music player: one AVPlayer for the whole app, a queue, shuffle and repeat. It keeps playing while you move around
/// Codio and in the background (the mini player shows it), and pauses by itself when a video starts.
/// The playing song's position and length, for the views that show them (time bar, lyrics).
@MainActor
final class MusicClock: ObservableObject {
    static let shared = MusicClock()
    @Published fileprivate(set) var position: Double = 0
    @Published fileprivate(set) var duration: Double = 0
}

@MainActor
final class MusicPlayer: ObservableObject {
    static let shared = MusicPlayer()

    enum Repeat { case off, all, one }

    @Published private(set) var queue: [MusicTrack] = []
    @Published private(set) var index = -1
    @Published private(set) var playing = false
    @Published private(set) var loading = false
    /// While an addon says the song is still being prepared (e.g. TorBox caching it): the text to show.
    @Published private(set) var preparing: String?
    // The position moves twice a second. It is published on MusicClock, not here, so the pages and tabs that only care
    // which song plays don't redraw with it; views that show the time observe MusicClock.shared as well.
    private(set) var position: Double = 0 { didSet { if MusicClock.shared.position != position { MusicClock.shared.position = position } } }
    private(set) var duration: Double = 0 { didSet { if MusicClock.shared.duration != duration { MusicClock.shared.duration = duration } } }
    @Published private(set) var shuffle = false
    @Published private(set) var repeatMode: Repeat = .off
    @Published private(set) var message: String?
    @Published private(set) var quality: String?
    @Published private(set) var source: String?
    @Published private(set) var volume: Float = 1
    /// The full Now Playing screen is open.
    @Published var showFull = false

    private let recentKey = "music_recent_v1"
    private let volumeKey = "music_volume"
    private let player = AVPlayer()
    private var token = 0
    private var bag = Set<AnyCancellable>()
    private var itemBag = Set<AnyCancellable>()
    private var timeObserver: Any?
    private var messageTask: Task<Void, Never>?
    private var loadTask: Task<Void, Never>?
    private var artworkFor: String?
    /// VLC takes over a song the iPhone's own player can't play (Opus, WebM, Ogg...).
    private var vlc: MusicVLC?
    private var usingVLC = false

    // How long the current song has really been heard (seeking doesn't count), for ListenBrainz.
    private var heard: Double = 0
    private var lastPosition: Double = 0
    private var listenSent = false
    private var startedAt = Date()

    var current: MusicTrack? { queue.indices.contains(index) ? queue[index] : nil }

    init() {
        SleepTimer.shared.stopMusic = { [weak self] in
            if self?.playing == true { self?.pause() }
        }
        if let v = UserDefaults.standard.object(forKey: volumeKey) as? Double { volume = Float(min(1, max(0, v))) }
        player.volume = volume
        player.publisher(for: \.timeControlStatus)
            .receive(on: RunLoop.main)
            .sink { [weak self] status in
                guard let self = self, !self.usingVLC else { return }
                self.playing = status != .paused
                self.publishNowPlaying()
            }
            .store(in: &bag)
        timeObserver = player.addPeriodicTimeObserver(forInterval: CMTime(seconds: 0.5, preferredTimescale: 600), queue: .main) { [weak self] time in
            Task { @MainActor in
                guard let self = self, !self.usingVLC else { return }
                if let d = self.player.currentItem?.duration.seconds, d.isFinite, d > 0 { self.duration = d }
                self.tick(time.seconds)
            }
        }
        NotificationCenter.default.publisher(for: AVAudioSession.interruptionNotification)
            .receive(on: RunLoop.main)
            .sink { [weak self] note in
                let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt
                if raw == AVAudioSession.InterruptionType.began.rawValue { self?.pause() }
            }
            .store(in: &bag)
        MusicAddonClient.onNotice = { [weak self] text in self?.say(text) }
        setupRemote()
    }

    private func tick(_ seconds: Double) {
        guard seconds.isFinite, current != nil, !waiting else { return }
        position = seconds
        if seconds > 1 { unheard = 0 }
        if let t = current, t.isPodcast {
            // a podcast keeps its place instead (and is never sent to ListenBrainz)
            if !loading { PodcastStore.shared.heard(t, position: seconds, duration: duration) }
            return
        }
        let step = seconds - lastPosition
        lastPosition = seconds
        if step > 0 && step < 2 { heard += step }
        guard !listenSent, !loading, let t = current else { return }
        let length = duration > 0 ? duration : 480
        if length < 30 || heard < min(240, length / 2) { return }
        listenSent = true
        MusicAccount.shared.listened(t, startedAt: startedAt)
    }

    /// When the song now loading was asked for (the error log notes how long finding and starting took).
    private var loadStartedAt: Date?

    private func startListening(_ t: MusicTrack) {
        heard = 0
        lastPosition = 0
        listenSent = false
        startedAt = Date()
        if !t.isPodcast { MusicAccount.shared.playingNow(t) }
    }

    func say(_ text: String?) {
        messageTask?.cancel()
        message = text
        guard let text = text else { return }
        clog(text, area: "music")
        messageTask = Task { [weak self] in
            try? await Task.sleep(nanoseconds: 6_000_000_000)
            if !Task.isCancelled { self?.message = nil }
        }
    }

    // MARK: Recently played

    private func remember(_ t: MusicTrack) {
        let kept = Array(([t] + recentTracks().filter { $0.key != t.key }).prefix(20))
        if let d = try? JSONEncoder().encode(kept) { UserDefaults.standard.set(d, forKey: recentKey) }
    }

    func recentTracks() -> [MusicTrack] {
        guard let d = UserDefaults.standard.data(forKey: recentKey), let l = try? JSONDecoder().decode([MusicTrack].self, from: d) else { return [] }
        return l
    }

    // MARK: Playing

    private func activateSession() {
        let s = AVAudioSession.sharedInstance()
        try? s.setCategory(.playback, mode: .default)
        try? s.setActive(true)
    }

    // A song or an artist you picked goes on with music like it (Station): the queue is filled up before it runs out.
    private var station: Station?
    private var filling: Station?
    /// The queue ran out while more songs were still being looked for: the first one plays as soon as it's there.
    private var waiting = false
    /// The songs the station added that are still to come, so a song you add yourself goes before them.
    private var added = Set<String>()
    /// Songs started since one was really heard. When nothing plays (addon down), the station stops adding more.
    private var unheard = 0
    private let giveUp = 8

    private func setStation(_ next: Station?) {
        station = next
        waiting = false
        unheard = 0
        added.removeAll()
    }

    private func fill() {
        guard let s = station, filling !== s else { return }
        filling = s
        let have = queue
        Task { [weak self] in
            let found = await s.next(have)
            guard let self = self else { return }
            if self.filling === s { self.filling = nil }
            guard self.station === s else { return }
            let more = found.isEmpty ? s.rest : found
            s.rest = []
            self.added.formUnion(more.map { $0.key })
            self.queue += more
            guard self.waiting else {
                if !found.isEmpty { self.keepFilled() }
                return
            }
            self.waiting = false
            if self.index < self.queue.count - 1 { self.load(self.index + 1) } else {
                self.loading = false
                self.preparing = nil
                self.position = 0
            }
        }
    }

    /// Songs left after this one: with only a few, the station finds more.
    private func keepFilled() {
        if station != nil, repeatMode != .all, unheard < giveUp, queue.count - index <= 5 { fill() }
    }

    /// Loads and starts the track at `i` in the queue.
    private func load(_ i: Int) {
        guard queue.indices.contains(i) else { return }
        let t = queue[i]
        token += 1
        let mine = token
        loadStartedAt = Date()
        waiting = false
        unheard += 1
        loadTask?.cancel()
        player.pause()
        player.replaceCurrentItem(with: nil)
        itemBag.removeAll()
        stopVLC()
        index = i
        loading = true
        preparing = nil
        position = 0
        duration = t.durationMs.map { Double($0) / 1000 } ?? 0
        quality = nil
        source = nil
        publishNowPlaying()
        keepFilled()
        // A downloaded song plays from the iPhone, no addon or network needed.
        if let file = MusicDownloads.shared.fileURL(t) {
            playURL(file, t, mine, quality: "Downloaded", source: nil)
            return
        }
        // A podcast episode plays straight from the show's own link.
        if t.isPodcast {
            guard let link = t.streamURL, let url = URL(string: link) ?? URL(string: link.addingPercentEncoding(withAllowedCharacters: .urlFragmentAllowed) ?? "") else {
                loading = false
                say("This episode has no audio link")
                return
            }
            playURL(url, t, mine, quality: "Podcast", source: nil)
            return
        }
        let addons = MusicAddons.shared.list
        if addons.isEmpty {
            loading = false
            say("No music addon installed yet. Add one in Settings > Music.")
            return
        }
        let lookup: (() async -> String?)? = t.mbid.map { m in { await MB.recordingIsrc(m) } }
        let askedAt = Date()
        loadTask = Task { [weak self] in
            let found = await MusicMatch.findAudio(t, addons: addons, isrcLookup: lookup, onPreparing: { [weak self] text in
                guard let self = self, mine == self.token else { return }
                self.preparing = text
            })
            guard let self = self, mine == self.token else { return }
            clog(String(format: "found the song in %.1f s", Date().timeIntervalSince(askedAt)) + (found.map { " (\($0.addon.name))" } ?? " (none)"), area: "music")
            self.preparing = nil
            self.started(t, found, mine)
        }
    }

    private func started(_ t: MusicTrack, _ found: MusicMatch.Playable?, _ mine: Int) {
        let link = found.map { f in URL(string: f.url) ?? URL(string: f.url.addingPercentEncoding(withAllowedCharacters: .urlFragmentAllowed) ?? "") }
        guard let found = found, let url = link ?? nil else {
            loading = false
            say("No source available for \u{201C}\(t.title)\u{201D}")
            // Move on so a queue doesn't stall on one missing song.
            if index < queue.count - 1 || station != nil {
                Task { [weak self] in
                    try? await Task.sleep(nanoseconds: 1_500_000_000)
                    if let self = self, mine == self.token { self.advance(auto: true) }
                }
            }
            return
        }
        playURL(url, t, mine, quality: found.quality ?? found.format, source: found.addon.name)
    }

    private func playURL(_ url: URL, _ t: MusicTrack, _ mine: Int, quality q: String?, source s: String?) {
        activateSession()
        let item = AVPlayerItem(url: url)
        item.publisher(for: \.status)
            .receive(on: RunLoop.main)
            .sink { [weak self] status in
                guard let self = self, mine == self.token else { return }
                if status == .readyToPlay, let at = self.loadStartedAt {
                    self.loadStartedAt = nil
                    clog(String(format: "song ready %.1f s after the tap", Date().timeIntervalSince(at)), area: "music")
                }
                guard status == .failed else { return }
                clog("iPhone player couldn't open \u{201C}\(t.title)\u{201D}: \(item.error?.localizedDescription ?? "no reason"), trying VLC", "W", area: "music")
                self.playWithVLC(url, t, mine)
            }
            .store(in: &itemBag)
        NotificationCenter.default.publisher(for: .AVPlayerItemFailedToPlayToEndTime, object: item)
            .receive(on: RunLoop.main)
            .sink { [weak self] n in
                guard let self = self, mine == self.token, !self.usingVLC else { return }
                let e = n.userInfo?[AVPlayerItemFailedToPlayToEndTimeErrorKey] as? Error
                clog("iPhone player failed at \(Int(self.position)) s of \u{201C}\(t.title)\u{201D}: \(e?.localizedDescription ?? "no reason"), going on with VLC", "W", area: "music")
                self.playWithVLC(url, t, mine, from: self.position)
            }
            .store(in: &itemBag)
        NotificationCenter.default.publisher(for: .AVPlayerItemPlaybackStalled, object: item)
            .receive(on: RunLoop.main)
            .sink { [weak self] _ in
                guard let self = self, mine == self.token else { return }
                clog("song stalled at \(Int(self.position)) s, waiting for data (\u{201C}\(t.title)\u{201D})", "W", area: "music")
            }
            .store(in: &itemBag)
        NotificationCenter.default.publisher(for: .AVPlayerItemNewErrorLogEntry, object: item)
            .receive(on: RunLoop.main)
            .sink { [weak self] _ in
                guard let self = self, mine == self.token, let e = item.errorLog()?.events.last else { return }
                clog("iPhone player: \(e.errorStatusCode) \(e.errorComment ?? "") (\(e.errorDomain))", "W", area: "music")
            }
            .store(in: &itemBag)
        NotificationCenter.default.publisher(for: .AVPlayerItemDidPlayToEndTime, object: item)
            .receive(on: RunLoop.main)
            .sink { [weak self] _ in
                guard let self = self, mine == self.token else { return }
                if t.isPodcast { PodcastStore.shared.setPlayed(t, true) }
                self.advance(auto: true)
            }
            .store(in: &itemBag)
        SoundSession.ensurePlayback("a song")
        player.replaceCurrentItem(with: item)
        loading = false
        quality = q
        source = s
        if t.isPodcast {
            // podcasts don't shape your music taste, stats or recently played; they start where you left off
            let from = PodcastStore.shared.resumeAt(t)
            if from > 0 {
                player.seek(to: CMTime(seconds: from, preferredTimescale: 600))
                position = from
                lastPosition = from
            }
        } else {
            remember(t)
            MusicTaste.shared.recordPlay(t)
            ListenStats.shared.record(t)
            startListening(t)
        }
        player.play()
        publishNowPlaying()
        // Some links never get ready in the iPhone's player (no error either): VLC gets a go after 10 seconds.
        Task { [weak self] in
            try? await Task.sleep(nanoseconds: 10_000_000_000)
            guard let self = self, mine == self.token, !self.usingVLC, item.status != .readyToPlay else { return }
            clog("song not ready after 10 s in the iPhone player, trying VLC", "W", area: "music")
            self.playWithVLC(url, t, mine)
        }
    }

    private func stopVLC() {
        vlc?.stop()
        usingVLC = false
    }

    /// The same link again, with VLC (it plays nearly any audio format).
    private func playWithVLC(_ url: URL, _ t: MusicTrack, _ mine: Int, from seconds: Double = 0) {
        guard mine == token else { return }
        player.pause()
        player.replaceCurrentItem(with: nil)
        itemBag.removeAll()
        let v = vlc ?? MusicVLC()
        vlc = v
        usingVLC = true
        v.onTime = { [weak self] sec in
            guard let self = self, mine == self.token else { return }
            self.tick(sec)
        }
        v.onLength = { [weak self] len in
            guard let self = self, mine == self.token else { return }
            self.duration = len
            self.publishNowPlaying()
        }
        v.onPlaying = { [weak self] on in
            guard let self = self, mine == self.token else { return }
            self.playing = on
            self.publishNowPlaying()
        }
        v.onEnd = { [weak self] in
            guard let self = self, mine == self.token else { return }
            if t.isPodcast { PodcastStore.shared.setPlayed(t, true) }
            self.advance(auto: true)
        }
        v.onError = { [weak self] in
            guard let self = self, mine == self.token else { return }
            self.usingVLC = false
            self.say("Couldn't play \u{201C}\(t.title)\u{201D}")
            self.advance(auto: true)
        }
        activateSession()
        v.load(url, volume: volume)
        let from = seconds > 1 ? seconds : (t.isPodcast ? PodcastStore.shared.resumeAt(t) : 0)
        if from > 1 { v.seek(from) }
    }

    private func advance(auto: Bool) {
        if queue.isEmpty { return }
        if auto && SleepTimer.shared.stopsAtEnd(of: .music) {
            // Sleep timer set to the end of this song: stop here.
            pause()
            if !usingVLC { player.seek(to: .zero) }
            position = 0
            return
        }
        if auto && repeatMode == .one {
            if usingVLC, let v = vlc {
                v.seek(0)
                v.play()
            } else {
                player.seek(to: .zero)
                player.play()
            }
            if let t = current { startListening(t) }
            return
        }
        if index >= queue.count - 1 {
            if repeatMode == .all { load(0) } else if station != nil && (!auto || unheard < giveUp) {
                pause()
                if loading && !waiting {
                    // skipped while its source was still being looked for: that search is off
                    token += 1
                    loadTask?.cancel()
                }
                waiting = true
                loading = true
                preparing = "Finding similar songs…"
                fill()
            } else {
                pause()
                if !usingVLC { player.seek(to: .zero) }
                position = 0
            }
            return
        }
        load(index + 1)
    }

    /// Plays these songs and stops at the end of them: albums, charts, mixes, downloads, podcasts.
    func play(_ tracks: [MusicTrack], at start: Int = 0, shuffled shuffleOn: Bool? = nil) {
        begin(tracks, at: start, shuffled: shuffleOn, from: nil)
    }

    /// Plays one song you picked from a list (search results, a chart, Recently played), then songs like it.
    func playSong(_ list: [MusicTrack], at i: Int = 0) {
        guard list.indices.contains(i) else { return }
        let t = list[i]
        if t.isPodcast || MusicAddons.shared.list.isEmpty { play(list, at: i); return }
        begin([t], from: Station(song: t, rest: Array(list[(i + 1)...])))
    }

    enum ArtistStart { case top, pick(Int), shuffle }

    /// Plays an artist: their top songs in order, the song you picked first, or any of them first. More of their songs
    /// follow (not just the ones shown), then music like theirs. id = their MusicBrainz id, when known.
    func playArtist(_ id: String?, name: String, top: [MusicTrack], from start: ArtistStart) {
        guard !top.isEmpty else { return }
        switch start {
        case .top: begin(top, shuffled: false, from: Station(artistId: id, name: name, top: top, mixed: false))
        case .pick(let i):
            guard top.indices.contains(i) else { return }
            begin([top[i]], shuffled: false, from: Station(artistId: id, name: name, top: top, mixed: true))
        case .shuffle: begin([top[Int.random(in: 0..<top.count)]], shuffled: true, from: Station(artistId: id, name: name, top: top, mixed: true))
        }
    }

    private func begin(_ tracks: [MusicTrack], at start: Int = 0, shuffled shuffleOn: Bool? = nil, from: Station?) {
        guard !tracks.isEmpty else { return }
        setStation(from)
        let on = shuffleOn ?? shuffle
        var list = tracks
        var i = max(0, min(start, list.count - 1))
        if on {
            let first = list[i]
            list.remove(at: i)
            list = [first] + list.shuffled()
            i = 0
        }
        queue = list
        shuffle = on
        index = -1
        load(i)
        if from != nil { fill() }
    }

    func playNext(_ t: MusicTrack) {
        if queue.isEmpty { play([t]); return }
        queue.insert(t, at: min(index + 1, queue.count))
        say("Playing \u{201C}\(t.title)\u{201D} next")
    }

    func addToQueue(_ t: MusicTrack) {
        if queue.isEmpty { play([t]); return }
        // Before the songs the station added, after the ones you added earlier.
        added.remove(t.key)
        let at = queue.indices.first { $0 > index && added.contains(queue[$0].key) } ?? queue.count
        queue.insert(t, at: at)
        say("Added \u{201C}\(t.title)\u{201D} to the queue")
    }

    func playIndex(_ i: Int) { load(i) }
    func next() { advance(auto: false) }

    func previous() {
        if position > 4 || index <= 0 {
            seek(0)
            return
        }
        load(index - 1)
    }

    func pause() {
        if usingVLC { vlc?.pause() } else { player.pause() }
        if let t = current, t.isPodcast, !loading { PodcastStore.shared.heard(t, position: position, duration: duration, now: true) }
    }

    func resume() {
        if usingVLC, let v = vlc {
            activateSession()
            v.play()
            return
        }
        guard player.currentItem != nil else {
            if current != nil { load(index) }
            return
        }
        activateSession()
        player.play()
    }

    func toggle() { if playing { pause() } else { resume() } }

    func seek(_ seconds: Double) {
        position = max(0, seconds)
        if usingVLC { vlc?.seek(seconds) } else { player.seek(to: CMTime(seconds: max(0, seconds), preferredTimescale: 600)) }
        publishNowPlaying()
    }

    func toggleShuffle() {
        if !shuffle && queue.count > 2 && index >= 0 {
            let rest = Array(queue[(index + 1)...]).shuffled()
            queue = Array(queue[...index]) + rest
        }
        shuffle.toggle()
    }

    func cycleRepeat() { repeatMode = repeatMode == .off ? .all : (repeatMode == .all ? .one : .off) }

    func remove(at i: Int) {
        guard i != index, queue.indices.contains(i) else { return }
        queue.remove(at: i)
        if i < index { index -= 1 }
    }

    func stop() {
        token += 1
        setStation(nil)
        loadTask?.cancel()
        player.pause()
        player.replaceCurrentItem(with: nil)
        itemBag.removeAll()
        stopVLC()
        playing = false
        queue = []
        index = -1
        loading = false
        position = 0
        duration = 0
        quality = nil
        source = nil
        showFull = false
        MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
    }

    /// Volume 0 to 1, kept for next time. This is the music's own volume, on top of the phone's.
    func setVolume(_ v: Float) {
        volume = min(1, max(0, v))
        player.volume = volume
        vlc?.setVolume(volume)
        UserDefaults.standard.set(Double(volume), forKey: volumeKey)
    }

    // MARK: Lock screen and Control Center

    private func setupRemote() {
        let c = MPRemoteCommandCenter.shared()
        c.playCommand.addTarget { [weak self] _ in self?.resume(); return .success }
        c.pauseCommand.addTarget { [weak self] _ in self?.pause(); return .success }
        c.togglePlayPauseCommand.addTarget { [weak self] _ in self?.toggle(); return .success }
        c.nextTrackCommand.addTarget { [weak self] _ in self?.next(); return .success }
        c.previousTrackCommand.addTarget { [weak self] _ in self?.previous(); return .success }
        c.changePlaybackPositionCommand.addTarget { [weak self] e in
            guard let e = e as? MPChangePlaybackPositionCommandEvent else { return .commandFailed }
            self?.seek(e.positionTime)
            return .success
        }
    }

    /// Made outside the main actor: iOS asks for the picture from any thread.
    nonisolated private static func artwork(_ image: UIImage) -> MPMediaItemArtwork {
        MPMediaItemArtwork(boundsSize: image.size) { _ in image }
    }

    private func publishNowPlaying() {
        guard let t = current else { return }
        var info: [String: Any] = [
            MPMediaItemPropertyTitle: t.title,
            MPMediaItemPropertyArtist: t.artist,
            MPNowPlayingInfoPropertyElapsedPlaybackTime: position,
            MPNowPlayingInfoPropertyPlaybackRate: playing ? 1.0 : 0.0,
        ]
        if let a = t.album { info[MPMediaItemPropertyAlbumTitle] = a }
        if duration > 0 { info[MPMediaItemPropertyPlaybackDuration] = duration }
        if let old = MPNowPlayingInfoCenter.default().nowPlayingInfo, artworkFor == t.key, let art = old[MPMediaItemPropertyArtwork] {
            info[MPMediaItemPropertyArtwork] = art
        }
        MPNowPlayingInfoCenter.default().nowPlayingInfo = info
        if artworkFor != t.key, let s = t.artworkURL, let u = URL(string: s) {
            artworkFor = t.key
            let key = t.key
            Task { [weak self] in
                guard let r = try? await MusicNet.session.data(from: u), let image = UIImage(data: r.0) else { return }
                guard let self = self, self.current?.key == key else { return }
                var now = MPNowPlayingInfoCenter.default().nowPlayingInfo ?? [:]
                now[MPMediaItemPropertyArtwork] = MusicPlayer.artwork(image)
                MPNowPlayingInfoCenter.default().nowPlayingInfo = now
            }
        }
    }
}
