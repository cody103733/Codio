import BackgroundTasks
import Foundation
import UserNotifications

/// New episode alerts (Settings, Playback): shows you're watching get a "New episode" mark on Home and in the
/// Library when an episode came out after you last watched them, and the phone gets a notification.
///
/// The shows come from the library (watched in the last six months, or added to the Library); the episode dates
/// come from the catalog addons that answer "lastVideosIds" (Cinemeta does). The rules are in Codio's shared core
/// (core/src/newep.rs), the same on every app; this class fetches, keeps the state and notifies. Times in the saved
/// state are milliseconds, like the core's.
@MainActor
final class NewEpisodes: NSObject, ObservableObject, UNUserNotificationCenterDelegate {
    static let shared = NewEpisodes()
    static let pref = "new_episode_alerts"
    static let taskId = "com.codio.ios.newepisodes"

    /// The newest new episode of one show.
    struct Alert {
        var showId: String
        var type: String
        var name: String
        var poster: String?
        var videoId: String
        var title: String
        var season: Int
        var episode: Int
        /// How many new episodes the show has.
        var count: Int
        var released: Double

        var episodeLine: String { "S\(season) E\(episode)" + (title.isEmpty ? "" : " · " + title) }
    }

    /// Shows with a new episode, by show id.
    @Published private(set) var alerts: [String: Alert] = [:]
    /// A show whose notification was tapped: RootView opens its page and clears this.
    @Published var openShow: String?

    private static let hour = 3600.0, day = 86400.0
    private static let checkEvery = 3 * hour
    private static let stateKey = "new_episodes_state"

    private var state: JSON
    private var checking = false
    private var asked = false

    static var enabled: Bool { UserDefaults.standard.object(forKey: pref) as? Bool ?? true }

    private override init() {
        state = (parseJSON(UserDefaults.standard.string(forKey: NewEpisodes.stateKey)) as? JSON) ?? [:]
        // Saved before the shared core (seconds): keep what was told and seen, look again for the rest.
        if state["ms"] == nil {
            func toMs(_ o: Any?) -> JSON { ((o as? JSON) ?? [:]).mapValues { (($0 as? NSNumber)?.doubleValue ?? 0) * 1000 } }
            state = ["ms": true, "told": toMs(state["told"]), "seen": toMs(state["seen"])]
        }
        super.init()
        rebuild()
    }

    private func save() {
        UserDefaults.standard.set(toJSONString(state), forKey: NewEpisodes.stateKey)
    }

    // MARK: - What the screens ask

    func alert(_ showId: String) -> Alert? { alerts[showId] }

    /// Continue Watching with the shows that have a new episode first (the newest episode leading).
    func ordered(_ list: [Meta], library: [String: LibraryEntry]) -> [Meta] {
        var out = list
        for a in alerts.values.sorted(by: { $0.released < $1.released }) {
            if let i = out.firstIndex(where: { $0.id == a.showId }) {
                out.insert(out.remove(at: i), at: 0)
            } else if let e = library[a.showId], !e.removed || e.temp {
                out.insert(e.meta, at: 0)
            }
        }
        return out
    }

    /// The viewer opened the show's page: its mark goes away until another episode comes out.
    func seen(_ showId: String) {
        guard alerts[showId] != nil else { return }
        var seen = (state["seen"] as? JSON) ?? [:]
        seen[showId] = Date().timeIntervalSince1970 * 1000
        state["seen"] = seen
        save()
        rebuild()
    }

    /// The setting was switched.
    func settingChanged(_ store: Store) {
        rebuild()
        NewEpisodes.scheduleBackground()
        if NewEpisodes.enabled {
            asked = false
            sync(store)
        }
    }

    // MARK: - Keeping it up to date

