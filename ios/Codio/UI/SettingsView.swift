import SwiftUI

struct Choice: Identifiable {
    enum Kind { case autoPlay, profile, app, appProfile }
    let id: String
    let kind: Kind
    let label: String
    let help: String
    let key: String
    let dflt: Any
    let options: [(String, Any)]
    /// Rarely changed: under "More options" at the end of its section.
    var extra = false
    /// The on/off setting it belongs to (its id): not shown while that one is off.
    var under: String?
}

extension Choice {
    private static let kinds: [String: Kind] = ["autoplay": .autoPlay, "profile": .profile, "device": .app, "deviceProfile": .appProfile]

    /// A choice row of the core's Settings data, or nil when it is incomplete.
    init?(row: [String: Any]) {
        guard let id = row["id"] as? String, let key = row["key"] as? String,
              let kind = (row["store"] as? String).flatMap({ Choice.kinds[$0] }),
              let values = row["values"] as? [Any], let labels = row["labels"] as? [String] else { return nil }
        let options = zip(labels, values.map(native)).map { ($0, $1) }
        guard !options.isEmpty else { return nil }
        self.init(id: id, kind: kind, label: row["label"] as? String ?? "", help: row["help"] as? String ?? "", key: key,
                  dflt: native(row["default"] ?? NSNull()), options: options,
                  extra: row["extra"] as? Bool ?? false, under: row["under"] as? String)
    }
}

/// One Settings row: a setting to pick, or a page or action the app knows by its id.
enum SettingRow: Identifiable {
    case choice(Choice)
    case action(id: String, label: String, extra: Bool)

    var id: String {
        switch self {
        case .choice(let c): return c.id
        case .action(let id, _, _): return id
        }
    }

    var extra: Bool {
        switch self {
        case .choice(let c): return c.extra
        case .action(_, _, let extra): return extra
        }
    }
}

struct SettingSection: Identifiable {
    let id: String
    let title: String
    let rows: [SettingRow]
}

