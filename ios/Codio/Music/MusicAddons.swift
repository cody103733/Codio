import Foundation

/// Music addons: plain HTTP servers that follow Eclipse Music's addon protocol (https://eclipsemusic.app/docs).
/// The list lives on this phone only. Addon links (which can hold a personal token) go to nobody but the addon itself.
@MainActor
final class MusicAddons: ObservableObject {
    static let shared = MusicAddons()
    private let key = "music_addons_v1"

    @Published var list: [MusicAddon] = []

    init() {
        if let data = UserDefaults.standard.data(forKey: key), let l = try? JSONDecoder().decode([MusicAddon].self, from: data) { list = l }
    }

    func save(_ l: [MusicAddon]) {
        list = l
        if let data = try? JSONEncoder().encode(l) { UserDefaults.standard.set(data, forKey: key) }
    }

    /// Asks the link for its manifest and adds the addon. Throws a message to show.
    func add(_ text: String) async throws {
        let addon = try await MusicAddonClient.fetchManifest(text)
        if list.contains(where: { $0.id == addon.id }) { throw MusicError.message("Already installed") }
        save(list + [addon])
    }

    func remove(_ addon: MusicAddon) { save(list.filter { $0.id != addon.id }) }

    func move(_ index: Int, by: Int) {
        let target = index + by
        guard list.indices.contains(index), list.indices.contains(target) else { return }
        var l = list
        l.swapAt(index, target)
        save(l)
    }
}

enum MusicError: Error {
    case message(String)
    var text: String { if case .message(let m) = self { return m }; return "Something went wrong" }
}

/// An addon's own answers, as the Music screens use them.
struct MusicStream {
    var url: String
    var quality: String?
    var format: String?
}

struct MusicCatalogRow {
    var addon: MusicAddon
    var id: String
    var name: String
    var type: String
    var tracks: [MusicTrack] = []
    var albums: [MusicAlbum] = []
    var artists: [MusicArtist] = []
}

enum MusicAddonClient {
    /// Notices an addon sends along (shown as a short message).
    @MainActor static var onNotice: ((String) -> Void)?

    /// What was typed or pasted, as the addon's base link (no manifest.json).
    static func baseLink(_ text: String) -> String {
        var u = text.trimmingCharacters(in: .whitespacesAndNewlines)
        for scheme in ["stremio://", "eclipse://"] where u.lowercased().hasPrefix(scheme) { u = "https://" + u.dropFirst(scheme.count) }
        if !u.lowercased().hasPrefix("http://") && !u.lowercased().hasPrefix("https://") { u = "https://" + u }
        if u.lowercased().hasSuffix("/manifest.json") { u = String(u.dropLast("/manifest.json".count)) }
        while u.hasSuffix("/") { u.removeLast() }
        return u
    }

    private static func call(_ addon: MusicAddon, _ path: String, _ query: [String: String?] = [:]) async -> MusicReply {
        var items: [String] = []
        for (k, v) in query.sorted(by: { $0.key < $1.key }) {
            if let v = v, !v.isEmpty { items.append("\(menc(k))=\(menc(v))") }
        }
        let target = addon.url + path + (items.isEmpty ? "" : (path.contains("?") ? "&" : "?") + items.joined(separator: "&"))
        return await MusicNet.call(target)
    }

    private static func settings(_ addon: MusicAddon) -> [String: String?] {
        addon.settingDefaults.mapValues { Optional($0) }
    }

    private static func notice(_ addon: MusicAddon, _ json: Any?) {
        guard let n = (json as? JSON)?["notice"] as? JSON, let message = mstr(n["message"]) else { return }
        let title = mstr(n["title"]).map { $0 + ". " } ?? ""
        let text = String("\(addon.name): \(title)\(message)".prefix(200))
        Task { @MainActor in MusicAddonClient.onNotice?(text) }
    }

