import AVFoundation

/// Keeps the app's sound set up for video: the "playback" kind, so the silent switch (or Silent mode on the Action
/// button) doesn't mute it, and active. A web view (the hidden engine page, a trailer) or iOS itself can change it
/// after launch, which leaves a video with a moving picture and no sound.
enum SoundSession {
    static func ensurePlayback(_ why: String) {
        let s = AVAudioSession.sharedInstance()
        if s.category != .playback {
            clog("sound was \(s.category.rawValue) before \(why), set back to playback", area: "sound")
            try? s.setCategory(.playback, mode: .moviePlayback)
        }
        do { try s.setActive(true) } catch { clog("sound could not start before \(why): \(error.localizedDescription)", area: "sound") }
    }

    /// One line for the error log: the sound kind, the phone volume, and where it goes.
    static var summary: String {
        let s = AVAudioSession.sharedInstance()
        let outs = s.currentRoute.outputs.map { $0.portType.rawValue }.joined(separator: ", ")
        return "\(s.category.rawValue), phone volume \(Int((s.outputVolume * 100).rounded()))%, out \(outs.isEmpty ? "none" : outs)"
    }
}
