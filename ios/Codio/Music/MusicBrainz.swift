import Foundation

// Music metadata: MusicBrainz (artists, albums, tracklists with ISRC codes), the Cover Art Archive, ListenBrainz (open
// listening data), Deezer (artist photos, top songs) and the charts (Apple, iTunes genre charts, Last.fm). What to ask
// and what the answers mean are in Codio's shared core (core/src/musicweb.rs, the same on every app); this side keeps
// the results for the screens.

/// MusicBrainz and the Cover Art Archive. The server address is a setting (music_mb_base), so a self-hosted mirror works
/// without code changes.
enum MB {
    static let baseKey = "music_mb_base"

    static var base: String {
        var b = (UserDefaults.standard.string(forKey: baseKey) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        while b.hasSuffix("/") { b.removeLast() }
        return b.hasPrefix("http") ? b : "https://musicbrainz.org"
    }

    /// A MusicBrainz lookup (the arguments go to the core with the server address).
    private static func ask(_ args: JSON, okOnly: Bool = false) async -> Any? {
        var a = args
        a["base"] = base
        return await MusicNet.lookup(a, okOnly: okOnly)
    }

    /// Artists by exact name (or alias), 25 names a request (MusicBrainz asks for one request a second).
    /// Same order as names, nil where none.
    static func artistIds(named names: [String]) async -> [String?] {
        var out: [String?] = []
        while out.count < names.count {
            let rest = Array(names[out.count...])
            guard let r = Core.call("musicRequest", ["what": "mbArtistsByName", "names": rest, "base": base] as JSON) as? JSON,
                  let take = mint(r["take"]), take > 0 else { break }
            let reply = await MusicNet.send(r)
            let args: JSON = ["what": "mbArtistsByName", "names": rest, "status": reply.status, "json": reply.json ?? NSNull()]
            let found = (Core.call("musicParse", args) as? [Any]) ?? []
            for k in 0..<min(take, rest.count) { out.append(k < found.count ? mstr(found[k]) : nil) }
        }
        while out.count < names.count { out.append(nil) }
        return out
    }

    /// Albums by title and artist ({title, artist} each), 50 a request: the core's matches ({id, title, artist, kind,
    /// artistMbid}) or NSNull, in the same order.
    static func albumMatches(_ wanted: [JSON]) async -> [Any] {
        var out: [Any] = []
        while out.count < wanted.count {
            let rest = Array(wanted[out.count...])
            guard let r = Core.call("musicRequest", ["what": "mbAlbumsByName", "wanted": rest, "base": base] as JSON) as? JSON,
                  let take = mint(r["take"]), take > 0 else { break }
            let reply = await MusicNet.send(r)
            let args: JSON = ["what": "mbAlbumsByName", "wanted": rest, "status": reply.status, "json": reply.json ?? NSNull()]
            let found = (Core.call("musicParse", args) as? [Any]) ?? []
            for k in 0..<min(take, rest.count) { out.append(k < found.count ? found[k] : NSNull()) }
        }
        while out.count < wanted.count { out.append(NSNull()) }
        return out
    }

    /// Albums by title and artist (Apple adds " - Single" / " - EP"). Same order, or nil.
    static func albums(named wanted: [(title: String, artist: String)]) async -> [MusicAlbum?] {
        let found = await albumMatches(wanted.map { ["title": $0.title, "artist": $0.artist] as JSON })
        return found.map { m in
            guard var a = MusicNet.decode(m, MusicAlbum.self) else { return nil }
            if a.artworkURL == nil { a.artworkURL = coverURL(a.id) }
            return a
        }
    }

    /// An artist's id by exact name (or alias), else by the first name of "A & B"; nil if none.
    static func artistId(named name: String) async -> String? {
        mstr(await ask(["what": "mbArtistByName", "name": name]))
    }

    /// An artist's id by name (or by the first name of "A & B", "A feat. B"), or nil.
    static func artistId(like name: String) async -> String? {
        if name.trimmingCharacters(in: .whitespaces).isEmpty { return nil }
        let lead = Chart.lead(name)
        let found = await artistIds(named: lead.isEmpty || lead == name ? [name] : [name, lead])
        return found.compactMap { $0 }.first
    }

    // MARK: Pictures

    static func coverURL(_ releaseGroupId: String, size: Int = 250) -> String {
        "https://coverartarchive.org/release-group/\(releaseGroupId)/front-\(size)"
    }
    static func releaseCoverURL(_ releaseId: String, size: Int = 250) -> String {
        "https://coverartarchive.org/release/\(releaseId)/front-\(size)"
    }

    // MARK: Search

    /// Artists, then albums, then songs: each is handed over as soon as it arrives.
    static func search(_ query: String, onPart: @MainActor (MusicResults) -> Void) async {
        var out = MusicResults()
        if let found = await ask(["what": "mbSearchArtists", "q": query], okOnly: true) {
            out.artists = MusicNet.artists(found)
            await onPart(out)
        }
        if Task.isCancelled { return }
        if let found = await ask(["what": "mbSearchAlbums", "q": query], okOnly: true) {
            out.albums = MusicNet.albums(found)
            await onPart(out)
        }
        if Task.isCancelled { return }
        if let found = await ask(["what": "mbSearchSongs", "q": query], okOnly: true) {
            out.tracks = MusicNet.tracks(found)
            await onPart(out)
        }
    }

    // MARK: Artist and album pages

    struct ArtistPage {
        var id: String
        var name: String
        var detail: String?
        var albums: [MusicAlbum]
        var singles: [MusicAlbum]
        var other: [MusicAlbum]
    }

    static func artist(_ id: String, knownName: String? = nil) async -> ArtistPage? {
        var i: JSON? = nil
        if knownName == nil { i = await ask(["what": "mbArtist", "id": id], okOnly: true) as? JSON }
        guard let g = await ask(["what": "mbArtistAlbums", "id": id], okOnly: true) as? JSON else { return nil }
        return ArtistPage(id: id, name: knownName ?? (i?["name"] as? String) ?? "", detail: mstr(i?["detail"]),
                          albums: MusicNet.albums(g["albums"]), singles: MusicNet.albums(g["singles"]), other: MusicNet.albums(g["other"]))
    }

    struct AlbumPage {
        var id: String
        var title: String
        var artist: String
        var artistId: String?
        var year: String?
        var artworkURL: String
        var tracks: [MusicTrack]
    }

    /// The earliest official release of the release group, with its tracks and their ISRC codes.
    static func album(_ groupId: String) async -> AlbumPage? {
        guard let p = await ask(["what": "mbAlbum", "id": groupId]) as? JSON else { return nil }
        return AlbumPage(id: groupId, title: (p["title"] as? String) ?? "", artist: (p["artist"] as? String) ?? "", artistId: mstr(p["artistId"]),
                         year: mstr(p["year"]), artworkURL: mstr(p["artworkURL"]) ?? coverURL(groupId), tracks: MusicNet.tracks(p["tracks"]))
    }

    /// A recording's ISRC code, asked when a track from a list without them is played.
    static func recordingIsrc(_ mbid: String) async -> String? {
        mstr(await ask(["what": "mbIsrc", "mbid": mbid], okOnly: true))
    }
}

/// ListenBrainz (open listening data): new releases, an artist's top tracks, artists and songs like one; plus the
/// charts the Music page shows.
enum LBData {
    static let api = "https://api.listenbrainz.org"
    static let labs = "https://labs.api.listenbrainz.org"

