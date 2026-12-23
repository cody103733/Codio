import SwiftUI

struct Choice: Identifiable {
    enum Kind { case autoPlay, profile, app, appProfile }
    let kind: Kind
    let label: String
    let help: String
    let key: String
    let dflt: Any
    let options: [(String, Any)]
    /// Rarely changed: under "More options" at the end of its section.
    var extra = false
    /// The on/off setting it belongs to: not shown while that one is off.
    var under: String?
    var id: String { key }
}

private func same(_ a: Any, _ b: Any) -> Bool {
    if a is NSNull || b is NSNull { return a is NSNull && b is NSNull }
    if let x = a as? NSNumber, let y = b as? NSNumber { return x == y }
    return "\(a)" == "\(b)"
}

struct SettingsView: View {
    @EnvironmentObject var engine: Engine
    @EnvironmentObject var store: Store
    @ObservedObject private var vault = Vault.shared
    @AppStorage("tmdb_key") private var tmdbKey = ""
    /// Sections whose rarely changed settings are showing.
    @State private var opened: Set<String> = []

    private let langCodes = ["eng", "spa", "fre", "ger", "ita", "por", "pob", "nld", "swe", "pol", "rus", "tur", "ara", "hin", "jpn", "kor", "zho"]
    private let langNames = ["English", "Spanish", "French", "German", "Italian", "Portuguese", "Portuguese (Brazil)", "Dutch", "Swedish", "Polish", "Russian", "Turkish", "Arabic", "Hindi", "Japanese", "Korean", "Chinese"]

    private var playback: [Choice] {
        let rates = [0, 10, 15, 25, 40, 60, 70, 80, 100, 150]
        return [
            Choice(kind: .autoPlay, label: "Smart auto-play", help: "Play picks the best source for you, and moves on to the next one if a source fails.",
                   key: "enabled", dflt: true, options: [("On", true), ("Off", false)]),
            Choice(kind: .autoPlay, label: "Preferred quality", help: "The quality auto-play aims for.",
                   key: "preferredQuality", dflt: "1080p",
                   options: [("4K (2160p)", "2160p"), ("1440p", "1440p"), ("1080p", "1080p"), ("720p", "720p"), ("480p", "480p")], under: "enabled"),
            Choice(kind: .autoPlay, label: "If that quality isn't available", help: "What auto-play falls back to.",
                   key: "fallbackMode", dflt: "closest", options: [("Closest quality", "closest"), ("Lower quality only", "lower"), ("Don't play", "exact")], extra: true, under: "enabled"),
            Choice(kind: .autoPlay, label: "Skip sources above", help: "Sources above this bitrate are tried last, so playback doesn't stall. Pick what your connection can carry; lower it on mobile data.",
                   key: "maxBitrateMbps", dflt: 70, options: rates.map { ($0 == 0 ? "No limit" : "\($0) Mbit/s", $0) }),
            Choice(kind: .autoPlay, label: "Prefer instant sources", help: "Among sources of the same quality, start with ones your debrid service already has ready.",
                   key: "preferCached", dflt: true, options: [("On", true), ("Off", false)], extra: true, under: "enabled"),
            Choice(kind: .profile, label: "Next episode", help: "At the end of an episode, play the next one automatically.",
                   key: "bingeWatching", dflt: true, options: [("Plays automatically", true), ("Off", false)]),
            Choice(kind: .app, label: "Skip Intro button", help: "Shows Skip Intro, Skip Recap and Skip Credits in the player. Times come from IntroDB, a community database, so not every show has them.",
                   key: "skip_buttons", dflt: true, options: [("On", true), ("Off", false)], extra: true),
            Choice(kind: .app, label: "Skip automatically", help: "Jumps past intros and recaps by itself when their times are known. With credits too, the next episode starts as the credits begin.",
                   key: "auto_skip", dflt: 0, options: [("Off", 0), ("Intros and recaps", 1), ("Intros, recaps and credits", 2)]),
            Choice(kind: .profile, label: "Up Next", help: "Shows the next episode with a countdown as the credits start. On episodes whose credits aren't timed, it appears this long before the end.",
                   key: "nextVideoNotificationDuration", dflt: 35000,
                   options: [0, 10000, 15000, 20000, 30000, 35000, 45000, 60000, 90000].map { ($0 == 0 ? "Don't show" : "\($0 / 1000) seconds before the end", $0 as Any) }, extra: true),
            Choice(kind: .app, label: "Still watching?", help: "When on, after this many episodes in a row with nobody touching the phone, Codio stops and asks before playing the next one, so a show doesn't play all night.",
                   key: "still_watching", dflt: 0, options: [("Off", 0), ("After 2 episodes", 2), ("After 3 episodes", 3), ("After 5 episodes", 5)], extra: true),
            Choice(kind: .app, label: "New episode alerts", help: "Marks shows you're watching when a new episode is out, and sends a notification.",
                   key: NewEpisodes.pref, dflt: true, options: [("On", true), ("Off", false)]),
            Choice(kind: .app, label: "Who's watching?", help: "Codio opens in the profile you used last. Turn this on to be asked who's watching every time it opens.",
                   key: "ask_profile", dflt: false, options: [("Ask when Codio opens", true), ("Open the last profile", false)], extra: true),
            Choice(kind: .app, label: "Mini player", help: "When you leave Codio during a video, it keeps playing in a small window over your other apps.",
                   key: "pip_auto", dflt: true, options: [("On", true), ("Off", false)], extra: true),
        ]
    }

