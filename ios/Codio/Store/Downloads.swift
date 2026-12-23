import Foundation

/// Picks what to download from a source list: one source per quality. The rules are in Codio's shared core
/// (core/src/download.rs), the same on every app.
enum DownloadPick {
    static let qualities = ["2160p", "1440p", "1080p", "720p", "480p"]

    struct Option: Identifiable {
        var quality: String?
        var bytes: Int64
        var source: Source
        var id: String { source.href }

        var label: String {
            let q = quality == "2160p" ? "4K (2160p)" : (quality ?? "Best available")
            return bytes > 0 ? q + "  ·  " + ByteCountFormatter.string(fromByteCount: bytes, countStyle: .file) : q
        }
    }

    private static func text(_ s: Source) -> String { (s.name ?? "") + " \n " + (s.description ?? "") }

    static func quality(_ s: Source) -> String? {
        if let q = s.quality { return q }
        return (Core.call("describe", ["text": text(s)]) as? [String: Any])?["quality"] as? String
    }

    private static func core(_ src: Sources, wanted: String?) -> (options: [Option], pick: Int?) {
        let streams: [[String: Any]] = src.list.map { s in
            var o: [String: Any] = ["url": s.url, "cached": s.cached, "rank": s.rank]
            if let n = s.name { o["name"] = n }
            if let d = s.description { o["description"] = d }
            if let q = s.quality { o["quality"] = q }
            return o
        }
        var args: [String: Any] = ["streams": streams]
        if let w = wanted { args["want"] = w }
        guard let reply = Core.call("downloadOptions", args) as? [String: Any],
              let list = reply["options"] as? [[String: Any]] else { return ([], nil) }
        let options: [Option] = list.compactMap { o in
            guard let i = o["index"] as? Int, i >= 0, i < src.list.count else { return nil }
            let bytes = (o["bytes"] as? NSNumber)?.int64Value ?? 0
            return Option(quality: o["quality"] as? String, bytes: bytes > 0 ? bytes : -1, source: src.list[i])
        }
        return (options, reply["pick"] as? Int)
    }

    /// Best source per quality, best quality first.
    static func options(_ src: Sources) -> [Option] { core(src, wanted: nil).options }

    /// For a whole season: the wanted quality, else the closest lower one, else the closest higher one.
    static func pick(_ src: Sources, wanted: String) -> Option? {
        let r = core(src, wanted: wanted)
        guard let p = r.pick, p >= 0, p < r.options.count else { return nil }
        return r.options[p]
    }

    static func fileExtension(_ s: Source) -> String {
        let known = ["mkv", "mp4", "m4v", "avi", "webm", "mov", "ts"]
        let u = (s.url.split(separator: "?").first.map(String.init) ?? s.url).lowercased()
        if let k = known.first(where: { u.hasSuffix("." + $0) }) { return k }
        let t = text(s).lowercased()
        return known.first(where: { t.contains("." + $0) }) ?? "mkv"
    }
}

/// Downloaded movies and episodes, kept in Documents/Codio (also visible in the Files app).
@MainActor
final class Downloads: NSObject, ObservableObject, URLSessionDownloadDelegate {
    static let shared = Downloads()

    enum State: String, Codable { case waiting, finding, downloading, done, failed }

    struct Entry: Codable, Identifiable {
        var type: String
        var metaId: String
        var videoId: String
        var name: String
        var poster: String?
        var background: String?
        var season: Int = 0
        var episode: Int = 0
        var episodeTitle: String?
        var quality: String?
        /// For a season download: what to aim for when this episode's source is looked up.
        var wanted: String?
        var url: String?
        var file: String?
        var bytes: Int64 = -1
        var received: Int64 = 0
        var state: State = .waiting
        var error: String?
        var position: Double = 0
        var duration: Double = 0
        var taskId: Int?
        var added = Date()

        var id: String { type + "/" + metaId + "/" + videoId }
        var isEpisode: Bool { season > 0 || episode > 0 }
        var progress: Double { bytes > 0 ? min(1, Double(received) / Double(bytes)) : 0 }
    }

    @Published private(set) var entries: [String: Entry] = [:]
    var backgroundCompletion: (() -> Void)?
    /// Looks sources up through the hidden engine (set by the engine).
    weak var engine: Engine?

    private lazy var session: URLSession = {
        let c = URLSessionConfiguration.background(withIdentifier: "com.codio.ios.downloads")
        c.sessionSendsLaunchEvents = true
        c.isDiscretionary = false
        c.timeoutIntervalForRequest = 60
        return URLSession(configuration: c, delegate: self, delegateQueue: .main)
    }()
    private var finding = false

