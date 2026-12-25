import SwiftUI

/// What the Music home shows, loaded once a run and kept (each answer is also kept on disk for hours or days).
@MainActor
final class MusicHome: ObservableObject {
    static let shared = MusicHome()

    @Published var popularAlbums: [MusicAlbum]?
    @Published var newReleases: [MusicAlbum]?
    @Published var chartNew: [MusicAlbum]?
    @Published var popularSongs: [MusicTrack]?
    @Published var popularArtists: [MusicArtist]?
    /// Genre charts by Apple genre id (Music settings > Genre charts picks which).
    @Published var genres: [String: [MusicTrack]] = [:]
    /// The picked genres in their order (Music settings changes it).
    @Published var genreOrder: [String] = GenreCharts.picked
    @Published var similar: [String: [MusicArtist]] = [:]
    @Published var more: [String: [MusicAlbum]] = [:]
    @Published var mix: [MusicTrack] = []
    @Published var catalogs: [MusicCatalogRow] = []
    private var mixKey = ""
    private var startedYou = false
    private var startedBrowse = false
    private var catalogsFor = ""

    var loadingBrowse: Bool { popularAlbums == nil && chartNew == nil && popularSongs == nil && popularArtists == nil }

    /// Each part asks for its rows the first time it is opened.
    func load(_ part: MusicPart) {
        if part == .forYou, !startedYou {
            startedYou = true
            Task { newReleases = await LBData.newReleases() }
        } else if part == .browse, !startedBrowse {
            startedBrowse = true
            Task { chartNew = await LBData.chartNewReleases() }
            Task { popularAlbums = await LBData.popularAlbums() }
            reloadCharts()
        }
    }

    /// Popular songs and artists again (after the Last.fm key changes).
    func reloadCharts() {
        guard startedBrowse else { return }
        Task { popularSongs = await LBData.popularSongs() }
        Task { popularArtists = await LBData.popularArtists() }
        reloadGenres()
    }

    /// The picked genre charts that aren't loaded yet.
    func reloadGenres() {
        genreOrder = GenreCharts.picked
        guard startedBrowse else { return }
        for g in GenreCharts.picked where genres[g] == nil {
            Task {
                let list = await GenreCharts.shared.songs(g)
                if !list.isEmpty { genres[g] = list }
            }
        }
    }

    func loadCatalogs(_ addons: [MusicAddon]) async {
        let key = addons.map(\.url).joined(separator: ",")
        guard key != catalogsFor else { return }
        catalogsFor = key
        catalogs = await MusicAddonClient.catalogs(addons)
    }

    /// Artists like your favorites, more from the top one, and the Daily mix.
    func loadPersonal(_ seeds: [TasteData.Seed], taste: TasteData) async {
        let missing = seeds.map(\.id).filter { similar[$0] == nil }
        let found = await withTaskGroup(of: (String, [MusicArtist]).self, returning: [(String, [MusicArtist])].self) { group in
            for id in missing {
                group.addTask {
                    let list = await LBData.similarArtists(id)
                    return (id, list)
                }
            }
            var out: [(String, [MusicArtist])] = []
            for await x in group { out.append(x) }
            return out
        }
        for (id, list) in found { similar[id] = list }
        if let first = seeds.first, more[first.id] == nil { more[first.id] = await LBData.moreFrom(first.id) }
        let merged = taste.mergeSimilar(seeds, seeds.map { similar[$0.id] ?? [] })
        // Daily mix: 50 to 100 songs from your ListenBrainz Daily Jams, your artists, artists like them and your hearts
        // (see DailyMix). Built again when the day, your favorites or your ListenBrainz account change; today's order is kept.
        if mix.isEmpty { mix = DailyMix.saved() }
        let mine = taste.topSeeds(8)
        let user = MusicAccount.shared.account?.user
        let bucket = Int((MusicAccount.shared.account?.lastSync?.timeIntervalSince1970 ?? 0) / (3 * 3600))
        let key = DailyMix.today() + (mine.map(\.id) + merged.map(\.id)).joined(separator: ",") + "|\(user ?? "")|\(bucket)|\(taste.likedTracks.count)"
        guard key != mixKey, !mine.isEmpty || user != nil else { return }
        mixKey = key
        let built = await DailyMix.build(seeds: mine, similar: merged, taste: taste, user: user)
        if !built.isEmpty { mix = built }
    }
}

