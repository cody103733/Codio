import ImageIO
import SwiftUI

extension Color {
    /// 0xRRGGBB
    init(hex: UInt32) {
        self.init(red: Double((hex >> 16) & 0xFF) / 255, green: Double((hex >> 8) & 0xFF) / 255, blue: Double(hex & 0xFF) / 255)
    }
}

/// The Codio theme. Same names and values as Theme.java (Android) and Codio.less (Windows); see DESIGN.md.
enum Theme {
    static let red = Color(hex: 0xE50914)
    static let redSoft = Color(hex: 0xFF5A5F)
    /// Pages are true black on the iPhone (OLED), where the other apps use #0B0B0B.
    static let bg = Color.black
    static let card = Color(hex: 0x161616)
    static let raised = Color(hex: 0x262626)
    static let line = Color(hex: 0x333333)
    static let body = Color(hex: 0xD6D6D6)
    static let dim = Color(hex: 0xB3B3B3)
    static let faint = Color(hex: 0x8C8C8C)
    static let logoColors = [Color(hex: 0xFF4B2B), Color(hex: 0xC3001D)]
    static let gradient = LinearGradient(colors: logoColors, startPoint: .topLeading, endPoint: .bottomTrailing)
    static let profileColors = [Color(hex: 0xE60A14), Color(hex: 0x2178F2), Color(hex: 0xFABA1A), Color(hex: 0x29AD61), Color(hex: 0x8C4DD9), Color(hex: 0xF27326)]
}

/// The Codio wordmark: the red C with the play button IS the C of "codio" (never a separate icon).
struct BrandWordmark: View {
    var height: CGFloat = 26

    var body: some View {
        Canvas { ctx, size in
            let s = size.height / 40
            func p(_ x: CGFloat, _ y: CGFloat) -> CGPoint { CGPoint(x: x * s, y: y * s) }
            let stroke = StrokeStyle(lineWidth: 4.6 * s, lineCap: .round, lineJoin: .round)
            let grad = GraphicsContext.Shading.linearGradient(
                Gradient(colors: Theme.logoColors),
                startPoint: .zero, endPoint: CGPoint(x: 30 * s, y: 40 * s))
            // The C: an arc around (17, 19.25), r 14.25, open on the right.
            var c = Path()
            c.addArc(center: p(17, 19.25), radius: 14.25 * s, startAngle: .degrees(46), endAngle: .degrees(314), clockwise: false)
            ctx.stroke(c, with: grad, style: stroke)
            // The play button inside it.
            var tri = Path()
            tri.move(to: p(12.5, 12.8)); tri.addLine(to: p(24, 19.25)); tri.addLine(to: p(12.5, 25.7)); tri.closeSubpath()
            ctx.fill(tri, with: .color(.white))
            ctx.stroke(tri, with: .color(.white), style: StrokeStyle(lineWidth: 2 * s, lineJoin: .round))
            // "odio"
            var w = Path()
            for cx in [45.0, 70.0, 114.0] {
                w.addEllipse(in: CGRect(x: (cx - 9.5) * s, y: (24 - 9.5) * s, width: 19 * s, height: 19 * s))
            }
            w.move(to: p(79.5, 5)); w.addLine(to: p(79.5, 33.5))
            w.move(to: p(93, 16)); w.addLine(to: p(93, 33.5))
            ctx.stroke(w, with: .color(.white), style: stroke)
            ctx.fill(Path(ellipseIn: CGRect(x: 90 * s, y: 4.5 * s, width: 6 * s, height: 6 * s)), with: grad)
        }
        .frame(width: height * 129 / 40, height: height)
        .accessibilityLabel("Codio")
    }
}

/// Pictures, decoded off the main thread at about the size they are drawn at and kept ready while there's memory for
/// them (the downloads themselves stay in the disk cache).
@MainActor
final class Pictures {
    static let shared = Pictures()
    private let ready = NSCache<NSString, UIImage>()
    private var loading: [String: Task<UIImage?, Never>] = [:]

    private init() {
        ready.totalCostLimit = 96 << 20
        Pictures.tidyFolder()
    }

    private static func key(_ url: String, _ pixels: Int) -> String { "\(pixels)|\(url)" }

    func cached(_ url: String, _ pixels: Int) -> UIImage? { ready.object(forKey: Pictures.key(url, pixels) as NSString) }

