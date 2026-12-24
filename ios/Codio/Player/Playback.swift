import Foundation

/// Playing without the hidden web page: finds the sources (the viewer's addons), ranks them and tries them in turn
/// (Smart auto-play), starts VLC, adds the addons' subtitles and keeps the library's progress. The rules are in the
/// shared core (core/src/autoplay.rs, rank.rs, library.rs). The same as android/src/com/codio/tv/Playback.java.
@MainActor
final class Playback {
    /// The library item is saved (and sent to the account) this often while a video plays.
    private static let saveEvery: TimeInterval = 30

    /// What Playback needs from Engine.
    struct Host {
        var shell: () -> VlcShell?
        /// The loading screen's line: kind "searching", "starting" or "failed".
        var status: (String, String) -> Void
        /// The video is up.
        var started: () -> Void
        /// Auto-play is off: the viewer picks from the source list.
        var showList: (Meta, String) -> Void
        var toast: (String) -> Void
        /// Play on a show picked this episode (the shared core's playTarget).
        var video: (String) -> Void = { _ in }
    }

    private let store: Store
    private let engine: NativeEngine
    private let host: Host

    private var session = 0
    private var attempt = 0
    private var meta: Meta?
    private var videoId = ""
    private var autoPlay: JSON = [:]
    private var streams: [JSON] = []
    private var ranked: [JSON] = []
    private var pending = 0
    private var firstAt: Date?
    private var picking = false
    private var trying: [JSON]?
    private var index = -1
    private var started = false, progressed = false, failed = false
    private var time = 0.0, duration = 0.0
    private var savedAt = Date.distantPast
    /// The video ended and its last spot is saved.
    private var finished = false
    private(set) var active = false
    /// Where this source started and when: a clock far past that right away is still the previous video's.
    private var startedFrom = 0.0
    private var startedAt = Date.distantPast
    /// VLC's values are followed already (asking again would repeat the previous video's).
    private var following = false

    init(store: Store, engine: NativeEngine, host: Host) {
        self.store = store
        self.engine = engine
        self.host = host
    }

    // MARK: - starting

    /// Play: auto-play picks (chosen == nil), or this source.
    func play(_ m: Meta, _ vid: String?, chosen: Source? = nil) {
        var vid = vid
        // Play/Resume on a show: the shared core picks the episode. A show's own id is never played (an addon answers
        // it with some other video, whose progress would be saved over the show's place in the library), so before the
        // episode list has loaded, Play waits for it.
        if m.type != "movie", vid == nil || vid == m.id {
            let t = playTarget(m)
            if jbool(t, "wait") == true {
                host.status("searching", "Loading episodes…")
                Task { @MainActor in
                    await store.loadMeta(m)
                    if m.full { play(m, nil, chosen: chosen) } else { fail("Couldn't load this show's episodes.") }
                }
                return
            }
            vid = jstr(t, "videoId") ?? m.id
            host.video(vid ?? m.id)
        }
        let want = vid ?? m.id
        // On to another video while this one plays (Up Next): this one's last spot is saved first.
        stop(save: want != videoId)
        // The sources may be loading already (the title's page asked for them early).
        let same = meta?.id == m.id && want == videoId && (pending > 0 || !streams.isEmpty)
        if same {
            trying = nil
            index = -1
            started = false; progressed = false; failed = false
            time = 0; duration = 0
            autoPlay = settings()
        } else {
            begin(m, vid)
        }
        active = true
        if let c = chosen {
            picking = false
            trying = [["link": c.url, "quality": c.quality.map { $0 as Any } ?? NSNull()]]
            start(0)
            return
        }
        picking = jbool(autoPlay, "enabled") ?? false
        guard picking else {
            active = false
            host.showList(m, videoId)
            return
        }
        host.status("searching", "Finding the best source…")
        if ready() { decide() } else if firstAt != nil { waitTick(session) } else if same, pending == 0, streams.isEmpty { fail("No sources found.") }
    }

    /// Loads the sources for the list only (the source page, or early while the title's page is open).
    func sources(_ m: Meta, _ vid: String?) {
        guard !active else { return }
        if meta?.id == m.id, (vid ?? m.id) == videoId, pending > 0 || !streams.isEmpty { return }
        begin(m, vid)
    }

    private func begin(_ m: Meta, _ vid: String?) {
        session += 1
        meta = m
        videoId = vid ?? m.id
        autoPlay = settings()
        streams = []
        ranked = []
        trying = nil
        index = -1
        firstAt = nil
        started = false; progressed = false; failed = false
        time = 0; duration = 0
        fetch(session)
        if !m.full { Task { await store.loadMeta(m) } }
    }

