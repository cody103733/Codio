import SwiftUI

// The Podcasts pages (DESIGN.md "Podcasts"): opened from the card at the top of Music. The Android phone copies this
// (android/.../ui/PhonePodcasts.java).

/// The way into Podcasts, at the top of the Music home.
struct PodcastsCard: View {
    @ObservedObject private var store = PodcastStore.shared

    var body: some View {
        NavigationLink(value: PodcastsRef()) {
            HStack(spacing: 12) {
                Image(systemName: "mic.fill").font(.title2).foregroundColor(Theme.red).frame(width: 28)
                VStack(alignment: .leading, spacing: 2) {
                    Text("Podcasts").font(.headline).foregroundColor(.white)
                    Text(store.follows.isEmpty ? "Free shows, straight from their own feeds" : "New episodes from \(store.follows.count) \(store.follows.count == 1 ? "show" : "shows") you follow")
                        .font(.caption).foregroundColor(Theme.dim).lineLimit(1)
                }
                Spacer()
                Image(systemName: "chevron.right").foregroundColor(Theme.faint)
            }
            .padding(14)
            .background(RoundedRectangle(cornerRadius: 10).fill(Color(hex: 0x1C1C1E)))
            .padding(.horizontal, 16)
        }
        .buttonStyle(.plain)
    }
}

/// What the Podcasts page shows, kept while the app runs.
@MainActor
final class PodcastHome: ObservableObject {
    static let shared = PodcastHome()
    @Published var top: [PodcastShow]?
    @Published var fresh: [MusicTrack]?
    @Published var loadingTop = false
    @Published var loadingFresh = false
    private var freshAt = Date.distantPast
    private var freshFor = ""

    func load() {
        if top == nil && !loadingTop {
            loadingTop = true
            Task {
                let l = await PodcastNet.top()
                if !l.isEmpty { top = l }
                loadingTop = false
            }
        }
        let key = PodcastStore.shared.follows.map(\.id).joined(separator: ",")
        if !loadingFresh && (fresh == nil || key != freshFor || Date().timeIntervalSince(freshAt) > 1800) {
            loadingFresh = true
            Task {
                fresh = await PodcastStore.shared.newEpisodes()
                freshAt = Date()
                freshFor = key
                loadingFresh = false
            }
        }
    }
}

struct PodcastsView: View {
    @ObservedObject private var store = PodcastStore.shared
    @ObservedObject private var home = PodcastHome.shared
    @ObservedObject private var player = MusicPlayer.shared
    @State private var query = ""
    @State private var results: [PodcastShow]?
    @State private var searching = false
    @State private var failed = false
    @State private var searchTask: Task<Void, Never>?

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 14) {
                if query.trimmingCharacters(in: .whitespaces).isEmpty { homeRows } else { searchRows }
            }
            .padding(.vertical, 10)
            .padding(.bottom, player.current == nil ? 0 : 70)
        }
        .background(Theme.bg.ignoresSafeArea())
        .navigationTitle("Podcasts")
        .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: "Search podcasts")
        .onChange(of: query) { _ in search() }
        .onAppear { home.load() }
        .onChange(of: store.follows) { _ in home.load() }
    }

    private func search() {
        searchTask?.cancel()
        let q = query.trimmingCharacters(in: .whitespaces)
        guard !q.isEmpty else {
            results = nil
            searching = false
            return
        }
        searchTask = Task {
            try? await Task.sleep(nanoseconds: 400_000_000)
            if Task.isCancelled { return }
            searching = true
            let r = await PodcastNet.search(q)
            if Task.isCancelled { return }
            failed = r == nil
            results = r ?? []
            searching = false
        }
    }

    @ViewBuilder private var searchRows: some View {
        if let r = results, !r.isEmpty {
            MusicSectionHead(title: "Shows")
            ForEach(r) { s in ShowRow(show: s) }
        } else if searching || results == nil {
            HStack { Spacer(); ProgressView().tint(Theme.red); Spacer() }.padding(.top, 40)
        } else {
            Text(failed ? "Couldn't reach the podcast directory. Check your connection." : "No shows found for \u{201C}\(query.trimmingCharacters(in: .whitespaces))\u{201D}")
                .foregroundColor(Theme.dim).frame(maxWidth: .infinity).padding(.top, 40).padding(.horizontal, 16)
        }
    }

    @ViewBuilder private var homeRows: some View {
        let going = store.inProgress
        if !going.isEmpty {
            MusicSectionHead(title: "Continue listening")
            ForEach(Array(going.prefix(5).enumerated()), id: \.offset) { _, t in PodcastEpisodeRow(track: t, showArt: true) }
        }
        if let f = home.fresh, !f.isEmpty {
            MusicSectionHead(title: "New episodes")
            ForEach(Array(f.prefix(12).enumerated()), id: \.offset) { _, t in PodcastEpisodeRow(track: t, showArt: true) }
        } else if home.loadingFresh && !store.follows.isEmpty {
            MusicSectionHead(title: "New episodes")
            HStack { Spacer(); ProgressView().tint(Theme.red); Spacer() }.padding(.vertical, 12)
        }
        if store.follows.isEmpty {
            Text("Follow a show and its new episodes show up here. Podcasts are free: they come straight from each show's own feed.")
                .font(.subheadline).foregroundColor(Theme.dim).padding(.horizontal, 16)
        } else {
            MusicStrip(title: "Your shows") { ForEach(store.follows) { ShowTile(show: $0) } }
        }
        if let t = home.top, !t.isEmpty {
            MusicStrip(title: "Top podcasts") { ForEach(t) { ShowTile(show: $0) } }
        } else if home.loadingTop {
            HStack { Spacer(); ProgressView().tint(Theme.red); Spacer() }.padding(.top, 20)
        } else {
            Text("Couldn't load the top podcasts (no connection?). Search for a show to start.")
                .font(.subheadline).foregroundColor(Theme.dim).padding(.horizontal, 16)
        }
    }
}

