import Foundation

/// Sleep timer (chosen in the video player and in Music's now playing): stop after 15, 30, 45, 60 or 90 minutes, or
/// at the end of what's playing now. One timer for the whole app; videos, songs and podcasts all stop when it runs
/// out. The rules (choices, labels, when to stop) are Codio's shared core (core/src/sleep.rs), the same on every app;
/// this class keeps the state and the alarm.
@MainActor
final class SleepTimer: ObservableObject {
    static let shared = SleepTimer()

    /// What "at the end" waits for: the episode or movie playing, or the song or podcast episode playing.
    enum Kind: String { case video, music }

    /// When the minutes run out (ms since 1970, 0 for none) and what "at the end" waits for: set only by the core.
    @Published private(set) var endsAt: Double = 0
    @Published private(set) var endOf: Kind?
    /// Bumped every 20 s while minutes count down, so labels showing them stay current.
    @Published private(set) var tick = 0

    /// What stops when the time is up: the engine (video) and the music player each set theirs.
    var stopVideo: (() -> Void)?
    var stopMusic: (() -> Void)?

    private var timer: Timer?

    private static var now: Double { Date().timeIntervalSince1970 * 1000 }

    /// Asks the core and keeps the new state. Without the core the timer stays off.
    @discardableResult
    private func ask(_ op: String, _ extra: JSON = [:]) -> JSON {
        var a = extra
        a["op"] = op
        a["state"] = ["endsAt": endsAt, "endOf": endOf.map { $0.rawValue as Any } ?? NSNull()] as JSON
        a["now"] = SleepTimer.now
        guard let v = Core.call("sleepTimer", a) as? JSON else {
            endsAt = 0
            endOf = nil
            return [:]
        }
        let st = v["state"] as? JSON ?? [:]
        let e = (st["endsAt"] as? Double) ?? 0
        let k = (st["endOf"] as? String).flatMap(Kind.init(rawValue:))
        if e != endsAt { endsAt = e }
        if k != endOf { endOf = k }
        return v
    }

    var isOn: Bool { endsAt > 0 || endOf != nil }

    /// Minutes left, rounded up (0 when no time is set).
    var minutesLeft: Int { endsAt > 0 ? (ask("look")["minutesLeft"] as? Int ?? 0) : 0 }

    func off() {
        ask("off")
        schedule()
    }

    func waitsForEnd(of kind: Kind) -> Bool { endOf == kind }

    /// What just played reached its end and the next would start by itself: true means stop here instead (the
    /// timer was set to the end of it, and is now spent).
    func stopsAtEnd(of kind: Kind) -> Bool {
        guard endOf == kind else { return false }
        return ask("ended", ["kind": kind.rawValue])["stop"] as? Bool ?? false
    }

    /// The video player closed: "end of this episode" doesn't carry over to whatever plays later.
    func videoClosed() {
        if endOf == .video { ask("videoClosed") }
    }

    /// The button: "Sleep timer", "Sleep · 23 min", "Sleep · end of episode".
    func label(_ endWord: String) -> String { ask("look", ["endWord": endWord])["label"] as? String ?? "Sleep timer" }

    /// The choices, in order: Off, the minutes, then the end of what's playing.
    func choices(_ endWord: String) -> [String] { ask("look", ["endWord": endWord])["choices"] as? [String] ?? ["Off"] }

    /// Which of choices() is picked now (-1 = some minutes are running).
    var chosen: Int { ask("look")["chosen"] as? Int ?? 0 }

    func pick(_ i: Int, for kind: Kind) {
        ask("pick", ["i": i, "kind": kind.rawValue])
        schedule()
    }

    /// Checked every 20 s while minutes run (a Timer doesn't run while the app is suspended; playback keeps it running).
    private func schedule() {
        timer?.invalidate()
        timer = nil
        guard endsAt > 0 else { return }
        let t = Timer(timeInterval: 20, repeats: true) { [weak self] _ in
            Task { @MainActor in self?.check() }
        }
        RunLoop.main.add(t, forMode: .common)
        timer = t
        check()
    }

    private func check() {
        guard endsAt > 0 else {
            timer?.invalidate()
            timer = nil
            return
        }
        let v = ask("tick")
        if v["stop"] as? Bool != true {
            tick += 1
            let due = (v["due"] as? Double ?? 0) / 1000
            if due < 21 {
                // Ring on time rather than at the next 20 s check.
                let wait = UInt64(max(0, due) * 1_000_000_000) + 100_000_000
                Task { @MainActor [weak self] in
                    try? await Task.sleep(nanoseconds: wait)
                    self?.check()
                }
            }
            return
        }
        clog("sleep timer ran out")
        timer?.invalidate()
        timer = nil
        stopVideo?()
        stopMusic?()
    }
}