    /// The artist's most listened-to tracks, up to `max`: from ListenBrainz, or from Deezer when ListenBrainz has none or
    /// asks for an account, which it does for many artists. Empty if unavailable.
    static func topTracks(_ artistId: String?, name: String, max: Int = 10) async -> [MusicTrack] {
        if let id = artistId, isMbid(id) {
            let found = MusicNet.tracks(await MusicNet.lookup(["what": "lbTopSongs", "id": id, "name": name]))
            if !found.isEmpty { return Array(found.prefix(max)) }
        }
        return await deezerTopTracks(artistId, name: name, max: max)
    }

    /// By the artist's exact name. No MusicBrainz ids: the addons find these songs by title and artist.
    private static func deezerTopTracks(_ artistId: String?, name: String, max: Int) async -> [MusicTrack] {
        if name.trimmingCharacters(in: .whitespaces).isEmpty { return [] }
        guard let artist = await MusicNet.lookup(["what": "deezerArtist", "name": name]) as? JSON, let id = mstr(artist["id"]) else { return [] }
        let found = await MusicNet.lookup(["what": "deezerTop", "id": id, "name": name, "artistMbid": artistId.map { $0 as Any } ?? NSNull()])
        return Array(MusicNet.tracks(found).prefix(max))
    }

    /// Albums people are playing this week.
    static func popularAlbums() async -> [MusicAlbum] {
        await AlbumChart.shared.get().popular
    }