    static func fetchManifest(_ text: String) async throws -> MusicAddon {
        let url = baseLink(text)
        let probe = MusicAddon(url: url, manifestJSON: "{}")
        let reply = await call(probe, "/manifest.json")
        if reply.status == 0 { throw MusicError.message("Couldn't reach that link") }
        guard reply.status == 200, let m = reply.json as? JSON, mstr(m["id"]) != nil, mstr(m["name"]) != nil, m["resources"] is [Any],
              let data = try? JSONSerialization.data(withJSONObject: m), let json = String(data: data, encoding: .utf8) else {
            throw MusicError.message("That link isn't a music addon (no manifest found)")
        }
        let addon = MusicAddon(url: url, manifestJSON: json)
        if !addon.has("search") && !addon.has("stream") && !addon.has("catalog") {
            throw MusicError.message("That addon doesn't search, stream or list anything")
        }
        return addon
    }

    static func toTrack(_ addon: MusicAddon, _ t: JSON) -> MusicTrack? {
        var id: String? = mstr(t["id"])
        if id == nil, let n = t["id"] as? NSNumber { id = n.stringValue }
        guard let tid = id, let title = mstr(t["title"]) else { return nil }
        var duration = mint(t["durationMs"])
        if duration == nil, let s = (t["duration"] as? NSNumber)?.doubleValue, s > 0 { duration = Int((s * 1000).rounded()) }
        return MusicTrack(id: tid, title: title, artist: mstr(t["artist"]) ?? "", album: mstr(t["album"]), durationMs: duration,
                          artworkURL: mstr(t["artworkURL"]), isrc: mstr(t["isrc"]), mbid: nil, artistMbid: nil, addon: addon.url, streamURL: mstr(t["streamURL"]))
    }

    static func toAlbum(_ addon: MusicAddon, _ a: JSON) -> MusicAlbum? {
        var id: String? = mstr(a["id"])
        if id == nil, let n = a["id"] as? NSNumber { id = n.stringValue }
        guard let aid = id, let title = mstr(a["title"]) else { return nil }
        var year = mstr(a["year"])
        if year == nil, let n = a["year"] as? NSNumber { year = n.stringValue }
        return MusicAlbum(id: aid, title: title, artist: mstr(a["artist"]) ?? "", year: year, kind: nil, artworkURL: mstr(a["artworkURL"]), addon: addon.url, artistMbid: nil)
    }

    static func toArtist(_ addon: MusicAddon, _ a: JSON) -> MusicArtist? {
        var id: String? = mstr(a["id"])
        if id == nil, let n = a["id"] as? NSNumber { id = n.stringValue }
        guard let aid = id, let name = mstr(a["name"]) else { return nil }
        let genres = ((a["genres"] as? [Any]) ?? []).compactMap { $0 as? String }.prefix(3).joined(separator: ", ")
        return MusicArtist(id: aid, name: name, detail: genres.isEmpty ? nil : genres, artworkURL: mstr(a["artworkURL"]), addon: addon.url)
    }

    static func search(_ addon: MusicAddon, _ q: String) async -> MusicResults {
        var query = settings(addon)
        query["q"] = q
        let reply = await call(addon, "/search", query)
        notice(addon, reply.json)
        guard reply.status == 200, let j = reply.json as? JSON else {
            clog("\(addon.name): search failed (answer \(reply.status))", "W", area: "music")
            return MusicResults()
        }
        return MusicResults(
            artists: marr(j["artists"]).compactMap { toArtist(addon, $0) },
            albums: marr(j["albums"]).compactMap { toAlbum(addon, $0) },
            tracks: marr(j["tracks"]).compactMap { toTrack(addon, $0) })
    }

    /// How long Codio keeps asking an addon that says a song is being prepared, before it counts as no source.
    static let prepareLimit: TimeInterval = 180

    /// Does this reply say "not ready yet, ask again"? Only an explicit sign counts (503/202/425, or a status word like
    /// "downloading"); a 404, an error notice or a reply with no link is a real "no source" and ends the wait at once.
    static func isPreparing(_ status: Int, _ json: Any?) -> Bool {
        let j = json as? JSON
        if let n = j?["notice"] as? JSON, mstr(n["level"]) == "error" { return false }
        if status == 503 || status == 202 || status == 425 { return true }
        if status == 200, let j = j, mstr(j["url"]) == nil, let word = mstr(j["status"]) ?? mstr(j["state"]) {
            let w = word.trimmingCharacters(in: .whitespaces).lowercased().replacingOccurrences(of: "[\\s-]+", with: "_", options: .regularExpression)
            return ["preparing", "pending", "queued", "queue", "downloading", "caching", "processing", "in_progress", "inprogress", "waiting", "not_ready", "notready"].contains(w)
        }
        return false
    }