    /// Called whenever the library was read: remembers which shows to follow and where to ask, and asks the addons
    /// when that changed or the last answer is old.
    func sync(_ store: Store) {
        guard store.profileLoaded else { return }
        let now = Date().timeIntervalSince1970 * 1000
        let library: [JSON] = store.library.values.filter { $0.type == "series" }.map { e in
            var o: JSON = ["id": e.id, "type": e.type, "name": e.meta.name, "removed": e.removed, "temp": e.temp, "mtime": e.mtime]
            if let p = e.meta.poster { o["poster"] = p }
            if let l = e.lastWatched { o["lastWatched"] = l }
            return o
        }
        let addons: [JSON] = store.addons.map { ["base": $0.base, "manifest": $0.manifest] }
        guard let f = Core.call("newEpisodesFollow", ["library": library, "addons": addons, "now": now]) as? JSON else { return }
        let watch = (f["watch"] as? [JSON]) ?? []
        let sources = (f["sources"] as? [JSON]) ?? []
        let sig = jstr(f, "sig") ?? ""
        let stale = sig != jstr(state, "sig") || now - (jdouble(state, "checked") ?? 0) > NewEpisodes.checkEvery * 1000
        state["watch"] = watch
        state["sources"] = sources
        state["sig"] = sig
        save()
        rebuild()
        guard NewEpisodes.enabled else { return }
        if !watch.isEmpty { askForNotifications() }
        if stale { Task { _ = await check() } }
    }

    /// Asks the addons for the followed shows' latest episodes. Returns the alerts nobody was told about yet, and
    /// remembers them as told.
    @discardableResult
    func check() async -> [Alert] {
        guard !checking else { return [] }
        let watch = (state["watch"] as? [JSON]) ?? []
        let sources = (state["sources"] as? [JSON]) ?? []
        guard !watch.isEmpty, !sources.isEmpty else { return [] }
        checking = true
        defer { checking = false }
        let now = Date().timeIntervalSince1970
        var found: JSON = [:]
        var answered = false
        for src in sources {
            let urls = Core.call("newEpisodesRequests", ["watch": watch, "source": src, "found": Array(found.keys)]) as? [String] ?? []
            for url in urls {
                guard let r = try? await Net.json(url) as? JSON else { continue }
                answered = true
                let kept = Core.call("newEpisodesKeep", ["answer": r, "now": now * 1000]) as? JSON ?? [:]
                for (k, v) in kept { found[k] = v }
            }
        }
        guard answered else { return [] }
        state["found"] = found
        state["checked"] = now * 1000
        rebuild()
        let list: [JSON] = alerts.values.sorted { $0.released > $1.released }.map { a in
            var o: JSON = ["showId": a.showId, "type": a.type, "name": a.name, "videoId": a.videoId, "title": a.title,
                           "season": a.season, "episode": a.episode, "count": a.count, "released": a.released * 1000]
            if let p = a.poster { o["poster"] = p }
            return o
        }
        let t = Core.call("newEpisodesTell", ["alerts": list, "told": (state["told"] as? JSON) ?? [:], "now": now * 1000]) as? JSON ?? [:]
        let told = (t["told"] as? JSON) ?? (state["told"] as? JSON) ?? [:]
        let out = ((t["fresh"] as? [JSON]) ?? []).map(NewEpisodes.alertOf)
        state["told"] = told
        save()
        return out
    }

    /// Works the alerts out again from what was found, what was watched and what was seen.
    private func rebuild() {
        var out: [String: Alert] = [:]
        if NewEpisodes.enabled, let watch = state["watch"] as? [JSON], let found = state["found"] as? JSON {
            let list = Core.call("newEpisodesAlerts", ["watch": watch, "found": found, "seen": (state["seen"] as? JSON) ?? [:],
                                                       "now": Date().timeIntervalSince1970 * 1000]) as? [JSON] ?? []
            for o in list {
                let a = NewEpisodes.alertOf(o)
                out[a.showId] = a
            }
        }
        if out.keys.sorted() != alerts.keys.sorted() || out.contains(where: { alerts[$0.key]?.videoId != $0.value.videoId }) {
            alerts = out
        }
    }

