import Foundation

/// Music by mood ("rainy day jazz", "like Norah Jones") and the artists and albums picked from what you play and heart
/// (DESIGN.md "Music by mood"). Both are worked out on the iPhone by the shared core (core/src/tunes.rs) from the music
/// data (Store/MovieData.swift); without it there are no such rows and Music shows its others.
@MainActor
final class MusicPicks: ObservableObject {
    static let shared = MusicPicks()

    struct Row: Identifiable {
        var id: String
        var title: String
        /// One of the two is empty.
        var artists: [MusicArtist] = []
        var albums: [MusicAlbum] = []
    }

    struct Mood {
        /// Before what was found by name, else after it.
        var first: Bool
        var rows: [Row]
    }

    /// Picked for you, as last worked out.
    @Published private(set) var rows: [Row] = []
    /// Goes up when the music data has been opened.
    @Published private(set) var opened = 0
    private var key = ""

    func dataOpened() { opened += 1 }

    nonisolated private static func read(_ v: Any?) -> [Row] {
        ((v as? [JSON]) ?? []).map { o in
            var r = Row(id: jstr(o, "id") ?? "", title: jstr(o, "title") ?? "")
            if jstr(o, "kind") == "albums" { r.albums = MusicNet.albums(o["items"]) } else { r.artists = MusicNet.artists(o["items"]) }
            return r
        }
    }

    /// Changes when the picks are to be worked out again: hearts and "Not interested" count at once, plays only when
    /// there is an artist more or it's another day.
    func signature(_ t: TasteData) -> String {
        [DailyMix.today(), "\(opened)", "\(t.plays.count)", "\(t.likedArtists.count)", "\(t.likedAlbums.count)", "\(t.likedTracks.count)",
         "\(t.hiddenArtists.count)", "\(t.hiddenAlbums.count)"].joined(separator: "|")
    }

    func load(_ taste: TasteData) async {
        let now = signature(taste)
        guard now != key, opened > 0 else { return }
        key = now
        let day = DailyMix.today()
        let found = await Task.detached(priority: .userInitiated) { () -> [Row] in
            guard let d = try? JSONEncoder().encode(taste), let t = try? JSONSerialization.jsonObject(with: d) else { return [] }
            let args: JSON = ["taste": t, "now": Date().timeIntervalSince1970 * 1000, "day": day]
            return MusicPicks.read((Core.call("musicForYou", args) as? JSON)?["rows"])
        }.value
        if now == key { rows = found }
    }

    /// Artists and albums that fit the words; nil when they are a name.
    func mood(_ query: String, _ taste: TasteData) async -> Mood? {
        guard opened > 0 else { return nil }
        let args: JSON = ["query": query, "day": DailyMix.today(), "hidden": Array(taste.hiddenArtists.keys) + Array(taste.hiddenAlbums.keys)]
        return await Task.detached(priority: .userInitiated) { () -> Mood? in
            guard let r = Core.call("musicMood", args) as? JSON else { return nil }
            return Mood(first: r["first"] as? Bool ?? false, rows: MusicPicks.read(r["rows"]))
        }.value
    }
}
