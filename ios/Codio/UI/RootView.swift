import AVFoundation
import SwiftUI

struct RootView: View {
    @EnvironmentObject var engine: Engine
    @EnvironmentObject var store: Store
    /// Launching with "-start_tab 3" opens that tab first (used to take pictures of the screens).
    @State private var tab = UserDefaults.standard.integer(forKey: "start_tab")
    @ObservedObject private var profiles = Profiles.shared
    @ObservedObject private var newEpisodes = NewEpisodes.shared
    @State private var homePath = NavigationPath()
    @ObservedObject private var musicNav = MusicNav.shared
    @ObservedObject private var music = MusicPlayer.shared

    var body: some View {
        ZStack {
            if engine.overlay == .none {
                TabView(selection: $tab) {
                    ForEach(Self.tabs) { t in
                        page(t.id).tabItem { Label(t.label, systemImage: Self.icons[t.id] ?? "circle") }.tag(Self.tags[t.id] ?? 0)
                    }
                }
                .tint(Theme.red)
                .transition(.opacity)
            }
            if engine.overlay == .none, music.current != nil {
                VStack { Spacer(); MiniPlayerBar().padding(.bottom, 54) }
                    .transition(.move(edge: .bottom).combined(with: .opacity))
            }
            if engine.overlay == .loading {
                LoadingView().transition(.opacity)
            }
            if engine.overlay == .player {
                PlayerView().environmentObject(engine.playerState)
            }
            if profiles.showPicker, engine.overlay == .none {
                ProfilePicker().transition(.opacity).zIndex(2)
            }
            if engine.overlay == .none, let r = engine.rating {
                ZStack(alignment: .bottom) {
                    Color.black.opacity(0.5).ignoresSafeArea().onTapGesture { engine.rating = nil }
                    RateCard(meta: r.meta, asked: r.asked).id(r.meta.id).padding(.bottom, 70)
                }
                .transition(.opacity)
            }
            if engine.overlay == .none, let w = engine.stillWatching {
                ZStack {
                    Color.black.opacity(0.6).ignoresSafeArea()
                    StillWatchingCard(ask: w)
                }
                .transition(.opacity)
                .zIndex(3)
            }
            if let t = engine.toast {
                VStack { Spacer(); ToastView(text: t).padding(.bottom, 90) }
                    .allowsHitTesting(false)
                    .transition(.opacity)
            }
        }
        .animation(.easeOut(duration: 0.2), value: engine.overlay)
        .preferredColorScheme(.dark)
        // A tapped "New episode" notification opens the show's page on Home.
        .onChange(of: newEpisodes.openShow) { _ in openNotifiedShow() }
        .onChange(of: store.profileLoaded) { _ in openNotifiedShow() }
        .onAppear {
            openNotifiedShow()
            MusicAccount.shared.start()
        }
        // A video starting pauses the music, and gives the sound back to the movie settings.
        .onChange(of: engine.overlay) { o in
            guard o != .none else { return }
            if music.playing { music.pause() }
            try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .moviePlayback)
        }
        .onChange(of: musicNav.showTab) { _ in tab = 4 }
        .sheet(item: $engine.sourcesRequest) { r in
            SourcesView(meta: r.meta, videoId: r.videoId)
                .environmentObject(engine)
                .environmentObject(engine.store)
        }
    }
}

private extension RootView {
    /// Each tab's number (kept from before: "-start_tab" and Music's "show the tab" use them) and icon, by the core's id.
    static let tags = ["home": 0, "search": 1, "library": 2, "settings": 3, "music": 4]
    static let icons = ["home": "house.fill", "search": "magnifyingglass", "music": "music.note", "library": "rectangle.stack.fill", "settings": "gearshape.fill"]

    /// The tabs in the core's order and wording.
    static let tabs: [Menus.Item] = {
        let known = Menus.tabs.filter { RootView.tags[$0.id] != nil }
        // Without the core's list the tabs still open, named after their ids.
        return !known.isEmpty ? known : ["home", "search", "music", "library", "settings"].map { Menus.Item(id: $0, label: $0.capitalized) }
    }()

    @ViewBuilder func page(_ id: String) -> some View {
        switch id {
        case "home": NavigationStack(path: $homePath) { HomeView().withDetail() }
        case "search": NavigationStack { SearchView().withDetail() }
        case "music": NavigationStack(path: $musicNav.path) { MusicView().musicDestinations().blackTabBar() }
        case "library": NavigationStack { LibraryView().withDetail() }
        default: NavigationStack { SettingsView().withDetail() }
        }
    }

    /// Opens the show a notification was tapped for, once the library (its name and poster) has been read.
    func openNotifiedShow() {
        guard let id = newEpisodes.openShow, store.profileLoaded, engine.overlay == .none else { return }
        newEpisodes.openShow = nil
        let meta = store.entry(id)?.meta ?? Meta.parse(["id": id, "type": "series", "name": newEpisodes.alert(id)?.name ?? ""])
        tab = 0
        homePath = NavigationPath()
        homePath.append(meta)
    }
}

private extension View {
    func withDetail() -> some View {
        navigationDestination(for: Meta.self) { DetailView(meta: $0) }
            .navigationDestination(for: DownloadedShow.self) { DownloadedShowView(show: $0) }
            .navigationDestination(for: DiscoverTarget.self) { DiscoverView(target: $0) }
            .navigationDestination(for: CalendarTarget.self) { _ in CalendarView() }
            .navigationDestination(for: ForYouTarget.self) { _ in ForYouView() }
            .blackTabBar()
    }
}

extension View {
    func blackTabBar() -> some View {
        toolbarBackground(Color.black, for: .tabBar).toolbarBackground(.visible, for: .tabBar)
    }
}

/// "Are you still watching?": shown instead of the next episode after a few in a row with nobody touching the phone.
private struct StillWatchingCard: View {
    @EnvironmentObject var engine: Engine
    let ask: Engine.StillWatching

    var body: some View {
        let v = ask.meta.video(ask.videoId)
        VStack(spacing: 16) {
            RemoteImage(url: v?.thumbnail ?? ask.meta.background ?? ask.meta.poster)
                .frame(width: 220, height: 124).clipShape(RoundedRectangle(cornerRadius: 8))
            Text("Are you still watching \(ask.meta.name.isEmpty ? "this show" : ask.meta.name)?")
                .font(.title3.bold()).foregroundColor(.white).multilineTextAlignment(.center)
            if let v = v {
                Text("Next: S\(v.season) E\(v.episode)" + (v.title.isEmpty ? "" : "  ·  " + v.title))
                    .font(.subheadline).foregroundColor(Theme.dim).lineLimit(2).multilineTextAlignment(.center)
            }
            Button {
                let a = ask
                engine.stillWatching = nil
                engine.play(a.meta, a.videoId)
            } label: {
                Label("Continue watching", systemImage: "play.fill")
                    .font(.headline).foregroundColor(.black)
                    .frame(maxWidth: 260).padding(.vertical, 12)
                    .background(RoundedRectangle(cornerRadius: 8).fill(Color.white))
            }
            Button("I'm done for now") { engine.stillWatching = nil }
                .font(.subheadline.weight(.semibold)).foregroundColor(Theme.dim)
        }
        .buttonStyle(.plain)
        .padding(24)
        .frame(maxWidth: 360)
        .background(RoundedRectangle(cornerRadius: 14).fill(Theme.card))
        .padding(.horizontal, 20)
    }
}
