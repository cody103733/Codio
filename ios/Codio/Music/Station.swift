import Foundation

/// What plays after a song or an artist you picked: an endless line of music like it
/// (the same rules as windows/src/routes/Codio/music/station.ts and android/src/com/codio/tv/music/Station.java).
///
/// A song: songs people play in the same sittings as that one (ListenBrainz similar recordings), best-known songs by
/// artists like its artist (ListenBrainz similar artists), and now and then another one by the same artist.
/// An artist: up to 50 of their most played songs (not just the 10 on their page), then music like theirs, as above.
/// When the similar artists run out, the line goes on from the artists it has played. No song comes twice, nothing you
/// marked Not interested.
@MainActor
final class Station {
    /// How many songs of an artist play before similar music, how many songs are added at a time, and how many the first time.
    private static let artistSongs = 50
    private static let batch = 20
    private static let first = 4

    /// The song it started from; nil when it started from an artist.
    private let song: MusicTrack?
    private var artistId: String?
    private let artistName: String
    /// An artist's own songs, as shown on their page; nil once they have been handed out (or for a song).
    private var own: [MusicTrack]?
    /// The artist's songs in any order, else most played first.
    private let mixed: Bool
    /// The songs around the picked one: played when nothing similar can be found (offline, unknown song).
    var rest: [MusicTrack] = []

    // What is left to draw from.
    private var songs: [MusicTrack] = []
    private var artists: [MusicArtist] = []
    /// The similar songs / similar artists have been found.
    private var asked = false
    private var ready = false
    /// Artists' ids by name: similar songs come with the artist's name only.
    private var ids: [String: String] = [:]
    private var visited = Set<String>()
    private var used = Set<String>()

    init(song: MusicTrack, rest: [MusicTrack]) {
        self.song = song
        artistId = song.artistMbid
        artistName = song.artist
        own = nil
        mixed = false
        self.rest = rest
    }

    init(artistId: String?, name: String, top: [MusicTrack], mixed: Bool) {
        song = nil
        self.artistId = artistId
        artistName = name
        own = top
        self.mixed = mixed
    }

    /// Takes `count` from the front of the list, not always the same ones: any of the first twice as many.
    private static func draw<T>(_ list: inout [T], _ count: Int) -> [T] {
        let at = Array(Array(0..<min(count * 2, list.count)).shuffled().prefix(count))
        let picked = at.map { list[$0] }
        for i in at.sorted(by: >) { list.remove(at: i) }
        return picked
    }

    private static func artistKey(_ t: MusicTrack) -> String {
        if let a = t.artistMbid, !a.isEmpty { return a }
        return DailyMix.norm(t.artist)
    }

    /// The same song can come with another id, or with a guest in the artist's name.
    private static func keys(_ t: MusicTrack) -> [String] {
        var title = DailyMix.norm(t.title)
        if title.isEmpty { title = t.title.lowercased() }
        var k = [DailyMix.norm(t.artist) + "|" + title, artistKey(t) + "|" + title]
        if let m = t.mbid { k.append(m) }
        return k
    }

    /// The songs that may still play, each once; they count as used from here on.
    private func claim(_ list: [MusicTrack], _ max: Int) -> [MusicTrack] {
        let taste = MusicTaste.shared.data
        let hidden = Set(taste.hiddenArtists.values.map { DailyMix.norm($0) })
        var out: [MusicTrack] = []
        for x in list {
            if out.count >= max { break }
            var t = x
            let name = DailyMix.norm(t.artist)
            if t.artistMbid == nil { t.artistMbid = ids[name] }
            let k = Station.keys(t)
            if t.title.isEmpty || taste.isHidden(t) || hidden.contains(name) || k.contains(where: { used.contains($0) }) { continue }
            used.formUnion(k)
            out.append(t)
        }
        return out
    }

    private func findArtist() async {
        if artistId == nil { artistId = await MB.artistId(like: artistName) }
    }

    /// Artists like this one; their names are remembered.
    private func like(_ id: String) async -> [MusicArtist] {
        let list = await LBData.similarArtists(id)
        for a in list { ids[DailyMix.norm(a.name)] = a.id }
        return list
    }

