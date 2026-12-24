import Foundation

// Podcasts (in Music): shows are found with Apple's free podcast directory (iTunes Search, no key), episodes come
// straight from each show's public RSS feed. An episode is a MusicTrack whose id starts with "podcast:" and whose
// streamURL is the episode's audio, so the music player, the mini player and downloads take it as it is. No addon, no
// debrid. Followed shows and listening progress stay on this iPhone. The rules (directory links, reading feeds, what's
// new, progress) are in Codio's shared core, core/src/podcast.rs, the same on every app (DESIGN.md "Podcasts").

struct PodcastShow: Codable, Hashable, Identifiable {
    /// Apple's id for the show.
    var id: String
    var title: String
    var author: String
    var artworkURL: String?
    var feedURL: String?
    var about: String?

    static func == (a: PodcastShow, b: PodcastShow) -> Bool { a.id == b.id }
    func hash(into h: inout Hasher) { h.combine(id) }
}

struct PodcastEpisode: Codable {
    var track: MusicTrack
    var date: Date?
    var notes: String?
}

struct PodcastFeed: Codable {
    var show: PodcastShow
    var episodes: [PodcastEpisode]
}

extension MusicTrack {
    var isPodcast: Bool { id.hasPrefix("podcast:") }
}

enum PodcastNet {
    static var itunes = "https://itunes.apple.com"
    static var charts = "https://rss.applemarketingtools.com"
    /// At most this much of a feed is read (the newest episodes come first in nearly every feed).
    static let maxFeedBytes = 16 * 1024 * 1024

    static var country: String {
        let c = (Locale.current.region?.identifier ?? "US").lowercased()
        return c.range(of: "^[a-z]{2}$", options: .regularExpression) != nil ? c : "us"
    }

    /// This iPhone's time zone, as minutes east of UTC (for "Nov 28" labels).
    static var tzOffset: Int { TimeZone.current.secondsFromGMT() / 60 }

    // The links, the reading of Apple's answers and of the feeds are in Codio's shared core (core/src/podcast.rs).

    private static func url(_ args: JSON) -> Any? {
        var a = args
        a["country"] = country
        a["itunes"] = itunes
        a["charts"] = charts
        return Core.call("podcastUrls", a)
    }

    private static func shows(_ list: Any?) -> [PodcastShow] {
        ((list as? [Any]) ?? []).compactMap { o -> PodcastShow? in
            guard let o = o as? JSON, let id = mstr(o["id"]) else { return nil }
            return PodcastShow(id: id, title: mstr(o["title"]) ?? "", author: mstr(o["author"]) ?? "", artworkURL: mstr(o["artworkURL"]),
                               feedURL: mstr(o["feedURL"]), about: mstr(o["about"]))
        }
    }

    private static func json(_ s: PodcastShow) -> JSON {
        ["id": s.id, "title": s.title, "author": s.author, "artworkURL": s.artworkURL.map { $0 as Any } ?? NSNull(),
         "feedURL": s.feedURL.map { $0 as Any } ?? NSNull()]
    }

    /// Shows matching the words (Apple's podcast directory). nil = couldn't ask.
    static func search(_ q: String) async -> [PodcastShow]? {
        guard let link = url(["kind": "search", "q": q]) as? String else { return nil }
        let r = await MusicNet.metadata(link, ttl: MusicNet.day, server: "itunes", gap: 0)
        guard r.status == 200, let answer = r.json else { return nil }
        return shows(Core.call("podcastShows", ["answer": answer]))
    }

    /// Shows by Apple id, in one call, in the order asked.
    static func lookup(_ ids: [String]) async -> [PodcastShow] {
        guard !ids.isEmpty, let link = url(["kind": "lookup", "ids": ids]) as? String else { return [] }
        let r = await MusicNet.metadata(link, ttl: 7 * MusicNet.day, server: "itunes", gap: 0)
        guard let answer = r.json else { return [] }
        return shows(Core.call("podcastShows", ["answer": answer, "ids": ids]))
    }

    /// Apple's top podcasts for this country (falls back to the older chart, then the US).
    static func top() async -> [PodcastShow] {
        for chart in ((url(["kind": "top"]) as? [Any]) ?? []).compactMap({ $0 as? JSON }) {
            guard let link = mstr(chart["url"]) else { continue }
            let old = (chart["old"] as? Bool) ?? false
            let r = await MusicNet.metadata(link, ttl: 6 * 3600, server: old ? "itunes" : "charts", gap: 0)
            guard let answer = r.json else { continue }
            let ids = ((Core.call("podcastChartIds", ["answer": answer]) as? [Any]) ?? []).compactMap { $0 as? String }
            if ids.isEmpty { continue }
            let found = await lookup(ids)
            if !found.isEmpty { return found }
        }
        return []
    }

    // MARK: feeds

    private static var memory: [String: (at: Date, feed: PodcastFeed)] = [:]
    private static let lock = NSLock()

