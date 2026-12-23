import AVFoundation
import Foundation
import UIKit

/// Codio's error log, the one a person can share (Settings > About > Error log). Every line is cleaned of links, keys
/// and e-mail addresses before it is written (LOGGING.md, the same rules on every Codio app), so the file never holds a
/// debrid key or an account. Two files of at most 256 KB each: the newest and the one before.
///
/// Lines come from `ErrorLog.add` / `clog`, the web engine (CodioNative.log), crashes, and sound interruptions.
enum ErrorLog {
    private static let maxBytes = 256 * 1024
    private static let shareMax = 160 * 1024
    private static let queue = DispatchQueue(label: "codio.errorlog")
    private static let dir: URL = {
        let d = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("Logs")
        try? FileManager.default.createDirectory(at: d, withIntermediateDirectories: true)
        return d
    }()
    private static let file = dir.appendingPathComponent("codio-log.txt")
    private static let older = dir.appendingPathComponent("codio-log.1.txt")
    private static let time: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = "yyyy-MM-dd HH:mm:ss.SSS"
        return f
    }()
    private static var lastKey: String?
    private static var repeats = 0
    private static var started = false
    private static var observers: [NSObjectProtocol] = []

    private(set) static var app = "Codio for iPhone"

    private static func machine() -> String {
        var info = utsname()
        uname(&info)
        return withUnsafeBytes(of: &info.machine) { raw in
            String(decoding: raw.prefix { $0 != 0 }, as: UTF8.self)
        }
    }

    /// Opens the log and starts catching crashes and sound interruptions. Called once, at launch.
    static func start() {
        guard !started else { return }
        started = true
        let d = UIDevice.current
        app = "Codio \(Engine.version) for iPhone on \(machine()), \(d.systemName) \(d.systemVersion)"
        add("I", "app", "started: \(app)")
        CrashCatcher.install(path: file.path)
        let nc = NotificationCenter.default
        observers.append(nc.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: nil) { n in
            let type = (n.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt).flatMap(AVAudioSession.InterruptionType.init(rawValue:))
            add("I", "sound", type == .began ? "interrupted by another app or a call" : "interruption over")
        })
        observers.append(nc.addObserver(forName: AVAudioSession.routeChangeNotification, object: nil, queue: nil) { n in
            let reason = (n.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt).flatMap(AVAudioSession.RouteChangeReason.init(rawValue:))
            let outs = AVAudioSession.sharedInstance().currentRoute.outputs.map { $0.portType.rawValue }.joined(separator: ", ")
            add("I", "sound", "output now \(outs.isEmpty ? "none" : outs) (\(routeReason(reason)))")
        })
        observers.append(nc.addObserver(forName: AVAudioSession.mediaServicesWereResetNotification, object: nil, queue: nil) { _ in
            add("W", "sound", "iOS restarted its media services")
        })
    }

    private static func routeReason(_ r: AVAudioSession.RouteChangeReason?) -> String {
        switch r {
        case .newDeviceAvailable: return "device connected"
        case .oldDeviceUnavailable: return "device disconnected"
        case .categoryChange: return "category changed"
        case .override: return "override"
        case .wakeFromSleep: return "wake"
        case .noSuitableRouteForCategory: return "no route"
        case .routeConfigurationChange: return "configuration"
        default: return "other"
        }
    }

    /// Adds a line (level E, W or I). Safe from any thread.
    static func add(_ level: Character, _ area: String, _ message: String) {
        let now = Date()
        queue.async {
            let key = "\(level)\(area)\(message)"
            if key == lastKey {
                repeats += 1
                return
            }
            var text = ""
            if repeats > 0 { text += line("I", "log", "the line above came \(repeats) more time\(repeats == 1 ? "" : "s")", now) }
            repeats = 0
            lastKey = key
            text += line(level, area, message, now)
            write(text)
        }
    }

    private static func line(_ level: Character, _ area: String, _ message: String, _ at: Date) -> String {
        "\(time.string(from: at)) \(level) \(area): \(scrub(message).replacingOccurrences(of: "\n", with: "\n    "))\n"
    }

    private static func write(_ text: String) {
        let fm = FileManager.default
        if let size = (try? fm.attributesOfItem(atPath: file.path))?[.size] as? Int, size > maxBytes {
            try? fm.removeItem(at: older)
            try? fm.moveItem(at: file, to: older)
        }
        guard let data = text.data(using: .utf8) else { return }
        if let h = try? FileHandle(forWritingTo: file) {
            h.seekToEndOfFile()
            h.write(data)
            try? h.close()
        } else {
            try? data.write(to: file)
        }
    }

    // MARK: - cleaning (LOGGING.md)

    private static func re(_ p: String) -> NSRegularExpression { try! NSRegularExpression(pattern: p) }
    private static let urlRe = re("\\b([a-zA-Z][a-zA-Z0-9+.-]{1,15}):(//)?([^\\s\"'<>()\\[\\]{},]+)")
    private static let emailRe = re("[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}")
    private static let secretRe = re("(?i)\\b(api[_-]?key|apikey|auth[_-]?key|authkey|token|access[_-]?token|password|passcode|secret|key)(\"?\\s*[=:]\\s*\"?)[^\\s&\",;}]+")
    private static let longRe = re("(?<![A-Za-z0-9_\\-+=%])(?=[A-Za-z0-9_\\-+=%]*\\d)(?=[A-Za-z0-9_\\-+=%]*[A-Za-z])[A-Za-z0-9_\\-+=%]{16,}")
    private static let ipRe = re("\\b(\\d{1,3})\\.(\\d{1,3})\\.\\d{1,3}\\.\\d{1,3}\\b")

    /// Takes out anything private: link paths and queries, e-mail addresses, keys, codes of 16+ letters and digits,
    /// and internet addresses.
    static func scrub(_ input: String) -> String {
        var s = replace(urlRe, in: input) { m, ns in
            let scheme = ns.substring(with: m.range(at: 1)).lowercased()
            if m.range(at: 2).location == NSNotFound {
                return ["magnet", "mailto", "data"].contains(scheme) ? scheme + ":…" : ns.substring(with: m.range)
            }
            var rest = ns.substring(with: m.range(at: 3))
            let cut = rest.firstIndex { "/?#".contains($0) } ?? rest.endIndex
            if let at = rest[..<cut].lastIndex(of: "@") { rest = String(rest[rest.index(after: at)...]) }
            if let end = rest.firstIndex(where: { "/?#".contains($0) }) {
                return scheme + "://" + rest[..<end] + "/…"
            }
            return scheme + "://" + rest
        }
        s = emailRe.stringByReplacingMatches(in: s, range: NSRange(s.startIndex..., in: s), withTemplate: "…@…")
        s = secretRe.stringByReplacingMatches(in: s, range: NSRange(s.startIndex..., in: s), withTemplate: "$1$2…")
        s = longRe.stringByReplacingMatches(in: s, range: NSRange(s.startIndex..., in: s), withTemplate: "…")
        s = replace(ipRe, in: s) { m, ns in
            let a = Int(ns.substring(with: m.range(at: 1))) ?? 0, b = Int(ns.substring(with: m.range(at: 2))) ?? 0
            let priv = a == 10 || a == 127 || a == 0 || (a == 192 && b == 168) || (a == 172 && b >= 16 && b <= 31)
            return priv ? ns.substring(with: m.range) : "x.x.x.x"
        }
        return s
    }

    private static func replace(_ re: NSRegularExpression, in s: String, _ f: (NSTextCheckingResult, NSString) -> String) -> String {
        let ns = s as NSString
        var out = ""
        var last = 0
        for m in re.matches(in: s, range: NSRange(location: 0, length: ns.length)) {
            out += ns.substring(with: NSRange(location: last, length: m.range.location - last))
            out += f(m, ns)
            last = m.range.location + m.range.length
        }
        out += ns.substring(from: last)
        return out
    }

    // MARK: - reading and sharing

    /// The log to share: a heading line, then the newest lines (about 160 KB at most).
    static func text() -> String {
        queue.sync {
            var body = (read(older) + read(file))
            if body.utf8.count > shareMax {
                body = String(body.suffix(shareMax))
                if let nl = body.firstIndex(of: "\n") { body = String(body[body.index(after: nl)...]) }
            }
            if body.isEmpty { body = "(nothing logged yet)\n" }
            return "Codio error log, \(app), shared \(String(time.string(from: Date()).prefix(16)))\n" + body
        }
    }

    static func clear() {
        queue.sync {
            try? FileManager.default.removeItem(at: older)
            try? FileManager.default.removeItem(at: file)
            lastKey = nil
            repeats = 0
        }
        add("I", "app", "log cleared: \(app)")
    }

    private static func read(_ url: URL) -> String {
        (try? Data(contentsOf: url)).map { String(decoding: $0, as: UTF8.self) } ?? ""
    }
}