    /// The songs like the picked one, once.
    private func findSongs() async {
        guard let song = song, !asked else { return }
        if let m = song.mbid { songs = await LBData.similarSongs(m) }
        if songs.isEmpty || artistId == nil {
            // the id may be of a version nobody plays, or missing: ask by name
            let known = await LBData.lookup(song.artist, song.title)
            if artistId == nil { artistId = known?.artistMbid }
            if songs.isEmpty, let m = known?.mbid, m != song.mbid { songs = await LBData.similarSongs(m) }
        }
        // Nothing found (no connection?): look again next time.
        asked = !songs.isEmpty
    }

    /// The artists like the one it started from, once.
    private func findArtists() async {
        if ready { return }
        await findArtist()
        guard let id = artistId else { return }
        visited.insert(id)
        ids[DailyMix.norm(artistName)] = id
        artists = await like(id)
        ready = !artists.isEmpty
    }

    private func fresh(_ list: [MusicArtist]) -> [MusicArtist] {
        let taste = MusicTaste.shared.data
        return list.filter { !visited.contains($0.id) && !taste.isHidden(artist: $0.id) }
    }

    /// Artists like the ones already played, once the closest ones have all had their turn.
    private func widen() async {
        for id in Array(visited).shuffled().prefix(3) where artists.isEmpty {
            artists = fresh(await like(id))
        }
    }

    /// The next songs of the line; empty when nothing (more) could be found. queue = what is in the queue already.
    func next(_ queue: [MusicTrack]) async -> [MusicTrack] {
        for t in queue { used.formUnion(Station.keys(t)) }
        if let top = own {
            await findArtist()
            let all = await LBData.topTracks(artistId, name: artistName, max: Station.artistSongs * 3)
            let mine = claim(top + all, max(1, Station.artistSongs - queue.count))
            own = nil
            if !mine.isEmpty { return mixed ? mine.shuffled() : mine }
        }
        let first = !asked
        await findSongs()
        if first && !songs.isEmpty {
            // A few right away, so there is something to skip to; the rest takes several more requests.
            let quick = claim(Station.draw(&songs, Station.first), Station.first)
            if !quick.isEmpty { return quick }
        }
        await findArtists()
        artists = fresh(artists)
        if artists.isEmpty { await widen() }
        let turn = Station.draw(&artists, 6)
        for a in turn { visited.insert(a.id) }
        let lists = await withTaskGroup(of: (Int, [MusicTrack]).self, returning: [[MusicTrack]].self) { group in
            for (i, a) in turn.enumerated() {
                let id = a.id, name = a.name
                group.addTask { (i, await LBData.topTracks(id, name: name, max: 15)) }
            }
            var out = Array(repeating: [MusicTrack](), count: turn.count)
            for await (i, l) in group { out[i] = l }
            return out
        }
        var mine: [MusicTrack] = []
        if song != nil { mine = await LBData.topTracks(artistId, name: artistName, max: 30) }
        var similar = claim(Station.draw(&songs, 8), 8)
        let byArtist = lists.map { claim($0.shuffled(), 2) }
        var others = byArtist.compactMap { $0.first } + byArtist.compactMap { $0.count > 1 ? $0[1] : nil }
        var more = claim(mine.shuffled(), 2)
        // A similar song, a song by a similar artist, and so on; the same artist again halfway and at the end.
        var out: [MusicTrack] = []
        while out.count < Station.batch && !(similar.isEmpty && others.isEmpty) {
            if !similar.isEmpty { out.append(similar.removeFirst()) }
            if !others.isEmpty { out.append(others.removeFirst()) }
            if out.count >= 8 && more.count == 2 { out.append(more.removeFirst()) }
        }
        out += more
        // Spread out the same artist.
        if out.count > 2 {
            for i in 1..<out.count where DailyMix.norm(out[i].artist) == DailyMix.norm(out[i - 1].artist) {
                if let j = ((i + 1)..<out.count).first(where: { DailyMix.norm(out[$0].artist) != DailyMix.norm(out[i].artist) }) { out.swapAt(i, j) }
            }
        }
        return out
    }
}