    private static func preparingText(_ addon: MusicAddon, _ json: Any?) -> String {
        guard let n = (json as? JSON)?["notice"] as? JSON, let message = mstr(n["message"]) else { return "Preparing song on \(addon.name)\u{2026}" }
        let title = mstr(n["title"]).map { $0 + ": " } ?? ""
        let p = (n["progress"] as? NSNumber)?.doubleValue ?? -1
        return String((title + message + (p > 0 && p < 1 ? " \(Int((p * 100).rounded()))%" : "")).prefix(120))
    }

    /// The audio link for an addon's own track id. While the addon says it is still preparing the song (TorBox downloading
    /// it), wait as long as it asks (2 to 30 s) and ask again, for up to prepareLimit. A real "no source" returns nil at once.
    /// The wait stops when the task is cancelled (the song was skipped). onPreparing hears the text to show (nil = done).
    static func stream(_ addon: MusicAddon, _ id: String, onPreparing: (@MainActor (String?) -> Void)? = nil) async -> MusicStream? {
        let started = Date()
        var waited = false, misses = 0
        defer {
            if waited, !Task.isCancelled, let tell = onPreparing { Task { @MainActor in tell(nil) } }
        }
        while true {
            let reply = await call(addon, "/stream/\(menc(id))", settings(addon))
            notice(addon, reply.json)
            if Task.isCancelled { return nil }
            // The addon couldn't be reached or timed out (some hold the call while they fetch the song): two more tries.
            let lost = reply.status == 0 || reply.status == 502 || reply.status == 504
            if lost { misses += 1; if misses > 2 { return nil } }
            if lost || isPreparing(reply.status, reply.json) {
                let wait = min(30, max(2, reply.retryAfter ?? 5))
                if Date().timeIntervalSince(started) + TimeInterval(wait) > prepareLimit { return nil }
                waited = true
                if let tell = onPreparing {
                    let text = preparingText(addon, reply.json)
                    await MainActor.run { tell(text) }
                }
                try? await Task.sleep(nanoseconds: UInt64(wait) * 1_000_000_000)
                if Task.isCancelled { return nil }
                continue
            }
            guard reply.status == 200, let j = reply.json as? JSON, let url = mstr(j["url"]) else {
                let said = mstr(((reply.json as? JSON)?["notice"] as? JSON)?["message"])
                clog("\(addon.name): no link (answer \(reply.status))" + (said.map { ": " + String($0.prefix(120)) } ?? ""), "W", area: "music")
                return nil
            }
            return MusicStream(url: url, quality: mstr(j["quality"]), format: mstr(j["format"]))
        }
    }

    static func resolveIsrc(_ addon: MusicAddon, _ isrc: String) async -> String? {
        var query = settings(addon)
        query["isrc"] = isrc
        let reply = await call(addon, "/resolve-isrc", query)
        notice(addon, reply.json)
        guard reply.status == 200, let j = reply.json as? JSON else { return nil }
        if let s = mstr(j["trackId"]) ?? mstr(j["id"]) { return s }
        if let n = (j["trackId"] as? NSNumber) ?? (j["id"] as? NSNumber) { return n.stringValue }
        return nil
    }

    static func resolve(_ addon: MusicAddon, _ track: MusicTrack) async -> MusicTrack? {
        var query = settings(addon)
        query["isrc"] = track.isrc
        query["title"] = track.title
        query["artist"] = track.artist
        query["durationMs"] = track.durationMs.map { String($0) }
        let reply = await call(addon, "/resolve", query)
        notice(addon, reply.json)
        guard reply.status == 200, let j = reply.json as? JSON, let item = j["item"] as? JSON else { return nil }
        return toTrack(addon, item)
    }