/// NSLog, plus the error log (info level unless said otherwise).
func clog(_ message: String, _ level: Character = "I", area: String = "app") {
    NSLog("Codio %@: %@", area, message)
    ErrorLog.add(level, area, message)
}

/// Writes a line when Codio crashes, before iOS closes it. In a signal handler only a few calls are safe, so the line
/// is made from bytes prepared beforehand plus the signal number.
private enum CrashCatcher {
    static var fd: Int32 = -1
    static var previous: [Int32: sigaction] = [:]

    static func install(path: String) {
        fd = open(path, O_WRONLY | O_APPEND | O_CREAT, 0o644)
        NSSetUncaughtExceptionHandler { e in
            let stack = e.callStackSymbols.prefix(8).joined(separator: "\n")
            let text = "\(Date()) E crash: \(e.name.rawValue): \(e.reason ?? "")\n    \(ErrorLog.scrub(stack).replacingOccurrences(of: "\n", with: "\n    "))\n"
            if CrashCatcher.fd >= 0 { _ = text.withCString { write(CrashCatcher.fd, $0, strlen($0)) } }
        }
        for sig in [SIGABRT, SIGSEGV, SIGBUS, SIGILL, SIGTRAP, SIGFPE] {
            var action = sigaction()
            action.__sigaction_u.__sa_handler = { sig in
                CrashCatcher.wrote(sig)
                signal(sig, SIG_DFL)
                raise(sig)
            }
            var old = sigaction()
            sigaction(sig, &action, &old)
            previous[sig] = old
        }
    }

    static func wrote(_ sig: Int32) {
        guard fd >= 0 else { return }
        var buf = [UInt8]("---------- E crash: Codio stopped (signal ".utf8)
        var n = sig
        var digits: [UInt8] = []
        repeat {
            digits.insert(UInt8(48 + n % 10), at: 0)
            n /= 10
        } while n > 0
        buf += digits
        buf += [UInt8](")\n".utf8)
        buf.withUnsafeBufferPointer { p in _ = write(fd, p.baseAddress, p.count) }
    }
}
