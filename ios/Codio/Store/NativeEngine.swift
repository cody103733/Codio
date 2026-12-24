import Foundation

/// Codio's own engine: the Stremio account, the addon list, settings and the library, kept by the app itself instead
/// of the hidden web page. The rules are in the shared core (core/src/account.rs, core/src/library.rs); this class
/// sends the requests and keeps the files. The saved shapes are Stremio's own, so the first start adopts what the web
/// page had saved (adoptWeb) and Store reads both the same way (Store.update(storage:)).
/// The same as android/src/com/codio/tv/ui/Engine.java.
@MainActor
final class NativeEngine {
    /// Does the app run on this engine (true, since iPhone 0.27.0) or on the hidden web page (false)? Five taps on the
    /// version line in Settings switch back, in case something is wrong with it (read once per launch).
    static let on = switchedOn
    static var switchedOn: Bool {
        get { UserDefaults.standard.object(forKey: "native_engine") as? Bool ?? true }
        set { UserDefaults.standard.set(newValue, forKey: "native_engine") }
    }

    static let shared = NativeEngine()

    /// Changes (read the storage again) and events ("AddonInstalled", "Error:<event>", message).
    var onChange: (() -> Void)?
    var onEvent: ((String, String?) -> Void)?

    private(set) var profile: JSON = [:]
    private var items: [String: JSON] = [:]
    private(set) var autoPlay: JSON = NativeEngine.firstAutoPlay
    /// First run: Smart auto-play on with sources hidden, bitrate cap 70 Mbit/s (changeable in Settings).
    private static let firstAutoPlay: JSON = ["enabled": true, "hideSources": true, "maxBitrateMbps": 70]
    private(set) var adopted = false

    private let dir: URL = {
        let d = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("engine", isDirectory: true)
        try? FileManager.default.createDirectory(at: d, withIntermediateDirectories: true)
        return d
    }()

    private init() {
        let p = read("profile.json")
        adopted = p != nil
        profile = (parseJSON(p) as? JSON) ?? NativeEngine.signedOut(nil)
        items = NativeEngine.readItems(read("library.json"))
        if let a = parseJSON(read("autoplay.json")) as? JSON { autoPlay = a }
    }

    // MARK: - what the screens read

    var authKey: String? { jstr(profile["auth"] as? JSON, "key") }
    private var uid: String? { jstr((profile["auth"] as? JSON)?["user"] as? JSON, "_id") }

    func item(_ id: String) -> JSON? { items[id] }

    /// For Store.update(storage:): the same strings the web page saved.
    var storage: JSON {
        ["profile": toJSONString(profile), "library": libraryText, "autoplay": toJSONString(autoPlay)]
    }

    private var libraryText: String {
        toJSONString(["uid": uid.map { $0 as Any } ?? NSNull(), "items": items] as JSON)
    }

    func setAutoPlay(_ settings: JSON) {
        autoPlay = settings
        write("autoplay.json", toJSONString(settings))
    }

    // MARK: - files

    private static func readItems(_ text: String?) -> [String: JSON] {
        guard let b = parseJSON(text) as? JSON, let all = b["items"] as? JSON else { return [:] }
        var out: [String: JSON] = [:]
        for (k, v) in all { if let it = v as? JSON { out[k] = it } }
        return out
    }

    private func read(_ name: String) -> String? {
        try? String(contentsOf: dir.appendingPathComponent(name), encoding: .utf8)
    }

    private func write(_ name: String, _ text: String) {
        do {
            try Data(text.utf8).write(to: dir.appendingPathComponent(name), options: .atomic)
        } catch {
            clog("engine: can't save \(name): \(error)", "E", area: "engine")
        }
    }

    private func saveProfile() {
        write("profile.json", toJSONString(profile))
        adopted = true
    }

    private func libraryChanged() {
        write("library.json", libraryText)
        onChange?()
    }

    private func event(_ name: String, _ message: String? = nil) {
        clog("engine event \(name)\(message.map { ": " + $0 } ?? "")", area: "engine")
        onEvent?(name, message)
    }

    /// The web page's saved profile and library, taken over once (the first start on this engine).
    func adoptWeb(_ web: JSON) {
        guard !adopted else { return }
        // A copy of what the web page had, untouched, in case the first runs on this engine write something wrong.
        write("web-backup.json", toJSONString(web))
        profile = (parseJSON(web["profile"] as? String) as? JSON) ?? NativeEngine.signedOut(nil)
        items = NativeEngine.readItems(web["library"] as? String)
        merge(Array(NativeEngine.readItems(web["recent"] as? String).values))
        if let a = parseJSON(web["autoplay"] as? String) as? JSON { setAutoPlay(a) }
        clog("engine took over the web page's profile and \(items.count) library items", area: "engine")
        saveProfile()
        libraryChanged()
    }