    /// The rows an addon offers for Home (its catalogs).
    static func catalogs(_ addons: [MusicAddon]) async -> [MusicCatalogRow] {
        var rows: [MusicCatalogRow] = []
        for addon in addons where addon.has("catalog") {
            for c in addon.catalogs {
                guard let id = mstr(c["id"]) else { continue }
                var query = settings(addon)
                query["skip"] = "0"
                let reply = await call(addon, "/catalog/\(menc(id))", query)
                notice(addon, reply.json)
                let items = marr((reply.json as? JSON)?["items"])
                let type = mstr(c["type"]) ?? "track"
                var row = MusicCatalogRow(addon: addon, id: id, name: mstr(c["name"]) ?? id, type: type)
                if type == "album" { row.albums = items.compactMap { toAlbum(addon, $0) } }
                else if type == "artist" {
                    row.artists = items.compactMap { i in
                        var x = i
                        if x["name"] == nil { x["name"] = i["title"] }
                        return toArtist(addon, x)
                    }
                } else { row.tracks = items.compactMap { toTrack(addon, $0) } }
                if !(row.tracks.isEmpty && row.albums.isEmpty && row.artists.isEmpty) { rows.append(row) }
            }
        }
        return rows
    }

    struct AlbumDetail {
        var title: String
        var artist: String
        var artworkURL: String?
        var year: String?
        var tracks: [MusicTrack]
    }

    static func albumDetail(_ addon: MusicAddon, _ id: String) async -> AlbumDetail? {
        let reply = await call(addon, "/album/\(menc(id))", settings(addon))
        notice(addon, reply.json)
        guard reply.status == 200, let j = reply.json as? JSON else { return nil }
        let title = mstr(j["title"]) ?? ""
        let artist = mstr(j["artist"]) ?? ""
        let art = mstr(j["artworkURL"])
        var year = mstr(j["year"])
        if year == nil, let n = j["year"] as? NSNumber { year = n.stringValue }
        let tracks: [MusicTrack] = marr(j["tracks"]).compactMap { t in
            var x = t
            if x["artist"] == nil { x["artist"] = artist }
            if x["album"] == nil { x["album"] = title }
            if x["artworkURL"] == nil, let a = art { x["artworkURL"] = a }
            return toTrack(addon, x)
        }
        return AlbumDetail(title: title, artist: artist, artworkURL: art, year: year, tracks: tracks)
    }

    struct ArtistDetail {
        var name: String
        var artworkURL: String?
        var bio: String?
        var topTracks: [MusicTrack]
        var albums: [MusicAlbum]
    }

    static func artistDetail(_ addon: MusicAddon, _ id: String) async -> ArtistDetail? {
        let reply = await call(addon, "/artist/\(menc(id))", settings(addon))
        notice(addon, reply.json)
        guard reply.status == 200, let j = reply.json as? JSON else { return nil }
        let name = mstr(j["name"]) ?? ""
        let top: [MusicTrack] = marr(j["topTracks"]).compactMap { t in
            var x = t
            if x["artist"] == nil { x["artist"] = name }
            return toTrack(addon, x)
        }
        let albums: [MusicAlbum] = marr(j["albums"]).compactMap { a in
            var x = a
            if x["artist"] == nil { x["artist"] = name }
            return toAlbum(addon, x)
        }
        return ArtistDetail(name: name, artworkURL: mstr(j["artworkURL"]), bio: mstr(j["bio"]), topTracks: top, albums: albums)
    }
}

/// Finding the audio for a track: ask each music addon, in the order you put them, and trust only an exact answer.
///   1. The track came from this addon: use its own id.
///   2. The track has an ISRC and the addon lists "isrc": /resolve-isrc.
///   3. The addon lists "resolve": /resolve with title, artist and length.
///   4. Otherwise search "artist title" and take a result only if it passes the strict check below.
/// A wrong song is worse than none, so a doubtful match counts as a miss and the next addon is tried.
enum MusicMatch {
    static let toleranceMs = 3000

    /// Lower case, no accents, no "(Remastered 2011)" / "- Live" style tails, no punctuation (core/src/music.rs).
    static func normalise(_ text: String) -> String {
        (Core.call("musicNormalise", ["text": text]) as? String) ?? text.lowercased()
    }