    func settings() -> JSON {
        (Core.call("autoplaySettings", ["saved": engine.autoPlay, "tv": false, "tv4k": false]) as? JSON) ?? [:]
    }

    private func playTarget(_ m: Meta) -> JSON {
        let videos: [JSON] = m.videos.map { ["id": $0.id, "season": $0.season, "episode": $0.episode] }
        var entry: Any = NSNull()
        if let e = store.entry(m.id) {
            entry = ["videoId": e.videoId.map { $0 as Any } ?? NSNull(), "offset": e.offset, "duration": e.duration] as JSON
        }
        return (Core.call("playTarget", ["type": m.type, "id": m.id, "videos": videos, "full": m.full, "entry": entry]) as? JSON)
            ?? ["wait": !m.full]
    }

    private var addons: [Any] { (store.profile["addons"] as? [Any]) ?? [] }

    // MARK: - sources

    private func fetch(_ s: Int) {
        guard let m = meta else { return }
        let reqs = requests(m, videoId)
        pending = reqs.count
        publish()
        if reqs.isEmpty {
            if active { fail("None of your addons has sources for this.") }
            return
        }
        for r in reqs {
            Task {
                let got = await ask(r)
                guard s == session else { return }
                pending -= 1
                streams += got
                if firstAt == nil, !streams.isEmpty {
                    firstAt = Date()
                    waitTick(s)
                }
                refresh(s)
            }
        }
    }

    /// Ranking and the source list are redone after addon answers, away from the screen's thread and at most one at
    /// a time: with thousands of sources each pass takes a while, and answers that come in meanwhile share the next.
    private var refreshing = false, refreshAgain = false

    private func refresh(_ s: Int) {
        guard let m = meta else { return }
        if refreshing {
            refreshAgain = true
            return
        }
        refreshing = true
        let streams = self.streams, vid = videoId, auto = autoPlay, loading = pending > 0
        let options = rankOptions(m, vid)
        let key = m.type + "/" + m.id + "/" + vid
        Task {
            let out = await Task.detached(priority: .userInitiated) { () -> ([JSON], Sources) in
                let r = Playback.rank(streams, options, auto)
                return (r, Playback.parsed(key, streams, r, loading: loading))
            }.value
            refreshing = false
            if s == session {
                ranked = out.0
                store.sources = out.1
                if !refreshAgain, active, picking, trying == nil {
                    if ready() { decide() } else if pending == 0, self.streams.isEmpty { fail("No sources found.") }
                }
            }
            if refreshAgain {
                refreshAgain = false
                refresh(session)
            }
        }
    }

    private func requests(_ m: Meta, _ videoId: String) -> [JSON] {
        (Core.call("addonRequests", ["addons": addons, "resource": "stream", "type": m.type, "id": videoId]) as? [JSON]) ?? []
    }

    /// One addon's sources (none when it doesn't answer).
    private func ask(_ r: JSON) async -> [JSON] {
        do {
            let answer = try await Net.addon(jstr(r, "url") ?? "")
            let name = jstr(r, "addon") ?? "Addon"
            // A big answer takes a while to read: not on the screen's thread.
            return await Task.detached(priority: .userInitiated) {
                (Core.call("addonStreams", ["answer": answer, "addon": name]) as? [JSON]) ?? []
            }.value
        } catch {
            clog("\(jstr(r, "addon") ?? "addon"): no sources (\(error.localizedDescription))", "W", area: "play")
            return []
        }
    }

    /// A movie/episode's sources for a download, apart from what plays now. Waits for all addons, up to 45 s, or
    /// 25 s after the first one that can be downloaded.
    func find(_ m: Meta, _ vid: String) async -> Sources? {
        final class Found {
            var streams: [JSON] = []
            var pending = 0
        }
        let found = Found()
        let reqs = requests(m, vid)
        found.pending = reqs.count
        for r in reqs {
            Task {
                let got = await ask(r)
                found.streams += got
                found.pending -= 1
            }
        }
        let auto = settings(), began = Date()
        var firstAt: Date?
        var count = -1
        var s: Sources?
        let options = rankOptions(m, vid), key = m.type + "/" + m.id + "/" + vid
        while true {
            let loading = found.pending > 0
            if found.streams.count != count || !loading {
                count = found.streams.count
                let streams = found.streams
                s = await Task.detached(priority: .userInitiated) {
                    Playback.parsed(key, streams, Playback.rank(streams, options, auto), loading: loading)
                }.value
                if firstAt == nil, let s = s, !DownloadPick.options(s).isEmpty { firstAt = Date() }
            }
            if !loading || Date().timeIntervalSince(began) > 45 { return s }
            if let f = firstAt, Date().timeIntervalSince(f) > 25 { return s }
            try? await Task.sleep(nanoseconds: 300_000_000)
        }
    }

