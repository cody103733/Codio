import Foundation

/// For You: picks made on this iPhone from what you watch and rate (DESIGN.md "For You"). The picking is in Codio's
/// shared core (core/src/foryou.rs), the same on every app; this class reads the library and your stars, makes the
/// TMDB lookups (your own key) and keeps the result. Nothing leaves the phone except those lookups.
@MainActor
final class ForYou: ObservableObject {
    static let shared = ForYou()

    struct Row: Identifiable {
        let id: String
        let title: String
        let items: [Meta]
    }

    enum State { case noKey, noHistory, ok, failed, loading }

    @Published private(set) var rows: [Row] = []
    @Published private(set) var state: State = .loading
    /// Why each title is there, by IMDb id ("Because you watched …").
    @Published private(set) var reasons: [String: String] = [:]
    private var building = false
    private var loadedKey: String?

    private static let api = "https://api.themoviedb.org/3"

    nonisolated static func today() -> String {
        let c = Calendar.current.dateComponents([.year, .month, .day], from: Date())
        return String(format: "%04d-%02d-%02d", c.year ?? 0, c.month ?? 0, c.day ?? 0)
    }

    // MARK: - Seeds (shared core)

    /// {seeds: [{imdb, kind, name, weight, liked}], signature, seen} from your history and stars.
    private func seeds(_ store: Store) -> JSON? {
        let items: [JSON] = store.library.values.map { e in
            var st: JSON = ["timeOffset": e.offset, "duration": e.duration, "overallTimeWatched": e.overall, "flaggedWatched": e.watched ? 1 : 0]
            if let l = e.lastWatched { st["lastWatched"] = l }
            return ["_id": e.id, "type": e.type, "name": e.meta.name, "removed": e.removed, "temp": e.temp, "state": st]
        }
        let ratings: [JSON] = Ratings.shared.all.map { id, r in
            ["id": id, "type": r.type, "name": r.name, "stars": r.stars, "date": r.date.timeIntervalSince1970 * 1000]
        }
        return Core.call("forYouSeeds", ["items": items, "ratings": ratings, "now": Date().timeIntervalSince1970 * 1000]) as? JSON
    }

    // MARK: - Saved picks

    private var storeKey: String { "foryou_v1|" + (Profiles.shared.currentEmail ?? "") }

    /// A different profile, a new key or new stars: look again next time.
    func invalidate() { loadedKey = nil }

    func reset() {
        loadedKey = nil
        rows = []
        reasons = [:]
        state = .loading
    }

    private func loadSaved() {
        guard loadedKey != storeKey else { return }
        loadedKey = storeKey
        rows = []
        reasons = [:]
        guard let d = UserDefaults.standard.string(forKey: storeKey), let o = parseJSON(d) as? JSON, let list = o["rows"] as? [JSON] else { return }
        apply(list)
    }

    private func apply(_ list: [JSON]) {
        var why: [String: String] = [:]
        rows = list.map { r in
            let items = (r["items"] as? [JSON] ?? []).map { o -> Meta in
                let m = Meta.parse(o)
                if let w = jstr(o, "reason") { why[m.id] = w }
                return m
            }
            return Row(id: jstr(r, "id") ?? "", title: jstr(r, "title") ?? "", items: items)
        }
        reasons = why
        if !rows.isEmpty { state = .ok }
    }

    private func needsBuild(_ store: Store) -> Bool {
        guard let d = UserDefaults.standard.string(forKey: storeKey), let o = parseJSON(d) as? JSON, o["rows"] != nil else { return true }
        if jstr(o, "day") != Self.today() { return true }
        let sig = jstr(seeds(store), "signature") ?? ""
        let built = jdouble(o, "builtAt") ?? 0
        return sig != (jstr(o, "sig") ?? "") && Date().timeIntervalSince1970 * 1000 - built > 30 * 60_000
    }

    /// Shows the saved picks at once, then builds new ones when they're stale (or when asked).
    func refresh(_ store: Store, force: Bool = false) async {
        guard TMDB.key != nil else { rows = []; state = .noKey; return }
        loadSaved()
        guard force || needsBuild(store), !building else { return }
        building = true
        defer { building = false }
        if rows.isEmpty { state = .loading }
        let (s, list) = await make(store)
        if let list = list, !list.isEmpty {
            apply(list)
            state = .ok
        } else if rows.isEmpty {
            state = s
        }
    }