    /// Is `candidate` the recording `wanted`? An equal ISRC says yes outright; otherwise title and artist must agree and
    /// the length must be within a few seconds (when both are known; two different ISRCs need both). The rule is in Codio's shared core.
    static func isSameRecording(_ wanted: MusicTrack, _ candidate: MusicTrack) -> Bool {
        func json(_ t: MusicTrack) -> Any { (try? JSONEncoder().encode(t)).flatMap { try? JSONSerialization.jsonObject(with: $0) } ?? [String: Any]() }
        return (Core.call("musicMatch", ["wanted": json(wanted), "candidates": [json(candidate)]]) as? NSNumber)?.intValue == 0
    }

    /// The results that are the song, surest first (at most three), by the same rule.
    private static func pick(_ wanted: MusicTrack, _ found: [MusicTrack]) -> [MusicTrack] {
        guard !found.isEmpty else { return [] }
        let places = Core.call("musicPick", ["wanted": DailyMix.json([wanted]).first ?? [String: Any](), "candidates": DailyMix.json(found)]) as? [Int]
        return (places ?? []).filter { found.indices.contains($0) }.map { found[$0] }
    }

    /// "Title / Artist / 158 s", for the error log.
    private static func line(_ t: MusicTrack) -> String {
        "\(t.title) / \(t.artist) / " + (t.durationMs.map { "\($0 / 1000) s" } ?? "length unknown")
    }

    struct Playable {
        var url: String
        var addon: MusicAddon
        var quality: String?
        var format: String?
    }

    private static func via(_ addon: MusicAddon, id: String, direct: String?, _ onPreparing: (@MainActor (String?) -> Void)?) async -> Playable? {
        if let d = direct { return Playable(url: d, addon: addon, quality: nil, format: nil) }
        guard let s = await MusicAddonClient.stream(addon, id, onPreparing: onPreparing) else { return nil }
        return Playable(url: s.url, addon: addon, quality: s.quality, format: s.format)
    }

    static func findAudio(_ track: MusicTrack, addons: [MusicAddon], isrcLookup: (() async -> String?)?, onPreparing: (@MainActor (String?) -> Void)? = nil) async -> Playable? {
        var wanted = track
        var isrcTried = track.isrc != nil
        for addon in addons {
            if Task.isCancelled { return nil }
            if track.addon == addon.url && !track.id.hasPrefix("mbid:") {
                if let own = await via(addon, id: track.id, direct: track.streamURL, onPreparing) { return own }
            }
            if wanted.isrc == nil, !isrcTried, let lookup = isrcLookup, addon.has("isrc") || addon.has("resolve") {
                isrcTried = true
                if let code = await lookup() { wanted.isrc = code }
            }
            // Each way the addon offers, in turn: an addon that doesn't know the ISRC may still find the song by name.
            if let isrc = wanted.isrc, addon.has("isrc") {
                let id = await MusicAddonClient.resolveIsrc(addon, isrc)
                if let id = id, let hit = await via(addon, id: id, direct: nil, onPreparing) { return hit }
                if Task.isCancelled { return nil }
                clog("\(addon.name): " + (id == nil ? "doesn't know this ISRC" : "knows the ISRC but gave no link"), "W", area: "music")
            }
            if addon.has("resolve") {
                let item = await MusicAddonClient.resolve(addon, wanted)
                if let item = item, let hit = await via(addon, id: item.id, direct: item.streamURL, onPreparing) { return hit }
                if Task.isCancelled { return nil }
                clog("\(addon.name): " + (item == nil ? "couldn't resolve the song" : "resolved the song but gave no link"), "W", area: "music")
            }
            if addon.has("search") {
                let found = await MusicAddonClient.search(addon, "\(wanted.artist) \(wanted.title)".trimmingCharacters(in: .whitespaces))
                // The same song is often listed more than once, and not every copy has a link: try the first three.
                let same = pick(wanted, found.tracks)
                for t in same {
                    if let hit = await via(addon, id: t.id, direct: t.streamURL, onPreparing) { return hit }
                    if Task.isCancelled { return nil }
                }
                if Task.isCancelled { return nil }
                clog("\(addon.name): \(found.tracks.count) search results, \(same.count) the same song" + (same.isEmpty ? "" : " but no link")
                    + ". Wanted: \(line(wanted)). First results: " + found.tracks.prefix(3).map(line).joined(separator: "; "), "W", area: "music")
            }
        }
        return nil
    }
}
