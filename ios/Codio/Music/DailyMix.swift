import Foundation

/// The Daily mix: 50 to 100 songs made for you, new every day and steady within the day.
///
/// It blends your ListenBrainz Daily Jams (when signed in), a different few songs each day from the artists you play and
/// heart, songs you hearted, two or three songs each from artists like yours, and a handful from your ListenBrainz Weekly
/// Exploration. No song twice (the same title by the same artist counts as the same song), at most two per artist (three
/// when the mix would be short otherwise), nothing you marked Not interested. Songs found later in the day are added at the
/// end, so the mix you're in the middle of doesn't reshuffle.
///
/// The rules are in Codio's shared core (core/src/dailymix.rs), the same on every app; this fetches and keeps.
enum DailyMix {
    private static let store = "codioDailyMix"

    static func today() -> String {
        let c = Calendar.current.dateComponents([.year, .month, .day], from: Date())
        return "\(c.year ?? 0)-\(c.month ?? 0)-\(c.day ?? 0)"
    }

    private static func lb(_ path: String, ttl: TimeInterval) async -> Any? {
        let reply = await MusicNet.metadata(LBData.api + path, ttl: ttl, server: LBData.api, gap: 0.25)
        return reply.status == 200 ? reply.json : nil
    }

    private static func json(_ list: [MusicTrack]) -> [Any] {
        (try? JSONEncoder().encode(list)).flatMap { try? JSONSerialization.jsonObject(with: $0) as? [Any] } ?? []
    }

    private static func tracks(_ v: Any?) -> [MusicTrack] {
        guard let v = v, let d = try? JSONSerialization.data(withJSONObject: v) else { return [] }
        return (try? JSONDecoder().decode([MusicTrack].self, from: d)) ?? []
    }

    /// The newest Daily Jams and Weekly Exploration ListenBrainz made for this user (they're public). Empty when none.
    static func madeForYou(_ user: String) async -> (jams: [MusicTrack], explore: [MusicTrack]) {
        guard let list = await lb("/1/user/\(menc(user))/playlists/createdfor?count=25", ttl: 2 * 3600),
              let ids = Core.call("dailyMixMadeForYou", list) as? JSON else { return ([], []) }
        func get(_ key: String) async -> [MusicTrack] {
            guard let id = ids[key] as? String, let p = await lb("/1/playlist/\(id)", ttl: 7 * MusicNet.day) else { return [] }
            return tracks(Core.call("dailyMixPlaylist", p))
        }
        let jams = await get("jams")
        let explore = await get("explore")
        return (jams, explore)
    }

    static func norm(_ s: String) -> String {
        var x = s.lowercased()
        x = x.replacingOccurrences(of: "\\s*[(\\[].*?[)\\]]\\s*", with: " ", options: .regularExpression)
        x = x.replacingOccurrences(of: "\\s+-\\s+.*$", with: "", options: .regularExpression)
        x = x.replacingOccurrences(of: "[^\\p{L}\\p{N}]+", with: " ", options: .regularExpression)
        return x.trimmingCharacters(in: .whitespaces)
    }

    private struct Saved: Codable { var day: String; var tracks: [MusicTrack] }

    /// Today's mix as it was last built, shown right away while the new one is put together.
    static func saved() -> [MusicTrack] {
        guard let data = UserDefaults.standard.data(forKey: store), let s = try? JSONDecoder().decode(Saved.self, from: data), s.day == today() else { return [] }
        return s.tracks
    }

    /// Builds today's mix: seeds = your artists (topSeeds(8)), similar = artists like them (mergeSimilar), user = your
    /// ListenBrainz name or nil.
    static func build(seeds: [TasteData.Seed], similar: [MusicArtist], taste: TasteData, user: String?) async -> [MusicTrack] {
        let day = today()
        let mine = Array(seeds.prefix(8))
        let sim: [JSON] = similar.map { ["id": $0.id, "name": $0.name] }
        let like = (Core.call("dailyMixLikeArtists", ["similar": sim, "day": day]) as? [JSON]) ?? []
        let pairs: [(id: String, name: String)] = mine.map { ($0.id, $0.name) } + like.map { (jstr($0, "id") ?? "", jstr($0, "name") ?? "") }
        let tops = await withTaskGroup(of: (Int, [MusicTrack]).self, returning: [Int: [MusicTrack]].self) { group in
            for (i, p) in pairs.enumerated() {
                let id = p.id, name = p.name
                group.addTask { (i, await LBData.topTracks(id, name: name)) }
            }
            var out: [Int: [MusicTrack]] = [:]
            for await (i, list) in group { out[i] = list }
            return out
        }
        var made: (jams: [MusicTrack], explore: [MusicTrack]) = ([], [])
        if let user = user { made = await madeForYou(user) }
        let own: [JSON] = mine.indices.map { ["id": mine[$0].id, "tracks": json(tops[$0] ?? [])] }
        let likeTops: [JSON] = pairs.indices.dropFirst(mine.count).map { ["id": pairs[$0].id, "tracks": json(tops[$0] ?? [])] }
        let hidden: JSON = ["tracks": Array(taste.hiddenTracks.keys), "artists": Array(taste.hiddenArtists.keys)]
        let args: JSON = ["day": day, "own": own, "like": likeTops, "liked": json(taste.likedTracks), "jams": json(made.jams),
                          "explore": json(made.explore), "saved": json(saved()), "hidden": hidden]
        guard let out = Core.call("dailyMix", args) else { return saved() }
        let merged = tracks(out)
        if let data = try? JSONEncoder().encode(Saved(day: today(), tracks: merged)) { UserDefaults.standard.set(data, forKey: store) }
        return merged
    }
}
