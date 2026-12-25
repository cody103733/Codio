import Foundation

/// The movie data and the small search model behind For You, More like this and searching by topic (titles/README.md),
/// and the music data behind music by mood (tunes/): files from Codio's GitHub page, kept on the iPhone and opened by the shared core. Looks for newer ones once a
/// week, on Wi-Fi only.
enum MovieData {
    private static let base = "https://github.com/cody103733/Codio/releases/download/movie-data/"
    /// "tunes" comes along when the list has it.
    private static let kinds = ["titles", "model", "tunes"]

    private struct Failed: Error { let why: String }

    /// Opens what is there and fetches what is new, in the background.
    static func start() {
        Task.detached(priority: .utility) {
            do { try await run() } catch { clog("movie data: \(error)", "W", area: "data") }
        }
    }

    private static func run() async throws {
        let fm = FileManager.default
        var dir = try fm.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
            .appendingPathComponent("movie-data", isDirectory: true)
        try fm.createDirectory(at: dir, withIntermediateDirectories: true)
        // It can be fetched again any time: keep it out of iCloud backups.
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? dir.setResourceValues(values)

        func files(_ kind: String) -> [String] {
            ((try? fm.contentsOfDirectory(atPath: dir.path)) ?? []).filter { $0.hasPrefix(kind + "-") && $0.hasSuffix(".bin") }.sorted()
        }
        var all = true
        for kind in kinds {
            guard let name = files(kind).last else {
                if kind != "tunes" { all = false }
                continue
            }
            if !open(kind, dir.appendingPathComponent(name)) { all = false }
        }
        let list = dir.appendingPathComponent("titles.json")
        let looked = ((try? fm.attributesOfItem(atPath: list.path))?[.modificationDate] as? Date) ?? .distantPast
        if all && abs(looked.timeIntervalSinceNow) < 7 * 24 * 3600 { return }
        // The first screens go first.
        try await Task.sleep(nanoseconds: 5_000_000_000)

        let config = URLSessionConfiguration.ephemeral
        config.allowsExpensiveNetworkAccess = false
        config.allowsConstrainedNetworkAccess = false
        config.timeoutIntervalForRequest = 30
        let session = URLSession(configuration: config)
        defer { session.finishTasksAndInvalidate() }
        guard let about = URL(string: base + "titles.json") else { return }
        let (data, answer) = try await session.data(from: about)
        guard (answer as? HTTPURLResponse)?.statusCode == 200, let o = (try? JSONSerialization.jsonObject(with: data)) as? JSON else {
            throw Failed(why: "no list")
        }
        for kind in kinds {
            guard let want = o[kind] as? JSON else { continue }
            guard let name = jstr(want, "file"), let size = jint(want, "size"),
                  name.range(of: "^[A-Za-z0-9_-]+\\.bin$", options: .regularExpression) != nil,
                  let url = URL(string: base + name) else { throw Failed(why: "odd list") }
            let file = dir.appendingPathComponent(name)
            if fm.fileExists(atPath: file.path) { continue }
            let (part, reply) = try await session.download(from: url)
            let got = ((try? fm.attributesOfItem(atPath: part.path))?[.size] as? NSNumber)?.intValue ?? 0
            guard (reply as? HTTPURLResponse)?.statusCode == 200, got == size else {
                try? fm.removeItem(at: part)
                throw Failed(why: "\(name) was cut off")
            }
            try fm.moveItem(at: part, to: file)
            guard open(kind, file) else { throw Failed(why: "\(name) can't be read") }
            // The core has the new one open; what is left of the old one goes.
            for old in files(kind) where old != name { try? fm.removeItem(at: dir.appendingPathComponent(old)) }
        }
        try data.write(to: list, options: .atomic)
    }

    private static func open(_ kind: String, _ file: URL) -> Bool {
        let r = Core.call("titlesOpen", [kind: file.path]) as? JSON
        if r?[kind] as? Bool == true {
            if kind == "tunes" { Task { @MainActor in MusicPicks.shared.dataOpened() } }
            return true
        }
        try? FileManager.default.removeItem(at: file)
        return false
    }
}