    /// Popular albums out in the last 8 weeks, newest first.
    static func chartNewReleases() async -> [MusicAlbum] {
        await AlbumChart.shared.get().recent
    }

    /// Albums out in the last two weeks.
    static func newReleases() async -> [MusicAlbum] {
        MusicNet.albums(await MusicNet.lookup(["what": "lbFreshReleases"]))
    }

    /// Songs people are playing now: the country's chart (Apple's, or Last.fm's with your key).
    static func popularSongs() async -> [MusicTrack] {
        return Array(await Chart.shared.get().songs.prefix(100))
    }

    /// A chart by id: "top" (the Top 100) or a genre id.
    static func chartSongs(_ id: String) async -> [MusicTrack] {
        id == "top" ? await popularSongs() : await GenreCharts.shared.songs(id)
    }

    /// Artists people are playing now: the ones in the country's chart.
    static func popularArtists() async -> [MusicArtist] {
        return Array(await Chart.shared.artists().prefix(20))
    }

    /// Artists like this one (ListenBrainz Labs). Empty if the service doesn't answer.
    static func similarArtists(_ artistId: String) async -> [MusicArtist] {
        guard isMbid(artistId) else { return [] }
        return MusicNet.artists(await MusicNet.lookup(["what": "similarArtists", "id": artistId]))
    }

    /// The recording and artist a song by name stands for (ListenBrainz Labs' name lookup; the main API's now
    /// asks for an account), or nil.
    static func lookup(_ artist: String, _ title: String) async -> (mbid: String, artistMbid: String?)? {
        guard let j = await MusicNet.lookup(["what": "songLookup", "artist": artist, "title": title]) as? JSON, let id = mstr(j["mbid"]) else { return nil }
        return (id, mstr(j["artistMbid"]))
    }

    /// Songs played in the same sittings as this one (ListenBrainz Labs), closest first. Empty if the service doesn't answer.
    static func similarSongs(_ mbid: String) async -> [MusicTrack] {
        guard isMbid(mbid) else { return [] }
        return MusicNet.tracks(await MusicNet.lookup(["what": "similarSongs", "mbid": mbid]))
    }