    // MARK: - the core and the account

    private static func signedOut(_ settings: JSON?) -> JSON {
        (Core.call("accountSignedOut", ["settings": settings.map { $0 as Any } ?? NSNull()]) as? JSON) ?? [:]
    }

    struct AccountError: LocalizedError {
        let message: String
        var errorDescription: String? { message }
    }

    /// One account request: the result, or an error with the account's message.
    private func api(_ method: String, _ args: JSON = [:]) async throws -> Any {
        var a = args
        a["method"] = method
        if a["authKey"] == nil, let k = authKey { a["authKey"] = k }
        guard let req = Core.call("accountRequest", a) as? JSON, let url = jstr(req, "url").flatMap(URL.init(string:)),
              let body = req["body"] as? JSON else { throw AccountError(message: "Codio couldn't make that request") }
        var r = URLRequest(url: url)
        r.httpMethod = "POST"
        r.setValue("application/json", forHTTPHeaderField: "Content-Type")
        r.httpBody = try JSONSerialization.data(withJSONObject: body)
        r.cachePolicy = .reloadIgnoringLocalCacheData
        let (data, _) = try await Net.session.data(for: r)
        guard let answer = try JSONSerialization.jsonObject(with: data) as? JSON else { throw AccountError(message: "The Stremio account sent an answer Codio can't read") }
        if let e = answer["error"], !(e is NSNull) {
            throw AccountError(message: jstr(e as? JSON, "message") ?? (e as? String) ?? "The Stremio account didn't answer")
        }
        return answer["result"] ?? NSNull()
    }

    // MARK: - actions from the screens

    /// A Ctx action as the web engine took them (name and args).
    func dispatch(_ name: String, _ args: Any?) {
        Task {
            do {
                try await act(name, args)
            } catch {
                clog("engine: \(name) failed: \(error.localizedDescription)", "E", area: "engine")
                event("Error:" + name, error.localizedDescription)
            }
        }
    }

    private func act(_ name: String, _ args: Any?) async throws {
        let now = Date().timeIntervalSince1970 * 1000
        switch name {
        case "Authenticate":
            guard let a = args as? JSON else { return }
            if jstr(a, "type") == "LoginWithToken", let token = jstr(a, "token") {
                let auth = try await api("loginWithToken", ["token": token])
                try await signedIn((auth as? JSON) ?? [:])
            } else {
                let auth = try await api("login", ["email": a["email"] ?? "", "password": a["password"] ?? ""])
                try await signedIn((auth as? JSON) ?? [:])
            }
        case "Logout":
            if authKey != nil { _ = try? await api("logout") }
            profile = NativeEngine.signedOut(profile["settings"] as? JSON)
            items = [:]
            saveProfile()
            libraryChanged()
            event("UserLoggedOut")
        case "InstallAddon", "UninstallAddon":
            guard let d = args as? JSON,
                  let r = Core.call(name == "InstallAddon" ? "accountInstall" : "accountUninstall", ["profile": profile, "addon": d]) as? JSON else { return }
            if let e = jstr(r, "error") { throw AccountError(message: e) }
            profile = (r["profile"] as? JSON) ?? profile
            saveProfile()
            onChange?()
            event(name == "InstallAddon" ? "AddonInstalled" : "AddonUninstalled")
            if jbool(r, "push") == true { _ = try await api("addonCollectionSet", ["addons": profile["addons"] ?? []]) }
        case "UpdateSettings":
            guard let s = args as? JSON, let r = Core.call("accountSettings", ["profile": profile, "settings": s]) as? JSON,
                  jbool(r, "changed") == true else { return }
            profile = (r["profile"] as? JSON) ?? profile
            saveProfile()
            onChange?()
        case "AddToLibrary":
            guard let meta = args as? JSON, let id = jstr(meta, "id") else { return }
            await put(Core.call("libraryAdd", ["item": items[id].map { $0 as Any } ?? NSNull(), "meta": meta, "now": now]) as? JSON)
        case "RemoveFromLibrary", "RewindLibraryItem":
            guard let id = args as? String, let it = items[id] else { return }
            await put(Core.call(name == "RemoveFromLibrary" ? "libraryRemove" : "libraryRewind", it) as? JSON)
        case "SyncLibraryWithAPI":
            try await syncLibrary()
        default:
            clog("engine: action not handled: \(name)", "W", area: "engine")
        }
    }