    /// A show's feed: kept an hour (fresh = read it again now). Without a connection the last copy is used.
    static func feed(_ given: PodcastShow, fresh: Bool = false) async -> PodcastFeed? {
        var s = given
        if s.feedURL == nil, let found = await lookup([s.id]).first { s.feedURL = found.feedURL }
        guard let link = s.feedURL else { return nil }
        let key = "podcast-feed:" + link
        if !fresh {
            lock.lock()
            let m = memory[key]
            lock.unlock()
            if let m, Date().timeIntervalSince(m.at) < 3600 { return m.feed }
            if let d = MusicNet.readCache(key, ttl: 3600), let f = try? JSONDecoder().decode(PodcastFeed.self, from: d) { return keep(key, f) }
        }
        if let f = await read(s) {
            if let d = try? JSONEncoder().encode(f) { MusicNet.writeCache(key, d) }
            return keep(key, f)
        }
        if let d = MusicNet.readCache(key, ttl: .greatestFiniteMagnitude), let f = try? JSONDecoder().decode(PodcastFeed.self, from: d) { return keep(key, f) }
        return nil
    }

    private static func keep(_ key: String, _ f: PodcastFeed) -> PodcastFeed {
        lock.lock()
        memory[key] = (Date(), f)
        lock.unlock()
        Task { @MainActor in PodcastStore.shared.learn(f) }
        return f
    }

    private static func read(_ s: PodcastShow) async -> PodcastFeed? {
        guard let link = s.feedURL, let u = URL(string: link) else { return nil }
        var request = URLRequest(url: u)
        request.timeoutInterval = 25
        request.setValue(MusicNet.agent, forHTTPHeaderField: "User-Agent")
        request.setValue("application/rss+xml, application/xml, text/xml, */*", forHTTPHeaderField: "Accept")
        guard let (data, response) = try? await MusicNet.session.data(for: request),
              (response as? HTTPURLResponse)?.statusCode == 200 else { return nil }
        return parse(data.count > maxFeedBytes ? data.prefix(maxFeedBytes) : data, show: s)
    }

    static func parse(_ data: Data, show: PodcastShow) -> PodcastFeed? {
        let args: JSON = ["base64": data.base64EncodedString(), "show": json(show),
                          "now": Date().timeIntervalSince1970 * 1000, "tzOffsetMinutes": tzOffset]
        guard let r = Core.call("podcastFeed", args) as? JSON else { return nil }
        var s = shows([r["show"] ?? NSNull()]).first ?? show
        s.id = show.id
        if s.feedURL == nil { s.feedURL = show.feedURL }
        let episodes = ((r["episodes"] as? [Any]) ?? []).compactMap { o -> PodcastEpisode? in
            guard let e = o as? JSON, let id = mstr(e["id"]), let audio = mstr(e["streamURL"]) else { return nil }
            let ms = mint(e["durationMs"]) ?? 0
            let date = ((e["date"] as? NSNumber)?.doubleValue).flatMap { $0 > 0 ? Date(timeIntervalSince1970: $0 / 1000) : nil }
            let t = MusicTrack(id: id, title: mstr(e["title"]) ?? "Episode", artist: mstr(e["artist"]) ?? s.title, album: mstr(e["album"]),
                               durationMs: ms > 0 ? ms : nil, artworkURL: mstr(e["artworkURL"]) ?? s.artworkURL,
                               isrc: nil, mbid: nil, artistMbid: nil, addon: nil, streamURL: audio)
            return PodcastEpisode(track: t, date: date, notes: mstr(e["notes"]))
        }
        return PodcastFeed(show: s, episodes: episodes)
    }
}

/// Shows you follow and where you are in each episode, kept on this iPhone.
@MainActor
final class PodcastStore: ObservableObject {
    static let shared = PodcastStore()

    struct Progress: Codable {
        var position: Double
        var duration: Double
        var done: Bool
        var at: Date
        var track: MusicTrack
    }

    @Published private(set) var follows: [PodcastShow] = []
    @Published private(set) var progress: [String: Progress] = [:]
    /// Episode dates, notes and shows seen this run (from feeds).
    private(set) var dates: [String: Date] = [:]
    private(set) var notes: [String: String] = [:]
    private(set) var shows: [String: PodcastShow] = [:]
    private let followsKey = "podcast_follows_v1", progressKey = "podcast_progress_v1"
    private var lastSave = Date.distantPast

    init() {
        if let d = UserDefaults.standard.data(forKey: followsKey), let l = try? JSONDecoder().decode([PodcastShow].self, from: d) { follows = l }
        if let d = UserDefaults.standard.data(forKey: progressKey), let p = try? JSONDecoder().decode([String: Progress].self, from: d) { progress = p }
    }

    func learn(_ f: PodcastFeed) {
        for e in f.episodes {
            if let d = e.date { dates[e.track.id] = d }
            if let n = e.notes { notes[e.track.id] = n }
            shows[e.track.id] = f.show
        }
    }

    // MARK: following

    func isFollowed(_ s: PodcastShow) -> Bool { follows.contains { $0.id == s.id } }

