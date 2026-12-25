import Foundation

/// The subtitles the addons have for the video that plays (rules in core/src/tracks.rs). The addons are asked when the
/// list opens or a remembered choice needs it, and a file goes to VLC only once it is picked: VLC opens every subtitle
/// file it gets, which makes starting and seeking slow. The same as android/src/com/codio/tv/ui/AddonSubs.java.
@MainActor
final class AddonSubs: ObservableObject {
    struct Row: Identifiable {
        let json: JSON
        var id: String { url }
        var url: String { jstr(json, "url") ?? "" }
        var label: String { jstr(json, "label") ?? "" }
        var detail: String { jstr(json, "detail") ?? "" }
    }

    /// What this needs from the playing video.
    struct Video {
        /// Arguments for the core's subtitleRequests: {addons, type, id, stream}.
        var request: () -> JSON
        /// Arguments for the core's subtitleLanguages: {saved, settings}.
        var languages: () -> JSON
        /// Hands VLC a subtitle file.
        var add: (String) -> Void
        /// Turns a subtitle track on.
        var select: (Int) -> Void
        /// The viewer picked these in the list.
        var chosen: (Row) -> Void
        var toast: (String) -> Void
    }

    /// Subtitles that were picked show up as a track within this time, or they didn't load.
    private static let loadTime: UInt64 = 20_000_000_000

    var video: Video?
    /// nil until the addons have been asked.
    @Published private(set) var rows: [Row]?
    @Published private(set) var loading = false
    /// Files VLC has, and their track ids.
    @Published private var added: [String: Int] = [:]
    /// Handed to VLC, its track isn't there yet.
    @Published private var waiting: Row?
    private var before: Set<Int> = []
    private var tracks: [JSON] = []
    private var requests: [JSON]?
    private var then: [() -> Void] = []
    private var session = 0
    private var pick = 0

    /// Another movie or episode.
    func reset() {
        session += 1
        requests = nil
        rows = nil
        loading = false
        then = []
        newFile()
    }

    /// VLC opens a new file, without the subtitles added to the last one.
    func newFile() {
        pick += 1
        waiting = nil
        added = [:]
        tracks = []
    }

    private func asked() -> [JSON] {
        if let r = requests { return r }
        let r = video.flatMap { Core.call("subtitleRequests", $0.request()) as? [JSON] } ?? []
        requests = r
        return r
    }

    /// Some addon may have subtitles for this video.
    var available: Bool { !asked().isEmpty }

    /// Loads the list unless it is there already, then runs done (not when another video starts meanwhile).
    func load(_ done: (() -> Void)? = nil) {
        if rows != nil {
            done?()
            return
        }
        if let d = done { then.append(d) }
        guard !loading else { return }
        loading = true
        let s = session, all = asked()
        // Not from addons that don't answer lately, unless there is no other.
        let plan = AddonHealth.shared.plan(all.map { jstr($0, "url") ?? "" }, must: true)
        for (r, p) in zip(all, plan) where p == .check { AddonHealth.shared.check(jstr(r, "url") ?? "") }
        let reqs = zip(all, plan).filter { $0.1 == .ask }.map { $0.0 }
        let who = video?.languages() ?? [:]
        Task {
            // All addons at once; each has the core's time limit.
            let asking = reqs.map { r in
                Task { () -> JSON? in
                    guard let answer = try? await Net.addon(jstr(r, "url") ?? "") else { return nil }
                    return ["addon": jstr(r, "addon") ?? "Addon", "answer": answer]
                }
            }
            var answers: [JSON] = []
            for a in asking { if let got = await a.value { answers.append(got) } }
            guard s == session else { return }
            let all = answers
            let list = await Task.detached(priority: .userInitiated) { () -> [JSON] in
                let languages = Core.call("subtitleLanguages", who) ?? [String]()
                return (Core.call("subtitleRows", ["answers": all, "languages": languages] as JSON) as? [JSON]) ?? []
            }.value
            guard s == session else { return }
            loading = false
            rows = list.map { Row(json: $0) }
            clog("\(list.count) subtitles from addons", area: "play")
            let run = then
            then = []
            run.forEach { $0() }
        }
    }

    /// The viewer picked these.
    func choose(_ row: Row) {
        video?.chosen(row)
        play(row)
    }

    func play(_ row: Row) {
        pick += 1
        if let id = added[row.url] {
            waiting = nil
            video?.select(id)
            return
        }
        waiting = row
        before = Set(AddonSubs.subs(tracks))
        video?.add(row.url)
        let p = pick
        Task {
            try? await Task.sleep(nanoseconds: AddonSubs.loadTime)
            guard pick == p, waiting != nil else { return }
            waiting = nil
            clog("subtitles didn't load", "W", area: "play")
            video?.toast("Those subtitles didn't load. Try another one.")
        }
    }

    /// The viewer went for something else (off, or a track of the video's own).
    func cancel() {
        pick += 1
        waiting = nil
    }

    private static func subs(_ tracks: [JSON]) -> [Int] {
        tracks.filter { jstr($0, "type") == "sub" }.compactMap { jint($0, "id") }
    }

    /// VLC's track list changed.
    func tracks(_ list: [JSON]) {
        tracks = list
        guard let w = waiting, let id = AddonSubs.subs(list).first(where: { !before.contains($0) && !added.values.contains($0) }) else { return }
        added[w.url] = id
        waiting = nil
        video?.select(id)
    }

    /// This track came from an addon: menus list it there, not among the video's own.
    func owns(_ track: Int) -> Bool { added.values.contains(track) }

    func waitingFor(_ row: Row) -> Bool { waiting?.url == row.url }

    func on(_ row: Row, _ sid: Int) -> Bool { waiting != nil ? waitingFor(row) : added[row.url] == sid }

    /// The addon subtitles that are on (or on their way).
    func current(_ sid: Int) -> Row? { waiting ?? rows?.first { on($0, sid) } }
}
