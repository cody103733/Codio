import SwiftUI
import SafariServices

/// A title's trailer (a YouTube video). Rules in DESIGN.md "Trailers"; the picking is Codio's shared core
/// (core/src/trailer.rs).
enum Trailer {
    @MainActor private static var cache: [String: String] = [:]

    /// The YouTube id of the trailer, or nil when there is none.
    /// TMDB first (needs the key from Settings), else the trailer the addon gave (Cinemeta has one for most titles).
    @MainActor
    static func find(for meta: Meta) async -> String? {
        let cacheKey = SkipTimes.imdb(of: meta, nil) ?? meta.id
        if let c = cache[cacheKey] { return c.isEmpty ? nil : c }
        let videos = await tmdbVideos(meta)
        // TMDB's videos first, else the addon's trailer: Codio's shared core (core/src/trailer.rs).
        let picked = Core.call("trailerPick", ["videos": videos.map { $0 as Any } ?? NSNull(), "meta": meta.raw.map { $0 as Any } ?? NSNull()]) as? String
        let found = picked.flatMap { $0.isEmpty ? nil : $0 }
        // An empty answer is remembered only once the full details are in.
        if found != nil || meta.full { cache[cacheKey] = found ?? "" }
        return found
    }

    /// TMDB's videos for the title, or nil without a key or a match. Which entry to ask is the core's choice.
    @MainActor
    private static func tmdbVideos(_ meta: Meta) async -> [Any]? {
        guard let key = TMDB.key else { return nil }
        let base = "https://api.themoviedb.org/3"
        var found: Any = NSNull()
        if let imdb = SkipTimes.imdb(of: meta, nil),
           let f = try? await Net.json("\(base)/find/\(imdb)?api_key=\(key)&external_source=imdb_id") as? JSON {
            found = f
        }
        let tmdbId: Any = meta.raw?["moviedb_id"] ?? NSNull()
        guard let p = Core.call("trailerPath", ["find": found, "series": meta.type != "movie", "tmdbId": tmdbId]) as? String,
              let v = try? await Net.json("\(base)/\(p)/videos?api_key=\(key)&include_video_language=en,null") as? JSON else { return nil }
        return v["results"] as? [Any]
    }

    /// Opens the YouTube app when it's installed, else plays it in Codio.
    @MainActor
    static func open(_ id: String, fallback: @escaping (URL) -> Void) {
        guard let url = URL(string: "https://www.youtube.com/watch?v=" + id) else { return }
        UIApplication.shared.open(url, options: [.universalLinksOnly: true]) { opened in
            if !opened { fallback(url) }
        }
    }
}

/// A YouTube page inside Codio, for when the YouTube app isn't installed.
struct WebSheet: UIViewControllerRepresentable {
    let url: URL
    func makeUIViewController(context: Context) -> SFSafariViewController {
        let v = SFSafariViewController(url: url)
        v.preferredControlTintColor = UIColor(Theme.red)
        return v
    }
    func updateUIViewController(_ v: SFSafariViewController, context: Context) {}
}