    func setFollowed(_ s: PodcastShow, _ on: Bool) {
        follows.removeAll { $0.id == s.id }
        if on {
            var kept = s
            kept.about = nil
            follows.insert(kept, at: 0)
        }
        if let d = try? JSONEncoder().encode(follows) { UserDefaults.standard.set(d, forKey: followsKey) }
    }

    /// The newest episodes of the shows you follow (from the last 60 days, up to 3 a show), newest first.
    func newEpisodes() async -> [MusicTrack] {
        let list = follows
        let found = await withTaskGroup(of: [PodcastEpisode].self, returning: [[PodcastEpisode]].self) { group in
            for s in list {
                group.addTask {
                    let f = await PodcastNet.feed(s)
                    return Array((f?.episodes ?? []).prefix(3))
                }
            }
            var all: [[PodcastEpisode]] = []
            for await x in group { all.append(x) }
            return all
        }
        var byId: [String: MusicTrack] = [:]
        let feeds: [Any] = found.map { eps in
            eps.map { e -> Any in
                byId[e.track.id] = e.track
                return ["id": e.track.id, "date": (e.date?.timeIntervalSince1970 ?? 0) * 1000] as JSON
            }
        }
        let picked = (Core.call("podcastNewEpisodes", ["feeds": feeds, "now": Date().timeIntervalSince1970 * 1000]) as? [Any]) ?? []
        return picked.compactMap { mstr(($0 as? JSON)?["id"]).flatMap { byId[$0] } }
    }

    // MARK: progress (rules in core/src/podcast.rs)

    private func entry(_ p: Progress?) -> Any {
        guard let p else { return NSNull() }
        return ["p": p.position, "d": p.duration, "done": p.done, "at": p.at.timeIntervalSince1970 * 1000] as JSON
    }

    /// {fraction, played, resumeAt, started, line} for this episode.
    private func state(_ t: MusicTrack) -> JSON {
        (Core.call("podcastProgress", ["entry": entry(progress[t.id]), "durationMs": t.durationMs ?? 0,
                                        "album": t.album.map { $0 as Any } ?? NSNull()]) as? JSON) ?? [:]
    }

    /// 0...1 of the episode heard, nil when never started.
    func fraction(_ t: MusicTrack) -> Double? {
        guard progress[t.id] != nil else { return nil }
        return (state(t)["fraction"] as? NSNumber)?.doubleValue
    }

    func isPlayed(_ t: MusicTrack) -> Bool { progress[t.id]?.done ?? false }

    /// Where to start: the saved place, unless it is at the very start or the end.
    func resumeAt(_ t: MusicTrack) -> Double {
        guard progress[t.id] != nil else { return 0 }
        return (state(t)["resumeAt"] as? NSNumber)?.doubleValue ?? 0
    }

    private func makeProgress(_ e: Any?, _ t: MusicTrack) -> Progress? {
        guard let e = e as? JSON else { return nil }
        return Progress(position: (e["p"] as? NSNumber)?.doubleValue ?? 0, duration: (e["d"] as? NSNumber)?.doubleValue ?? 0,
                        done: (e["done"] as? Bool) ?? false, at: Date(), track: t)
    }

    /// Called while playing; written every 10 seconds (or now). Near the end counts as finished.
    func heard(_ t: MusicTrack, position: Double, duration: Double, now: Bool = false) {
        guard t.isPodcast, position >= 1, position.isFinite else { return }
        if !now && Date().timeIntervalSince(lastSave) < 10 { return }
        lastSave = Date()
        let e = Core.call("podcastHeard", ["entry": entry(progress[t.id]), "position": position, "duration": duration.isFinite ? duration : 0,
                                           "now": Date().timeIntervalSince1970 * 1000])
        guard let p = makeProgress(e, t) else { return }
        progress[t.id] = p
        save()
    }

    func setPlayed(_ t: MusicTrack, _ played: Bool) {
        guard t.isPodcast else { return }
        let e = Core.call("podcastSetPlayed", ["played": played, "durationMs": t.durationMs ?? 0, "now": Date().timeIntervalSince1970 * 1000])
        guard let p = makeProgress(e, t) else { return }
        progress[t.id] = p
        save()
    }

    private func list() -> JSON {
        var all: JSON = [:]
        for (k, p) in progress { all[k] = entry(p) }
        return (Core.call("podcastProgressList", ["progress": all]) as? JSON) ?? [:]
    }

    /// Episodes you started and haven't finished, the latest first.
    var inProgress: [MusicTrack] {
        ((list()["inProgress"] as? [Any]) ?? []).compactMap { ($0 as? String).flatMap { progress[$0]?.track } }
    }

    private func save() {
        if progress.count > 500 {
            for k in (list()["drop"] as? [Any]) ?? [] { if let k = k as? String { progress[k] = nil } }
        }
        if let d = try? JSONEncoder().encode(progress) { UserDefaults.standard.set(d, forKey: progressKey) }
    }

    /// "Nov 28 · 42 min · 12 min left" (or "· Played").
    func line(_ t: MusicTrack) -> String {
        mstr(state(t)["line"]) ?? (t.album ?? "")
    }
}
