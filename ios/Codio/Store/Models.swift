import Foundation

typealias JSON = [String: Any]

// MARK: - JSON helpers

func jstr(_ o: JSON?, _ k: String) -> String? {
    guard let v = o?[k], !(v is NSNull) else { return nil }
    let s: String
    if let x = v as? String { s = x } else if let n = v as? NSNumber { s = n.stringValue } else { return nil }
    let t = s.trimmingCharacters(in: .whitespacesAndNewlines)
    return t.isEmpty ? nil : t
}

func jint(_ o: JSON?, _ k: String) -> Int? {
    guard let v = o?[k] else { return nil }
    if let n = v as? NSNumber { return n.intValue }
    if let s = v as? String { return Int(s) }
    return nil
}

func jdouble(_ o: JSON?, _ k: String) -> Double? {
    guard let v = o?[k] else { return nil }
    if let n = v as? NSNumber { return n.doubleValue }
    if let s = v as? String { return Double(s) }
    return nil
}

func jbool(_ o: JSON?, _ k: String) -> Bool? {
    guard let v = o?[k] else { return nil }
    if let b = v as? Bool { return b }
    if let n = v as? NSNumber { return n.boolValue }
    return nil
}

func parseJSON(_ s: String?) -> Any? {
    guard let s = s, let d = s.data(using: .utf8) else { return nil }
    return try? JSONSerialization.jsonObject(with: d, options: [.fragmentsAllowed])
}

func toJSONString(_ v: Any) -> String {
    guard JSONSerialization.isValidJSONObject(v) || v is String || v is NSNumber,
          let d = try? JSONSerialization.data(withJSONObject: v, options: [.fragmentsAllowed]) else { return "null" }
    return String(data: d, encoding: .utf8) ?? "null"
}

/// A JavaScript string literal for s (quoted and escaped).
func jsQuote(_ s: String) -> String { toJSONString(s) }

func urlEnc(_ s: String) -> String {
    var allowed = CharacterSet.alphanumerics
    allowed.insert(charactersIn: "-._~")
    return s.addingPercentEncoding(withAllowedCharacters: allowed) ?? s
}

func typeLabel(_ type: String) -> String {
    switch type {
    case "movie": return "Movies"
    case "series": return "Shows"
    case "channel": return "Channels"
    case "tv": return "Live TV"
    default: return type.prefix(1).uppercased() + type.dropFirst()
    }
}

// MARK: - Addons and catalogs

struct Addon {
    let transportUrl: String
    let base: String
    let name: String
    let manifest: JSON

    init(transportUrl: String, manifest: JSON) {
        self.transportUrl = transportUrl
        self.base = transportUrl.hasSuffix("/manifest.json") ? String(transportUrl.dropLast("/manifest.json".count)) : transportUrl
        self.manifest = manifest
        self.name = jstr(manifest, "name") ?? "Addon"
    }

    /// Does this addon answer resource (catalog/meta/stream) for this type and id?
    func supports(_ resource: String, type: String?, id: String?) -> Bool {
        guard let res = manifest["resources"] as? [Any] else { return false }
        for r in res {
            var types = manifest["types"] as? [String]
            var prefixes = manifest["idPrefixes"] as? [String]
            if let s = r as? String {
                if s != resource { continue }
            } else if let o = r as? JSON {
                if jstr(o, "name") != resource { continue }
                if o["types"] != nil { types = o["types"] as? [String] }
                if o["idPrefixes"] != nil { prefixes = o["idPrefixes"] as? [String] }
            } else { continue }
            if let types = types, let type = type, !types.contains(type) { continue }
            if let prefixes = prefixes, let id = id, !prefixes.isEmpty, !prefixes.contains(where: { id.hasPrefix($0) }) { continue }
            return true
        }
        return false
    }
}

struct Catalog: Identifiable {
    let addon: Addon
    let type: String
    let catalogId: String
    let name: String
    let search: Bool
    let skip: Bool
    let genreRequired: Bool
    let otherRequired: Bool
    let genres: [String]

    var id: String { addon.transportUrl + "|" + type + "|" + catalogId }

