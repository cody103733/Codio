import SwiftUI

/// What the detail page wants sent to a TV.
struct SendToTVItem: Identifiable {
    let meta: Meta
    let videoId: String
    var id: String { videoId }
}

/// Send to TV: the Codio TVs and PCs on this Wi-Fi to send a movie or episode to, then a remote for it.
struct SendToTVSheet: View {
    @EnvironmentObject var engine: Engine
    @EnvironmentObject var store: Store
    @ObservedObject private var finder = SendToTV.shared
    @Environment(\.dismiss) private var dismiss
    let item: SendToTVItem
    @State private var remote: SendToTV.Receiver?
    @State private var sending: String?
    @State private var asking = false
    @State private var address = ""
    @State private var problem: String?
    @State private var statuses: [String: JSON] = [:]

    private var request: JSON {
        SendToTV.request(item.meta, item.videoId, start: startSeconds, profile: Profiles.shared.current, from: UIDevice.current.name)
    }

    /// The phone's own spot in this video (seconds), so the TV carries on from there; 0 = the TV's own.
    private var startSeconds: Double {
        if let d = Downloads.shared.entry(item.meta.type, item.meta.id, item.videoId), d.state == .done, d.position > 30 { return d.position }
        guard let e = store.entry(item.meta.id), e.offset > 30_000 else { return 0 }
        if item.meta.type != "movie", let v = e.videoId, v != item.videoId { return 0 }
        if e.duration > 0, e.offset / e.duration > 0.92 { return 0 }
        return e.offset / 1000
    }

    var body: some View {
        NavigationStack {
            Group {
                if let r = remote {
                    TVRemoteView(receiver: r)
                } else {
                    picker
                }
            }
            .navigationTitle(remote?.name ?? "Send to TV")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Close") { dismiss() } }
            }
        }
        .preferredColorScheme(.dark)
        .onAppear { finder.start() }
        .onDisappear { finder.stop() }
        .alert("TV's address", isPresented: $asking) {
            TextField("192.168.1.20", text: $address).keyboardType(.numbersAndPunctuation).textInputAutocapitalization(.never)
            Button("Send") { sendToAddress() }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("On the TV: Codio, Settings, Send to TV.")
        }
        .alert(problem ?? "", isPresented: Binding(get: { problem != nil }, set: { if !$0 { problem = nil } })) {
            Button("OK", role: .cancel) {}
        }
    }

    private var picker: some View {
        List {
            Section {
                VStack(alignment: .leading, spacing: 4) {
                    Text(SendToTV.label(request)).font(.subheadline.weight(.semibold))
                    if startSeconds > 0 {
                        Text("From " + SendToTV.clock(startSeconds)).font(.caption).foregroundColor(Theme.dim)
                    }
                }
            }
            Section("TVs on your Wi-Fi") {
                ForEach(finder.found) { r in
                    Button { send(r) } label: { row(r) }
                        .task { if statuses[r.id] == nil, let s = await SendToTV.status(r) { statuses[r.id] = s } }
                }
                if finder.found.isEmpty {
                    if finder.searching {
                        HStack(spacing: 10) {
                            ProgressView()
                            Text("Looking for TVs…").foregroundColor(Theme.dim)
                        }
                    } else {
                        Text("No TVs found yet. Codio has to be open on the TV (Settings, Send to TV on), on the same Wi-Fi as this phone.")
                            .font(.footnote).foregroundColor(Theme.dim)
                    }
                }
            }
            Section {
                Button { asking = true } label: {
                    Label("Type a TV's address", systemImage: "keyboard")
                }
                Button { sendThroughAccount() } label: {
                    VStack(alignment: .leading, spacing: 2) {
                        Label("Send through your account", systemImage: "icloud.and.arrow.up")
                        Text("For a TV that isn't on this Wi-Fi: it offers this the next time Codio opens there.")
                            .font(.caption).foregroundColor(Theme.dim)
                    }
                }
            }
        }
    }

    private func row(_ r: SendToTV.Receiver) -> some View {
        HStack(spacing: 12) {
            Image(systemName: r.kind == "pc" ? "desktopcomputer" : "tv").font(.title3).frame(width: 30)
            VStack(alignment: .leading, spacing: 2) {
                Text(r.name).font(.body.weight(.semibold)).foregroundColor(.white)
                Text(statusLine(statuses[r.id])).font(.caption).foregroundColor(Theme.dim)
            }
            Spacer()
            if sending == r.id {
                ProgressView()
            } else if let s = statuses[r.id], jstr(s, "state") != "idle" {
                Button("Remote") { remote = r }.buttonStyle(.bordered).tint(.white)
            }
        }
        .contentShape(Rectangle())
    }

    private func statusLine(_ s: JSON?) -> String {
        guard let s, let st = jstr(s, "state"), st != "idle" else { return "Codio is open" }
        let e = jstr(s, "episode") ?? ""
        return (st == "loading" ? "Starting " : "Playing ") + (jstr(s, "title") ?? "") + (e.isEmpty ? "" : "  ·  " + e)
    }

    private func send(_ r: SendToTV.Receiver) {
        sending = r.id
        let req = request
        Task {
            do {
                try await finder.play(r, req)
                sending = nil
                remote = r
            } catch {
                sending = nil
                problem = (error as? SendToTV.Failure)?.message ?? "Couldn't reach \(r.name)"
            }
        }
    }

    private func sendToAddress() {
        let hp = address
        Task {
            if let r = await SendToTV.probe(hp) { send(r) } else { problem = "No Codio at \(hp). Is Codio open on the TV?" }
        }
    }

    private func sendThroughAccount() {
        let req = request
        let auth = jstr(store.profile["auth"] as? JSON, "key")
        Task {
            do {
                try await SendToTV.sendThroughAccount(authKey: auth, req)
                engine.show(toast: "Sent. Your TV will offer it the next time Codio opens there.")
                dismiss()
            } catch {
                problem = (error as? SendToTV.Failure)?.message ?? "Couldn't send"
            }
        }
    }
}