    private var languages: [Choice] {
        [
            Choice(kind: .appProfile, label: "Subtitles", help: "Off: subtitles only appear when you turn them on in the player. Automatic: picked by your subtitle language.",
                   key: "subs_auto", dflt: false, options: [("Off until I turn them on", false), ("Automatic", true)]),
            Choice(kind: .profile, label: "Audio language", help: "Auto-play and the player prefer an audio track in this language.",
                   key: "audioLanguage", dflt: "eng", options: Array(zip(langNames, langCodes)).map { ($0.0, $0.1 as Any) }),
            Choice(kind: .profile, label: "Subtitle language", help: "The language picked when you turn subtitles on.",
                   key: "subtitlesLanguage", dflt: NSNull(), options: [("None", NSNull() as Any)] + Array(zip(langNames, langCodes)).map { ($0.0, $0.1 as Any) }),
            Choice(kind: .profile, label: "Subtitle size", help: "How big subtitles are drawn.",
                   key: "subtitlesSize", dflt: 100, options: [75, 100, 125, 150, 175, 200, 250].map { ("\($0)%", $0 as Any) }, extra: true),
            Choice(kind: .profile, label: "Subtitle colour", help: "The colour of the words.",
                   key: "subtitlesTextColor", dflt: "#FFFFFFFF",
                   options: [("White", "#FFFFFFFF"), ("Yellow", "#FFFF00FF"), ("Cyan", "#00FFFFFF"), ("Green", "#00FF00FF")], extra: true),
            Choice(kind: .profile, label: "Subtitle background", help: "A box behind the words makes them easier to read on bright scenes.",
                   key: "subtitlesBackgroundColor", dflt: "#00000000",
                   options: [("None", "#00000000"), ("Shaded box", "#00000080"), ("Black box", "#000000FF")], extra: true),
        ]
    }

    private var downloads: [Choice] {
        [Choice(kind: .app, label: "Download over", help: "Big video files can use a lot of mobile data. With Wi-Fi only, downloads wait until you're on Wi-Fi.",
                key: "dl_wifi_only", dflt: true, options: [("Wi-Fi only", true), ("Wi-Fi and mobile data", false)])]
    }

    private var stats: String {
        let y = WatchStats.thisYear
        return "\(statsHours(WatchStats.summary(store.library, profile: store.signedInEmail, year: y).ms)) h in \(String(y))"
    }

