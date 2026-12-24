import Foundation

@_silgen_name("codio_core_call")
private func codio_core_call(_ request: UnsafePointer<CChar>) -> UnsafeMutablePointer<CChar>?

@_silgen_name("codio_core_free")
private func codio_core_free(_ reply: UnsafeMutablePointer<CChar>?)

/// Codio's shared core (core/ in the repository, Rust), linked in as a static library: the same rules the Windows,
/// Android and engine code use. One JSON call: {"fn": name, "args": ...} in, {"ok": result} or {"error": text} out.
enum Core {
    /// The function's result (decoded JSON), or nil when the call failed (logged).
    static func call(_ fn: String, _ args: Any) -> Any? {
        let r = attempt(fn, args)
        if let error = r.error { clog("core \(fn): \(error)", "E", area: "core") }
        return r.ok
    }

    /// The same, with the core's own words when it says no (they can be shown, e.g. "That link isn't a music addon").
    static func attempt(_ fn: String, _ args: Any) -> (ok: Any?, error: String?) {
        // data(withJSONObject:) throws an Objective-C exception (which closes the app) for values JSON can't hold,
        // such as NaN or a Swift type: check first.
        let message: [String: Any] = ["fn": fn, "args": args]
        guard JSONSerialization.isValidJSONObject(message) else { return (nil, "arguments are not valid JSON") }
        guard let data = try? JSONSerialization.data(withJSONObject: message),
              let request = String(data: data, encoding: .utf8) else { return (nil, "arguments couldn't be sent") }
        guard let reply = request.withCString({ codio_core_call($0) }) else { return (nil, "no answer") }
        defer { codio_core_free(reply) }
        guard let obj = (try? JSONSerialization.jsonObject(with: Data(String(cString: reply).utf8), options: [.fragmentsAllowed])) as? [String: Any] else {
            return (nil, "an answer that isn't JSON")
        }
        if let error = obj["error"] as? String { return (nil, error) }
        return (obj["ok"], nil)
    }
}

/// What is in Codio's menus (Settings, the tabs, the Home pills, the filters, the title page buttons and the Music
/// sections), decided by the core for all the apps. Each screen maps the ids to its own pages, actions and icons, and
/// skips an id it doesn't know. Read once, the first time a screen needs it.
enum Menus {
    struct Item: Identifiable {
        let id: String
        let label: String
        /// The label while it is on, such as the Library button of a title that is in the Library.
        var labelOn: String? = nil
    }

    static let all: [String: Any] = {
        guard let m = Core.call("menus", ["platform": "iphone"]) as? [String: Any] else {
            clog("no menus from the core: Settings shows only its own pages", "E", area: "core")
            return [:]
        }
        return m
    }()

    static var settings: [String: Any] { all["settings"] as? [String: Any] ?? [:] }

    static let tabs = list("tabs")
    static let homePills = list("homePills")
    static let searchKinds = list("searchKinds")
    static let searchHint = list("searchHint")
    static let libraryFilters = list("libraryFilters")
    static let titleButtons = list("titleButtons")
    static let musicSections = list("musicSections")

    /// An item's label by id ("" when the list doesn't have it).
    static func label(_ list: [Item], _ id: String) -> String {
        list.first { $0.id == id }?.label ?? ""
    }

    private static func list(_ name: String) -> [Item] {
        ((all[name] as? [[String: Any]]) ?? []).compactMap { i in
            guard let id = i["id"] as? String, let label = i["label"] as? String else { return nil }
            return Item(id: id, label: label, labelOn: i["labelOn"] as? String)
        }
    }

    /// Cleans an error-log line (core/src/logclean.rs). Logs nothing itself, so the error log can use it; nil when the
    /// core couldn't answer.
    static func logClean(_ text: String) -> String? {
        guard let data = try? JSONSerialization.data(withJSONObject: ["fn": "logClean", "args": ["text": text]]),
              let request = String(data: data, encoding: .utf8),
              let reply = request.withCString({ codio_core_call($0) }) else { return nil }
        defer { codio_core_free(reply) }
        let obj = (try? JSONSerialization.jsonObject(with: Data(String(cString: reply).utf8))) as? [String: Any]
        return obj?["ok"] as? String
    }
}