/// The parts of Music (DESIGN.md "Music sections"). The one you were on is kept while the app runs. The first time, Music
/// opens on For you when there is something to show there, else on Browse.
enum MusicPart: String, CaseIterable {
    // The core's ids; it has the labels and the order (musicSections).
    case forYou, browse, yours, podcasts

    /// The parts the core lists that this app has.
    static let shown = Menus.musicSections.filter { MusicPart(rawValue: $0.id) != nil }

    @MainActor static var last: MusicPart?
    @MainActor static var start: MusicPart {
        if let l = last { return l }
        // Launching with "-start_music browse" opens that part first (used to take pictures of the screens).
        if let p = UserDefaults.standard.string(forKey: "start_music").flatMap(MusicPart.init(rawValue:)) { return p }
        let personal = !MusicTaste.shared.data.topSeeds(1).isEmpty || !MusicPlayer.shared.recentTracks().isEmpty
            || !DailyMix.saved().isEmpty || MusicAccount.shared.account != nil
        return personal ? .forYou : .browse
    }
}

struct MusicView: View {
    @ObservedObject private var addons = MusicAddons.shared
    @ObservedObject private var taste = MusicTaste.shared
    @ObservedObject private var home = MusicHome.shared
    @ObservedObject private var picks = MusicPicks.shared
    @ObservedObject private var player = MusicPlayer.shared
    @ObservedObject private var account = MusicAccount.shared
    @State private var part = MusicPart.start
    /// While searching: look for podcasts instead of songs. Starts from the part you were on.
    @State private var findPodcasts = MusicPart.start == .podcasts
    @State private var query = ""
    @State private var results: MusicResults?
    /// What fits the words as a mood; nil when they are a name.
    @State private var mood: MusicPicks.Mood?
    @State private var searching = false
    @State private var searchTask: Task<Void, Never>?
    @State private var searchGen = 0

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 18) {
                if typing {
                    Picker("", selection: $findPodcasts) {
                        Text("Music").tag(false)
                        Text("Podcasts").tag(true)
                    }
                    .pickerStyle(.segmented)
                    .padding(.horizontal, 16)
                } else {
                    Picker("", selection: $part) {
                        ForEach(MusicPart.shown) { Text($0.label).tag(MusicPart(rawValue: $0.id) ?? .browse) }
                    }
                    .pickerStyle(.segmented)
                    .padding(.horizontal, 16)
                }
                if addons.list.isEmpty, !findPodcasts {
                    NavigationLink { MusicSettingsView() } label: {
                        HStack(spacing: 12) {
                            Image(systemName: "puzzlepiece.extension").font(.title2).foregroundColor(Theme.red)
                            VStack(alignment: .leading, spacing: 2) {
                                Text("Add a music addon").font(.headline).foregroundColor(.white)
                                Text("Search works now. To play songs, add a music addon first.").font(.caption).foregroundColor(Theme.dim)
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
                if findPodcasts {
                    PodcastsPart(query: query.trimmingCharacters(in: .whitespaces))
                } else if typing {
                    searchResults
                } else {
                    switch part {
                    case .forYou: forYou
                    case .browse: browse
                    case .yours: yours
                    case .podcasts: EmptyView()
                    }
                }
            }
            .padding(.vertical, 10)
            .padding(.bottom, player.current == nil ? 0 : 70)
        }
        .background(Theme.bg.ignoresSafeArea())
        .navigationTitle("Music")
        .profileToolbar()
        .toolbar {
            ToolbarItem(placement: .navigationBarLeading) {
                NavigationLink { MusicSettingsView() } label: { Image(systemName: "slider.horizontal.3") }
            }
        }
        .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: findPodcasts ? "Search podcasts" : "Artists, albums, songs or a mood")
        .onChange(of: query) { _ in
            if !typing { findPodcasts = part == .podcasts }
            scheduleSearch()
        }
        .onChange(of: findPodcasts) { _ in scheduleSearch(now: true) }
        .onChange(of: part) { p in
            MusicPart.last = p
            findPodcasts = p == .podcasts
            home.load(p)
        }
        .onChange(of: addons.list) { _ in scheduleSearch(now: true) }
        .onAppear {
            MusicPart.last = part
            home.load(part)
        }
        .task(id: addons.list.map(\.url).joined()) { await home.loadCatalogs(addons.list) }
        // Artists like your favorites: For you shows them, Browse puts their music first.
        .task(id: picks.signature(taste.data)) { await picks.load(taste.data) }
        .task(id: personalKey) { await home.loadPersonal(seeds, taste: taste.data) }
    }

    private var typing: Bool { !query.trimmingCharacters(in: .whitespaces).isEmpty }
    private var seeds: [TasteData.Seed] { taste.data.topSeeds(5) }
    /// Changes when your favorites, your hearts or your ListenBrainz account (a sync, every few hours) change.
    private var personalKey: String {
        let a = account.account
        return DailyMix.today() + taste.data.topSeeds(8).map(\.id).joined(separator: ",") + "|\(a?.user ?? "")|\(Int((a?.lastSync?.timeIntervalSince1970 ?? 0) / (3 * 3600)))|\(taste.data.likedTracks.count)"
    }

    // MARK: Search

    private func scheduleSearch(now: Bool = false) {
        searchTask?.cancel()
        let q = query.trimmingCharacters(in: .whitespaces)
        guard !q.isEmpty, !findPodcasts else {
            results = nil
            mood = nil
            searching = false
            return
        }
        let list = addons.list
        searchGen += 1
        let gen = searchGen
        searchTask = Task {
            if !now { try? await Task.sleep(nanoseconds: 400_000_000) }
            if Task.isCancelled || gen != searchGen { return }
            searching = true
            results = nil
            mood = nil
            let felt = await picks.mood(q, taste.data)
            if Task.isCancelled || gen != searchGen { return }
            mood = felt
            // Results show as each source answers: addons (fast) and MusicBrainz (artists, albums, songs in turn).
            let acc = SearchParts()
            var jobs: [Task<Void, Never>] = []
            for a in list where a.has("search") {
                jobs.append(Task {
                    let r = await MusicAddonClient.search(a, q)
                    guard gen == searchGen else { return }
                    acc.addons.append(r)
                    results = acc.merged
                })
            }
            await MB.search(q) { part in
                guard gen == searchGen else { return }
                acc.mb = part
                results = acc.merged
            }
            for j in jobs { await j.value }
            if gen == searchGen { searching = false }
        }
    }

    @ViewBuilder private var searchResults: some View {
        if let m = mood, m.first { pickRows(m.rows) }
        if let r = results, !r.isEmpty {
            let artists = r.artists
            let albums = r.albums
            let tracks = r.tracks
            if !artists.isEmpty {
                MusicStrip(title: "Artists") { ForEach(artists, id: \.self) { ArtistTile(artist: $0) } }
            }
            if !albums.isEmpty {
                MusicStrip(title: "Albums") { ForEach(albums, id: \.self) { AlbumTile(album: $0) } }
            }
            if !tracks.isEmpty {
                MusicSectionHead(title: "Songs")
                ForEach(Array(tracks.enumerated()), id: \.offset) { i, t in
                    TrackRow(track: t) { player.playSong(tracks, at: i) }
                }
            }
        } else if searching {
            HStack { Spacer(); ProgressView().tint(Theme.red); Spacer() }.padding(.top, 40)
        } else if results != nil, mood == nil {
            Text("Nothing found for \u{201C}\(query.trimmingCharacters(in: .whitespaces))\u{201D}")
                .foregroundColor(Theme.dim).frame(maxWidth: .infinity).padding(.top, 40)
        }
        if let m = mood, !m.first { pickRows(m.rows) }
    }

    // MARK: The rows

    @ViewBuilder private func pickRows(_ rows: [MusicPicks.Row]) -> some View {
        ForEach(rows) { r in
            artistRow(r.title, r.artists)
            albumRow(r.title, taste.data.visible(r.albums))
        }
    }

    /// playAll: your own list, a tap plays it from there; else a tap plays that song and then songs like it.
    private func songRow(_ title: String, _ list: [MusicTrack], playAll: Bool = false) -> some View {
        Group {
            if !list.isEmpty {
                MusicStrip(title: title, action: playAll ? (label: "Play all", run: { player.play(list, at: 0, shuffled: false) }) : nil) {
                    ForEach(Array(list.enumerated()), id: \.offset) { i, t in
                        SongTile(track: t) { if playAll { player.play(list, at: i) } else { player.playSong(list, at: i) } }
                    }
                }
            }
        }
    }

    /// A chart as a row of numbered songs, like the other rows. See all opens the whole list.
    private func chartRow(_ id: String, _ list: [MusicTrack], credit: String?) -> some View {
        Group {
            if !list.isEmpty {
                VStack(alignment: .leading, spacing: 8) {
                    HStack {
                        NavigationLink(value: MusicChartRef(id: id)) {
                            Text(GenreCharts.title(id)).font(.title3.bold()).foregroundColor(.white).lineLimit(1)
                        }
                        .buttonStyle(.plain)
                        Spacer()
                        NavigationLink(value: MusicChartRef(id: id)) {
                            Text("See all").font(.subheadline.weight(.semibold)).foregroundColor(Theme.red)
                        }
                    }
                    .padding(.horizontal, 16)
                    .padding(.top, 14)
                    if let credit {
                        Text(credit).font(.footnote).foregroundColor(.white.opacity(0.6)).padding(.horizontal, 16)
                    }
                    ScrollView(.horizontal, showsIndicators: false) {
                        LazyHStack(alignment: .top, spacing: 12) {
                            ForEach(Array(list.enumerated()), id: \.offset) { i, t in
                                SongTile(track: t, number: i + 1) { player.playSong(list, at: i) }
                            }
                        }
                        .padding(.horizontal, 16)
                    }
                }
            }
        }
    }

    private func artistRow(_ title: String, _ list: [MusicArtist]) -> some View {
        let shown = taste.data.visible(list)
        return Group {
            if !shown.isEmpty {
                MusicStrip(title: title) { ForEach(shown, id: \.id) { ArtistTile(artist: $0) } }
            }
        }
    }

    private func albumRow(_ title: String, _ list: [MusicAlbum]) -> some View {
        Group {
            if !list.isEmpty {
                MusicStrip(title: title) { ForEach(list, id: \.id) { AlbumTile(album: $0) } }
            }
        }
    }

    private func note(_ text: String) -> some View {
        Text(text).font(.subheadline).foregroundColor(Theme.dim).padding(.horizontal, 16)
    }

    private var wheel: some View {
        HStack { Spacer(); ProgressView().tint(Theme.red); Spacer() }.padding(.top, 30)
    }

    /// Artists like your favorites, put together.
    private var similar: [MusicArtist] {
        let s = seeds
        return taste.data.mergeSimilar(s, s.map { home.similar[$0.id] ?? [] })
    }

    /// Artists you like and ones like them.
    private func likedIds(_ similar: [MusicArtist]) -> Set<String> {
        Set(seeds.map(\.id) + taste.data.likedArtists.map(\.id) + similar.map(\.id))
    }

    /// Made from what you play, heart and hide.
    @ViewBuilder private var forYou: some View {
        let t = taste.data
        let s = seeds
        let merged = similar
        let liked = likedIds(merged)
        let theirs = Array(t.visible(home.newReleases ?? []).filter { a in a.artistMbid.map { liked.contains($0) } ?? false }.prefix(24))
        let mix = t.visible(home.mix)
        let recent = t.visible(player.recentTracks())

        songRow("Daily mix", mix, playAll: true)
        songRow("Recently played", recent)
        // Picked from everything you play and heart together; the rows from similar artists stand in while there is no
        // music data.
        pickRows(Array(picks.rows.prefix(1)))
        if let first = s.first {
            if picks.rows.isEmpty { artistRow("Because you played \(first.name)", home.similar[first.id] ?? []) }
            albumRow("More from \(first.name)", t.visible(home.more[first.id] ?? []))
        }
        albumRow("New from artists you like", theirs)
        if picks.rows.isEmpty {
            if s.count > 1 { artistRow("Because you played \(s[1].name)", home.similar[s[1].id] ?? []) }
            artistRow("Similar to your favorites", merged)
        } else {
            pickRows(Array(picks.rows.dropFirst()))
        }
        if s.isEmpty {
            note("Play and heart songs, and this page starts to fit you: daily mixes, artists like the ones you play, new releases from them.")
            if mix.isEmpty && recent.isEmpty {
                Button("Browse the charts") { part = .browse }.foregroundColor(Theme.red).padding(.horizontal, 16)
            }
        } else if mix.isEmpty && recent.isEmpty && home.similar.isEmpty {
            wheel
        }
    }

    /// New, popular, the charts and your music addons' rows. New and popular lead with the artists you like.
    @ViewBuilder private var browse: some View {
        let t = taste.data
        let liked = likedIds(similar)
        let fav: ([MusicAlbum]?) -> [MusicAlbum] = { list in
            let v = t.visible(list ?? [])
            return v.filter { a in a.artistMbid.map { liked.contains($0) } ?? false } + v.filter { a in !(a.artistMbid.map { liked.contains($0) } ?? false) }
        }
        let allSongs = t.visible(home.popularSongs ?? [])

        albumRow("New releases", Array(fav(home.chartNew).prefix(30)))
        albumRow("Popular right now", fav(home.popularAlbums))
        artistRow("Popular artists", home.popularArtists ?? [])
        chartRow("top", allSongs, credit: allSongs.first.flatMap { AppleLinks.url($0) } != nil ? "Chart from Apple Music" : Chart.source == "lastfm" ? "Chart data from Last.fm" : nil)
        ForEach(home.genreOrder, id: \.self) { g in
            chartRow(g, t.visible(home.genres[g] ?? []), credit: "Chart from Apple Music")
        }
        ForEach(Array(home.catalogs.enumerated()), id: \.offset) { _, row in
            if !row.albums.isEmpty { albumRow(row.name, row.albums) }
            else if !row.artists.isEmpty { artistRow(row.name, row.artists) }
            else { songRow(row.name, row.tracks) }
        }
        if home.loadingBrowse {
            wheel
        } else if (home.popularAlbums ?? []).isEmpty, (home.chartNew ?? []).isEmpty, allSongs.isEmpty {
            note("Couldn't load the charts right now (no connection?). Search for an artist, an album or a song to start.")
        }
    }

    /// What you downloaded and hearted.
    @ViewBuilder private var yours: some View {
        let t = taste.data
        DownloadsStrip()
        songRow("Liked songs", t.likedTracks, playAll: true)
        albumRow("Liked albums", t.likedAlbums)
        artistRow("Liked artists", t.likedArtists)
        if t.likedTracks.isEmpty && t.likedAlbums.isEmpty && t.likedArtists.isEmpty {
            note("Songs, albums and artists you heart are kept here, and so are the songs you download.")
        }
    }
}

/// Search answers as they come in: MusicBrainz first in each list, then each addon's.
@MainActor
final class SearchParts {
    var mb = MusicResults()
    var addons: [MusicResults] = []
    var merged: MusicResults {
        MusicResults(artists: mb.artists + addons.flatMap(\.artists), albums: mb.albums + addons.flatMap(\.albums), tracks: mb.tracks + addons.flatMap(\.tracks))
    }
}