struct ShowTile: View {
    let show: PodcastShow
    @ObservedObject private var store = PodcastStore.shared

    var body: some View {
        NavigationLink(value: show) {
            VStack(alignment: .leading, spacing: 4) {
                MusicCover(url: show.artworkURL)
                Text(show.title).font(.subheadline.weight(.semibold)).foregroundColor(.white).lineLimit(1)
                Text(show.author).font(.caption).foregroundColor(Theme.dim).lineLimit(1)
            }
            .frame(width: 140, alignment: .leading)
        }
        .buttonStyle(.plain)
        .contextMenu {
            Button { store.setFollowed(show, !store.isFollowed(show)) } label: {
                Label(store.isFollowed(show) ? "Unfollow" : "Follow", systemImage: store.isFollowed(show) ? "minus.circle" : "plus.circle")
            }
        }
    }
}

struct ShowRow: View {
    let show: PodcastShow
    @ObservedObject private var store = PodcastStore.shared

    var body: some View {
        NavigationLink(value: show) {
            HStack(spacing: 12) {
                MusicCover(url: show.artworkURL, size: 56)
                VStack(alignment: .leading, spacing: 2) {
                    Text(show.title).font(.body).foregroundColor(.white).lineLimit(2)
                    Text(show.author).font(.caption).foregroundColor(Theme.dim).lineLimit(1)
                }
                Spacer()
                if store.isFollowed(show) { Text("Following").font(.caption).foregroundColor(Theme.faint) }
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 4)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}

/// The menu of an episode (the dots, holding it, Now Playing).
struct EpisodeMenuItems: View {
    let track: MusicTrack
    @ObservedObject private var store = PodcastStore.shared
    @ObservedObject private var downloads = MusicDownloads.shared

    var body: some View {
        Button { store.setPlayed(track, !store.isPlayed(track)) } label: {
            Label(store.isPlayed(track) ? "Mark as not played" : "Mark as played", systemImage: store.isPlayed(track) ? "circle" : "checkmark.circle")
        }
        Button { MusicPlayer.shared.playNext(track) } label: { Label("Play next", systemImage: "text.insert") }
        Button { MusicPlayer.shared.addToQueue(track) } label: { Label("Add to queue", systemImage: "text.append") }
        if let e = downloads.entry(track), e.state != .failed {
            Button(role: .destructive) { downloads.remove([track]) } label: { Label("Remove download", systemImage: "trash") }
        } else {
            Button { downloads.add([track]) } label: { Label("Download", systemImage: "arrow.down.circle") }
        }
        if let s = store.shows[track.id] {
            Button {
                MusicPlayer.shared.showFull = false
                MusicNav.shared.path.append(s)
                MusicNav.shared.showTab += 1
            } label: { Label("Go to show", systemImage: "mic") }
        }
    }
}

/// An episode in a list: title, date and length, how much is left. Tap plays it (or pauses it when it is playing).
struct PodcastEpisodeRow: View {
    let track: MusicTrack
    var showArt = false
    @ObservedObject private var player = MusicPlayer.shared
    @ObservedObject private var store = PodcastStore.shared
    @State private var notesOpen = false

    var body: some View {
        let isCurrent = player.current?.key == track.key
        let played = store.isPlayed(track)
        HStack(spacing: 12) {
            Button {
                if isCurrent { player.toggle() } else { player.play([track], at: 0, shuffled: false) }
            } label: {
                HStack(spacing: 12) {
                    if showArt { MusicCover(url: track.artworkURL, size: 52) }
                    VStack(alignment: .leading, spacing: 3) {
                        if showArt { Text(track.artist).font(.caption).foregroundColor(Theme.dim).lineLimit(1) }
                        Text(track.title).font(.body.weight(.semibold)).foregroundColor(isCurrent ? Theme.red : played ? Theme.faint : .white).lineLimit(2)
                        HStack(spacing: 6) {
                            if isCurrent { Image(systemName: player.playing ? "speaker.wave.2.fill" : "pause.fill").font(.caption2).foregroundColor(Theme.red) }
                            Text(store.line(track)).font(.caption).foregroundColor(Theme.dim).lineLimit(1)
                        }
                        if let f = store.fraction(track), f > 0, f < 1 {
                            GeometryReader { g in
                                ZStack(alignment: .leading) {
                                    Capsule().fill(Theme.raised)
                                    Capsule().fill(Theme.red).frame(width: g.size.width * f)
                                }
                            }
                            .frame(width: 90, height: 3)
                        }
                    }
                    Spacer(minLength: 4)
                    DownloadMark(track: track)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            Menu {
                EpisodeMenuItems(track: track)
                if store.notes[track.id] != nil {
                    Button { notesOpen = true } label: { Label("Episode notes", systemImage: "doc.text") }
                }
            } label: {
                Image(systemName: "ellipsis").foregroundColor(Theme.dim).frame(width: 30, height: 36).contentShape(Rectangle())
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 4)
        .contextMenu { EpisodeMenuItems(track: track) }
        .sheet(isPresented: $notesOpen) {
            NavigationStack {
                ScrollView {
                    Text(store.notes[track.id] ?? "").foregroundColor(Theme.body).frame(maxWidth: .infinity, alignment: .leading).padding(16)
                }
                .background(Theme.bg.ignoresSafeArea())
                .navigationTitle(track.title)
                .navigationBarTitleDisplayMode(.inline)
                .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { notesOpen = false } } }
            }
            .preferredColorScheme(.dark)
        }
    }
}

/// A show: its cover, Follow, Play latest, what it is about, and its episodes, newest first.
struct PodcastShowView: View {
    let show: PodcastShow
    @ObservedObject private var store = PodcastStore.shared
    @ObservedObject private var player = MusicPlayer.shared
    @State private var feed: PodcastFeed?
    @State private var loaded = false
    @State private var expanded = false
    @State private var shown = 50

    /// The show as the feed tells it (name, picture), with Apple's id and link.
    private func followTarget() -> PodcastShow {
        guard var x = feed?.show else { return show }
        x.id = show.id
        if x.feedURL == nil { x.feedURL = show.feedURL }
        return x
    }

    var body: some View {
        let s = feed?.show ?? show
        let episodes = feed?.episodes.map(\.track) ?? []
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 10) {
                HStack(alignment: .top, spacing: 14) {
                    MusicCover(url: s.artworkURL ?? show.artworkURL, size: 132)
                    VStack(alignment: .leading, spacing: 4) {
                        Text(s.title).font(.title3.bold()).foregroundColor(.white).lineLimit(3)
                        Text(s.author + (episodes.isEmpty ? "" : " \u{00B7} \(episodes.count) episodes")).font(.subheadline).foregroundColor(Theme.dim).lineLimit(2)
                    }
                }
                .padding(.horizontal, 16)
                HStack(spacing: 8) {
                    let on = store.isFollowed(show)
                    Button { store.setFollowed(followTarget(), !on) } label: {
                        Label(on ? "Following" : "Follow", systemImage: on ? "checkmark" : "plus")
                            .font(.subheadline.weight(.semibold)).padding(.horizontal, 16).padding(.vertical, 9)
                            .background(Capsule().fill(on ? Color(hex: 0x1C1C1E) : Theme.red))
                            .foregroundColor(.white)
                    }
                    if let latest = episodes.first {
                        Button { player.play([latest], at: 0, shuffled: false) } label: {
                            Label("Latest", systemImage: "play.fill")
                                .font(.subheadline.weight(.semibold)).padding(.horizontal, 16).padding(.vertical, 9)
                                .overlay(Capsule().stroke(Color.white.opacity(0.5)))
                                .foregroundColor(.white)
                        }
                    }
                }
                .padding(.horizontal, 16)
                if let about = s.about {
                    Text(about).font(.subheadline).foregroundColor(Theme.dim).lineLimit(expanded ? nil : 3)
                        .padding(.horizontal, 16)
                        .onTapGesture { expanded.toggle() }
                }
                if !loaded {
                    HStack { Spacer(); ProgressView().tint(Theme.red); Spacer() }.padding(.top, 30)
                } else if feed == nil {
                    Text("Couldn't load this show's episodes. Check your connection and try again.")
                        .font(.subheadline).foregroundColor(Theme.dim).padding(.horizontal, 16)
                } else {
                    MusicSectionHead(title: "Episodes")
                    if episodes.isEmpty {
                        Text("This show has no episodes to play.").font(.subheadline).foregroundColor(Theme.dim).padding(.horizontal, 16)
                    }
                    ForEach(Array(episodes.prefix(shown).enumerated()), id: \.offset) { _, t in PodcastEpisodeRow(track: t) }
                    if episodes.count > shown {
                        Button("Show more episodes") { shown += 100 }
                            .font(.subheadline.weight(.semibold)).foregroundColor(Theme.red).padding(.horizontal, 16).padding(.vertical, 8)
                    }
                }
            }
            .padding(.vertical, 10)
            .padding(.bottom, player.current == nil ? 0 : 70)
        }
        .background(Theme.bg.ignoresSafeArea())
        .navigationTitle("Podcast")
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { if let f = await PodcastNet.feed(show, fresh: true) { feed = f } }
        .task(id: show.id) {
            if feed == nil { feed = await PodcastNet.feed(show) }
            loaded = true
        }
    }
}