    init(addon: Addon, json c: JSON) {
        self.addon = addon
        type = jstr(c, "type") ?? ""
        catalogId = jstr(c, "id") ?? ""
        name = jstr(c, "name") ?? addon.name
        var s = false, k = false, gReq = false, oReq = false
        var g: [String] = []
        for e in (c["extra"] as? [JSON]) ?? [] {
            let n = jstr(e, "name") ?? ""
            let req = jbool(e, "isRequired") ?? false
            if n == "search" { s = true } else if n == "skip" { k = true } else if n == "genre" {
                gReq = gReq || req
                g += ((e["options"] as? [Any]) ?? []).map { "\($0)" }
            }
            if req && n != "genre" { oReq = true }
        }
        if let sup = c["extraSupported"] as? [String] {
            s = s || sup.contains("search")
            k = k || sup.contains("skip")
        }
        for r in (c["extraRequired"] as? [String]) ?? [] {
            if r == "genre" { gReq = true } else { oReq = true }
        }
        search = s
        skip = k
        genreRequired = gReq
        otherRequired = oReq
        genres = g
    }

    var browsable: Bool { !otherRequired && (!genreRequired || !genres.isEmpty) }

    func url(genre: String? = nil, skip skipCount: Int = 0, query: String? = nil) -> String {
        var extra: [String] = []
        if let q = query { extra.append("search=" + urlEnc(q)) }
        var g = genre
        if g == nil, genreRequired, let first = genres.first { g = first }
        if let g = g { extra.append("genre=" + urlEnc(g)) }
        if skipCount > 0 { extra.append("skip=\(skipCount)") }
        return addon.base + "/catalog/" + urlEnc(type) + "/" + urlEnc(catalogId) + (extra.isEmpty ? "" : "/" + extra.joined(separator: "&")) + ".json"
    }
}

// MARK: - Titles

struct Video: Identifiable, Hashable {
    var id: String
    var title: String
    var thumbnail: String?
    var overview: String?
    var released: String?
    var season: Int
    var episode: Int
}

final class Meta: ObservableObject, Identifiable, Hashable {
    var id: String
    var type: String
    @Published var name: String
    @Published var poster: String?
    @Published var background: String?
    @Published var logo: String?
    @Published var description: String?
    @Published var releaseInfo: String?
    @Published var runtime: String?
    @Published var imdbRating: String?
    var posterShape: String = "poster"
    @Published var genres: [String] = []
    @Published var cast: [String] = []
    @Published var videos: [Video] = []
    @Published var full = false
    /// Continue Watching
    var progress: Double = 0
    var lastVideoId: String?
    var raw: JSON?

    init(id: String, type: String, name: String = "") {
        self.id = id
        self.type = type
        self.name = name
    }

    static func == (a: Meta, b: Meta) -> Bool { a === b }
    func hash(into h: inout Hasher) { h.combine(ObjectIdentifier(self)) }

    static func parse(_ o: JSON) -> Meta {
        let m = Meta(id: jstr(o, "id") ?? jstr(o, "_id") ?? "", type: jstr(o, "type") ?? "movie", name: jstr(o, "name") ?? "")
        m.raw = o
        m.poster = jstr(o, "poster")
        m.background = jstr(o, "background")
        m.logo = jstr(o, "logo")
        m.description = jstr(o, "description")
        m.releaseInfo = jstr(o, "releaseInfo") ?? jstr(o, "year")
        m.runtime = jstr(o, "runtime")
        m.imdbRating = jstr(o, "imdbRating")
        m.posterShape = jstr(o, "posterShape") ?? "poster"
        let g = (o["genres"] as? [Any]) ?? (o["genre"] as? [Any]) ?? []
        m.genres = g.prefix(4).map { "\($0)" }
        m.cast = ((o["cast"] as? [Any]) ?? []).prefix(6).map { "\($0)" }
        var vids: [Video] = []
        for e in (o["videos"] as? [JSON]) ?? [] {
            vids.append(Video(id: jstr(e, "id") ?? "",
                              title: jstr(e, "title") ?? jstr(e, "name") ?? "",
                              thumbnail: jstr(e, "thumbnail"),
                              overview: jstr(e, "overview") ?? jstr(e, "description"),
                              released: jstr(e, "released"),
                              season: jint(e, "season") ?? 0,
                              episode: jint(e, "episode") ?? jint(e, "number") ?? 0))
        }
        m.videos = vids.sorted { $0.season != $1.season ? $0.season < $1.season : $0.episode < $1.episode }
        return m
    }

    /// "2003 · 3h 21min · ★ 8.9"
    var metaLine: String {
        var parts: [String] = []
        if let r = releaseInfo { parts.append(r) }
        if let r = runtime { parts.append(r) }
        if let r = imdbRating, !r.isEmpty { parts.append("★ " + r) }
        return parts.joined(separator: "  ·  ")
    }

