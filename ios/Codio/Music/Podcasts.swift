import Foundation

// Podcasts (in Music): shows are found with Apple's free podcast directory (iTunes Search, no key), episodes come
// straight from each show's public RSS feed. An episode is a MusicTrack whose id starts with "podcast:" and whose
// streamURL is the episode's audio, so the music player, the mini player and downloads take it as it is. No addon, no
// debrid. Followed shows and listening progress stay on this iPhone. Same rules as the other apps (DESIGN.md "Podcasts",
// android/.../music/Podcasts.java).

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

/// Opens the Podcasts page (a navigation value).
struct PodcastsRef: Hashable {}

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
    static let maxEpisodes = 300

    static var country: String {
        let c = (Locale.current.region?.identifier ?? "US").lowercased()
        return c.range(of: "^[a-z]{2}$", options: .regularExpression) != nil ? c : "us"
    }

    private static func show(_ r: JSON) -> PodcastShow? {
        guard let feed = mstr(r["feedUrl"]), let id = mint(r["collectionId"]), id > 0 else { return nil }
        return PodcastShow(id: String(id), title: mstr(r["collectionName"]) ?? mstr(r["trackName"]) ?? "", author: mstr(r["artistName"]) ?? "",
                           artworkURL: mstr(r["artworkUrl600"]) ?? mstr(r["artworkUrl100"]), feedURL: feed, about: nil)
    }

    /// Shows matching the words (Apple's podcast directory). nil = couldn't ask.
    static func search(_ q: String) async -> [PodcastShow]? {
        let url = "\(itunes)/search?media=podcast&entity=podcast&limit=40&country=\(country)&term=\(menc(q.trimmingCharacters(in: .whitespaces)))"
        let r = await MusicNet.metadata(url, ttl: MusicNet.day, server: "itunes", gap: 0)
        guard r.status == 200 else { return nil }
        return marr((r.json as? JSON)?["results"]).compactMap(show)
    }

    /// Shows by Apple id, in one call, in the order asked.
    static func lookup(_ ids: [String]) async -> [PodcastShow] {
        guard !ids.isEmpty else { return [] }
        let r = await MusicNet.metadata("\(itunes)/lookup?entity=podcast&country=\(country)&id=\(ids.joined(separator: ","))", ttl: 7 * MusicNet.day, server: "itunes", gap: 0)
        var by: [String: PodcastShow] = [:]
        for s in marr((r.json as? JSON)?["results"]).compactMap(show) { by[s.id] = s }
        return ids.compactMap { by[$0] }
    }

    /// Apple's top podcasts for this country (falls back to the US chart).
    static func top() async -> [PodcastShow] {
        for cc in (country == "us" ? ["us"] : [country, "us"]) {
            var ids: [String] = []
            let r = await MusicNet.metadata("\(charts)/api/v2/\(cc)/podcasts/top/50/podcasts.json", ttl: 6 * 3600, server: "charts", gap: 0)
            ids = marr(((r.json as? JSON)?["feed"] as? JSON)?["results"]).compactMap { mstr($0["id"]) }.filter { Int($0) != nil }
            if ids.isEmpty {
                // the older iTunes chart, in case the newer one is down
                let old = await MusicNet.metadata("\(itunes)/\(cc)/rss/toppodcasts/limit=50/json", ttl: 6 * 3600, server: "itunes", gap: 0)
                ids = marr(((old.json as? JSON)?["feed"] as? JSON)?["entry"]).compactMap { e in
                    mstr(((e["id"] as? JSON)?["attributes"] as? JSON)?["im:id"])
                }
            }
            if !ids.isEmpty {
                let found = await lookup(ids)
                if !found.isEmpty { return found }
            }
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
        return parse(data, show: s)
    }

    static func parse(_ data: Data, show: PodcastShow) -> PodcastFeed? {
        let p = FeedParser()
        let x = XMLParser(data: data)
        x.delegate = p
        x.shouldProcessNamespaces = false
        x.parse()
        if p.items.isEmpty && p.channel["title"] == nil { return nil }
        var s = show
        if let t = p.channel["title"].map(clean), !t.isEmpty { s.title = t }
        if let a = p.channel["itunes:author"].map(clean), !a.isEmpty { s.author = a }
        if s.artworkURL == nil { s.artworkURL = p.channel["itunes:image"] ?? p.channel["image"] }
        s.about = plain(p.channel["description"] ?? p.channel["itunes:summary"])
        var out: [PodcastEpisode] = []
        for i in p.items {
            guard let audio = i["audio"], audio.hasPrefix("http") else { continue }
            let guid = (i["guid"] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            let ms = seconds(i["itunes:duration"]) * 1000
            let date = when(i["pubdate"])
            let t = MusicTrack(id: "podcast:" + hash(guid.isEmpty ? audio : guid), title: clean(i["title"] ?? "Episode"), artist: s.title,
                               album: label(date, ms), durationMs: ms > 0 ? ms : nil, artworkURL: i["itunes:image"] ?? s.artworkURL,
                               isrc: nil, mbid: nil, artistMbid: nil, addon: nil, streamURL: audio)
            out.append(PodcastEpisode(track: t, date: date, notes: plain(i["description"] ?? i["itunes:summary"])))
            if out.count >= maxEpisodes { break }
        }
        out.sort { ($0.date ?? .distantPast) > ($1.date ?? .distantPast) }
        return PodcastFeed(show: s, episodes: out)
    }

    /// Reads the parts of an RSS feed Codio uses.
    private final class FeedParser: NSObject, XMLParserDelegate {
        var channel: [String: String] = [:]
        var items: [[String: String]] = []
        private var item: [String: String]?
        private var text = ""
        private var inImage = false

        func parser(_ parser: XMLParser, didStartElement name: String, namespaceURI: String?, qualifiedName: String?, attributes: [String: String] = [:]) {
            let n = name.lowercased()
            text = ""
            if n == "item" || n == "entry" {
                item = [:]
                return
            }
            if items.count >= PodcastNet.maxEpisodes + 20 { parser.abortParsing() }
            if n == "image" { inImage = true }
            if var i = item {
                if n == "enclosure", i["audio"] == nil, let u = attributes["url"] {
                    let type = attributes["type"] ?? ""
                    if type.isEmpty || type.hasPrefix("audio") || type.hasPrefix("video") { i["audio"] = u.trimmingCharacters(in: .whitespaces) }
                } else if n == "itunes:image", let h = attributes["href"] {
                    i["itunes:image"] = h
                }
                item = i
            } else if n == "itunes:image", let h = attributes["href"] {
                channel["itunes:image"] = h
            }
        }

        func parser(_ parser: XMLParser, foundCharacters string: String) { text += string }

        func parser(_ parser: XMLParser, foundCDATA data: Data) { text += String(decoding: data, as: UTF8.self) }

        func parser(_ parser: XMLParser, didEndElement name: String, namespaceURI: String?, qualifiedName: String?) {
            let n = name.lowercased()
            let value = text
            text = ""
            if n == "item" || n == "entry" {
                if let i = item { items.append(i) }
                item = nil
                return
            }
            if n == "image" {
                inImage = false
                return
            }
            if var i = item {
                switch n {
                case "title": if i["title"] == nil { i["title"] = value }
                case "guid", "id": if i["guid"] == nil { i["guid"] = value }
                case "pubdate", "published": if i["pubdate"] == nil { i["pubdate"] = value }
                case "itunes:duration": i["itunes:duration"] = value
                case "description", "content:encoded": if value.count > (i["description"]?.count ?? 0) { i["description"] = value }
                case "itunes:summary": i["itunes:summary"] = value
                default: break
                }
                item = i
            } else if inImage {
                if n == "url", channel["image"] == nil { channel["image"] = value.trimmingCharacters(in: .whitespacesAndNewlines) }
            } else if ["title", "itunes:author", "description", "itunes:summary"].contains(n), channel[n] == nil {
                channel[n] = value
            }
        }
    }

    static func clean(_ s: String) -> String {
        s.replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression).trimmingCharacters(in: .whitespaces)
    }

    /// Show notes as plain text (no HTML), at most 1500 characters.
    static func plain(_ html: String?) -> String? {
        guard let html else { return nil }
        var t = html.replacingOccurrences(of: "(?i)<br\\s*/?>|</p>|</li>", with: "\n", options: .regularExpression)
            .replacingOccurrences(of: "<[^>]*>", with: "", options: .regularExpression)
        for (a, b) in [("&nbsp;", " "), ("&amp;", "&"), ("&lt;", "<"), ("&gt;", ">"), ("&quot;", "\""), ("&#39;", "'"), ("&#8217;", "\u{2019}")] {
            t = t.replacingOccurrences(of: a, with: b)
        }
        t = t.replacingOccurrences(of: "[ \\t\\r]+", with: " ", options: .regularExpression)
            .replacingOccurrences(of: "\\n\\s*\\n+", with: "\n\n", options: .regularExpression)
            .trimmingCharacters(in: .whitespacesAndNewlines)
        if t.isEmpty { return nil }
        return t.count > 1500 ? String(t.prefix(1500)).trimmingCharacters(in: .whitespaces) + "\u{2026}" : t
    }

    /// "1:02:03", "62:03", "3723" or "3723.5" as seconds.
    static func seconds(_ s: String?) -> Int {
        guard let s = s?.trimmingCharacters(in: .whitespacesAndNewlines), !s.isEmpty else { return 0 }
        if s.contains(":") {
            return s.split(separator: ":").reduce(0) { $0 * 60 + Int(Double($1.trimmingCharacters(in: .whitespaces)) ?? 0) }
        }
        return Int(Double(s) ?? 0)
    }

    private static let formats = ["EEE, dd MMM yyyy HH:mm:ss Z", "EEE, dd MMM yyyy HH:mm:ss zzz", "EEE, dd MMM yyyy HH:mm Z", "dd MMM yyyy HH:mm:ss Z",
                                  "EEE, dd MMM yyyy", "yyyy-MM-dd'T'HH:mm:ssXXXXX", "yyyy-MM-dd'T'HH:mm:ss'Z'"]

    static func when(_ s: String?) -> Date? {
        guard let s = s?.replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression).trimmingCharacters(in: .whitespaces), !s.isEmpty else { return nil }
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        for fmt in formats {
            f.dateFormat = fmt
            f.timeZone = fmt.hasSuffix("'Z'") ? TimeZone(identifier: "UTC") : nil
            if let d = f.date(from: s) { return d }
        }
        return nil
    }

    /// "Nov 28 · 42 min" (the year too when it isn't this year).
    static func label(_ date: Date?, _ ms: Int) -> String {
        var parts: [String] = []
        if let d = date {
            let f = DateFormatter()
            f.locale = Locale(identifier: "en_US_POSIX")
            let thisYear = Calendar.current.component(.year, from: d) == Calendar.current.component(.year, from: Date())
            f.dateFormat = thisYear ? "MMM d" : "MMM d, yyyy"
            parts.append(f.string(from: d))
        }
        let min = Int((Double(ms) / 60000).rounded())
        if min > 0 { parts.append(min >= 60 ? "\(min / 60) hr" + (min % 60 > 0 ? " \(min % 60) min" : "") : "\(min) min") }
        return parts.joined(separator: " \u{00B7} ")
    }

    /// FNV-1a 64-bit, as hex: the same episode id on every Codio app.
    static func hash(_ s: String) -> String {
        var h: UInt64 = 0xcbf29ce484222325
        for b in s.utf8 { h = (h ^ UInt64(b)) &* 0x100000001b3 }
        return String(h, radix: 16)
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
        let since = Date().addingTimeInterval(-60 * 86400)
        let found = await withTaskGroup(of: [PodcastEpisode].self, returning: [PodcastEpisode].self) { group in
            for s in list {
                group.addTask {
                    let f = await PodcastNet.feed(s)
                    return Array((f?.episodes ?? []).prefix(3).filter { ($0.date ?? .distantPast) >= since })
                }
            }
            var all: [PodcastEpisode] = []
            for await x in group { all += x }
            return all
        }
        return Array(found.sorted { ($0.date ?? .distantPast) > ($1.date ?? .distantPast) }.prefix(40).map(\.track))
    }

    // MARK: progress

    /// 0...1 of the episode heard, nil when never started.
    func fraction(_ t: MusicTrack) -> Double? {
        guard let p = progress[t.id] else { return nil }
        if p.done { return 1 }
        let d = p.duration > 0 ? p.duration : Double(t.durationMs ?? 0) / 1000
        return d > 0 ? min(1, p.position / d) : 0
    }

    func isPlayed(_ t: MusicTrack) -> Bool { progress[t.id]?.done ?? false }

    /// Where to start: the saved place, unless it is at the very start or the end.
    func resumeAt(_ t: MusicTrack) -> Double {
        guard let p = progress[t.id], !p.done else { return 0 }
        let d = Double(t.durationMs ?? 0) / 1000
        return p.position > 15 && (d <= 0 || p.position < d - 20) ? max(0, p.position - 3) : 0
    }

    /// Called while playing; written every 10 seconds (or now). Near the end counts as finished.
    func heard(_ t: MusicTrack, position: Double, duration: Double, now: Bool = false) {
        guard t.isPodcast, position >= 1, position.isFinite else { return }
        if !now && Date().timeIntervalSince(lastSave) < 10 { return }
        lastSave = Date()
        let wasDone = progress[t.id]?.done ?? false
        let done = duration > 60 && position >= duration - min(45, duration * 0.05)
        progress[t.id] = Progress(position: position, duration: duration, done: done || (wasDone && position < 15), at: Date(), track: t)
        save()
    }

    func setPlayed(_ t: MusicTrack, _ played: Bool) {
        guard t.isPodcast else { return }
        progress[t.id] = Progress(position: 0, duration: Double(t.durationMs ?? 0) / 1000, done: played, at: Date(), track: t)
        save()
    }

    /// Episodes you started and haven't finished, the latest first.
    var inProgress: [MusicTrack] {
        Array(progress.values.filter { !$0.done && $0.position > 15 }.sorted { $0.at > $1.at }.prefix(20).map(\.track))
    }

    private func save() {
        if progress.count > 500 {
            for (k, _) in progress.sorted(by: { $0.value.at < $1.value.at }).prefix(progress.count - 500) { progress[k] = nil }
        }
        if let d = try? JSONEncoder().encode(progress) { UserDefaults.standard.set(d, forKey: progressKey) }
    }

    /// "Nov 28 · 42 min · 12 min left" (or "· Played").
    func line(_ t: MusicTrack) -> String {
        var l = t.album ?? ""
        if isPlayed(t) {
            l += (l.isEmpty ? "" : " \u{00B7} ") + "Played"
        } else if let f = fraction(t), f > 0, let ms = t.durationMs, ms > 0 {
            let left = max(1, Int((Double(ms) / 1000 * (1 - f) / 60).rounded()))
            l += (l.isEmpty ? "" : " \u{00B7} ") + "\(left) min left"
        }
        return l
    }
}