    /// More albums by an artist, most played first.
    static func moreFrom(_ artistId: String) async -> [MusicAlbum] {
        guard isMbid(artistId), let j = await MusicNet.lookup(["what": "lbTopAlbums", "id": artistId]) as? JSON else { return [] }
        return MusicNet.albums(j["albums"]).map { a in
            var x = a
            x.artistMbid = artistId
            return x
        }
    }
}

/// A picture of an artist. MusicBrainz has none, so: Deezer's photo of the artist with exactly that name, else the cover
/// of their most played album (ListenBrainz). What was found is kept for a month (a miss for a day).
actor ArtistPhotos {
    static let shared = ArtistPhotos()
    private var memory: [String: String?] = [:]
    private var running: [String: Task<String?, Never>] = [:]

    private static func deezer(_ name: String) async -> String? {
        mstr((await MusicNet.lookup(["what": "deezerArtist", "name": name]) as? JSON)?["picture"])
    }

    private static func album(_ id: String) async -> String? {
        guard isMbid(id) else { return nil }
        return mstr((await MusicNet.lookup(["what": "lbTopAlbums", "id": id]) as? JSON)?["picture"])
    }

    func photo(id: String, name: String) async -> String? {
        if let known = memory[id] { return known }
        if let job = running[id] { return await job.value }
        let job = Task<String?, Never> {
            var url: String? = nil
            if !name.isEmpty { url = await ArtistPhotos.deezer(name) }
            if url == nil { url = await ArtistPhotos.album(id) }
            return url
        }
        running[id] = job
        let found = await job.value
        running[id] = nil
        memory[id] = found
        return found
    }
}

/// What the country is playing: Apple Music's public "most played" chart for the phone's region (no account or key),
/// or Last.fm's chart with your own key. ListenBrainz's own sitewide charts only reflect its few thousand listeners,
/// which leans heavily towards a handful of very active fans (mostly J-pop and K-pop). The chart is kept 6 hours.
actor Chart {
    static let shared = Chart()

    struct Result {
        var songs: [MusicTrack] = []
        var artists: [MusicArtist] = []
    }

    private var job: Task<Result, Never>?
    private var at = Date.distantPast
    private var keyUsed = ""

    static let lastfmDefaultsKey = "music_lastfm_key"

    /// Your own Last.fm API key; with one, the Popular rows use Last.fm's chart instead of Apple's.
    static var lastfmKey: String {
        get { (UserDefaults.standard.string(forKey: lastfmDefaultsKey) ?? "").trimmingCharacters(in: .whitespacesAndNewlines) }
        set {
            let k = newValue.trimmingCharacters(in: .whitespacesAndNewlines)
            if k.isEmpty { UserDefaults.standard.removeObject(forKey: lastfmDefaultsKey) } else { UserDefaults.standard.set(k, forKey: lastfmDefaultsKey) }
        }
    }

    /// "lastfm" when your Last.fm key is set (its chart replaces Apple's), else "apple".
    static var source: String { activeKey.isEmpty ? "apple" : "lastfm" }

    /// True when you picked Last.fm's chart (Apple's, the closest to Billboard, is the default).
    static var useLastfm: Bool {
        get { UserDefaults.standard.bool(forKey: "music_chart_lastfm") }
        set { UserDefaults.standard.set(newValue, forKey: "music_chart_lastfm") }
    }

    /// The Last.fm key in use for the charts: only when you picked Last.fm.
    static var activeKey: String { useLastfm ? lastfmKey : "" }

    func get() async -> Result {
        let key = Chart.activeKey
        if key != keyUsed {
            keyUsed = key
            job = nil
            AppleLinks.clear()
        }
        if let job, Date().timeIntervalSince(at) < 1800 { return await job.value }
        let task = Task { await Chart.build() }
        job = task
        at = Date()
        let r = await task.value
        if r.songs.isEmpty { job = nil }
        return r
    }

    static var country: String {
        let c = (Locale.current.region?.identifier ?? "US").lowercased()
        return c.range(of: "^[a-z]{2}$", options: .regularExpression) != nil ? c : "us"
    }

    /// The chart's songs as the core reads them (track dicts with appleUrl), Apple's or Last.fm's.
    private static func songs() async -> [Any] {
        let key = activeKey
        let cc = country
        if key.isEmpty { return (await MusicNet.lookup(["what": "appleSongs", "cc": cc]) as? [Any]) ?? [] }
        let name = Locale(identifier: "en_US").localizedString(forRegionCode: cc.uppercased()) ?? "United States"
        return (await MusicNet.lookup(["what": "lastfmSongs", "country": name, "key": key]) as? [Any]) ?? []
    }

    /// Is this Last.fm key accepted? true / false (Last.fm said no) / nil (couldn't ask).
    static func check(_ key: String) async -> Bool? {
        let k = key.trimmingCharacters(in: .whitespacesAndNewlines)
        guard k.range(of: "^[A-Za-z0-9]{16,64}$", options: .regularExpression) != nil else { return false }
        return (await MusicNet.lookup(["what": "lastfmCheck", "key": k]) as? NSNumber)?.boolValue
    }

    /// "Artist A & Artist B", "A, B & C", "A feat. B": the first name is who the song is by.
    static func lead(_ name: String) -> String {
        (Core.call("musicLeadArtist", ["name": name]) as? String) ?? name
    }

    /// The chart's songs, straight from the chart: no matching needed (an addon finds a song by title and artist), so
    /// the row shows at once. Apple gives covers; for Last.fm's chart (no real pictures) Deezer's cover is looked up.
    static func build() async -> Result {
        let raw = Array(await songs().prefix(100))
        var result = Result()
        for r in raw {
            guard let t = MusicNet.decode(r, MusicTrack.self) else { continue }
            if let link = mstr((r as? JSON)?["appleUrl"]) { AppleLinks.set(t.id, link) }
            result.songs.append(t)
        }
        let covers: [Int: String] = await withTaskGroup(of: (Int, String?).self) { group in
            for (i, s) in result.songs.enumerated() where s.artworkURL == nil {
                let artist = s.artist, title = s.title
                group.addTask {
                    let cover = await MusicNet.lookup(["what": "deezerCover", "artist": artist, "title": title])
                    return (i, mstr(cover))
                }
            }
            var out: [Int: String] = [:]
            for await (i, c) in group { if let c { out[i] = c } }
            return out
        }
        for (i, c) in covers { result.songs[i].artworkURL = c }
        return result
    }

    private var artistJob: Task<[MusicArtist], Never>?
    private var artistAt = Date.distantPast
    private var artistKey = ""

    /// The chart's artists, in chart order (a separate, slower job: their ids are looked up).
    func artists() async -> [MusicArtist] {
        let key = Chart.activeKey
        if key != artistKey { artistKey = key; artistJob = nil }
        if let artistJob, Date().timeIntervalSince(artistAt) < 1800 { return await artistJob.value }
        let task = Task { await Chart.buildArtists() }
        artistJob = task
        artistAt = Date()
        let r = await task.value
        if r.isEmpty { artistJob = nil }
        return r
    }

    /// Who the chart's songs are by (the core picks the names), matched to MusicBrainz in the background lane.
    static func buildArtists() async -> [MusicArtist] {
        let chart = await songs()
        let people = marr(Core.call("musicChartPeople", ["songs": chart] as JSON))
        let names = people.compactMap { mstr($0["name"]) }
        let ids = await MB.artistIds(named: names)
        var out: [MusicArtist] = []
        var seen = Set<String>()
        for (i, name) in names.enumerated() {
            guard i < ids.count, let found = ids[i], !seen.contains(found) else { continue }
            seen.insert(found)
            out.append(MusicArtist(id: found, name: name, detail: nil, artworkURL: nil, addon: nil))
        }
        return out
    }
}

/// The song's page on Apple Music, for songs from Apple's chart (the chart is meant to send people there).
enum AppleLinks {
    private static let lock = NSLock()
    private static var links: [String: String] = [:]