    func merge(_ f: Meta) {
        if f.raw != nil { raw = f.raw }
        if !f.name.isEmpty { name = f.name }
        if let x = f.poster { poster = x }
        if let x = f.background { background = x }
        if let x = f.logo { logo = x }
        if let x = f.description { description = x }
        if let x = f.releaseInfo { releaseInfo = x }
        if let x = f.runtime { runtime = x }
        if let x = f.imdbRating { imdbRating = x }
        if !f.genres.isEmpty { genres = f.genres }
        if !f.cast.isEmpty { cast = f.cast }
        videos = f.videos
        full = true
    }

    var seasons: [Int] {
        Array(Set(videos.map { $0.season })).sorted { a, b in
            // Specials (season 0) last
            if a == 0 { return false }
            if b == 0 { return true }
            return a < b
        }
    }

    func video(_ vid: String?) -> Video? {
        guard let vid = vid else { return nil }
        return videos.first { $0.id == vid }
    }

    /// The parts of each video the shared core's rules need.
    var videoMarks: [JSON] {
        videos.map { ["id": $0.id, "season": $0.season, "episode": $0.episode, "released": $0.released.map { $0 as Any } ?? NSNull()] }
    }

    /// There are episodes after vid, out yet or not (specials don't count).
    func hasLater(_ vid: String) -> Bool {
        guard let i = videos.firstIndex(where: { $0.id == vid }) else { return false }
        return videos[(i + 1)...].contains { $0.season > 0 }
    }

    /// The last answer of next(after:): the player asks twice a second.
    private var nextKnown: (of: String, count: Int, at: Date, video: Video?)?

    /// The episode after vid, once it is out (the shared core's nextVideo); nil after the last one.
    func next(after vid: String?) -> Video? {
        guard let vid = vid, !videos.isEmpty else { return nil }
        if let k = nextKnown, k.of == vid, k.count == videos.count, Date().timeIntervalSince(k.at) < 60 { return k.video }
        let id = Core.call("nextVideo", ["videos": videoMarks, "videoId": vid, "now": Date().timeIntervalSince1970 * 1000] as JSON) as? String
        let found = video(id)
        nextKnown = (vid, videos.count, Date(), found)
        return found
    }
}

struct LibraryEntry {
    var id: String
    var type: String
    var videoId: String?
    var offset: Double = 0
    var duration: Double = 0
    /// All the time spent watching it, in ms (Stremio's overallTimeWatched); Your stats adds these up.
    var overall: Double = 0
    var lastWatched: String?
    var mtime: String = ""
    var removed = false
    var temp = false
    /// Stremio marks a title watched when it was finished or ticked off.
    var watched = false
    /// The episode it is at (videoId) was watched to its end, or nearly.
    var episodeWatched = false
    var meta: Meta
}

// MARK: - Sources (from the hidden web page)

struct Source: Identifiable {
    var addon: String?
    var name: String?
    var description: String?
    var href: String
    var url: String
    var quality: String?
    var cached = false
    var mbps: Double = -1
    /// Position in Smart auto-play's ranking (0 = what Play would pick), -1 when it isn't a candidate.
    var rank = -1
    var id: String { href }

    var qualityLabel: String? {
        guard let q = quality else { return nil }
        return q == "2160p" ? "4K" : q
    }
}

struct Sources {
    var key: String
    var loading: Bool
    var list: [Source]

    var best: Source? { list.first.flatMap { $0.rank == 0 ? $0 : nil } }

    static func parse(_ o: JSON) -> Sources {
        let streams = (o["streams"] as? [JSON]) ?? []
        var byHref: [String: Source] = [:]
        for x in streams {
            guard let href = jstr(x, "href"), let url = jstr(x, "url"), byHref[href] == nil else { continue }
            byHref[href] = Source(addon: jstr(x, "addon"), name: jstr(x, "name"), description: jstr(x, "description"), href: href, url: url)
        }
        // Order, badges and which sources show at all (no torrents) come from the shared core (core/src/sources.rs).
        let rows = (Core.call("sourceRows", ["streams": streams, "ranked": (o["ranked"] as? [JSON]) ?? []]) as? [JSON]) ?? []
        var list: [Source] = []
        for row in rows {
            guard let href = jstr(row, "href"), var src = byHref[href] else { continue }
            src.rank = (row["rank"] as? NSNumber)?.intValue ?? -1
            src.quality = jstr(row, "quality")
            src.cached = jbool(row, "cached") ?? false
            src.mbps = jdouble(row, "mbps") ?? -1
            list.append(src)
        }
        return Sources(key: jstr(o, "key") ?? "", loading: jbool(o, "loading") ?? false, list: list)
    }
}
