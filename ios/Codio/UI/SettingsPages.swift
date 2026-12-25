import SwiftUI

/// The pages Settings opens: a setting's choices, Account, Addons, the TMDB key, the sync passcode and Legal.

/// A settings row: its name, and what it's set to in red.
struct SettingLine: View {
    let label: String
    let value: String

    init(_ label: String, _ value: String) {
        self.label = label
        self.value = value
    }

    var body: some View {
        HStack {
            Text(label)
            Spacer(minLength: 12)
            Text(value).foregroundColor(Theme.red).lineLimit(1).truncationMode(.middle)
        }
    }
}

extension View {
    /// The look every settings page shares.
    func settingsPage(_ title: String) -> some View {
        scrollContentBackground(.hidden)
            .background(Theme.bg.ignoresSafeArea())
            .navigationTitle(title)
    }
}

/// One setting: its choices, with what it does underneath.
struct ChoicePage: View {
    @Environment(\.dismiss) private var dismiss
    let choice: Choice
    let index: Int
    let pick: (Int) -> Void

    var body: some View {
        Form {
            Section {
                ForEach(choice.options.indices, id: \.self) { i in
                    Button {
                        pick(i)
                        dismiss()
                    } label: {
                        HStack {
                            Text(choice.options[i].0).foregroundColor(.white)
                            Spacer()
                            if i == index { Image(systemName: "checkmark").foregroundColor(Theme.red) }
                        }
                    }
                }
            } footer: {
                Text(choice.help)
            }
        }
        .settingsPage(choice.label)
        .navigationBarTitleDisplayMode(.inline)
    }
}

struct AccountPage: View {
    @EnvironmentObject var engine: Engine
    @EnvironmentObject var store: Store
    @State private var showSignIn = false
    @State private var email = ""
    @State private var password = ""

    var body: some View {
        Form {
            Section {
                if let e = store.signedInEmail {
                    Text(e).foregroundColor(.white)
                    Button("Profiles") { Profiles.shared.showPicker = true }
                    Button("Sign out", role: .destructive) { engine.ctx("Logout") }
                } else {
                    Text("Not signed in").foregroundColor(Theme.dim)
                    Button("Sign in") { showSignIn = true }
                }
            } footer: {
                if store.signedInEmail == nil {
                    Text("Signed in, your library, addons and settings are kept in your account and synced to your other devices.")
                }
            }
        }
        .settingsPage("Account")
        .alert("Sign in", isPresented: $showSignIn) {
            TextField("Email", text: $email).textInputAutocapitalization(.never).keyboardType(.emailAddress)
            SecureField("Password", text: $password)
            Button("Sign in") {
                let em = email.trimmingCharacters(in: .whitespaces)
                guard !em.isEmpty, !password.isEmpty else { return }
                engine.ctx("Authenticate", ["type": "Login", "email": em, "password": password] as JSON)
                password = ""
                engine.show(toast: "Signing in…")
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Your Stremio account (addons and library sync).")
        }
    }
}

struct AddonsPage: View {
    @EnvironmentObject var engine: Engine
    @EnvironmentObject var store: Store
    @ObservedObject private var health = AddonHealth.shared
    @State private var showAddAddon = false
    @State private var addonLink = ""

    var body: some View {
        Form {
            Section {
                ForEach(Array(store.addonDescriptors.enumerated()), id: \.offset) { _, d in
                    addonRow(d)
                }
                Button("Add an addon") { showAddAddon = true }
            }
        }
        .settingsPage("Addons")
        // Addons that don't answer are asked again when the page opens.
        .onAppear { health.checkAll(true) }
        .alert("Add an addon", isPresented: $showAddAddon) {
            TextField("Addon link", text: $addonLink).textInputAutocapitalization(.never).keyboardType(.URL)
            Button("Install") { Task { await installAddon() } }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Paste the addon's link (it ends in manifest.json).")
        }
    }

