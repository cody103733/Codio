import Foundation

/// Sleep timer (chosen in the video player and in Music's now playing): stop after 15, 30, 45, 60 or 90 minutes, or
/// at the end of what's playing now. One timer for the whole app; videos, songs and podcasts all stop when it runs
/// out. Same rule on every Codio app (DESIGN.md "Sleep timer").
@MainActor
final class SleepTimer: ObservableObject {
    static let shared = SleepTimer()
    static let minutes = [15, 30, 45, 60, 90]

    /// What "at the end" waits for: the episode or movie playing, or the song or podcast episode playing.
    enum Kind { case video, music }

    @Published private(set) var endsAt: Date?
    @Published private(set) var endOf: Kind?
    /// Bumped every 20 s while minutes count down, so labels showing them stay current.
    @Published private(set) var tick = 0

    /// What stops when the time is up: the engine (video) and the music player each set theirs.
    var stopVideo: (() -> Void)?
    var stopMusic: (() -> Void)?

    private var timer: Timer?

    var isOn: Bool { endsAt != nil || endOf != nil }

    /// Minutes left, rounded up (0 when no time is set).
    var minutesLeft: Int {
        guard let e = endsAt else { return 0 }
        return max(1, Int((e.timeIntervalSinceNow / 60).rounded(.up)))
    }

    func set(minutes: Int) {
        endOf = nil
        endsAt = Date().addingTimeInterval(Double(minutes) * 60)
        schedule()
    }

    func setEnd(of kind: Kind) {
        timer?.invalidate()
        timer = nil
        endsAt = nil
        endOf = kind
    }

    func off() {
        timer?.invalidate()
        timer = nil
        endsAt = nil
        endOf = nil
    }

    func waitsForEnd(of kind: Kind) -> Bool { endOf == kind }

    /// What just played reached its end and the next would start by itself: true means stop here instead (the
    /// timer was set to the end of it, and is now spent).
    func stopsAtEnd(of kind: Kind) -> Bool {
        guard endOf == kind else { return false }
        endOf = nil
        return true
    }

    /// The video player closed: "end of this episode" doesn't carry over to whatever plays later.
    func videoClosed() {
        if endOf == .video { endOf = nil }
    }

    /// The button: "Sleep timer", "Sleep · 23 min", "Sleep · end of episode".
    func label(_ endWord: String) -> String {
        if endsAt != nil { return "Sleep · \(minutesLeft) min" }
        if endOf != nil { return "Sleep · end of \(endWord)" }
        return "Sleep timer"
    }

    /// The choices, in order: Off, the minutes, then the end of what's playing.
    func choices(_ endWord: String) -> [String] {
        ["Off"] + SleepTimer.minutes.map { "\($0) minutes" } + ["End of this \(endWord)"]
    }

    /// Which of choices() is picked now (-1 = some minutes are running).
    var chosen: Int { endOf != nil ? SleepTimer.minutes.count + 1 : endsAt != nil ? -1 : 0 }

    func pick(_ i: Int, for kind: Kind) {
        if i <= 0 { off() } else if i <= SleepTimer.minutes.count { set(minutes: SleepTimer.minutes[i - 1]) } else { setEnd(of: kind) }
    }

    /// Checked every 20 s (a Timer doesn't run while the app is suspended; playback keeps it running).
    private func schedule() {
        timer?.invalidate()
        let t = Timer(timeInterval: 20, repeats: true) { [weak self] _ in
            Task { @MainActor in self?.check() }
        }
        RunLoop.main.add(t, forMode: .common)
        timer = t
        check()
    }

    private func check() {
        guard let e = endsAt else {
            timer?.invalidate()
            timer = nil
            return
        }
        if e.timeIntervalSinceNow > 1 {
            tick += 1
            if e.timeIntervalSinceNow < 21 {
                // Ring on time rather than at the next 20 s check.
                let wait = UInt64(max(0, e.timeIntervalSinceNow) * 1_000_000_000) + 100_000_000
                Task { @MainActor [weak self] in
                    try? await Task.sleep(nanoseconds: wait)
                    self?.check()
                }
            }
            return
        }
        NSLog("Codio: sleep timer ran out")
        off()
        stopVideo?()
        stopMusic?()
    }
}