    /// An alert from the core (its times are milliseconds).
    private static func alertOf(_ o: JSON) -> Alert {
        Alert(showId: jstr(o, "showId") ?? "", type: jstr(o, "type") ?? "series", name: jstr(o, "name") ?? "", poster: jstr(o, "poster"),
              videoId: jstr(o, "videoId") ?? "", title: jstr(o, "title") ?? "", season: jint(o, "season") ?? 0,
              episode: jint(o, "episode") ?? 0, count: jint(o, "count") ?? 0, released: (jdouble(o, "released") ?? 0) / 1000)
    }

    /// Seconds since 1970 for "2026-11-10T03:12:45.123Z" (also without the time), 0 when it isn't a date.
    static func parseIso(_ s: String?) -> Double {
        guard let s = s, s.count >= 10 else { return 0 }
        let chars = Array(s)
        let time = chars.count >= 19 && chars[10] == "T"
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = TimeZone(identifier: "UTC")
        f.dateFormat = time ? "yyyy-MM-dd'T'HH:mm:ss" : "yyyy-MM-dd"
        return f.date(from: String(chars.prefix(time ? 19 : 10)))?.timeIntervalSince1970 ?? 0
    }

    // MARK: - Notifications

    /// Asks once for permission to notify, the first time there is a show to follow.
    private func askForNotifications() {
        guard !asked else { return }
        asked = true
        UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound]) { _, _ in }
    }

    private func notify(_ a: Alert) {
        let c = UNMutableNotificationContent()
        c.title = a.name.isEmpty ? "New episode" : a.name
        c.body = (a.count > 1 ? "\(a.count) new episodes, the latest: " : "New episode: ") + a.episodeLine
        c.sound = .default
        c.userInfo = ["show": a.showId]
        UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: "new-episode-" + a.showId, content: c, trigger: nil))
    }

    /// Tapping a notification opens the show.
    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                                            withCompletionHandler completionHandler: @escaping () -> Void) {
        let show = response.notification.request.content.userInfo["show"] as? String
        Task { @MainActor in
            if let show = show { NewEpisodes.shared.openShow = show }
            completionHandler()
        }
    }

    // MARK: - Background check

    /// Call once while the app is launching.
    static func registerBackground() {
        UNUserNotificationCenter.current().delegate = shared
        BGTaskScheduler.shared.register(forTaskWithIdentifier: taskId, using: nil) { task in
            // iOS ends Codio if a background task isn't reported done before its time is up (it shows up as a
            // crash, often overnight while charging), so the expiry reports it done too, exactly once.
            let done = BackgroundDone(task)
            Task { @MainActor in
                scheduleBackground()
                let work = Task { @MainActor in
                    let fresh = enabled ? await shared.check() : []
                    for a in fresh { shared.notify(a) }
                    done.finish(true)
                }
                task.expirationHandler = {
                    work.cancel()
                    done.finish(false)
                }
            }
        }
        scheduleBackground()
    }

    /// iOS decides when it really runs (a few times a day when Codio is used regularly).
    static func scheduleBackground() {
        BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: taskId)
        guard enabled else { return }
        let r = BGAppRefreshTaskRequest(identifier: taskId)
        r.earliestBeginDate = Date(timeIntervalSinceNow: 6 * hour)
        try? BGTaskScheduler.shared.submit(r)
    }
}

/// Reports a background task done once, whichever comes first: the work finishing or iOS's time running out.
private final class BackgroundDone: @unchecked Sendable {
    private let task: BGTask
    private let lock = NSLock()
    private var finished = false
    init(_ task: BGTask) { self.task = task }
    func finish(_ success: Bool) {
        lock.lock()
        let first = !finished
        finished = true
        lock.unlock()
        if first { task.setTaskCompleted(success: success) }
    }
}