    private func addonRow(_ d: JSON) -> some View {
        let manifest = d["manifest"] as? JSON
        let flags = d["flags"] as? JSON
        let protected = jbool(flags, "protected") ?? false
        return HStack {
            VStack(alignment: .leading, spacing: 2) {
                Text(jstr(manifest, "name") ?? "Addon").foregroundColor(.white)
                if let desc = jstr(manifest, "description") {
                    Text(desc).font(.caption).foregroundColor(Theme.dim).lineLimit(2)
                }
                if let out = health.texts()[Addon(transportUrl: jstr(d, "transportUrl") ?? "", manifest: [:]).base] {
                    Text(out).font(.caption).foregroundColor(Theme.redSoft)
                }
            }
            Spacer()
            if protected {
                Text("Built in").font(.caption).foregroundColor(Theme.dim)
            } else {
                Button("Remove", role: .destructive) { engine.ctx("UninstallAddon", d) }
                    .buttonStyle(.borderless)
            }
        }
    }

    private func installAddon() async {
        var link = addonLink.trimmingCharacters(in: .whitespacesAndNewlines)
        addonLink = ""
        if link.hasPrefix("stremio://") { link = "https://" + link.dropFirst("stremio://".count) }
        guard !link.isEmpty else { return }
        engine.show(toast: "Checking the addon…")
        guard let manifest = try? await Net.json(link) as? JSON, jstr(manifest, "id") != nil, jstr(manifest, "name") != nil else {
            engine.show(toast: "That link isn't an addon (no manifest found)")
            return
        }
        if store.isInstalled(link) {
            engine.show(toast: "Already installed")
            return
        }
        if let bh = manifest["behaviorHints"] as? JSON, jbool(bh, "configurationRequired") == true {
            engine.show(toast: "This addon needs setting up on its website first")
            return
        }
        engine.ctx("InstallAddon", ["transportUrl": link, "manifest": manifest, "flags": ["official": false, "protected": false]] as JSON)
    }
}

struct CastKeyPage: View {
    @State private var tmdbKey = UserDefaults.standard.string(forKey: "tmdb_key") ?? ""
    @State private var keyStatus: KeyStatus = .empty
    @State private var keyTask: Task<Void, Never>?
    @ObservedObject private var vault = Vault.shared

    var body: some View {
        Form {
            Section {
                HStack {
                    SecureField("TMDB API key", text: $tmdbKey)
                        .textInputAutocapitalization(.never).autocorrectionDisabled()
                    Button("Paste") { if let v = UIPasteboard.general.string { tmdbKey = v } }
                        .buttonStyle(.borderless)
                }
                .onChange(of: tmdbKey) { _ in scheduleKeyCheck() }
                keyStatusRow
                if tmdbKey.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    Link("Get a key", destination: URL(string: "https://www.themoviedb.org/settings/api")!)
                }
            } footer: {
                Text("Actors' photos, Top Picks and For You use TMDB. Paste the free API Key from themoviedb.org (Settings, API). Codio checks it right away. With a sync passcode, your other devices get it too.\n\nThis product uses the TMDB API but is not endorsed or certified by TMDB.")
            }
        }
        .settingsPage("Cast photos")
        .navigationBarTitleDisplayMode(.inline)
        .onAppear {
            if keyStatus == .empty, !tmdbKey.isEmpty { scheduleKeyCheck(now: true) }
        }
        .onReceive(vault.$lastSync) { _ in
            // A key that came from another device through the sync passcode.
            let k = UserDefaults.standard.string(forKey: "tmdb_key") ?? ""
            if !k.isEmpty, k != tmdbKey.trimmingCharacters(in: .whitespacesAndNewlines) { tmdbKey = k }
        }
    }

    enum KeyStatus: Equatable { case empty, checking, ok, bad(String), offline }