    /// Slow addons: auto-play doesn't wait for them forever.
    private func waitTick(_ s: Int) {
        Task {
            try? await Task.sleep(nanoseconds: 500_000_000)
            guard s == session, active, picking, trying == nil else { return }
            // A newer list is being made: decide on that one.
            if refreshing || refreshAgain { waitTick(s); return }
            if ready() { decide() } else { waitTick(s) }
        }
    }

    /// What the core's ranking needs besides the sources and the auto-play settings.
    private func rankOptions(_ m: Meta, _ videoId: String) -> JSON {
        let want = Core.call("wantFromVideoId", ["videoId": videoId, "name": m.name]) ?? NSNull()
        return ["runtime": m.runtime.map { $0 as Any } ?? NSNull(), "audioLanguage": store.settings["audioLanguage"] ?? NSNull(),
                "want": want, "dolbyVision": false, "httpOnly": true, "noTrueHd": true]
    }

    private nonisolated static func rank(_ streams: [JSON], _ options: JSON, _ autoPlay: JSON) -> [JSON] {
        (Core.call("rank", ["streams": streams, "settings": autoPlay, "options": options]) as? [JSON]) ?? []
    }

    private func ready() -> Bool {
        let top = ranked.first
        let args: JSON = ["loading": pending > 0, "count": ranked.count, "waitedMs": firstAt.map { Date().timeIntervalSince($0) * 1000 } ?? 0,
                          "topQuality": top?["quality"] ?? NSNull(), "settings": autoPlay]
        return (Core.call("autoplayReady", args) as? Bool) ?? (pending == 0 && !ranked.isEmpty)
    }

    private func publish() {
        guard let m = meta else { return }
        store.sources = Playback.parsed(m.type + "/" + m.id + "/" + videoId, streams, ranked, loading: pending > 0)
    }

    /// The list as the source screens read it (Sources).
    private nonisolated static func parsed(_ key: String, _ streams: [JSON], _ ranked: [JSON], loading: Bool) -> Sources {
        let list: [JSON] = streams.map { x in
            ["addon": x["addonName"] ?? NSNull(), "name": x["name"] ?? NSNull(), "description": x["description"] ?? x["title"] ?? NSNull(),
             "href": x["url"] ?? "", "url": x["url"] ?? ""]
        }
        return Sources.parse(["key": key, "loading": loading, "streams": list, "ranked": ranked])
    }

    private func decide() {
        guard !ranked.isEmpty else {
            fail("No source matches your auto-play settings.")
            return
        }
        trying = ranked
        start(0)
    }

    // MARK: - the player

    private func start(_ i: Int) {
        guard let shell = host.shell(), let list = trying, i < list.count else {
            fail("No more sources to try.")
            return
        }
        index = i
        attempt += 1
        started = false
        finished = false
        let c = list[i]
        let url = jstr(c, "link") ?? ""
        let q = jstr(c, "quality")
        host.status("starting", "Starting" + (q.map { " in " + ($0 == "2160p" ? "4K" : $0) } ?? "") + "…")
        let from = resumeAt()
        clog("starting source \(i + 1)/\(list.count)\(q.map { " " + $0 } ?? "")\(from > 0 ? " from \(Int(from))s" : "")", area: "play")
        startedFrom = from
        startedAt = Date()
        if !following {
            following = true
            for p in ["time-pos", "duration", "pause", "paused-for-cache", "aid", "sid", "track-list", "video-params"] {
                shell.handle(method: "mpv-observe-prop", params: p)
            }
        }
        var cmd: [Any] = ["loadfile", url, "replace"]
        if from > 1 { cmd.append("start=\(from)") }
        shell.handle(method: "mpv-command", params: cmd)
        let at = attempt
        let timeout = jint(autoPlay, "startupTimeoutSeconds") ?? 30
        if picking, timeout > 0 {
            Task {
                try? await Task.sleep(nanoseconds: UInt64(timeout) * 1_000_000_000)
                if attempt == at, !started, active { skip("This source did not start within \(timeout)s.") }
            }
        }
        // Addon subtitles are not added up front: VLC opens every added file, which made starting and seeking slow.
    }

    /// Where to start: the library's spot for this episode, unless it was nearly over.
    private func resumeAt() -> Double {
        guard let m = meta, let st = engine.item(m.id)?["state"] as? JSON, jstr(st, "video_id") == videoId else { return 0 }
        let off = jdouble(st, "timeOffset") ?? 0, dur = jdouble(st, "duration") ?? 0
        if off <= 0 || (dur > 0 && off > dur * 0.9) { return 0 }
        return off / 1000
    }

