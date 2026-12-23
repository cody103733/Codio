import Foundation

/// The Calendar (Library > Calendar): when the next episodes and movies of what you follow come out.
///
/// Follows the movies and shows in the Library plus the shows watched in the last six months (at most 60, the most
/// recent first). Dates come from each title's page at the catalog addon (Cinemeta has every episode, also the ones
/// still to come). The rules (which titles, which dates, the days and their headings) are in Codio's shared core
/// (core/src/calendar.rs), the same on every app; this class fetches the pages. See DESIGN.md "Calendar".
@MainActor
final class ReleaseCalendar: ObservableObject {
    static let shared = ReleaseCalendar()

    /// One row: a movie, an episode, or several episodes of a show that come out the same day.
    struct Item: Identifiable {
        var id: String { showId + "|" + videoId }
        var showId: String
        var type: String
        var name: String
        var poster: String?
        var videoId: String
        var title: String
        var season: Int
        var episode: Int
        /// Episodes of the show out that day (1 for a movie).
        var count: Int
        var lastEpisode: Int
        /// The local day it comes out, as "yyyy-MM-dd", and "Today", "Friday" or "13 Dec".
        var day: String
        var shortDay: String
        var released: Double

        /// "S2 E5 · Title", "S2 E1–E8 · 8 episodes" or "Movie".
        var line: String {
            if type == "movie" { return "Movie" }
            if count > 1 { return "S\(season) E\(episode)–E\(lastEpisode) · \(count) episodes" }
            return "S\(season) E\(episode)" + (title.isEmpty ? "" : " · " + title)
        }
    }

    struct Section: Identifiable {
        var id: String { day }
        var day: String
        var heading: String
        var items: [Item]
    }

    /// Every title's rows, as the shared core made them.
    @Published private(set) var items: [JSON] = []
    @Published private(set) var loading = false
    @Published private(set) var loaded = false

    private static let refreshEvery = 6 * 3600.0
    private var sig = ""
    private var checked = 0.0

    /// This phone's offset from UTC now, in minutes.
    private nonisolated static var tz: Int { TimeZone.current.secondsFromGMT() / 60 }
    private nonisolated static var nowMs: Double { Date().timeIntervalSince1970 * 1000 }

    /// Called when the Calendar or the Library shows: reads the titles again when what's followed changed or the
    /// last read is older than six hours.
    func refresh(_ store: Store, force: Bool = false) {
        guard store.profileLoaded, !loading else { return }
        let library: [JSON] = store.library.values.map { e in
            var o: JSON = ["id": e.id, "type": e.type, "name": e.meta.name, "removed": e.removed, "temp": e.temp, "mtime": e.mtime]
            if let p = e.meta.poster { o["poster"] = p }
            if let l = e.lastWatched { o["lastWatched"] = l }
            return o
        }
        let titles = (Core.call("calendarTitles", ["library": library, "now": Self.nowMs]) as? [JSON]) ?? []
        let s = titles.map { (jstr($0, "type") ?? "") + "/" + (jstr($0, "id") ?? "") }.joined(separator: ",") + "|" + store.addons.map { $0.base }.joined(separator: ",")
        let now = Date().timeIntervalSince1970
        if !force, s == sig, now - checked < ReleaseCalendar.refreshEvery { return }
        sig = s
        loading = true
        Task {
            var found: [JSON] = []
            let addons = store.addons
            await withTaskGroup(of: [JSON].self) { group in
                var next = 0
                while next < min(5, titles.count) {
                    let t = titles[next]
                    next += 1
                    group.addTask { await ReleaseCalendar.items(for: t, addons: addons) }
                }
                while let list = await group.next() {
                    found += list
                    if next < titles.count {
                        let t = titles[next]
                        next += 1
                        group.addTask { await ReleaseCalendar.items(for: t, addons: addons) }
                    }
                }
            }
            items = found
            checked = Date().timeIntervalSince1970
            loading = false
            loaded = true
        }
    }

    private var page: JSON { (Core.call("calendarPage", ["items": items, "now": Self.nowMs, "tz": Self.tz]) as? JSON) ?? [:] }

    /// The days to show: today and later first, then what came out in the past week (newest first).
    var sections: [Section] {
        ((page["sections"] as? [JSON]) ?? []).map { s in
            Section(day: jstr(s, "day") ?? "", heading: jstr(s, "heading") ?? "", items: ((s["items"] as? [JSON]) ?? []).map(Self.item))
        }
    }

    /// "Next: Show S2 E5 · Friday" for the Calendar row in the Library, nil when nothing is coming.
    var nextLine: String? { jstr(page, "next") }

    private static func item(_ o: JSON) -> Item {
        Item(showId: jstr(o, "showId") ?? "", type: jstr(o, "type") ?? "", name: jstr(o, "name") ?? "", poster: jstr(o, "poster"),
             videoId: jstr(o, "videoId") ?? "", title: jstr(o, "title") ?? "", season: jint(o, "season") ?? 0,
             episode: jint(o, "episode") ?? 0, count: jint(o, "count") ?? 1, lastEpisode: jint(o, "lastEpisode") ?? 0,
             day: jstr(o, "day") ?? "", shortDay: jstr(o, "shortDay") ?? "", released: (jdouble(o, "released") ?? 0) / 1000)
    }

    // MARK: - Reading

    private nonisolated static func items(for t: JSON, addons: [Addon]) async -> [JSON] {
        guard let type = jstr(t, "type"), let id = jstr(t, "id") else { return [] }
        for a in addons where a.supports("meta", type: type, id: id) {
            guard let r = try? await Net.json(a.base + "/meta/" + urlEnc(type) + "/" + urlEnc(id) + ".json") as? JSON,
                  let m = r["meta"] as? JSON else { continue }
            return (Core.call("calendarItems", ["meta": m, "title": t, "now": nowMs, "tz": tz]) as? [JSON]) ?? []
        }
        return []
    }
}