    /// The picture with its longer side at most `pixels`; nil when it can't be loaded.
    func load(_ url: String, _ pixels: Int) async -> UIImage? {
        if let p = cached(url, pixels) { return p }
        let key = Pictures.key(url, pixels)
        if let t = loading[key] { return await t.value }
        guard let u = URL(string: url) else { return nil }
        let task = Task.detached(priority: .userInitiated) { await Pictures.fetch(u, pixels) }
        loading[key] = task
        let picture = await task.value
        loading[key] = nil
        if let p = picture, let c = p.cgImage { ready.setObject(p, forKey: key as NSString, cost: c.bytesPerRow * c.height) }
        return picture
    }

    func clear() { ready.removeAllObjects() }

    private nonisolated static func fetch(_ url: URL, _ pixels: Int) async -> UIImage? {
        // Pictures seen before come from Codio's own picture folder, already small: no download, and no waiting on
        // servers (Cover Art Archive, some posters) whose answers the system's web cache doesn't keep.
        let file = Pictures.file(url, pixels)
        if let data = try? Data(contentsOf: file), let picture = decode(data, pixels) {
            try? FileManager.default.setAttributes([.modificationDate: Date()], ofItemAtPath: file.path)
            return picture
        }
        guard let (data, response) = try? await URLSession.shared.data(from: url) else { return nil }
        if let h = response as? HTTPURLResponse, h.statusCode / 100 != 2 { return nil }
        guard let picture = decode(data, pixels) else { return nil }
        save(picture, to: file)
        return picture
    }

    private nonisolated static func decode(_ data: Data, _ pixels: Int) -> UIImage? {
        guard let source = CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary) else { return nil }
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceShouldCacheImmediately: true,
            kCGImageSourceThumbnailMaxPixelSize: pixels,
        ]
        return CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary).map { UIImage(cgImage: $0) }
    }

    // MARK: The picture folder (Caches/pictures)

    private nonisolated static let folder: URL = {
        let dir = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent("pictures", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }()

    /// Kept up to this size; the pictures used least recently go first.
    private nonisolated static let folderCap = 250 << 20

    private nonisolated static func file(_ url: URL, _ pixels: Int) -> URL {
        // FNV-1a, 64 bit: a stable name from the address and size (Swift's own hash changes every launch).
        var h: UInt64 = 0xcbf29ce484222325
        for b in "\(pixels)|\(url.absoluteString)".utf8 {
            h ^= UInt64(b)
            h = h &* 0x100000001b3
        }
        return folder.appendingPathComponent(String(h, radix: 16))
    }

    /// Logos keep their see-through parts (PNG); everything else is a JPEG.
    private nonisolated static func save(_ picture: UIImage, to file: URL) {
        guard let c = picture.cgImage else { return }
        let alpha = c.alphaInfo
        let clear = !(alpha == .none || alpha == .noneSkipFirst || alpha == .noneSkipLast)
        guard let data = clear ? picture.pngData() : picture.jpegData(compressionQuality: 0.85) else { return }
        try? data.write(to: file, options: .atomic)
    }

    /// Once per launch, in the background: the folder back under its cap.
    nonisolated static func tidyFolder() {
        DispatchQueue.global(qos: .utility).async {
            let fm = FileManager.default
            let keys: [URLResourceKey] = [.contentModificationDateKey, .fileSizeKey]
            guard let files = try? fm.contentsOfDirectory(at: folder, includingPropertiesForKeys: keys) else { return }
            var list = files.compactMap { f -> (URL, Date, Int)? in
                guard let v = try? f.resourceValues(forKeys: Set(keys)) else { return nil }
                return (f, v.contentModificationDate ?? .distantPast, v.fileSize ?? 0)
            }
            var total = list.reduce(0) { $0 + $1.2 }
            guard total > folderCap else { return }
            list.sort { $0.1 < $1.1 }
            for (f, _, size) in list where total > folderCap * 3 / 4 {
                try? fm.removeItem(at: f)
                total -= size
            }
        }
    }
}

struct RemoteImage: View {
    let url: String?
    var contentMode: ContentMode = .fill
    /// The longer side it's decoded at, in pixels: pass less for small pictures in lists.
    var pixels = 1200
    /// Shown in big type when there is no picture to show (a title's logo).
    var name: String?
    @State private var loaded: (url: String, picture: UIImage?)?