    private func skip(_ reason: String) {
        guard let list = trying else { return }
        let next = index + 1 < list.count ? list[index + 1] : nil
        guard let r = Core.call("autoplayNext", ["reason": reason, "index": index, "total": list.count, "quality": next?["quality"] ?? NSNull()]) as? JSON else {
            fail(reason)
            return
        }
        let message = jstr(r, "message") ?? reason
        clog(message, "W", area: "play")
        guard picking, let n = jint(r, "next") else {
            fail(message)
            return
        }
        host.toast(message)
        start(n)
    }

    private func fail(_ message: String) {
        failed = true
        clog("play failed: \(message)", "W", area: "play")
        host.status("failed", message)
    }

    /// What VLC reports (mpv-prop-change {name, data}, mpv-event-ended {reason, error}).
    func signal(_ name: String, _ arg: Any) {
        guard active, let a = arg as? JSON else { return }
        if name == "mpv-prop-change" {
            let prop = jstr(a, "name")
            if prop == "time-pos", let t = (a["data"] as? NSNumber)?.doubleValue {
                if !started, t > startedFrom + 30, Date().timeIntervalSince(startedAt) < 3 { return }
                if !started, t > 0 {
                    started = true
                    failed = false // it was only slow
                    host.started()
                }
                time = t
                if started, duration > 0 {
                    progressed = true
                    if Date().timeIntervalSince(savedAt) >= Playback.saveEvery { save(stopping: false) }
                }
            } else if prop == "duration", let d = (a["data"] as? NSNumber)?.doubleValue {
                duration = d
            } else if prop == "video-params", let v = a["data"] as? JSON, picking, let list = trying, index >= 0, index < list.count {
                let why = Core.call("autoplayTooSmall", ["quality": list[index]["quality"] ?? NSNull(), "width": jdouble(v, "dw") ?? jdouble(v, "w") ?? 0,
                                                         "height": jdouble(v, "dh") ?? jdouble(v, "h") ?? 0, "settings": autoPlay])
                if let w = why as? String { skip(w) }
            }
        } else if name == "mpv-event-ended" {
            let err = a["error"] as? JSON
            if let e = err, jbool(e, "critical") == true, !started, jbool(autoPlay, "skipOnError") ?? true {
                skip(jstr(e, "message") ?? "This source failed to play.")
            } else if jstr(a, "reason") == "eof" {
                save(stopping: true)
                finished = true
            } else if err != nil {
                failed = !started
                save(stopping: true)
                finished = true
            }
        }
    }

    private func save(stopping: Bool) {
        savedAt = Date()
        guard let m = meta else { return }
        let videos: [JSON] = m.videos.map { v in ["id": v.id, "season": v.season, "episode": v.episode, "released": v.released.map { $0 as Any } ?? NSNull()] }
        guard var item = engine.progress(Store.preview(m), videos, videoId, timeMs: time * 1000, durationMs: duration * 1000) else { return }
        if stopping {
            let next = nextVideoId()
            item = (Core.call("libraryStopped", ["item": item, "nextVideoId": next.map { $0 as Any } ?? NSNull(), "progressed": progressed, "failed": failed]) as? JSON) ?? item
        }
        Task { await engine.put(item) }
    }

    private func nextVideoId() -> String? {
        guard let m = meta, let i = m.videos.firstIndex(where: { $0.id == videoId }), i + 1 < m.videos.count else { return nil }
        return m.videos[i + 1].id
    }

    /// The video plays, but none of its sound can (Dolby TrueHD, which VLC for iPhone comes without): auto-play goes on
    /// to the next source. False when there is none, or the viewer picked this source.
    func noSound(_ reason: String) -> Bool {
        guard active, picking, let list = trying, index >= 0, index + 1 < list.count else { return false }
        skip(reason)
        return true
    }

    /// The viewer moved the spot (Codio's own controls).
    func seeked(_ seconds: Double) {
        guard active, started, let m = meta, let it = engine.item(m.id) else { return }
        time = seconds
        let r = Core.call("librarySeek", ["item": it, "time": seconds * 1000, "duration": duration * 1000, "now": Date().timeIntervalSince1970 * 1000]) as? JSON
        Task { await engine.put(r) }
    }

    /// Leaving the player or the loading screen: the spot is saved and the player stops.
    func stop(save keep: Bool) {
        guard active else { return }
        if keep, started, !finished { save(stopping: true) }
        active = false
        attempt += 1
        host.shell()?.handle(method: "mpv-command", params: ["stop"])
    }
}