    @ViewBuilder private var keyStatusRow: some View {
        switch keyStatus {
        case .empty:
            Label("No key yet", systemImage: "key").foregroundColor(Theme.dim)
        case .checking:
            HStack(spacing: 8) { ProgressView().tint(Theme.red); Text("Checking the key…").foregroundColor(Theme.dim) }
        case .ok:
            Label("Key works. Cast photos and Top Picks are on.", systemImage: "checkmark.circle.fill").foregroundColor(.green)
        case .bad(let why):
            Label(why, systemImage: "xmark.circle.fill").foregroundColor(Theme.red)
        case .offline:
            HStack {
                Label("Couldn't reach TMDB to check it", systemImage: "wifi.exclamationmark").foregroundColor(.orange)
                Spacer()
                Button("Retry") { scheduleKeyCheck(now: true) }.buttonStyle(.borderless)
            }
        }
    }

    private func scheduleKeyCheck(now: Bool = false) {
        keyTask?.cancel()
        let k = tmdbKey.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !k.isEmpty else {
            UserDefaults.standard.removeObject(forKey: "tmdb_key")
            keyStatus = .empty
            return
        }
        keyStatus = .checking
        keyTask = Task {
            if !now { try? await Task.sleep(nanoseconds: 600_000_000) }
            if Task.isCancelled { return }
            let result = await CastKeyPage.checkKey(k)
            if Task.isCancelled { return }
            keyStatus = result
            if result == .ok {
                UserDefaults.standard.set(k, forKey: "tmdb_key")
                vault.maybeSync()
            } else if case .bad = result {
                UserDefaults.standard.removeObject(forKey: "tmdb_key")
            }
        }
    }

    /// Asks TMDB with the key: 200 = good, 401 = wrong key.
    static func checkKey(_ k: String) async -> KeyStatus {
        if k.count > 60 { return .bad("That's the long Read Access Token. Paste the shorter API Key instead.") }
        if k.count != 32 || !k.allSatisfy({ $0.isHexDigit }) { return .bad("That doesn't look like a TMDB API Key (32 letters and numbers).") }
        guard let u = URL(string: "https://api.themoviedb.org/3/configuration?api_key=" + k) else { return .bad("Invalid key") }
        do {
            let (_, r) = try await URLSession.shared.data(from: u)
            switch (r as? HTTPURLResponse)?.statusCode ?? 0 {
            case 200: return .ok
            case 401: return .bad("TMDB says this key isn't valid.")
            default: return .offline
            }
        } catch {
            return .offline
        }
    }
}

struct SyncPage: View {
    @EnvironmentObject var engine: Engine
    @ObservedObject private var vault = Vault.shared
    @State private var passcodeAsk: PasscodeAsk?
    @State private var passcode = ""
    @State private var passcodeWorking = false

    /// Which passcode question is open.
    enum PasscodeAsk: Identifiable { case turnOn, change, startOver; var id: Int { hashValue } }

    var body: some View {
        Form {
            Section {
                HStack {
                    Text("Sync passcode")
                    Spacer()
                    if vault.busy || passcodeWorking { ProgressView().tint(Theme.red) }
                    Text(vault.label).foregroundColor(Theme.red)
                }
                Text(vault.detail).foregroundColor(vault.problem == .locked ? Theme.red : Theme.dim).font(.subheadline)
                if vault.signedIn {
                    if !vault.on {
                        Button("Set sync passcode") { passcode = ""; passcodeAsk = .turnOn }
                    } else if vault.problem == .locked {
                        Button("Enter the new passcode") { passcode = ""; passcodeAsk = .turnOn }
                        Button("Start over with a new passcode") { passcode = ""; passcodeAsk = .startOver }
                    } else {
                        Button("Sync now") { vault.maybeSync(force: true) }
                        Button("Change passcode") { passcode = ""; passcodeAsk = .change }
                    }
                    if vault.on {
                        Button("Turn off on this iPhone", role: .destructive) { vault.turnOff() }
                    }
                }
            } footer: {
                Text(Vault.help)
            }
        }
        .settingsPage("Sync passcode")
        .alert(passcodeTitle, isPresented: Binding(get: { passcodeAsk != nil }, set: { if !$0 { passcodeAsk = nil } })) {
            SecureField("At least \(Vault.minPasscode) characters", text: $passcode)
            Button(passcodeAsk == .change ? "Change" : passcodeAsk == .startOver ? "Start over" : "Unlock") { runPasscode() }
            Button("Cancel", role: .cancel) { passcode = "" }
        } message: {
            Text(passcodeMessage)
        }
    }

