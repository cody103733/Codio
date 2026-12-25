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
        /// Another source takes over in the middle of the video: the loading screen covers the player until started().
        var switching: (String) -> Void = { _ in }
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

    // While it plays: a source that dies, internet that is too slow, a better match (rules in core/src/watch.rs).
    private static let watchEvery: UInt64 = 2_000_000_000
    /// What the internet managed last time it was too slow (0: no such trouble), kept for an hour, for the next videos too.
    private static var capMbps = 0.0
    private static var capAt = Date.distantPast
    private static var cap: Double { Date().timeIntervalSince(capAt) < 3600 ? capMbps : 0 }
    private var watchState: Any = NSNull()
    private var watchedAt = Date()
    /// The playing source is what the settings ask for.
    private var ideal = false
    /// Sources are being asked or checked for a switch.
    private var looking = false
    private var paused = false
    private var playingUrl = ""
    /// Where the next source starts, when it takes over from one that played (nil: the library's spot).
    private var spot: Double?
    /// Addresses that didn't play, for this movie/episode.
    private var bad: Set<String> = []
    private var width = 0.0, height = 0.0
    private var tracks: [JSON] = []
    private var aid: Any = NSNull(), sid: Any = NSNull()
    /// The sound and subtitles that were on, to find again in the next source.
    private var keepTracks: JSON?
    /// The addon subtitles that were on, for the next source of the same video.
    private var keepSubs: AddonSubs.Row?
    /// The viewer picked sound or subtitles in this file: what was remembered no longer counts.
    private var pickedSound = false, pickedSubs = false
    /// The addons' subtitles for the video that plays.
    let subs = AddonSubs()

    init(store: Store, engine: NativeEngine, host: Host) {
        self.store = store
        self.engine = engine
        self.host = host
        subs.video = AddonSubs.Video(
            request: { [weak self] in
                guard let self = self, let m = self.meta else { return [:] }
                let playing = self.streams.first { jstr($0, "url") == self.playingUrl }
                return ["addons": self.addons, "type": m.type, "id": self.videoId, "stream": playing.map { $0 as Any } ?? NSNull()]
            },
            languages: { [weak self] in
                guard let self = self else { return [:] }
                return ["saved": self.remembered.map { $0 as Any } ?? NSNull(), "settings": self.store.settings]
            },
            add: { [weak self] url in self?.host.shell()?.handle(method: "mpv-command", params: ["sub-add", url]) },
            select: { [weak self] id in self?.setTrack("sid", id) },
            chosen: { [weak self] row in
                self?.pickedSubs = true
                self?.remember("sid", nil, row)
            },
            toast: { [weak self] text in self?.host.toast(text) })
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
            forget()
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
        subs.reset()
        autoPlay = settings()
        streams = []
        ranked = []
        trying = nil
        index = -1
        firstAt = nil
        started = false; progressed = false; failed = false
        time = 0; duration = 0
        forget()
        fetch(session)
        if !m.full { Task { await store.loadMeta(m) } }
    }

    private func forget() {
        spot = nil
        bad = []
        keepTracks = nil
        keepSubs = nil
        looking = false
    }

    func settings() -> JSON {
        var s = (Core.call("autoplaySettings", ["saved": engine.autoPlay, "tv": false, "tv4k": false]) as? JSON) ?? [:]
        // The internet was too slow a moment ago: files above what it managed are tried last, for now.
        let limit = jdouble(s, "maxBitrateMbps") ?? 0, cap = Playback.cap
        if cap > 0, jbool(s, "switchBetter") ?? true, limit <= 0 || cap < limit { s["maxBitrateMbps"] = cap }
        return s
    }

    private func playTarget(_ m: Meta) -> JSON {
        store.playTarget(m) ?? ["wait": !m.full]
    }

    private var addons: [Any] { (store.profile["addons"] as? [Any]) ?? [] }

    // MARK: - sources

    private func fetch(_ s: Int) {
        guard let m = meta else { return }
        let reqs = requests(m, videoId)
        // Addons that don't answer lately (AddonHealth) aren't waited for; what they send after all still counts.
        let plan = AddonHealth.shared.plan(reqs.map { jstr($0, "url") ?? "" }, must: true)
        pending = plan.filter { $0 == .ask }.count
        publish()
        if reqs.isEmpty {
            if active { fail("None of your addons has sources for this.") }
            return
        }
        for (r, p) in zip(reqs, plan) where p != .skip {
            Task {
                let got = await ask(r, now: p == .check)
                guard s == session else { return }
                if p == .ask { pending -= 1 }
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
    /// now: past the HTTP cache, what the addon says at this moment.
    private func ask(_ r: JSON, now: Bool = false) async -> [JSON] {
        do {
            let answer = try await Net.addon(jstr(r, "url") ?? "", now: now)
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
        let all = requests(m, vid)
        let plan = AddonHealth.shared.plan(all.map { jstr($0, "url") ?? "" }, must: true)
        let reqs = zip(all, plan).filter { $0.1 == .ask }.map { $0.0 }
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
        playingUrl = url
        let q = jstr(c, "quality")
        host.status("starting", "Starting" + (q.map { " in " + ($0 == "2160p" ? "4K" : $0) } ?? "") + "…")
        let from = spot ?? resumeAt()
        looking = false
        ideal = false
        paused = false
        width = 0; height = 0
        tracks = []
        subs.newFile()
        pickedSound = false
        pickedSubs = false
        watchState = NSNull()
        watchedAt = Date()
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
        watch(at)
        let timeout = jint(autoPlay, "startupTimeoutSeconds") ?? 30
        if picking, timeout > 0 {
            Task {
                try? await Task.sleep(nanoseconds: UInt64(timeout) * 1_000_000_000)
                if attempt == at, !started, active { skip("This source did not start within \(timeout)s.") }
            }
        }
        // Addon subtitles are only added once picked (AddonSubs): VLC opens every added file, which made starting and
        // seeking slow.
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
        bad.insert(playingUrl)
        if started, time > 0 { leaveSpot() }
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

    // MARK: - while it plays

    /// Another source goes on from here, with the same sound and subtitles.
    private func leaveSpot() {
        spot = time
        keepTracks = ["before": tracks, "aid": aid, "sid": sid]
        keepSubs = subs.current((sid as? NSNumber)?.intValue ?? -1)
        if progressed, !finished { save(stopping: false) }
    }

    /// Asks the core every 2 seconds how the source is doing, for as long as this source plays.
    private func watch(_ at: Int) {
        Task {
            while true {
                try? await Task.sleep(nanoseconds: Playback.watchEvery)
                guard attempt == at, active, !finished else { return }
                if started, !looking { look() } else { watchedAt = Date() }
            }
        }
    }

    private func look() {
        let now = Date()
        let r = Core.call("sourceWatch", ["state": watchState, "dtMs": now.timeIntervalSince(watchedAt) * 1000, "time": time, "duration": duration,
                                          "paused": paused, "picked": !picking, "ideal": ideal, "settings": autoPlay]) as? JSON
        watchedAt = now
        guard let r = r else { return }
        watchState = r["state"] ?? NSNull()
        let message = jstr(r, "message")
        switch jstr(r, "do") {
        case "lost": _ = lost(message ?? "This source stopped.", ended: false)
        case "slow": change("lighter", askAddons: false, message)
        case "have": change("better", askAddons: false, nil)
        case "ask": change("better", askAddons: true, nil)
        default: if let m = message { host.toast(m) }
        }
    }

    /// Looks for a better match or a lighter file (mode), asking the addons again first when told to. A source that
    /// really answers takes over at the same spot; the one playing now stays next in line in case the new one fails.
    private func change(_ mode: String, askAddons: Bool, _ message: String?) {
        guard let m = meta else { return }
        looking = true
        let at = attempt, vid = videoId, url = playingUrl, have = streams
        var args: JSON = ["mode": mode, "width": width, "height": height, "failed": Array(bad), "capMbps": Playback.cap,
                          "settings": autoPlay, "options": rankOptions(m, vid)]
        Task {
            var list = have
            if askAddons {
                list = []
                for r in requests(m, vid) where AddonHealth.shared.worthWaiting(jstr(r, "url") ?? "", must: false) { list += await ask(r, now: true) }
                guard attempt == at, active else { return }
            }
            let all = list
            args["playing"] = have.first(where: { jstr($0, "url") == url }).map { $0 as Any } ?? NSNull()
            args["streams"] = all
            let request = args
            let answer = await Task.detached(priority: .utility) { Core.call("sourceSwitch", request) as? JSON }.value
            let pick = answer?["pick"] as? JSON
            var ok = false
            if let p = pick { ok = await Playback.answers(jstr(p, "link") ?? "") }
            guard attempt == at, active else { return }
            looking = false
            guard let r = answer, started, !finished else { return }
            ideal = jbool(r, "ideal") ?? false
            if mode == "lighter", let cap = jdouble(r, "capMbps") {
                Playback.capMbps = cap
                Playback.capAt = Date()
            }
            if askAddons {
                let known = Set(streams.compactMap { jstr($0, "url") })
                streams += all.filter { !known.contains(jstr($0, "url") ?? "") }
            }
            if let p = pick, !ok { bad.insert(jstr(p, "link") ?? "") }
            let q = pick.flatMap { jstr($0, "quality") }
            clog("\(mode) source: \(ok ? "moving to \(q ?? "?")" : ideal ? "this one is what was asked for" : "none")", area: "play")
            // Paused meanwhile: a video never starts by itself, the next look finds it again.
            guard ok, let to = pick, !paused else { return }
            var next = [to]
            if let l = trying, index >= 0, index < l.count { next.append(l[index]) }
            next += (r["rest"] as? [JSON]) ?? []
            leaveSpot()
            trying = next
            host.switching("Switching source…")
            host.toast(message ?? "Found a better source\(q.map { " (" + ($0 == "2160p" ? "4K" : $0) + ")" } ?? ""). Switching.")
            start(0)
        }
    }

    /// Does this address give a video right now? Only its first bytes are asked for.
    private nonisolated static func answers(_ url: String) async -> Bool {
        guard let u = URL(string: url) else { return false }
        var req = URLRequest(url: u, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 8)
        req.setValue("bytes=0-1", forHTTPHeaderField: "Range")
        // bytes(for:) hands over the headers without reading a server's whole file when it ignores the range.
        guard let (bytes, response) = try? await Net.session.bytes(for: req), let h = response as? HTTPURLResponse else { return false }
        bytes.task.cancel()
        var total = 0.0
        if let range = h.value(forHTTPHeaderField: "Content-Range") {
            total = range.split(separator: "/").last.flatMap { Double($0) } ?? 0
        } else if h.statusCode == 200 {
            total = Double(max(0, h.expectedContentLength))
        }
        let args: JSON = ["status": h.statusCode, "type": h.value(forHTTPHeaderField: "Content-Type") ?? "", "total": total]
        return Core.call("sourceProbe", args) as? Bool ?? false
    }

    /// The source stopped in the middle: the next one that answers goes on from the same spot. `ended`: VLC gave up
    /// (then the same address is tried again first, its link may only have dropped); otherwise the picture stands
    /// still, and nothing changes until another source answers (the internet itself may be gone for a moment).
    private func lost(_ reason: String, ended: Bool) -> Bool {
        guard let all = trying, ended || !looking, jbool(autoPlay, "skipOnError") ?? true else { return false }
        var list: [JSON] = []
        if ended, index >= 0, index < all.count, Date().timeIntervalSince(startedAt) > 60 { list.append(all[index]) }
        if picking, index + 1 < all.count { list += all[(index + 1)...] }
        guard !list.isEmpty else { return false }
        clog("\(reason) At \(Int(time)) s, \(list.count) to try.", "W", area: "play")
        if ended {
            leaveSpot()
            attempt += 1
            started = false
            host.switching("This source stopped. Reconnecting…")
        }
        looking = true
        let at = attempt, stoodAt = time, sources = list
        Task {
            var found: Int?
            for round in 0..<(ended ? 5 : 1) where found == nil {
                if round > 0 { try? await Task.sleep(nanoseconds: 4_000_000_000) }
                for (i, s) in sources.enumerated() {
                    guard attempt == at, active else { return }
                    if await Playback.answers(jstr(s, "link") ?? "") {
                        found = i
                        break
                    }
                }
            }
            guard attempt == at, active else { return }
            looking = false
            guard let n = found else {
                if ended { fail("This source stopped, and no other one answers. Check your internet connection.") }
                return
            }
            if !ended {
                // It came back by itself, or the viewer paused it.
                if paused || abs(time - stoodAt) > 0.5 { return }
                bad.insert(playingUrl)
                leaveSpot()
                host.switching("Switching source…")
            }
            trying = Array(sources[n...])
            if jstr(sources[n], "link") != playingUrl { host.toast(reason + " Moving to another one.") }
            start(0)
        }
        return true
    }

    /// The sound and subtitles go on as they were: from the source before this one, or else as they were last picked for
    /// this show or movie. The file's own tracks are known a moment after it starts.
    private func sameTracks() {
        let keep = keepTracks, addon = keepSubs
        keepTracks = nil
        keepSubs = nil
        let at = attempt
        Task {
            try? await Task.sleep(nanoseconds: 1_500_000_000)
            guard attempt == at, active else { return }
            guard var k = keep else {
                recall(at)
                return
            }
            k["after"] = tracks
            guard let r = Core.call("matchTracks", k) as? JSON else { return }
            if !pickedSound { setTrack("aid", r["aid"]) }
            if pickedSubs { return }
            if let row = addon { subs.play(row) } else { setTrack("sid", r["sid"]) }
        }
    }

    /// What was picked for this show, or Settings' Automatic subtitles, in this file (core/src/tracks.rs); the addons are asked when the file doesn't have it.
    private func recall(_ at: Int) {
        let auto = store.subsAuto
        guard remembered != nil || auto else { return }
        let saved: Any = remembered.map { $0 as Any } ?? NSNull()
        // A track VLC can't play here is no match.
        let usable = tracks.filter { !(jstr($0, "title") ?? "").hasSuffix(VlcShell.noSoundNote) }
        let rows: Any = subs.rows.map { $0.map { $0.json } as Any } ?? NSNull()
        guard let r = Core.call("recallTracks", ["saved": saved, "tracks": usable, "aid": aid, "rows": rows, "auto": auto, "settings": store.settings] as JSON) as? JSON else { return }
        if !pickedSound { setTrack("aid", r["aid"]) }
        if pickedSubs { return }
        setTrack("sid", r["sid"])
        if let add = r["add"] as? JSON {
            if let row = subs.rows?.first(where: { $0.url == jstr(add, "url") }) { subs.play(row) }
        } else if jbool(r, "ask") == true {
            subs.load { [weak self] in
                guard let self = self, self.attempt == at, self.active else { return }
                self.recall(at)
            }
        }
    }

    /// Turns a track on ("no": subtitles off); null leaves things as they are. Counts as the viewer's pick: it was.
    private func setTrack(_ kind: String, _ id: Any?) {
        guard let shell = host.shell(), let id = id, !(id is NSNull) else { return }
        let now = kind == "aid" ? aid : sid
        if "\(id)" == "\(now)" || ("\(id)" == "no" && now is NSNull) { return }
        shell.userPickAt = Date()
        if kind == "aid" { shell.audioPicked = true }
        shell.handle(method: "mpv-set-prop", params: [kind, id])
    }

    /// Shows and movies whose sound and subtitles are remembered.
    private static let picksKept = 200
    private var picksKey: String { store.perProfile("track_picks") }

    /// The picks per title: {id: {at, pick}}.
    private var picks: JSON { (UserDefaults.standard.dictionary(forKey: picksKey)) ?? [:] }

    private var remembered: JSON? {
        guard let m = meta, let text = jstr(picks[m.id] as? JSON, "pick") else { return nil }
        return (try? JSONSerialization.jsonObject(with: Data(text.utf8))) as? JSON
    }

    /// The viewer picked sound or subtitles in the player's menu: kind "aid" or "sid", id a track's number or "no".
    func picked(_ kind: String, _ id: Any?) {
        guard active, started else { return }
        if kind == "aid" {
            pickedSound = true
        } else {
            pickedSubs = true
            subs.cancel()
        }
        remember(kind, id as? Int, nil)
    }

    private func remember(_ kind: String, _ id: Int?, _ addon: AddonSubs.Row?) {
        guard let m = meta else { return }
        let args: JSON = ["saved": remembered.map { $0 as Any } ?? NSNull(), "kind": kind, "id": id.map { $0 as Any } ?? NSNull(),
                          "tracks": tracks, "addon": addon.map { $0.json as Any } ?? NSNull()]
        // Kept as text: UserDefaults can't hold JSON's nulls.
        guard let now = Core.call("rememberTracks", args), let data = try? JSONSerialization.data(withJSONObject: now),
              let text = String(data: data, encoding: .utf8) else { return }
        var all = picks
        all[m.id] = ["at": Date().timeIntervalSince1970, "pick": text] as JSON
        if all.count > Playback.picksKept,
           let oldest = all.min(by: { (jdouble($0.value as? JSON, "at") ?? 0) < (jdouble($1.value as? JSON, "at") ?? 0) }) { all[oldest.key] = nil }
        UserDefaults.standard.set(all, forKey: picksKey)
    }

    /// "The end" well before the end: the server cut the file off.
    private var early: Bool { duration > 0 && time > 0 && time < duration - max(60, duration * 0.08) }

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
                    sameTracks()
                }
                time = t
                if started, duration > 0 {
                    progressed = true
                    if Date().timeIntervalSince(savedAt) >= Playback.saveEvery { save(stopping: false) }
                }
            } else if prop == "duration", let d = (a["data"] as? NSNumber)?.doubleValue {
                duration = d
            } else if prop == "pause" {
                paused = (a["data"] as? Bool) ?? false
            } else if prop == "track-list", let l = a["data"] as? [JSON] {
                tracks = l
                subs.tracks(l)
            } else if prop == "aid" {
                aid = (a["data"] as? NSNumber).map { $0 as Any } ?? NSNull()
            } else if prop == "sid" {
                sid = (a["data"] as? NSNumber).map { $0 as Any } ?? NSNull()
            } else if prop == "video-params", let v = a["data"] as? JSON {
                width = jdouble(v, "dw") ?? jdouble(v, "w") ?? 0
                height = jdouble(v, "dh") ?? jdouble(v, "h") ?? 0
                guard picking, let list = trying, index >= 0, index < list.count else { return }
                let why = Core.call("autoplayTooSmall", ["quality": list[index]["quality"] ?? NSNull(), "width": jdouble(v, "dw") ?? jdouble(v, "w") ?? 0,
                                                         "height": jdouble(v, "dh") ?? jdouble(v, "h") ?? 0, "settings": autoPlay])
                if let w = why as? String { skip(w) }
            }
        } else if name == "mpv-event-ended" {
            let err = a["error"] as? JSON
            if let e = err, jbool(e, "critical") == true, !started, jbool(autoPlay, "skipOnError") ?? true {
                skip(jstr(e, "message") ?? "This source failed to play.")
            } else if started, err != nil || early, lost("This source stopped.", ended: true) {
                clog("looking for a source to go on with", area: "play")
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
        guard var item = engine.progress(Store.preview(m), m.videoMarks, videoId, timeMs: time * 1000, durationMs: duration * 1000) else { return }
        if stopping {
            let next = nextVideoId()
            item = (Core.call("libraryStopped", ["item": item, "nextVideoId": next.map { $0 as Any } ?? NSNull(), "progressed": progressed, "failed": failed]) as? JSON) ?? item
        }
        Task { await engine.put(item) }
    }

    private func nextVideoId() -> String? {
        meta?.next(after: videoId)?.id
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