    // MARK: - TMDB

    private var memo: [String: JSON] = [:]

    /// TMDB's answer to an API path (with your key), or nil. Also used by Search.
    func get(_ path: String) async -> JSON? {
        guard let key = TMDB.key else { return nil }
        let url = Self.api + path + (path.contains("?") ? "&" : "?") + "api_key=" + key
        if let hit = memo[url] { return hit }
        guard let o = try? await Net.json(url) as? JSON else { return nil }
        if memo.count > 200 { memo.removeAll() }
        memo[url] = o
        return o
    }

    /// Six at a time, keeping the order.
    func parallel<T>(_ list: [T], _ fn: @escaping (T) async -> JSON?) async -> [JSON?] {
        var out = [JSON?](repeating: nil, count: list.count)
        for start in stride(from: 0, to: list.count, by: 6) {
            let end = min(start + 6, list.count)
            await withTaskGroup(of: (Int, JSON?).self) { g in
                for i in start..<end {
                    let t = list[i]
                    g.addTask { @MainActor in (i, await fn(t)) }
                }
                for await (i, r) in g { out[i] = r }
            }
        }
        return out
    }

    // MARK: - Building (the picking is in the shared core, core/src/foryou.rs)

    private func make(_ store: Store) async -> (State, [JSON]?) {
        guard let sr = seeds(store) else { return (.failed, nil) }
        let seeds = sr["seeds"] as? [JSON] ?? []
        guard seeds.contains(where: { (jdouble($0, "weight") ?? 0) > 0 }) else { return (.noHistory, nil) }
        let day = Self.today()

        // Seeds: details with keywords, credits and both candidate lists in one call each.
        let found = await parallel(seeds) { [weak self] s -> JSON? in
            guard let self = self, let imdb = jstr(s, "imdb"), let f = await self.get("/find/\(imdb)?external_source=imdb_id") else { return nil }
            let movie = (f["movie_results"] as? [JSON])?.first, tv = (f["tv_results"] as? [JSON])?.first
            let pick: (String, JSON)? = jstr(s, "kind") == "tv" ? (tv.map { ("tv", $0) } ?? movie.map { ("movie", $0) }) : (movie.map { ("movie", $0) } ?? tv.map { ("tv", $0) })
            guard let (kind, r) = pick, let id = jint(r, "id"),
                  let d = await self.get("/\(kind)/\(id)?append_to_response=keywords,credits,recommendations,similar") else { return nil }
            var seed = s
            seed["kind"] = kind
            return ["seed": seed, "key": "\(kind):\(id)", "d": d]
        }.compactMap { $0 }
        guard !found.isEmpty else { return (.failed, nil) }

        let trending = Array(((await get("/trending/all/week"))?["results"] as? [JSON] ?? []).prefix(20))
        let args: JSON = ["seeds": found, "trending": trending, "day": day]
        let plan = Core.call("forYouPlan", args) as? [JSON] ?? []
        let details = await parallel(plan) { [weak self] p -> JSON? in
            guard let kind = jstr(p, "kind"), let id = jint(p, "id") else { return nil }
            return await self?.get("/\(kind)/\(id)?append_to_response=keywords,credits,external_ids")
        }
        var rowArgs = args
        rowArgs["seen"] = (sr["seen"] as? [String]) ?? []
        rowArgs["details"] = details.map { $0 ?? NSNull() } as [Any]
        let out = Core.call("forYouRows", rowArgs) as? [JSON] ?? []

        let saved: JSON = ["day": day, "sig": jstr(sr, "signature") ?? "", "builtAt": Date().timeIntervalSince1970 * 1000, "rows": out]
        if !out.isEmpty, let data = try? JSONSerialization.data(withJSONObject: saved), let text = String(data: data, encoding: .utf8) {
            UserDefaults.standard.set(text, forKey: storeKey)
        }
        return (out.isEmpty ? .failed : .ok, out)
    }
}
