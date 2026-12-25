import Foundation

/// For You and "More like this": picks made on this iPhone from everything you watched and rated (DESIGN.md "For You").
/// The picking is in Codio's shared core (core/src/foryou.rs), the same on every app; this class hands it the library
/// and your stars, and keeps the day's picks. Nothing leaves the phone.
@MainActor
final class ForYou: ObservableObject {
    static let shared = ForYou()

    struct Row: Identifiable {
        let id: String
        let title: String
        let items: [Meta]
    }

    @Published private(set) var rows: [Row] = []
    /// What the page says while there are no rows; nil while they're being made.
    @Published private(set) var message: String?
    private var building = false
    private var loadedKey: String?

    nonisolated static func today() -> String {
        let c = Calendar.current.dateComponents([.year, .month, .day], from: Date())
        return String(format: "%04d-%02d-%02d", c.year ?? 0, c.month ?? 0, c.day ?? 0)
    }

    /// What the core reads: the library, your stars and the time.
    private func args(_ store: Store) -> JSON {
        let items: [JSON] = store.library.values.map { e in
            var st: JSON = ["timeOffset": e.offset, "duration": e.duration, "overallTimeWatched": e.overall, "flaggedWatched": e.watched ? 1 : 0]
            if let l = e.lastWatched { st["lastWatched"] = l }
            return ["_id": e.id, "type": e.type, "name": e.meta.name, "removed": e.removed, "temp": e.temp, "state": st]
        }
        return ["items": items, "ratings": Ratings.shared.all, "now": Date().timeIntervalSince1970 * 1000]
    }

    private struct Sent: @unchecked Sendable { let json: JSON }

    /// The whole movie list is compared, so never on the main thread.
    private nonisolated static func pick(_ fn: String, _ args: JSON) async -> JSON? {
        let sent = Sent(json: args)
        return await Task.detached(priority: .userInitiated) {
            (Core.call(fn, sent.json) as? JSON).map { Sent(json: $0) }
        }.value?.json
    }

    private static func parse(_ list: Any?) -> [Row] {
        ((list as? [JSON]) ?? []).map { r in
            Row(id: jstr(r, "id") ?? "", title: jstr(r, "title") ?? "", items: ((r["items"] as? [JSON]) ?? []).map { Meta.parse($0) })
        }
    }

    // MARK: - Saved picks

    private var storeKey: String { "foryou_v2|" + (Profiles.shared.currentEmail ?? "") }

    private var saved: JSON {
        UserDefaults.standard.string(forKey: storeKey).flatMap { parseJSON($0) as? JSON } ?? [:]
    }

    /// Another profile.
    func reset() {
        loadedKey = nil
        rows = []
        message = nil
    }

    /// A new day, or something new watched or rated.
    private func needsBuild(_ store: Store) -> Bool {
        let o = saved
        if o["rows"] == nil || jstr(o, "day") != Self.today() { return true }
        let seeds = Core.call("forYouSeeds", args(store)) as? JSON
        return (jstr(seeds, "signature") ?? "") != (jstr(o, "sig") ?? "")
    }

    /// Shows the saved picks at once, then makes new ones when they're out of date. fresh: other picks than today's so far.
    func refresh(_ store: Store, fresh: Bool = false) async {
        let key = storeKey
        if loadedKey != key {
            loadedKey = key
            rows = Self.parse(saved["rows"])
        }
        guard fresh || needsBuild(store), !building else { return }
        building = true
        defer { building = false }
        message = nil
        let day = Self.today(), old = saved
        let mix = (jstr(old, "day") == day ? jint(old, "mix") ?? 0 : 0) + (fresh ? 1 : 0)
        var a = args(store)
        a["day"] = mix > 0 ? "\(day)#\(mix)" : day
        let r = await Self.pick("forYou", a)
        // Another profile was picked meanwhile.
        guard key == storeKey else { return }
        let made = Self.parse(r?["rows"])
        guard !made.isEmpty else {
            message = jstr(r, "message") ?? "Couldn't make your picks."
            return
        }
        rows = made
        let keep: JSON = ["day": day, "mix": mix, "sig": jstr(r, "signature") ?? "", "rows": r?["rows"] ?? []]
        if let data = try? JSONSerialization.data(withJSONObject: keep), let text = String(data: data, encoding: .utf8) {
            UserDefaults.standard.set(text, forKey: key)
        }
    }

    /// The "More like this" row for a title's page; empty when there is nothing.
    func moreLikeThis(_ m: Meta, _ store: Store) async -> [Row] {
        var a = args(store)
        a["imdb"] = m.id
        return Self.parse(await Self.pick("moreLikeThis", a)?["rows"])
    }
}