    static func clear() {
        lock.lock(); links.removeAll(); lock.unlock()
    }

    static func set(_ mbid: String, _ url: String) {
        lock.lock(); links[mbid] = url; lock.unlock()
    }

    static func url(_ track: MusicTrack) -> URL? {
        lock.lock(); defer { lock.unlock() }
        return (links[track.id] ?? genreLinks[track.id]).flatMap { URL(string: $0) }
    }

    /// Links from the genre charts (always Apple's), kept apart so switching the main chart doesn't drop them.
    private static var genreLinks: [String: String] = [:]
    static func setGenre(_ id: String, _ url: String) {
        lock.lock(); genreLinks[id] = url; lock.unlock()
    }
}

/// Genre charts: the iTunes Store's top 100 per genre (Apple's newer feed has no genres; Last.fm has no current genre
/// charts, so these are Apple's whichever chart you picked). The genre list is the core's (musicGenres).
actor GenreCharts {
    static let shared = GenreCharts()
    static let all: [(id: String, name: String)] = {
        let list = marr((Core.call("musicGenres", [String: Any]()) as? JSON)?["all"]).compactMap { g -> (id: String, name: String)? in
            guard let id = mstr(g["id"]), let name = mstr(g["name"]) else { return nil }
            return (id, name)
        }
        return list.isEmpty ? [("14", "Pop"), ("18", "Hip-Hop/Rap"), ("6", "Country"), ("21", "Rock"), ("15", "R&B/Soul")] : list
    }()
    static let defaultsKey = "music_chart_genres"

    /// The genre charts shown on the Music page, in the order picked.
    static var picked: [String] {
        get { (UserDefaults.standard.string(forKey: defaultsKey) ?? "14,18,6,21,15").split(separator: ",").map(String.init).filter { !$0.isEmpty } }
        set { UserDefaults.standard.set(newValue.joined(separator: ","), forKey: defaultsKey) }
    }

    static func toggle(_ id: String) {
        var now = picked
        if let i = now.firstIndex(of: id) { now.remove(at: i) } else { now.append(id) }
        picked = now
    }

    /// Moves a picked genre `by` places (negative: earlier on the Music page).
    static func move(_ id: String, by: Int) {
        var now = picked
        guard let at = now.firstIndex(of: id), at + by >= 0, at + by < now.count else { return }
        now.remove(at: at)
        now.insert(id, at: at + by)
        picked = now
    }

    static func name(_ id: String) -> String { all.first { $0.id == id }?.name ?? "Genre" }
    /// "Top 100" for the main chart ("top"), else "Top Pop" and so on.
    static func title(_ id: String) -> String { id == "top" ? "Top 100" : "Top \(name(id))" }

    private var kept: [String: (at: Date, songs: [MusicTrack])] = [:]

    func songs(_ genre: String) async -> [MusicTrack] {
        if let k = kept[genre], Date().timeIntervalSince(k.at) < 1800 { return k.songs }
        let list = await GenreCharts.load(Chart.country, genre)
        if !list.isEmpty { kept[genre] = (Date(), list) }
        return list
    }

    private static func load(_ cc: String, _ genre: String) async -> [MusicTrack] {
        let raw = (await MusicNet.lookup(["what": "genreSongs", "cc": cc, "genre": genre]) as? [Any]) ?? []
        return raw.compactMap { r in
            guard let t = MusicNet.decode(r, MusicTrack.self) else { return nil }
            if let link = mstr((r as? JSON)?["appleUrl"]) { AppleLinks.setGenre(t.id, link) }
            return t
        }
    }
}

/// A chart page to open from a chart row ("top" or a genre id).
struct MusicChartRef: Hashable {
    let id: String
}

/// The country's most played albums (Apple's chart; Last.fm has no albums chart per country), matched to MusicBrainz
/// release groups by title and artist. The core picks what to match and puts the rows together. Kept 6 hours.
actor AlbumChart {
    static let shared = AlbumChart()

    struct Result {
        var popular: [MusicAlbum] = []
        var recent: [MusicAlbum] = []
    }

    private var job: Task<Result, Never>?
    private var at = Date.distantPast

    func get() async -> Result {
        if let job, Date().timeIntervalSince(at) < 1800 { return await job.value }
        let task = Task { await AlbumChart.build() }
        job = task
        at = Date()
        let r = await task.value
        if r.popular.isEmpty { job = nil }
        return r
    }

    static func build() async -> Result {
        let now = (Date().timeIntervalSince1970 * 1000).rounded()
        guard let plan = await MusicNet.lookup(["what": "appleAlbums", "cc": Chart.country, "now": now]) as? JSON else { return Result() }
        let items = (plan["items"] as? [Any]) ?? []
        let wanted: [JSON] = ((plan["wanted"] as? [Any]) ?? []).compactMap { i in
            guard let n = mint(i), n >= 0, n < items.count else { return nil }
            return items[n] as? JSON
        }
        let matches = await MB.albumMatches(wanted)
        guard let rows = Core.call("musicChartAlbums", ["plan": plan, "matches": matches] as JSON) as? JSON else { return Result() }
        return Result(popular: MusicNet.albums(rows["popular"]), recent: MusicNet.albums(rows["recent"]))
    }
}