    nonisolated static var wifiOnly: Bool {
        get { UserDefaults.standard.object(forKey: "dl_wifi_only") as? Bool ?? true }
        set { UserDefaults.standard.set(newValue, forKey: "dl_wifi_only") }
    }

    nonisolated static let dir: URL = {
        let d = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0].appendingPathComponent("Codio", isDirectory: true)
        try? FileManager.default.createDirectory(at: d, withIntermediateDirectories: true)
        var u = d
        var v = URLResourceValues()
        v.isExcludedFromBackup = true
        try? u.setResourceValues(v)
        return d
    }()
    nonisolated private static let listFile = dir.appendingPathComponent("downloads.json")

    private override init() {
        super.init()
        if let d = try? Data(contentsOf: Downloads.listFile), let list = try? JSONDecoder().decode([Entry].self, from: d) {
            for e in list { entries[e.id] = e }
        }
        _ = session // reconnects to downloads that ran while Codio was closed
        session.getAllTasks { tasks in
            Task { @MainActor in self.reattach(tasks) }
        }
    }

    private func reattach(_ tasks: [URLSessionTask]) {
        let running = Set(tasks.map { $0.taskIdentifier })
        for (k, e) in entries where e.state == .downloading {
            if let t = e.taskId, running.contains(t) { continue }
            entries[k]?.state = .failed
            entries[k]?.error = "Stopped. Tap to try again."
        }
        for (k, e) in entries where e.state == .finding { entries[k]?.state = .waiting }
        save()
        pump()
    }

    private func save() {
        if let d = try? JSONEncoder().encode(Array(entries.values)) { try? d.write(to: Downloads.listFile, options: .atomic) }
    }

    // MARK: - Queries

    func entry(_ type: String, _ metaId: String, _ videoId: String) -> Entry? { entries[type + "/" + metaId + "/" + videoId] }

    func fileURL(_ e: Entry) -> URL? {
        guard e.state == .done, let f = e.file else { return nil }
        let u = Downloads.dir.appendingPathComponent(f)
        return FileManager.default.fileExists(atPath: u.path) ? u : nil
    }

    func forMeta(_ metaId: String) -> [Entry] {
        entries.values.filter { $0.metaId == metaId }.sorted { ($0.season, $0.episode) < ($1.season, $1.episode) }
    }

    /// One row per title (a show's episodes grouped), newest first.
    var titles: [Entry] {
        var seen: [String: Entry] = [:]
        for e in entries.values.sorted(by: { $0.added > $1.added }) where seen[e.metaId] == nil { seen[e.metaId] = e }
        return seen.values.sorted { $0.added > $1.added }
    }

    var usedBytes: Int64 { entries.values.filter { $0.state == .done }.reduce(0) { $0 + max(0, $1.received) } }

    nonisolated static var freeBytes: Int64 {
        let v = try? URL(fileURLWithPath: NSHomeDirectory()).resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey])
        return v?.volumeAvailableCapacityForImportantUsage ?? -1
    }

    // MARK: - Starting downloads

    private func newEntry(_ m: Meta, _ vid: String) -> Entry {
        var e = Entry(type: m.type, metaId: m.id, videoId: vid, name: m.name, poster: m.poster, background: m.background)
        if let v = m.video(vid) {
            e.season = v.season
            e.episode = v.episode
            e.episodeTitle = v.title
        }
        return e
    }

    /// Download one movie/episode from the source the viewer picked.
    func start(_ m: Meta, _ vid: String, option: DownloadPick.Option) {
        var e = entries[m.type + "/" + m.id + "/" + vid] ?? newEntry(m, vid)
        guard e.state != .done && e.state != .downloading else { return }
        e.quality = option.quality
        e.bytes = option.bytes
        begin(&e, option.source)
    }

    /// Queue a whole season in one quality (closest lower one when an episode lacks it).
    func queueSeason(_ m: Meta, season: Int, quality: String) {
        for v in m.videos where v.season == season {
            if let old = entries[m.type + "/" + m.id + "/" + v.id], old.state == .done || old.state == .downloading { continue }
            var e = newEntry(m, v.id)
            e.wanted = quality
            e.state = .waiting
            entries[e.id] = e
        }
        save()
        pump()
    }

    private func begin(_ e: inout Entry, _ source: Source) {
        let name = e.id.replacingOccurrences(of: "[^A-Za-z0-9._-]", with: "_", options: .regularExpression) + "." + DownloadPick.fileExtension(source)
        guard let u = URL(string: source.url) else {
            e.state = .failed
            e.error = "Bad link"
            entries[e.id] = e
            save()
            return
        }
        var req = URLRequest(url: u)
        req.allowsCellularAccess = !Downloads.wifiOnly
        let task = session.downloadTask(with: req)
        task.taskDescription = e.id
        e.url = source.url
        e.file = name
        e.state = .downloading
        e.error = nil
        e.received = 0
        e.taskId = task.taskIdentifier
        e.added = Date()
        entries[e.id] = e
        save()
        task.resume()
    }

    func remove(_ e: Entry) {
        if let t = e.taskId {
            session.getAllTasks { tasks in tasks.first { $0.taskIdentifier == t }?.cancel() }
        }
        if let f = e.file { try? FileManager.default.removeItem(at: Downloads.dir.appendingPathComponent(f)) }
        entries[e.id] = nil
        save()
    }

    func removeAll(_ metaId: String) {
        for e in forMeta(metaId) { remove(e) }
    }

    func retry(_ e: Entry) {
        guard var x = entries[e.id] else { return }
        x.state = .waiting
        x.wanted = x.wanted ?? x.quality ?? "1080p"
        x.error = nil
        entries[x.id] = x
        save()
        pump()
    }

    func savePosition(_ id: String, position: Double, duration: Double) {
        guard entries[id] != nil else { return }
        entries[id]?.position = position >= duration - 30 ? 0 : position
        entries[id]?.duration = duration
        save()
    }

    // MARK: - Finding sources for queued episodes (one at a time, through the hidden engine)

    func pump() {
        guard !finding, let engine = engine, !engine.webBusy,
              let next = entries.values.filter({ $0.state == .waiting }).sorted(by: { ($0.season, $0.episode) < ($1.season, $1.episode) }).first
        else { return }
        finding = true
        entries[next.id]?.state = .finding
        let m = Meta(id: next.metaId, type: next.type, name: next.name)
        Task {
            await engine.store.loadMeta(m)
            let src = await engine.findSources(m, next.videoId)
            finding = false
            guard var e = entries[next.id], e.state == .finding else { pump(); return }
            if let s = src, let o = DownloadPick.pick(s, wanted: e.wanted ?? "1080p") {
                e.quality = o.quality
                e.bytes = o.bytes
                begin(&e, o.source)
            } else {
                e.state = .failed
                e.error = "No downloadable source (only debrid and direct links can be downloaded)"
                entries[e.id] = e
                save()
            }
            pump()
        }
    }

    // MARK: - URLSessionDownloadDelegate

    nonisolated func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didWriteData bytesWritten: Int64,
                                totalBytesWritten: Int64, totalBytesExpectedToWrite: Int64) {
        let id = downloadTask.taskDescription ?? ""
        Task { @MainActor in
            guard entries[id] != nil else { return }
            entries[id]?.received = totalBytesWritten
            if totalBytesExpectedToWrite > 0 { entries[id]?.bytes = totalBytesExpectedToWrite }
        }
    }

    nonisolated func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didFinishDownloadingTo location: URL) {
        let id = downloadTask.taskDescription ?? ""
        let status = (downloadTask.response as? HTTPURLResponse)?.statusCode ?? 200
        // The temporary file is gone once this returns: move it now.
        let tmp = Downloads.dir.appendingPathComponent(UUID().uuidString + ".part")
        try? FileManager.default.moveItem(at: location, to: tmp)
        Task { @MainActor in
            guard var e = entries[id], let f = e.file else {
                try? FileManager.default.removeItem(at: tmp)
                return
            }
            if status / 100 != 2 {
                try? FileManager.default.removeItem(at: tmp)
                e.state = .failed
                e.error = status == 403 || status == 404 || status == 410 ? "The link expired. Tap to try again." : "Download failed (\(status))"
            } else {
                let dest = Downloads.dir.appendingPathComponent(f)
                try? FileManager.default.removeItem(at: dest)
                try? FileManager.default.moveItem(at: tmp, to: dest)
                e.state = .done
                let size = (try? dest.resourceValues(forKeys: [.fileSizeKey]).fileSize).flatMap { $0 } ?? 0
                e.received = Int64(size)
                e.bytes = Int64(size)
            }
            e.taskId = nil
            entries[id] = e
            save()
        }
    }

    nonisolated func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        guard let error = error else { return }
        let id = task.taskDescription ?? ""
        let cancelled = (error as NSError).code == NSURLErrorCancelled
        Task { @MainActor in
            guard var e = entries[id], e.state == .downloading else { return }
            if cancelled { return }
            e.state = .failed
            e.error = "Download stopped: " + error.localizedDescription
            e.taskId = nil
            entries[id] = e
            save()
        }
    }

    nonisolated func urlSessionDidFinishEvents(forBackgroundURLSession session: URLSession) {
        Task { @MainActor in
            backgroundCompletion?()
            backgroundCompletion = nil
        }
    }
}
