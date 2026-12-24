// Plays each file with VLCKit (the build Codio ships) on a Mac and prints whether its sound was decoded and
// played. Usage: sound <file>...   Used by .github/workflows/ios-sound.yml.
import Foundation
import VLCKit

final class Log: NSObject, VLCLogging {
    var level: VLCLogLevel = .debug
    var lines: [String] = []
    let lock = NSLock()
    func handleMessage(_ message: String, logLevel level: VLCLogLevel, context: VLCLogContext?) {
        lock.lock(); defer { lock.unlock() }
        lines.append("[\(context?.module ?? "")] \(message)")
    }
}

setbuf(stdout, nil)
let log = Log()
VLCLibrary.shared().loggers = [log]
let words = ["codec", "decoder", "audio", "mlp", "truehd", "dts", "a52", "aout", "channel", "resampl", "remap", "filter"]
for path in CommandLine.arguments.dropFirst() {
    log.lines = []
    let p = VLCMediaPlayer()
    guard let m = VLCMedia(url: URL(fileURLWithPath: path)) else { continue }
    m.addOption(":no-video")
    p.media = m
    p.play()
    RunLoop.main.run(until: Date().addingTimeInterval(6))
    let s = p.media!.statistics
    print("RESULT \(path.split(separator: "/").last!) tracks=\(p.audioTracks.map { $0.trackName + "/" + $0.codecName() }) time=\(p.time.intValue) decoded=\(s.decodedAudio) played=\(s.playedAudioBuffers) lost=\(s.lostAudioBuffers)")
    log.lock.lock()
    for l in log.lines where words.contains(where: { l.lowercased().contains($0) }) { print("   ", l) }
    log.lock.unlock()
    p.stop()
    RunLoop.main.run(until: Date().addingTimeInterval(1))
}
exit(0)
