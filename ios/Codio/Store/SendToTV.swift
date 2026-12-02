import Foundation
import UIKit

/// Send to TV (SEND.md): finds the Codio TVs and PCs on this Wi-Fi (they announce themselves as _codio._tcp),
/// sends them what to play, and works them as a remote. When no TV is on the same Wi-Fi, what was sent goes into
/// the account (hidden entry codio:sendto) and the TV offers it the next time Codio opens there.
/// Android's SendTv.java speaks the same.
final class SendToTV: NSObject, ObservableObject, NetServiceBrowserDelegate, NetServiceDelegate {
    static let shared = SendToTV()
    static let port = 47632
    static let accountId = "codio:sendto"

    struct Receiver: Identifiable, Equatable {
        var id: String
        var name: String
        var host: String
        var port: Int
        var kind: String
        var base: String { "http://\(host.contains(":") ? "[\(host)]" : host):\(port)/codio/" }
    }

    @Published private(set) var found: [Receiver] = []
    @Published private(set) var searching = false
    private var browser: NetServiceBrowser?
    private var resolving: [NetService] = []

    // MARK: Finding TVs

    /// Looks on the Wi-Fi, and asks every TV this phone has sent to before (works where announcements are blocked).
    func start() {
        stop()
        found = []
        searching = true
        let b = NetServiceBrowser()
        b.delegate = self
        b.searchForServices(ofType: "_codio._tcp.", inDomain: "local.")
        browser = b
        for hp in known {
            Task {
                if let r = await Self.probe(hp) { await MainActor.run { self.add(r) } }
            }
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 7) { [weak self] in self?.searching = false }
    }

    func stop() {
        browser?.stop()
        browser = nil
        for s in resolving { s.stop() }
        resolving = []
        searching = false
    }

    private func add(_ r: Receiver) {
        if let i = found.firstIndex(where: { $0.id == r.id || ($0.host == r.host && $0.port == r.port) }) {
            found[i] = r
        } else {
            found.append(r)
        }
    }

    func netServiceBrowser(_ browser: NetServiceBrowser, didFind service: NetService, moreComing: Bool) {
        service.delegate = self
        resolving.append(service)
        service.resolve(withTimeout: 6)
    }

    func netServiceDidResolveAddress(_ sender: NetService) {
        guard let host = Self.ipv4(sender.addresses ?? []) else { return }
        let txt = NetService.dictionary(fromTXTRecord: sender.txtRecordData() ?? Data())
        func t(_ k: String) -> String? { txt[k].flatMap { String(data: $0, encoding: .utf8) } }
        let r = Receiver(id: t("id") ?? "\(host):\(sender.port)", name: t("name") ?? sender.name, host: host,
                         port: sender.port, kind: t("kind") ?? "tv")
        add(r)
        resolving.removeAll { $0 === sender }
    }

    func netService(_ sender: NetService, didNotResolve errorDict: [String: NSNumber]) {
        resolving.removeAll { $0 === sender }
    }

    private static func ipv4(_ list: [Data]) -> String? {
        for data in list {
            var ip: String?
            data.withUnsafeBytes { (p: UnsafeRawBufferPointer) in
                guard let base = p.baseAddress, p.count >= MemoryLayout<sockaddr_in>.size else { return }
                let sa = base.assumingMemoryBound(to: sockaddr.self).pointee
                guard sa.sa_family == sa_family_t(AF_INET) else { return }
                var addr = base.assumingMemoryBound(to: sockaddr_in.self).pointee.sin_addr
                var buf = [CChar](repeating: 0, count: Int(INET_ADDRSTRLEN))
                if inet_ntop(AF_INET, &addr, &buf, socklen_t(INET_ADDRSTRLEN)) != nil { ip = String(cString: buf) }
            }
            if let ip { return ip }
        }
        return nil
    }

    /// Asks host[:port] whether Codio is there.
    static func probe(_ hostPort: String) async -> Receiver? {
        var host = hostPort.trimmingCharacters(in: .whitespaces)
        var port = Self.port
        if let c = host.lastIndex(of: ":"), host.firstIndex(of: ":") == c, let p = Int(host[host.index(after: c)...]) {
            port = p
            host = String(host[..<c])
        }
        guard !host.isEmpty else { return nil }
        let r = Receiver(id: "\(host):\(port)", name: host, host: host, port: port, kind: "tv")
        guard let o = try? await http(r, "info", nil, timeout: 3), jstr(o, "app") == "codio" else { return nil }
        return Receiver(id: jstr(o, "id") ?? r.id, name: jstr(o, "name") ?? host, host: host, port: port, kind: jstr(o, "kind") ?? "tv")
    }

