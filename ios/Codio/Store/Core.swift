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
        // data(withJSONObject:) throws an Objective-C exception (which closes the app) for values JSON can't hold,
        // such as NaN or a Swift type: check first.
        let message: [String: Any] = ["fn": fn, "args": args]
        guard JSONSerialization.isValidJSONObject(message) else {
            clog("core \(fn): arguments are not valid JSON", "E", area: "core")
            return nil
        }
        guard let data = try? JSONSerialization.data(withJSONObject: message),
              let request = String(data: data, encoding: .utf8) else { return nil }
        guard let reply = request.withCString({ codio_core_call($0) }) else { return nil }
        defer { codio_core_free(reply) }
        guard let obj = (try? JSONSerialization.jsonObject(with: Data(String(cString: reply).utf8), options: [.fragmentsAllowed])) as? [String: Any] else {
            return nil
        }
        if let error = obj["error"] as? String {
            clog("core \(fn): \(error)", "E", area: "core")
            return nil
        }
        return obj["ok"]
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
}
