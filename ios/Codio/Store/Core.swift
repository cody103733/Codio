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