    var body: some View {
        let picture = url.flatMap { u in Pictures.shared.cached(u, pixels) ?? (loaded?.url == u ? loaded?.picture : nil) }
        ZStack {
            if let p = picture {
                Image(uiImage: p).resizable().aspectRatio(contentMode: contentMode)
            } else if let n = name, url == nil || loaded?.url == url {
                Text(n).font(.title.bold()).foregroundColor(.white).lineLimit(2).minimumScaleFactor(0.6)
            } else if contentMode == .fit {
                Color.clear
            } else {
                Theme.card
            }
        }
        .task(id: url) {
            guard let u = url, Pictures.shared.cached(u, pixels) == nil else { return }
            let p = await Pictures.shared.load(u, pixels)
            if !Task.isCancelled { withAnimation(.easeOut(duration: 0.2)) { loaded = (u, p) } }
        }
    }
}

/// "New episode" in a red capsule, for posters of shows with a new episode out (new episode alerts).
struct NewEpisodeMark: View {
    var body: some View {
        Text("New episode")
            .font(.system(size: 10, weight: .bold))
            .foregroundColor(.white)
            .lineLimit(1)
            .padding(.horizontal, 7).padding(.vertical, 3)
            .background(Capsule().fill(Theme.red))
    }
}

struct PosterCard: View {
    @ObservedObject var meta: Meta
    @ObservedObject private var newEpisodes = NewEpisodes.shared
    var width: CGFloat = 112
    var showProgress = false

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            ZStack(alignment: .bottomLeading) {
                RemoteImage(url: meta.poster, pixels: 540)
                    .frame(width: width, height: width * 1.5)
                    .clipped()
                if meta.poster == nil {
                    Text(meta.name)
                        .font(.caption.bold())
                        .foregroundColor(.white)
                        .padding(6)
                        .frame(width: width, height: width * 1.5, alignment: .bottomLeading)
                }
                if showProgress, meta.progress > 0 {
                    GeometryReader { g in
                        ZStack(alignment: .leading) {
                            Rectangle().fill(Color.white.opacity(0.3))
                            Rectangle().fill(Theme.red).frame(width: g.size.width * meta.progress)
                        }
                    }
                    .frame(height: 3)
                }
            }
            .frame(width: width, height: width * 1.5)
            .overlay(alignment: .topLeading) {
                if newEpisodes.alert(meta.id) != nil { NewEpisodeMark().padding(5) }
            }
            .clipShape(RoundedRectangle(cornerRadius: 6))
        }
        .contentShape(Rectangle())
    }
}

/// A titled row of posters that scrolls sideways.
struct PosterRow: View {
    let title: String
    let items: [Meta]
    var showProgress = false

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(title).font(.headline).foregroundColor(.white).padding(.horizontal, 16)
            ScrollView(.horizontal, showsIndicators: false) {
                LazyHStack(spacing: 8) {
                    ForEach(items) { m in
                        NavigationLink(value: m) { PosterCard(meta: m, showProgress: showProgress) }
                            .buttonStyle(.plain)
                    }
                }
                .padding(.horizontal, 16)
            }
        }
    }
}

struct PosterGrid: View {
    let items: [Meta]
    var showProgress = false
    private let columns = [GridItem(.adaptive(minimum: 104, maximum: 140), spacing: 8)]

    var body: some View {
        LazyVGrid(columns: columns, spacing: 12) {
            ForEach(items) { m in
                NavigationLink(value: m) { PosterCard(meta: m, width: 108, showProgress: showProgress) }
                    .buttonStyle(.plain)
            }
        }
        .padding(.horizontal, 12)
    }
}

struct RedButtonStyle: ButtonStyle {
    var filled = true
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.headline)
            .foregroundColor(filled ? .black : .white)
            .padding(.vertical, 12)
            .frame(maxWidth: .infinity)
            .background(filled ? Color.white : Theme.raised)
            .clipShape(RoundedRectangle(cornerRadius: 6))
            .opacity(configuration.isPressed ? 0.7 : 1)
    }
}

struct ToastView: View {
    let text: String
    var body: some View {
        Text(text)
            .font(.subheadline.weight(.semibold))
            .foregroundColor(.white)
            .padding(.horizontal, 16)
            .padding(.vertical, 10)
            .background(Capsule().fill(Theme.raised))
            .shadow(radius: 8)
    }
}

func formatTime(_ t: Double) -> String {
    guard t.isFinite, t >= 0 else { return "0:00" }
    let s = Int(t)
    let h = s / 3600, m = (s % 3600) / 60, sec = s % 60
    return h > 0 ? String(format: "%d:%02d:%02d", h, m, sec) : String(format: "%d:%02d", m, sec)
}