    /// A new account: its addons and library replace the ones here.
    private func signedIn(_ auth: JSON) async throws {
        profile = (Core.call("accountSignedIn", ["profile": profile, "auth": auth]) as? JSON) ?? profile
        items = [:]
        saveProfile()
        libraryChanged()
        event("UserAuthenticated")
        try await pullAddons()
        try await pullLibrary()
    }

    // MARK: - library

    /// Saves an item (its time moves on only when something changed) and sends it to the account.
    func put(_ item: JSON?) async {
        guard let item = item, let id = jstr(item, "_id"),
              let r = Core.call("libraryTouch", ["item": item, "before": items[id].map { $0 as Any } ?? NSNull(), "now": Date().timeIntervalSince1970 * 1000]) as? JSON,
              jbool(r, "changed") == true, let saved = r["item"] as? JSON else { return }
        items[id] = saved
        libraryChanged()
        if authKey != nil {
            do { _ = try await api("datastorePut", ["changes": [saved]]) } catch {
                clog("engine: library item not sent yet (\(error.localizedDescription))", "W", area: "engine")
            }
        }
    }

    /// Progress while a video plays (core/src/library.rs progress), not saved yet.
    func progress(_ meta: JSON, _ videos: [JSON], _ videoId: String, timeMs: Double, durationMs: Double) -> JSON? {
        let id = jstr(meta, "id") ?? ""
        let r = Core.call("libraryProgress", ["item": items[id].map { $0 as Any } ?? NSNull(), "meta": meta, "videos": videos, "videoId": videoId,
                                              "time": timeMs, "duration": durationMs, "now": Date().timeIntervalSince1970 * 1000]) as? JSON
        return r?["item"] as? JSON
    }

    private func merge(_ incoming: [JSON]) {
        guard let merged = Core.call("libraryMerge", ["mine": Array(items.values), "incoming": incoming]) as? [JSON] else { return }
        var out: [String: JSON] = [:]
        for it in merged { if let id = jstr(it, "_id") { out[id] = it } }
        items = out
    }

    // MARK: - sync with the account

    /// At start and now and then: the user, the addon list and the library, both ways.
    func sync() async {
        guard let key = authKey else { return }
        syncedAt = Date()
        if let user = try? await api("getUser"), let p = Core.call("accountWithUser", ["profile": profile, "authKey": key, "user": user]) as? JSON {
            profile = p
            saveProfile()
        }
        do { try await pullAddons() } catch { event("Error:PullAddonsFromAPI", error.localizedDescription) }
        do { try await syncLibrary() } catch { clog("engine: library not synced (\(error.localizedDescription))", "W", area: "engine") }
    }

    /// Coming back to the app: a phone keeps apps open for days, so the start alone isn't enough.
    func syncIfOld() async {
        if Date().timeIntervalSince(syncedAt) > 300 { await sync() }
    }
    private var syncedAt = Date.distantPast

    private func pullAddons() async throws {
        let answer: Any
        do { answer = try await api("addonCollectionGet") } catch {
            profile = ((Core.call("accountWithAddons", ["profile": profile, "answer": JSON()]) as? JSON)?["profile"] as? JSON) ?? profile
            throw error
        }
        guard let r = Core.call("accountWithAddons", ["profile": profile, "answer": answer]) as? JSON, let p = r["profile"] as? JSON else { return }
        profile = p
        saveProfile()
        if !((r["changed"] as? [Any]) ?? []).isEmpty { onChange?() }
    }

    private func pullLibrary() async throws {
        let all = (try await api("datastoreGet", ["all": true]) as? [JSON]) ?? []
        merge(all)
        libraryChanged()
    }

    private func syncLibrary() async throws {
        guard authKey != nil else { return }
        let remote = try await api("datastoreMeta")
        guard let plan = Core.call("librarySyncPlan", ["local": Array(items.values), "remote": remote, "now": Date().timeIntervalSince1970 * 1000]) as? JSON else { return }
        let pull = (plan["pull"] as? [String]) ?? [], push = (plan["push"] as? [String]) ?? []
        if !pull.isEmpty {
            merge((try await api("datastoreGet", ["ids": pull, "all": false]) as? [JSON]) ?? [])
            libraryChanged()
        }
        let changes = push.compactMap { items[$0] }
        if !changes.isEmpty { _ = try await api("datastorePut", ["changes": changes]) }
        clog("engine: library synced, \(pull.count) in, \(changes.count) out", area: "engine")
    }
}