/// JSON gives true/false and numbers both as NSNumber: turn them back into Bool and Int, so they are kept as before.
private func native(_ v: Any) -> Any {
    guard let n = v as? NSNumber else { return v }
    return CFGetTypeID(n) == CFBooleanGetTypeID() ? n.boolValue : n.intValue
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

    /// The pages and actions this app has, by the core's ids.
    private static let actions: Set<String> = ["stats", "account", "addons", "musicSettings", "sync", "cast", "updates", "errorLog", "legal"]

    /// The sections, rows, labels and choices come from the core (Menus), read once.
    private static let sections: [SettingSection] = {
        let parsed: [SettingSection] = ((Menus.settings["sections"] as? [[String: Any]]) ?? []).compactMap { s -> SettingSection? in
            guard let id = s["id"] as? String else { return nil }
            let rows: [SettingRow] = ((s["rows"] as? [[String: Any]]) ?? []).compactMap { r -> SettingRow? in
                if r["kind"] as? String == "choice" { return Choice(row: r).map(SettingRow.choice) }
                guard let id = r["id"] as? String, SettingsView.actions.contains(id) else { return nil }
                return .action(id: id, label: r["label"] as? String ?? id, extra: r["extra"] as? Bool ?? false)
            }
            return rows.isEmpty ? nil : SettingSection(id: id, title: s["title"] as? String ?? "", rows: rows)
        }
        if !parsed.isEmpty { return parsed }
        // Without the core's rows, the app's own pages still open, so the error log and updates can be reached.
        let row = { (id: String, label: String) in SettingRow.action(id: id, label: label, extra: false) }
        return [
            SettingSection(id: "you", title: "You", rows: [row("stats", "Your stats"), row("account", "Account"), row("addons", "Addons"),
                                                          row("musicSettings", "Music addons, account and taste"),
                                                          row("sync", "Sync passcode"), row("cast", "Cast photos")]),
            SettingSection(id: "about", title: "About", rows: [row("updates", "Check for updates"), row("errorLog", "Error log"), row("legal", "Legal")]),
        ]
    }()

    private static let choices: [Choice] = SettingsView.sections.flatMap { $0.rows }.compactMap { r -> Choice? in
        if case .choice(let c) = r { return c }
        return nil
    }

    private static func text(_ name: String, _ fallback: String) -> String {
        Menus.settings[name] as? String ?? fallback
    }

    private var stats: String {
        let y = WatchStats.thisYear
        return "\(statsHours(WatchStats.summary(store.library, profile: store.signedInEmail, year: y).ms)) h in \(String(y))"
    }

    var body: some View {
        Form {
            ForEach(Self.sections) { section($0) }
        }
        .settingsPage("Settings")
        .profileToolbar()
        .onAppear { vault.maybeSync() }
    }

    private var version: some View {
        Text(Self.text("version", "Codio {version}").replacingOccurrences(of: "{version}", with: Engine.version) + (NativeEngine.on ? "" : " · old engine"))
            .frame(maxWidth: .infinity).padding(.top, 20)
            // Hidden way back: five taps switch between Codio's own engine and the old web page (after a restart).
            .onTapGesture(count: 5) {
                let next = !NativeEngine.switchedOn
                NativeEngine.switchedOn = next
                clog("\(next ? "new" : "old") engine after a restart", area: "engine")
                engine.show(toast: "\(next ? "New" : "Old") engine. Close and reopen Codio.")
            }
    }

    /// A section's rows that apply now, the rarely changed ones behind "More options". The version goes under the last.
    private func section(_ s: SettingSection) -> some View {
        let now = s.rows.filter { r in
            guard case .choice(let c) = r, let u = c.under, let parent = Self.choices.first(where: { $0.id == u }) else { return true }
            let on = current(parent)
            return !same(on, false) && !same(on, "off")
        }
        let extras = now.filter { $0.extra }
        let open = opened.contains(s.id)
        return Section {
            ForEach(now.filter { !$0.extra }) { row($0) }
            if open { ForEach(extras) { row($0) } }
            if !extras.isEmpty {
                Button(open ? Self.text("fewer", "Fewer options") : Self.text("more", "More options")) {
                    withAnimation { if open { opened.remove(s.id) } else { opened.insert(s.id) } }
                }
                .foregroundColor(.secondary)
            }
        } header: {
            Text(s.title)
        } footer: {
            if s.id == Self.sections.last?.id { version }
        }
    }

    @ViewBuilder private func row(_ r: SettingRow) -> some View {
        switch r {
        case .choice(let c): choiceRow(c)
        case .action(let id, let label, _): action(id, label)
        }
    }

    /// The app's own page or action for an action row, with its live value.
    @ViewBuilder private func action(_ id: String, _ label: String) -> some View {
        switch id {
        case "stats": NavigationLink { StatsView() } label: { SettingLine(label, stats) }
        case "account": NavigationLink { AccountPage() } label: { SettingLine(label, store.signedInEmail ?? "Sign in") }
        case "addons": NavigationLink { AddonsPage() } label: { SettingLine(label, String(store.addonDescriptors.count)) }
        case "musicSettings": NavigationLink { MusicSettingsView() } label: { SettingLine(label, String(MusicAddons.shared.list.count)) }
        case "sync": NavigationLink { SyncPage() } label: { SettingLine(label, !vault.on ? "Off" : vault.problem == .locked ? "Locked" : "On") }
        case "cast": NavigationLink { CastKeyPage() } label: { SettingLine(label, !tmdbKey.isEmpty ? "On" : "Off") }
        case "updates":
            Button(label) {
                Task {
                    Updater.shared.dismissed = false
                    await Updater.shared.forceCheck()
                    if Updater.shared.available != nil { Updater.shared.install() } else { engine.show(toast: "Codio is up to date") }
                }
            }
        case "errorLog": NavigationLink { ErrorLogPage() } label: { Text(label) }
        case "legal": NavigationLink { LegalPage() } label: { Text(label) }
        default: EmptyView()
        }
    }

    private func choiceRow(_ c: Choice) -> some View {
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
                engine.show(toast: Self.text("loading", "Still loading your settings, try again in a moment"))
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
