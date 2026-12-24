import CryptoKit
import Foundation

/// Calls to one server start at least `gap` seconds apart (MusicBrainz asks for no more than one a second).
/// Waiting calls go newest first, like Codio for Windows: a page just opened (an album) asks last, after the dozens of
/// lookups the page before it queued, and used to wait for all of them. Background work (matching chart albums and
/// artists) only runs when no page is waiting.
actor MusicSpacer {
    static let shared = MusicSpacer()
    private var next: [String: Date] = [:]
    private var waiting: [String: [Int]] = [:]
    private var ticket = 0

    func wait(_ key: String, gap: TimeInterval) async {
        ticket += 1
        let me = ticket
        waiting[key, default: []].append(me)
        while true {
            let now = Date()
            let at = next[key] ?? now
            if waiting[key]?.last == me, at <= now {
                waiting[key]?.removeLast()
                next[key] = now.addingTimeInterval(gap)
                return
            }
            let delay = waiting[key]?.last == me ? max(0.01, at.timeIntervalSince(now)) : 0.05
            try? await Task.sleep(nanoseconds: UInt64(min(delay, 0.25) * 1_000_000_000))
        }
    }

    private var backgroundBusy: Set<String> = []

    /// Background work: one at a time, and only once nothing else is waiting for that server, so a page you open
    /// goes first.
    func waitBackground(_ key: String, gap: TimeInterval) async {
        while backgroundBusy.contains(key) { try? await Task.sleep(nanoseconds: 200_000_000) }
        backgroundBusy.insert(key)
        while !(waiting[key] ?? []).isEmpty || (next[key].map { $0 > Date() } ?? false) {
            try? await Task.sleep(nanoseconds: 50_000_000)
        }
        next[key] = Date().addingTimeInterval(gap)
        backgroundBusy.remove(key)
    }
}

struct MusicReply {
    var status: Int
    var retryAfter: Int?
    var json: Any?
}

/// The network part of Music: metadata calls are spaced, cached on disk and sent with Codio's User-Agent.
enum MusicNet {
    static let agent = "Codio/1.0 ( https://github.com/cody103733/Codio )"
    static let day: TimeInterval = 24 * 3600

    static let session: URLSession = {
        let c = URLSessionConfiguration.default
        c.timeoutIntervalForRequest = 15
        c.requestCachePolicy = .useProtocolCachePolicy
        c.urlCache = URLCache(memoryCapacity: 30_000_000, diskCapacity: 300_000_000)
        return URLSession(configuration: c)
    }()

    static let dir: URL = {
        let d = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent("music", isDirectory: true)
        try? FileManager.default.createDirectory(at: d, withIntermediateDirectories: true)
        return d
    }()

    private static func file(_ key: String) -> URL {
        let digest = SHA256.hash(data: Data(key.utf8))
        return dir.appendingPathComponent(digest.map { String(format: "%02x", $0) }.joined() + ".json")
    }

    static func readCache(_ key: String, ttl: TimeInterval) -> Data? {
        let f = file(key)
        guard let attrs = try? FileManager.default.attributesOfItem(atPath: f.path),
              let modified = attrs[.modificationDate] as? Date,
              Date().timeIntervalSince(modified) < ttl else { return nil }
        return try? Data(contentsOf: f)
    }

    static func writeCache(_ key: String, _ data: Data) {
        try? data.write(to: file(key), options: .atomic)
    }

    static func parse(_ data: Data) -> Any? {
        try? JSONSerialization.jsonObject(with: data, options: [.fragmentsAllowed])
    }

    /// A metadata GET: kept on disk for `ttl`, started at least `gap` seconds after the last one to the same server.
    /// `cacheKey` stands in for the url on disk (an address without a secret key); with `errorBody` an answer that isn't
    /// 200 keeps its JSON (Last.fm and others say why in it).
    static func metadata(_ url: String, ttl: TimeInterval, server: String, gap: TimeInterval = 1.0, background: Bool = false,
                         cacheKey: String? = nil, errorBody: Bool = false) async -> MusicReply {
        let key = cacheKey ?? url
        if let data = readCache(key, ttl: ttl), let json = parse(data) {
            return MusicReply(status: 200, retryAfter: nil, json: json)
        }
        guard let u = URL(string: url) else { return MusicReply(status: 0, retryAfter: nil, json: nil) }
        var last = MusicReply(status: 0, retryAfter: nil, json: nil)
        for attempt in 0..<3 {
            if background { await MusicSpacer.shared.waitBackground(server, gap: gap) } else { await MusicSpacer.shared.wait(server, gap: gap) }
            var request = URLRequest(url: u)
            request.setValue(agent, forHTTPHeaderField: "User-Agent")
            request.setValue("application/json", forHTTPHeaderField: "Accept")
            do {
                let (data, response) = try await session.data(for: request)
                let status = (response as? HTTPURLResponse)?.statusCode ?? 0
                if status == 200 {
                    let json = parse(data)
                    // Deezer says "too many requests" with a 200: not kept
                    if (json as? JSON)?["error"] == nil { writeCache(key, data) }
                    return MusicReply(status: 200, retryAfter: nil, json: json)
                }
                last = MusicReply(status: status, retryAfter: nil, json: errorBody ? parse(data) : nil)
                if (status == 503 || status == 429) && attempt < 2 {
                    try? await Task.sleep(nanoseconds: 3_000_000_000)
                    continue
                }
                return last
            } catch {
                return MusicReply(status: 0, retryAfter: nil, json: nil)
            }
        }
        return last
    }

