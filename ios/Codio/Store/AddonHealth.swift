import Foundation

/// Addons that don't answer aren't waited for twice. The rules are the shared core's (core/src/health.rs), the same on
/// every Codio app; this keeps its state, sends the background checks and passes on the notice. Every addon request
/// reports here through Net.addon.
@MainActor
final class AddonHealth: ObservableObject {
    static let shared = AddonHealth()
    enum Plan: String { case ask, check, skip }

    /// The installed addons, and how to show a short notice (Engine sets both).
    var addons: () -> [Addon] = { [] }
    var tell: (String) -> Void = { _ in }
    /// Goes up when an addon went out or came back.
    @Published private(set) var version = 0

    private static let key = "addon_health_v1"
    private var state: JSON

    private init() {
        let saved = UserDefaults.standard.data(forKey: Self.key).flatMap { try? JSONSerialization.jsonObject(with: $0) }
        state = saved as? JSON ?? [:]
    }

    private func call(_ fn: String, _ args: JSON) -> JSON? {
        var a = args
        a["state"] = state
        a["now"] = (Date().timeIntervalSince1970 * 1000).rounded()
        guard let r = Core.call(fn, a) as? JSON, let s = r["state"] as? JSON else { return nil }
        state = s
        if jbool(r, "save") ?? false {
            UserDefaults.standard.set(try? JSONSerialization.data(withJSONObject: s), forKey: Self.key)
            version += 1
        }
        return r
    }

    /// For each address: ask (and wait for it), check (ask without waiting: its next try after it was out) or skip.
    /// must: the viewer is after exactly this, so when all of them are out they are asked after all.
    func plan(_ urls: [String], must: Bool, peers: [String]? = nil) -> [Plan] {
        var args: JSON = ["urls": urls, "must": must]
        if let p = peers { args["peers"] = p }
        let p = call("addonPlan", args)?["plan"] as? [String] ?? []
        return urls.indices.map { $0 < p.count ? Plan(rawValue: p[$0]) ?? .ask : .ask }
    }

    /// Is this address worth waiting for? When it is time for its next try, that goes out in the background.
    func worthWaiting(_ url: String, must: Bool, peers: [String]? = nil) -> Bool {
        let p = plan([url], must: must, peers: peers)[0]
        if p == .check { check(url) }
        return p == .ask
    }

    /// The same for a list on Home or in Search: asked anyway when every addon that has lists is out.
    func worthWaitingList(_ url: String, must: Bool) -> Bool {
        let lists = addons().filter { !(($0.manifest["catalogs"] as? [Any]) ?? []).isEmpty }
        return worthWaiting(url, must: must, peers: lists.map(\.transportUrl))
    }

    /// How a request ended. ok: the server answered, also when it has nothing.
    func heard(_ url: String, ok: Bool, ms: Double) {
        // Another addon's address can be the start of this one's (the same server with and without settings in it).
        let name = addons().filter { url.hasPrefix($0.base + "/") }.max { $0.base.count < $1.base.count }?.name ?? ""
        guard let text = jstr(call("addonHeard", ["url": url, "name": name, "ok": ok, "ms": ms.rounded()]), "notice") else { return }
        clog(text, "W", area: "addons")
        tell(text)
    }

    func check(_ url: String) {
        Task { _ = try? await Net.addon(url, now: true) }
    }

    /// Asks addons that are out again, in the background: those whose next try is due, or all (the Addons page).
    func checkAll(_ all: Bool) {
        let installed = addons().map(\.transportUrl)
        // Not read yet: everything would be forgotten.
        guard !installed.isEmpty else { return }
        for url in call("addonChecks", ["addons": installed, "all": all])?["urls"] as? [String] ?? [] { check(url) }
    }

    /// Per addon that is out (its address without /manifest.json) the line for the Addons page.
    func texts() -> [String: String] {
        let now = (Date().timeIntervalSince1970 * 1000).rounded()
        return Core.call("addonsDown", ["state": state, "now": now] as JSON) as? [String: String] ?? [:]
    }
}
