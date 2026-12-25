import SwiftUI

/// Your star ratings (half to five stars), kept per profile and sent to your other devices with the sync passcode
/// (Vault). They steer For You. What the stars mean, how the control moves and when to ask "How was it?" are Codio's
/// shared core (core/src/rating.rs), the same on every app; this class keeps the list.
@MainActor
final class Ratings: ObservableObject {
    static let shared = Ratings()

    /// How a number of stars looks.
    struct Look {
        var stars = 0.0
        var fills = [Double](repeating: 0, count: 5)
        var label = ""
        var word = ""
        var button = "Rate"

        init(_ o: Any?) {
            guard let j = o as? JSON else { return }
            stars = jdouble(j, "stars") ?? 0
            fills = (j["fills"] as? [Any])?.compactMap { ($0 as? NSNumber)?.doubleValue } ?? fills
            label = jstr(j, "label") ?? ""
            word = jstr(j, "word") ?? ""
            button = jstr(j, "button") ?? button
        }
    }

    /// The whole list, as the core reads it.
    @Published private(set) var all: JSON = [:]
    /// Goes up with every change, for pages that follow the list.
    @Published private(set) var changes = 0
    private var key = "ratings_v2|"
    private var loadedFor: String?

    init() { all = Self.read(key) }

    private static func read(_ key: String) -> JSON {
        UserDefaults.standard.string(forKey: key).flatMap { parseJSON($0) as? JSON } ?? [:]
    }

    /// Each profile has its own ratings.
    func load(for email: String) {
        let e = email.lowercased()
        guard loadedFor != e else { return }
        loadedFor = e
        key = "ratings_v2|" + e
        all = Self.read(key)
        if UserDefaults.standard.object(forKey: key) == nil { keep(Self.wholeStars(e)) }
        changes += 1
        ForYou.shared.reset()
    }

    /// The list from before half stars (iPhone 0.31 and older), in the shape every app uses now.
    private static func wholeStars(_ email: String) -> JSON {
        struct Rated: Decodable {
            var stars: Int
            var type: String
            var name: String
            var date: Date
        }
        let d = UserDefaults.standard
        // The first account also takes the ratings made before there were profiles.
        let data = d.data(forKey: "ratings_v1|" + email) ?? (d.bool(forKey: "ratings_migrated") ? nil : d.data(forKey: "ratings_v1"))
        d.set(true, forKey: "ratings_migrated")
        let old = data.flatMap { try? JSONDecoder().decode([String: Rated].self, from: $0) } ?? [:]
        var out: JSON = [:]
        for id in d.stringArray(forKey: "ratings_asked") ?? [] { out[id] = ["stars": 0, "type": "movie", "name": "", "at": 1, "asked": true] as JSON }
        for (id, r) in old { out[id] = ["stars": r.stars, "type": r.type, "name": r.name, "at": Int(r.date.timeIntervalSince1970 * 1000)] as JSON }
        return out
    }

    func keep(_ list: JSON) {
        all = list
        changes += 1
        if let d = try? JSONSerialization.data(withJSONObject: list), let text = String(data: d, encoding: .utf8) {
            UserDefaults.standard.set(text, forKey: key)
        }
    }

    func stars(_ id: String) -> Double { jdouble(all[id] as? JSON, "stars") ?? 0 }

    static func look(_ stars: Double) -> Look { Look(Core.call("ratingView", ["stars": stars])) }
    /// The control opens: on the title's rating, or in the middle.
    static func open(_ stars: Double) -> Look { Look(Core.call("ratingControl", ["stars": stars])) }
    /// Half a star down (-1) or up (1).
    static func step(_ stars: Double, _ by: Int) -> Look { Look(Core.call("ratingControl", ["stars": stars, "step": by])) }
    /// A finger this far along the stars, 0 to 1.
    static func at(_ x: Double) -> Look { Look(Core.call("ratingControl", ["at": x.isFinite ? x : 0])) }

    /// Saves a rating (0 takes it back) and returns the words to show.
    func save(_ m: Meta, _ stars: Double) -> String {
        let a: JSON = ["all": all, "id": m.id, "type": m.type, "name": m.name, "stars": stars, "now": Date().timeIntervalSince1970 * 1000]
        guard let r = Core.call("ratingSave", a) as? JSON, let list = r["all"] as? JSON else { return "Couldn't save the rating" }
        keep(list)
        Vault.shared.maybeSync()
        return jstr(r, "toast") ?? ""
    }

