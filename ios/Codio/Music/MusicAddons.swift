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

/// The addon calls. What to ask and what the answers mean are in Codio's shared core (core/src/musicweb.rs, the same
/// on every app); this side sends the calls, waits and tells the screens.
enum MusicAddonClient {
    /// Notices an addon sends along (shown as a short message).
    @MainActor static var onNotice: ((String) -> Void)?

    /// What was typed or pasted, as the addon's base link (no manifest.json).
    static func baseLink(_ text: String) -> String {
        (Core.call("musicAddonLink", ["text": text]) as? String) ?? text.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private static func notice(_ addon: MusicAddon, _ json: Any?) {
        guard let json = json, let n = Core.call("musicAddonNotice", ["addon": addon.coreJSON, "json": json] as JSON) as? JSON,
              let text = mstr(n["text"]) else { return }
        Task { @MainActor in MusicAddonClient.onNotice?(text) }
    }

    /// One call to the addon: the arguments it was built from and the answer (nil when the core couldn't build it).
    private static func ask(_ addon: MusicAddon, _ what: String, _ extra: JSON = [:]) async -> (args: JSON, reply: MusicReply)? {
        var a: JSON = ["what": what, "addon": addon.coreJSON]
        for (k, v) in extra { a[k] = v }
        guard let r = Core.call("musicRequest", a) as? JSON, let url = r["url"] as? String else { return nil }
        let reply = await MusicNet.call(url)
        notice(addon, reply.json)
        return (a, reply)
    }

    /// The core's reading of an answer.
    private static func read(_ args: JSON, _ reply: MusicReply, _ more: JSON = [:]) -> Any? {
        var p = args
        p["status"] = reply.status
        p["json"] = reply.json ?? NSNull()
        for (k, v) in more { p[k] = v }
        return Core.call("musicParse", p)
    }

    private static func call(_ addon: MusicAddon, _ what: String, _ extra: JSON = [:]) async -> Any? {
        guard let r = await ask(addon, what, extra) else { return nil }
        return read(r.args, r.reply)
    }

    static func fetchManifest(_ text: String) async throws -> MusicAddon {
        let args: JSON = ["what": "addonManifest", "link": text]
        guard let r = Core.call("musicRequest", args) as? JSON, let url = r["url"] as? String else {
            throw MusicError.message("That link isn't a music addon (no manifest found)")
        }
        let reply = await MusicNet.call(url)
        if reply.status == 0 { throw MusicError.message("Couldn't reach that link") }
        var p = args
        p["status"] = reply.status
        p["json"] = reply.json ?? NSNull()
        let answer = Core.attempt("musicParse", p)
        guard let got = answer.ok as? JSON, let base = got["url"] as? String, let m = got["manifest"] as? JSON,
              let data = try? JSONSerialization.data(withJSONObject: m), let json = String(data: data, encoding: .utf8) else {
            throw MusicError.message(answer.error ?? "That link isn't a music addon (no manifest found)")
        }
        return MusicAddon(url: base, manifestJSON: json)
    }

    static func search(_ addon: MusicAddon, _ q: String) async -> MusicResults {
        guard let r = await ask(addon, "addonSearch", ["q": q]) else { return MusicResults() }
        if r.reply.status != 200 { clog("\(addon.name): search failed (answer \(r.reply.status))", "W", area: "music") }
        guard let j = read(r.args, r.reply) as? JSON else { return MusicResults() }
        return MusicResults(artists: MusicNet.artists(j["artists"]), albums: MusicNet.albums(j["albums"]), tracks: MusicNet.tracks(j["tracks"]))
    }

    /// How long Codio keeps asking an addon that says a song is being prepared (the core decides: 3 minutes).
    static let prepareLimit: TimeInterval = 180

    /// The audio link for an addon's own track id. While the addon says it is still preparing the song (TorBox downloading
    /// it), wait as long as the core says (2 to 30 s each time, up to 3 minutes in all) and ask again. A real "no source"
    /// returns nil at once. The wait stops when the task is cancelled (the song was skipped). onPreparing hears the text
    /// to show (nil = done).
    static func stream(_ addon: MusicAddon, _ id: String, onPreparing: (@MainActor (String?) -> Void)? = nil) async -> MusicStream? {
        let started = Date()
        var waited = false, misses = 0
        defer {
            if waited, !Task.isCancelled, let tell = onPreparing { Task { @MainActor in tell(nil) } }
        }
        while true {
            guard let asked = await ask(addon, "addonStream", ["id": id]) else { return nil }
            let reply = asked.reply
            if Task.isCancelled { return nil }
            let more: JSON = ["elapsedMs": Date().timeIntervalSince(started) * 1000, "misses": misses,
                              "retryAfter": reply.retryAfter.map { $0 as Any } ?? NSNull()]
            let answer = read(asked.args, reply, more) as? JSON
            if let url = mstr(answer?["url"]) {
                return MusicStream(url: url, quality: mstr(answer?["quality"]), format: mstr(answer?["format"]))
            }
            if let a = answer, let wait = (a["wait"] as? NSNumber)?.doubleValue {
                // The addon couldn't be reached or timed out (some hold the call while they fetch the song): counted.
                if (a["lost"] as? NSNumber)?.boolValue == true { misses += 1 }
                waited = true
                if let tell = onPreparing {
                    let text = mstr(a["text"]) ?? "Preparing song on \(addon.name)\u{2026}"
                    await MainActor.run { tell(text) }
                }
                try? await Task.sleep(nanoseconds: UInt64(max(0, wait)) * 1_000_000)
                if Task.isCancelled { return nil }
                continue
            }
            let said = mstr(((reply.json as? JSON)?["notice"] as? JSON)?["message"])
            clog("\(addon.name): no link (answer \(reply.status))" + (said.map { ": " + String($0.prefix(120)) } ?? ""), "W", area: "music")
            return nil
        }
    }

    static func resolveIsrc(_ addon: MusicAddon, _ isrc: String) async -> String? {
        mstr(await call(addon, "addonResolveIsrc", ["isrc": isrc]))
    }

    static func resolve(_ addon: MusicAddon, _ track: MusicTrack) async -> MusicTrack? {
        let t: JSON = ["isrc": track.isrc.map { $0 as Any } ?? NSNull(), "title": track.title, "artist": track.artist,
                       "durationMs": track.durationMs.map { $0 as Any } ?? NSNull()]
        return MusicNet.decode(await call(addon, "addonResolve", ["track": t]), MusicTrack.self)
    }

    /// The rows an addon offers for Home (its catalogs).
    static func catalogs(_ addons: [MusicAddon]) async -> [MusicCatalogRow] {
        var rows: [MusicCatalogRow] = []
        for addon in addons where addon.has("catalog") {
            for c in addon.catalogs {
                guard let id = mstr(c["id"]) else { continue }
                let type = mstr(c["type"]) ?? "track"
                let items = await call(addon, "addonCatalog", ["catalog": id, "type": type, "skip": 0])
                var row = MusicCatalogRow(addon: addon, id: id, name: mstr(c["name"]) ?? id, type: type)
                if type == "album" { row.albums = MusicNet.albums(items) }
                else if type == "artist" { row.artists = MusicNet.artists(items) }
                else { row.tracks = MusicNet.tracks(items) }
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
        guard let j = await call(addon, "addonAlbum", ["id": id]) as? JSON else { return nil }
        return AlbumDetail(title: (j["title"] as? String) ?? "", artist: (j["artist"] as? String) ?? "", artworkURL: mstr(j["artworkURL"]),
                           year: mstr(j["year"]), tracks: MusicNet.tracks(j["tracks"]))
    }

    struct ArtistDetail {
        var name: String
        var artworkURL: String?
        var bio: String?
        var topTracks: [MusicTrack]
        var albums: [MusicAlbum]
    }

    static func artistDetail(_ addon: MusicAddon, _ id: String) async -> ArtistDetail? {
        guard let j = await call(addon, "addonArtist", ["id": id]) as? JSON else { return nil }
        return ArtistDetail(name: (j["name"] as? String) ?? "", artworkURL: mstr(j["artworkURL"]), bio: mstr(j["bio"]),
                            topTracks: MusicNet.tracks(j["topTracks"]), albums: MusicNet.albums(j["albums"]))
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
