import SwiftUI

struct ForYouTarget: Hashable {}

/// For You (the "For You" pill on Home): the day's first pick big, then the rows. DESIGN.md "For You".
struct ForYouView: View {
    @EnvironmentObject var engine: Engine
    @EnvironmentObject var store: Store
    @ObservedObject private var forYou = ForYou.shared
    @ObservedObject private var ratings = Ratings.shared

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 26) {
                if let first = forYou.rows.first?.items.first {
                    PickCard(meta: first).padding(.horizontal, 16)
                    ForEach(forYou.rows) { r in PosterRow(title: r.title, items: r.items) }
                    Button("New picks") { Task { await forYou.refresh(store, fresh: true) } }
                        .font(.subheadline.weight(.semibold)).foregroundColor(Theme.red)
                        .frame(maxWidth: .infinity)
                } else {
                    message
                }
            }
            .padding(.top, 6)
            .padding(.bottom, 30)
        }
        .background(Color.black.ignoresSafeArea())
        .navigationTitle("For You")
        .profileToolbar()
        .refreshable { await Task { @MainActor in await forYou.refresh(store, fresh: true) }.value }
        .task(id: "\(ratings.changes)|\(store.library.count)") { await forYou.refresh(store) }
    }

    @ViewBuilder private var message: some View {
        VStack(spacing: 16) {
            if let words = forYou.message {
                Text(words).foregroundColor(Theme.dim)
                Button("Try again") { Task { await forYou.refresh(store, fresh: true) } }
                    .font(.headline).foregroundColor(Theme.red)
            } else {
                ProgressView().tint(Theme.red)
                Text("Finding titles that fit what you watch…").foregroundColor(Theme.dim)
            }
        }
        .multilineTextAlignment(.center)
        .frame(maxWidth: .infinity)
        .padding(.horizontal, 24)
        .padding(.top, 60)
    }
}

/// The day's first pick: its wide picture, Play and More info.
private struct PickCard: View {
    @EnvironmentObject var engine: Engine
    @EnvironmentObject var store: Store
    @ObservedObject var meta: Meta

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            NavigationLink(value: meta) {
                ZStack(alignment: .bottomLeading) {
                    RemoteImage(url: meta.background ?? meta.poster)
                        .aspectRatio(16 / 9, contentMode: .fill)
                        .frame(maxWidth: .infinity)
                        .clipped()
                    LinearGradient(colors: [.clear, .clear, .black.opacity(0.85)], startPoint: .top, endPoint: .bottom)
                    Text(meta.name).font(.title2.bold()).foregroundColor(.white).lineLimit(2).padding(12)
                }
                .aspectRatio(16 / 9, contentMode: .fit)
                .clipShape(RoundedRectangle(cornerRadius: 10))
            }
            .buttonStyle(.plain)
            let line = ([meta.releaseInfo, meta.imdbRating.map { "★ " + $0 }].compactMap { $0 } + meta.genres).joined(separator: "  ·  ")
            if !line.isEmpty { Text(line).font(.footnote).foregroundColor(Theme.dim) }
            if let d = meta.description { Text(d).font(.subheadline).foregroundColor(Theme.dim).lineLimit(3).padding(.top, 2) }
            HStack(spacing: 10) {
                if meta.type == "movie" {
                    Button { engine.play(meta, nil) } label: { label("Play", "play.fill", primary: true) }
                } else {
                    NavigationLink(value: meta) { label("Play", "play.fill", primary: true) }
                }
                NavigationLink(value: meta) { label("More info", "info.circle", primary: false) }
            }
            .buttonStyle(.plain)
            .padding(.top, 8)
        }
        .task(id: meta.id) { if !meta.full { await store.loadMeta(meta) } }
    }

    private func label(_ t: String, _ icon: String, primary: Bool) -> some View {
        Label(t, systemImage: icon).font(.headline).foregroundColor(primary ? .black : .white)
            .frame(maxWidth: .infinity).padding(.vertical, 10)
            .background(RoundedRectangle(cornerRadius: 4).fill(primary ? Color.white : Theme.raised.opacity(0.9)))
    }
}