    private var passcodeTitle: String {
        switch passcodeAsk {
        case .change: return "New sync passcode"
        case .startOver: return "Start over"
        default: return vault.problem == .locked ? "New sync passcode" : "Sync passcode"
        }
    }

    private var passcodeMessage: String {
        switch passcodeAsk {
        case .change: return "Your other devices will ask for the new one."
        case .startOver: return "Replaces the synced settings with this iPhone's, locked with the new passcode. Your other devices then ask for it."
        default: return vault.problem == .locked ? "The passcode was changed on another device." : "Enter the passcode you set on another device, or pick a new one. It can't be recovered, so remember it."
        }
    }

    private func runPasscode() {
        let p = passcode
        let ask = passcodeAsk
        passcode = ""
        guard !p.trimmingCharacters(in: .whitespaces).isEmpty, let ask = ask else { return }
        passcodeWorking = true
        engine.show(toast: ask == .change ? "Changing passcode…" : "Unlocking…")
        Task {
            do {
                switch ask {
                case .turnOn: try await vault.setPasscode(p)
                case .change: try await vault.changePasscode(p)
                case .startOver: try await vault.startOver(p)
                }
                engine.show(toast: ask == .turnOn ? "Sync is on" : ask == .change ? "Passcode changed" : "Started over with the new passcode")
            } catch let f as Vault.Failure {
                engine.show(toast: f.message)
            } catch {
                engine.show(toast: "Something went wrong. Try again.")
            }
            passcodeWorking = false
        }
    }
}

/// Settings > About > Error log: Share / Copy / Clear and the newest lines. The log is cleaned as it's written.
struct ErrorLogPage: View {
    @EnvironmentObject var engine: Engine
    @State private var text = ""

    private var newestFirst: String {
        let lines = text.split(separator: "\n", omittingEmptySubsequences: false).dropFirst()
        let shown = lines.suffix(300).reversed().joined(separator: "\n")
        return shown.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? "Nothing logged yet." : shown
    }

    var body: some View {
        Form {
            Section {
                ShareLink(item: text, subject: Text("Codio error log")) {
                    Text("Share log")
                }
                Button("Copy") {
                    UIPasteboard.general.string = text
                    engine.show(toast: "Error log copied")
                }
                Button("Clear", role: .destructive) {
                    ErrorLog.clear()
                    text = ErrorLog.text()
                }
            } footer: {
                Text("Codio notes problems as they happen: sources that fail, player and music errors, sound interruptions and crashes. Links, keys, e-mail addresses and other account details are taken out before anything is written, so the log is safe to send.")
            }
            Section {
                Text(newestFirst)
                    .font(.system(size: 11, design: .monospaced))
                    .foregroundStyle(.secondary)
                    .textSelection(.enabled)
            } header: {
                Text("Newest first")
            }
        }
        .settingsPage("Error log")
        .onAppear { text = ErrorLog.text() }
    }
}

struct LegalPage: View {
    var body: some View {
        Form {
            Section {
                Link("Licenses and notices", destination: URL(string: "https://github.com/cody103733/Codio/blob/main/NOTICE.md")!)
            } footer: {
                Text("Codio is free software under the GNU GPL version 2, based on Stremio Web (© Smart Code OOD). It is not affiliated with or endorsed by Stremio, TMDB, YouTube, Apple, Last.fm, MusicBrainz or any addon.\n\nCodio hosts no videos or music. Everything plays from addons you add, and you are responsible for them and for following the law where you live. Provided as is, with no warranty.\n\nSource, licenses, notices and privacy: github.com/cody103733/Codio")
            }
        }
        .settingsPage("Legal")
    }
}
