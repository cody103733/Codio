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