    /// The player closed after `part` (0 to 1) of the video: true when now is the time to ask for stars.
    func ask(_ m: Meta, part: Double, hasNext: Bool) -> Bool {
        let a: JSON = ["all": all, "id": m.id, "type": m.type, "name": m.name, "part": part, "hasNext": hasNext, "now": Date().timeIntervalSince1970 * 1000]
        guard let list = Core.call("ratingAsk", a) as? JSON else { return false }
        keep(list)
        return true
    }
}

/// Five big stars across the card. Tap one or slide a finger over them; each half star ticks.
struct StarSlider: View {
    @Binding var look: Ratings.Look

    var body: some View {
        GeometryReader { g in
            HStack(spacing: 0) {
                ForEach(0..<5, id: \.self) { i in
                    star(look.fills.count > i ? look.fills[i] : 0, size: min(g.size.width / 5 - 10, g.size.height))
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                }
            }
            .contentShape(Rectangle())
            .gesture(DragGesture(minimumDistance: 0).onChanged { v in show(Ratings.at(v.location.x / max(g.size.width, 1))) })
        }
        .frame(height: 64)
        .accessibilityElement()
        .accessibilityLabel("Stars")
        .accessibilityValue(look.label)
        .accessibilityAdjustableAction { d in show(Ratings.step(look.stars, d == .increment ? 1 : -1)) }
    }

    func show(_ next: Ratings.Look) {
        guard next.stars != look.stars else { return }
        UISelectionFeedbackGenerator().selectionChanged()
        look = next
    }

    private func star(_ fill: Double, size: CGFloat) -> some View {
        let shape = Image(systemName: "star.fill").resizable().scaledToFit()
        return shape.foregroundColor(Theme.line)
            .overlay(shape.foregroundColor(Theme.red).mask(alignment: .leading) { Rectangle().frame(width: size * fill) })
            .frame(width: size, height: size)
    }
}

/// Rating a title: opened by Rate on its page, and by itself after a movie or a show's last episode ("How was it?").
struct RateCard: View {
    @EnvironmentObject var engine: Engine
    let meta: Meta
    let asked: Bool
    @State private var look: Ratings.Look
    private let had: Double

    init(meta: Meta, asked: Bool) {
        self.meta = meta
        self.asked = asked
        had = Ratings.shared.stars(meta.id)
        _look = State(initialValue: Ratings.open(had))
    }

    var body: some View {
        VStack(spacing: 16) {
            HStack(alignment: .top, spacing: 12) {
                RemoteImage(url: meta.poster, pixels: 300).frame(width: 60, height: 90).clipShape(RoundedRectangle(cornerRadius: 4))
                VStack(alignment: .leading, spacing: 4) {
                    Text(asked ? "How was it?" : had > 0 ? "Your rating" : "Rate this").font(.headline).foregroundColor(.white)
                    Text(meta.name).font(.subheadline).foregroundColor(Theme.dim).lineLimit(2)
                }
                Spacer()
            }
            StarSlider(look: $look)
            HStack {
                stepper("minus", "Half a star less", -1)
                Text(look.label + "  ·  " + look.word).font(.headline).foregroundColor(.white).frame(maxWidth: .infinity)
                stepper("plus", "Half a star more", 1)
            }
            Button("Save") { save(look.stars) }.buttonStyle(RedButtonStyle())
            HStack {
                if had > 0 { Button("Remove rating") { save(0) }.frame(maxWidth: .infinity) }
                Button(asked ? "Not now" : "Cancel") { engine.rating = nil }.frame(maxWidth: .infinity)
            }
            .font(.subheadline).foregroundColor(Theme.dim)
        }
        .padding(18)
        .background(RoundedRectangle(cornerRadius: 14).fill(Theme.card))
        .padding(.horizontal, 16)
    }

    private func save(_ stars: Double) {
        engine.show(toast: Ratings.shared.save(meta, stars))
        engine.rating = nil
    }

    private func stepper(_ icon: String, _ what: String, _ by: Int) -> some View {
        Button { StarSlider(look: $look).show(Ratings.step(look.stars, by)) } label: {
            Image(systemName: icon).font(.title3.weight(.semibold)).foregroundColor(.white)
                .frame(width: 52, height: 52).background(Circle().fill(Theme.raised))
        }
        .buttonStyle(.plain)
        .accessibilityLabel(what)
    }
}