    var body: some View {
        Form {
            Section("You") {
                NavigationLink { StatsView() } label: { SettingLine("Your stats", stats) }
                NavigationLink { AccountPage() } label: { SettingLine("Account", store.signedInEmail ?? "Sign in") }
                NavigationLink { AddonsPage() } label: { SettingLine("Addons", String(store.addonDescriptors.count)) }
                NavigationLink { MusicSettingsView() } label: { SettingLine("Music addons, account and taste", String(MusicAddons.shared.list.count)) }
                NavigationLink { SyncPage() } label: { SettingLine("Sync passcode", !vault.on ? "Off" : vault.problem == .locked ? "Locked" : "On") }
                NavigationLink { CastKeyPage() } label: { SettingLine("Cast photos", !tmdbKey.isEmpty ? "On" : "Off") }
            }
            section("Playback", playback)
            section("Downloads", downloads)
            section("Languages & subtitles", languages)
            Section {
                Button("Check for updates") {
                    Task {
                        Updater.shared.dismissed = false
                        await Updater.shared.forceCheck()
                        if Updater.shared.available != nil { Updater.shared.install() } else { engine.show(toast: "Codio is up to date") }
                    }
                }
                NavigationLink { ErrorLogPage() } label: { Text("Error log") }
                NavigationLink { LegalPage() } label: { Text("Legal") }
            } header: {
                Text("About")
            } footer: {
                Text("Codio \(Engine.version) for iPhone" + (NativeEngine.on ? " · new engine" : ""))
                    .frame(maxWidth: .infinity).padding(.top, 20)
                    // Hidden test switch: five taps turn Codio's own engine on or off (after a restart).
                    .onTapGesture(count: 5) {
                        let next = !UserDefaults.standard.bool(forKey: "native_engine")
                        UserDefaults.standard.set(next, forKey: "native_engine")
                        clog("test switch: new engine \(next ? "on" : "off") after a restart", area: "engine")
                        engine.show(toast: "New engine \(next ? "on" : "off"). Close and reopen Codio.")
                    }
            }
        }
        .settingsPage("Settings")
        .profileToolbar()
        .onAppear { vault.maybeSync() }
    }

    /// A section's settings that apply now, the rarely changed ones behind "More options".
    private func section(_ title: String, _ all: [Choice]) -> some View {
        let now = all.filter { c in c.under == nil || !all.contains { $0.key == c.under && same(current($0), false) } }
        let extras = now.filter { $0.extra }
        let open = opened.contains(title)
        return Section(title) {
            ForEach(now.filter { !$0.extra }) { row($0) }
            if open { ForEach(extras) { row($0) } }
            if !extras.isEmpty {
                Button(open ? "Fewer options" : "More options") {
                    withAnimation { if open { opened.remove(title) } else { opened.insert(title) } }
                }
                .foregroundColor(.secondary)
            }
        }
    }

    private func row(_ c: Choice) -> some View {
        let cur = current(c)
        let index = c.options.firstIndex { same($0.1, cur) } ?? 0
        return NavigationLink {
            ChoicePage(choice: c, index: index) { set(c, c.options[$0].1) }
        } label: {
            SettingLine(c.label, c.options[index].0)
        }
    }

    private func current(_ c: Choice) -> Any {
        switch c.kind {
        case .autoPlay: return store.autoPlay[c.key] ?? c.dflt
        case .profile: return store.settings[c.key] ?? c.dflt
        case .app: return UserDefaults.standard.object(forKey: c.key) ?? c.dflt
        case .appProfile:
            return UserDefaults.standard.object(forKey: store.perProfile(c.key)) ?? UserDefaults.standard.object(forKey: c.key) ?? c.dflt
        }
    }

    private func set(_ c: Choice, _ v: Any) {
        switch c.kind {
        case .autoPlay:
            store.autoPlay[c.key] = v
            engine.saveAutoPlay()
        case .profile:
            guard store.profile["settings"] != nil else {
                engine.show(toast: "Still loading your settings, try again in a moment")
                return
            }
            store.setSetting(c.key, v)
            engine.ctx("UpdateSettings", store.settings)
        case .app:
            UserDefaults.standard.set(v is NSNull ? nil : v, forKey: c.key)
            store.objectWillChange.send()
            if c.key == NewEpisodes.pref { NewEpisodes.shared.settingChanged(store) }
        case .appProfile:
            UserDefaults.standard.set(v is NSNull ? nil : v, forKey: store.perProfile(c.key))
            store.objectWillChange.send()
        }
    }
}