    private var known: [String] { UserDefaults.standard.stringArray(forKey: "send_known") ?? [] }

    private func remember(_ r: Receiver) {
        let hp = "\(r.host):\(r.port)"
        UserDefaults.standard.set(([hp] + known.filter { $0 != hp }).prefix(6).map { $0 }, forKey: "send_known")
    }

    // MARK: Talking to a TV

    /// What to play, as the TV wants it (SEND.md). start 0 = from the TV's own saved spot.
    static func request(_ m: Meta, _ videoId: String, start: Double, profile: Profiles.Profile?, from: String) -> JSON {
        var o: JSON = ["type": m.type, "id": m.id, "videoId": videoId, "name": m.name, "time": max(0, start.rounded()), "from": from]
        if let p = m.poster { o["poster"] = p }
        if let p = profile { o["profile"] = ["email": p.email, "name": p.name] }
        if let v = m.videos.first(where: { $0.id == videoId }), v.season > 0 || v.episode > 0 {
            o["episode"] = "S\(v.season) E\(v.episode)"
            if !v.title.isEmpty { o["episodeTitle"] = v.title }
        }
        return o
    }

    static func label(_ r: JSON) -> String {
        let e = jstr(r, "episode") ?? ""
        return (jstr(r, "name") ?? "") + (e.isEmpty ? "" : "  ·  " + e)
    }

    struct Failure: Error { let message: String }

    func play(_ r: Receiver, _ req: JSON) async throws {
        let a = try await Self.http(r, "play", req, timeout: 6)
        guard (a["ok"] as? Bool) == true else { throw Failure(message: jstr(a, "error") ?? "The TV said no") }
        await MainActor.run { self.remember(r) }
    }

    /// action: pause, play, toggle, seek (value = seconds), skip (value = +/- seconds), next, stop.
    static func control(_ r: Receiver, _ action: String, _ value: Double = 0) async throws {
        let a = try await http(r, "control", ["action": action, "value": value], timeout: 6)
        guard (a["ok"] as? Bool) == true else { throw Failure(message: jstr(a, "error") ?? "The TV said no") }
    }

    static func status(_ r: Receiver) async -> JSON? {
        try? await http(r, "status", nil, timeout: 3)
    }

    private static func http(_ r: Receiver, _ what: String, _ body: JSON?, timeout: TimeInterval) async throws -> JSON {
        guard let url = URL(string: r.base + what) else { throw Failure(message: "Bad address") }
        var req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: timeout)
        req.setValue("1", forHTTPHeaderField: "X-Codio")
        if let body {
            req.httpMethod = "POST"
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.httpBody = try JSONSerialization.data(withJSONObject: body)
        }
        do {
            let (d, _) = try await URLSession.shared.data(for: req)
            guard let o = (try? JSONSerialization.jsonObject(with: d)) as? JSON else { throw Failure(message: "The TV said no") }
            return o
        } catch let f as Failure {
            throw f
        } catch {
            throw Failure(message: "Couldn't reach \(r.name)")
        }
    }

    // MARK: Through the account (not on the same Wi-Fi)

    static func sendThroughAccount(authKey: String?, _ req: JSON) async throws {
        guard let authKey else { throw Failure(message: "Sign in first, in Settings.") }
        var o = req
        o["at"] = Int(Date().timeIntervalSince1970 * 1000)
        o["nonce"] = String(UInt64.random(in: 1...UInt64.max), radix: 16)
        let text = String(data: try JSONSerialization.data(withJSONObject: o), encoding: .utf8) ?? ""
        do {
            _ = try await Vault.call("datastorePut", ["authKey": authKey, "collection": "libraryItem",
                                                      "changes": [Vault.hidden(accountId, text)]])
        } catch {
            throw Failure(message: "Couldn't reach your account. Check the connection and try again.")
        }
    }

    static func clock(_ sec: Double) -> String {
        let s = max(0, Int(sec.rounded()))
        return s >= 3600 ? String(format: "%d:%02d:%02d", s / 3600, (s % 3600) / 60, s % 60) : String(format: "%d:%02d", s / 60, s % 60)
    }
}