/// The phone as a remote for a Codio TV: what's playing, a seek bar, play/pause, skip, next episode, stop.
struct TVRemoteView: View {
    let receiver: SendToTV.Receiver
    @State private var status: JSON?
    @State private var answering = true
    @State private var dragging = false
    @State private var position: Double = 0
    @State private var holdUntil = Date.distantPast
    @State private var paused = false
    @State private var problem: String?
    private let started = Date()

    private var state: String { jstr(status, "state") ?? "idle" }
    private var duration: Double { jdouble(status, "duration") ?? 0 }

    var body: some View {
        VStack(spacing: 18) {
            VStack(spacing: 6) {
                Text(state == "idle" ? "Nothing playing" : (jstr(status, "title") ?? ""))
                    .font(.title3.bold()).multilineTextAlignment(.center)
                Text(subtitle).font(.subheadline).foregroundColor(Theme.dim).multilineTextAlignment(.center)
            }
            .padding(.top, 20)
            if duration > 0 {
                VStack(spacing: 4) {
                    Slider(value: $position, in: 0...max(duration, 1)) { editing in
                        dragging = editing
                        if !editing {
                            holdUntil = Date().addingTimeInterval(2.5)
                            act("seek", position)
                        }
                    }
                    .tint(Theme.red)
                    HStack {
                        Text(SendToTV.clock(position))
                        Spacer()
                        Text(SendToTV.clock(duration))
                    }
                    .font(.caption.monospacedDigit()).foregroundColor(Theme.dim)
                }
            }
            HStack(spacing: 34) {
                key("gobackward.10") { act("skip", -10) }
                key(paused ? "play.fill" : "pause.fill", size: 34) {
                    paused.toggle()
                    holdUntil = Date().addingTimeInterval(2)
                    act(paused ? "pause" : "play")
                }
                key("goforward.30") { act("skip", 30) }
            }
            HStack(spacing: 14) {
                if (status?["hasNext"] as? Bool) == true {
                    Button { act("next") } label: { Label("Next episode", systemImage: "forward.end.fill") }
                        .buttonStyle(.bordered).tint(.white)
                }
                Button(role: .destructive) { act("stop") } label: { Label("Stop", systemImage: "stop.fill") }
                    .buttonStyle(.bordered)
            }
            if let p = problem {
                Text(p).font(.footnote).foregroundColor(Theme.dim)
            }
            Spacer()
        }
        .padding(.horizontal, 24)
        .frame(maxWidth: .infinity)
        .background(Theme.bg.ignoresSafeArea())
        .task {
            while !Task.isCancelled {
                let s = await SendToTV.status(receiver)
                answering = s != nil
                if let s { status = s }
                if Date() > holdUntil, let s {
                    paused = (s["paused"] as? Bool) ?? false
                    if !dragging { position = min(jdouble(s, "time") ?? 0, max(jdouble(s, "duration") ?? 0, 1)) }
                }
                try? await Task.sleep(nanoseconds: 1_000_000_000)
            }
        }
    }

    private var subtitle: String {
        if !answering { return "The TV isn't answering" }
        let e = jstr(status, "episode") ?? ""
        switch state {
        case "idle":
            return Date().timeIntervalSince(started) < 15 ? "Waiting for the TV…" : "If nothing shows up, open Codio on the TV."
        case "loading":
            return (e.isEmpty ? "" : e + "  ·  ") + "Finding the best source…"
        default:
            return e
        }
    }

    private func key(_ icon: String, size: CGFloat = 26, _ action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: icon).font(.system(size: size, weight: .semibold)).foregroundColor(.white)
                .frame(width: 64, height: 64)
                .background(Circle().fill(Theme.raised))
        }
        .buttonStyle(.plain)
    }

    private func act(_ action: String, _ value: Double = 0) {
        Task {
            do {
                try await SendToTV.control(receiver, action, value)
                problem = nil
            } catch {
                problem = (error as? SendToTV.Failure)?.message ?? "The TV didn't answer"
            }
        }
    }
}