    /// A plain GET (music addons): never cached, never logged.
    static func call(_ url: String, timeout: TimeInterval = 15) async -> MusicReply {
        guard let u = URL(string: url) else { return MusicReply(status: 0, retryAfter: nil, json: nil) }
        var request = URLRequest(url: u)
        request.timeoutInterval = timeout
        request.setValue(agent, forHTTPHeaderField: "User-Agent")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        do {
            let (data, response) = try await URLSession.shared.data(for: request)
            let http = response as? HTTPURLResponse
            let retry = http?.value(forHTTPHeaderField: "Retry-After").flatMap { Int($0) }
            return MusicReply(status: http?.statusCode ?? 0, retryAfter: retry, json: parse(data))
        } catch {
            return MusicReply(status: 0, retryAfter: nil, json: nil)
        }
    }
}

/// Music lookups through Codio's shared core (core/src/musicweb.rs, the same on every app): the core says what to ask
/// (address, how long to keep it, how far apart calls go) and reads the answer; this side sends it.
extension MusicNet {
    /// Sends one request the core built ({url, cacheKey, ttlMs, host, gapMs, background}). Addon calls and checks
    /// (ttl 0) are never kept.
    static func send(_ r: JSON) async -> MusicReply {
        let url = (r["url"] as? String) ?? ""
        let ttl = ((r["ttlMs"] as? NSNumber)?.doubleValue ?? 0) / 1000
        let host = (r["host"] as? String) ?? url
        if ttl <= 0 || host == "addon" { return await call(url) }
        return await metadata(url, ttl: ttl, server: host, gap: ((r["gapMs"] as? NSNumber)?.doubleValue ?? 0) / 1000,
                              background: (r["background"] as? NSNumber)?.boolValue ?? false, cacheKey: r["cacheKey"] as? String, errorBody: true)
    }

    /// One lookup: {what, ...} (see musicweb.rs) -> the core's reading of the answer, following its "ask this instead"
    /// answers. nil when the core couldn't build the request or read the answer; NSNull when the answer is "none".
    /// With `okOnly`, an answer that wasn't 200 counts as none (nil).
    static func lookup(_ args: JSON, okOnly: Bool = false) async -> Any? {
        var a = args
        for _ in 0..<4 {
            guard let r = Core.call("musicRequest", a) as? JSON, r["url"] is String else { return nil }
            let reply = await send(r)
            if okOnly && reply.status != 200 { return nil }
            var p = a
            p["status"] = reply.status
            p["json"] = reply.json ?? NSNull()
            guard let out = Core.call("musicParse", p) else { return nil }
            if let again = (out as? JSON)?["retry"] as? JSON {
                a = again
                continue
            }
            return out
        }
        return nil
    }

    /// The core's songs / albums / artists, in the app's own shapes (fields it doesn't know are left out).
    static func decode<T: Decodable>(_ v: Any?, _ type: T.Type) -> T? {
        guard let d = v as? JSON, let data = try? JSONSerialization.data(withJSONObject: d) else { return nil }
        return try? JSONDecoder().decode(T.self, from: data)
    }

    static func tracks(_ v: Any?) -> [MusicTrack] { ((v as? [Any]) ?? []).compactMap { decode($0, MusicTrack.self) } }
    static func albums(_ v: Any?) -> [MusicAlbum] { ((v as? [Any]) ?? []).compactMap { decode($0, MusicAlbum.self) } }
    static func artists(_ v: Any?) -> [MusicArtist] { ((v as? [Any]) ?? []).compactMap { decode($0, MusicArtist.self) } }
}
