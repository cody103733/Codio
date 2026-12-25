import SwiftUI

/// "Finding your stream": stays up while the engine picks a source and VLC starts.
struct LoadingView: View {
    @EnvironmentObject var engine: Engine

    var body: some View {
        ZStack {
            Color.black.ignoresSafeArea()
            if let m = engine.playMeta {
                Color.clear.overlay(RemoteImage(url: m.background ?? m.poster).opacity(0.35).blur(radius: 2)).clipped().ignoresSafeArea()
            }
            VStack(spacing: 18) {
                if let m = engine.playMeta, !m.name.isEmpty {
                    Text(m.name).font(.title2.bold()).foregroundColor(.white).multilineTextAlignment(.center)
                } else {
                    BrandWordmark(height: 32)
                }
                ProgressView().tint(Theme.red).scaleEffect(1.3)
                Text(engine.loadingText).font(.subheadline).foregroundColor(Theme.body).multilineTextAlignment(.center)
                Button("Cancel") { engine.cancelPlay() }
                    .font(.headline).foregroundColor(.white)
                    .padding(.horizontal, 26).padding(.vertical, 10)
                    .background(Capsule().fill(Theme.raised))
            }
            .padding(30)
        }
    }
}

/// Codio's controls over the VLC picture (the web player runs unseen underneath and saves progress).
struct PlayerView: View {
    @EnvironmentObject var engine: Engine
    @EnvironmentObject var st: PlayerState
    @State private var controls = true
    @State private var hideTask: Task<Void, Never>?
    @State private var dragging = false
    @State private var dragValue: Double = 0
    @State private var dragStart: Double = 0
    @State private var skip: SkipTimes.Times?
    @State private var skipFor: String?
    @State private var showCast = false
    @State private var showSubs = false
    @ObservedObject private var sleep = SleepTimer.shared
    /// Segments already auto-skipped in this video, so going back to watch one doesn't skip it again.
    @State private var autoSkipped: Set<String> = []
    @State private var skipStart = SkipTimes.Start()
    /// The Up Next card was sent away with "Watch credits" (for this episode), or its countdown already ran out.
    @State private var upNextDismissed = false
    @State private var upNextFired = false
    /// Where quick taps of ±10 s are heading: they add up and VLC gets one jump when the taps stop, instead of
    /// loading the stream again for each tap.
    @State private var seekGoal: Double?
    @State private var seekTask: Task<Void, Never>?
    /// A tap that hides the controls waits a moment, in case it is the first of a double tap.
    @State private var tapTask: Task<Void, Never>?
    @State private var doubleTapAt = Date.distantPast

    private var meta: Meta? { engine.playMeta }
    private var title: String {
        guard let m = meta else { return "" }
        if let v = m.video(engine.playVideo) {
            return m.name + "  ·  S\(v.season) E\(v.episode)" + (v.title.isEmpty ? "" : " " + v.title)
        }
        return m.name
    }

    var body: some View {
        TimelineView(.periodic(from: .now, by: 0.5)) { _ in
            let pos = dragging ? dragValue : seekGoal ?? st.position
            ZStack {
                // UIKit gestures: SwiftUI's taps on a see-through layer didn't fire on device.
                ZStack {
                    Color.black.opacity(controls ? 0.45 : 0).allowsHitTesting(false)
                    TouchSurface(
                        onTap: { toggleControls() },
                        onDoubleTap: { left in
                            doubleTapAt = Date()
                            tapTask?.cancel()
                            seek(by: left ? -10 : 10)
                        },
                        onPan: { dx, dy, width, ended in pan(dx, dy, width, ended) }
                    )
                }
                .ignoresSafeArea()
                if st.buffering && st.error == nil {
                    ProgressView().tint(Theme.red).scaleEffect(1.5).allowsHitTesting(false)
                }
                if let e = st.error {
                    Text(e + "\nTrying the next source…").multilineTextAlignment(.center).foregroundColor(.white)
                        .padding(16).background(RoundedRectangle(cornerRadius: 10).fill(Color.black.opacity(0.7)))
                }
                if controls { controlsLayer(pos) }
                skipButton(pos)
                upNextCard(pos)
            }
        }
        .statusBarHidden(true)
        .persistentSystemOverlays(.hidden)
        .onAppear {
            scheduleHide()
            loadSkip()
        }
        .onChange(of: engine.playVideo) { _ in loadSkip() }
        .onChange(of: st.position) { p in
            autoSkip(p)
            if let c = upNext(p), c.fire, !upNextFired, !st.paused, let n = nextVideo {
                upNextFired = true
                playNext(n, byItself: true)
            }
        }
        .sheet(isPresented: $showCast, onDismiss: { scheduleHide() }) {
            if let m = meta { CastSheet(meta: m) }
        }
        .sheet(isPresented: $showSubs, onDismiss: { scheduleHide() }) {
            if let a = engine.addonSubs { SubtitleSheet(subs: a) }
        }
    }

    @ViewBuilder private func controlsLayer(_ pos: Double) -> some View {
        VStack {
            HStack(spacing: 14) {
                Button { engine.stopPlayer() } label: {
                    Image(systemName: "xmark").font(.title2.weight(.semibold)).frame(width: 52, height: 52).contentShape(Rectangle())
                }
                Text(title).font(.headline).lineLimit(1)
                Spacer()
                sleepMenu
                Button { showCast = true; hideTask?.cancel() } label: {
                    Image(systemName: "person.2").font(.title3).frame(width: 44, height: 44).contentShape(Rectangle())
                }
                trackMenu
            }
            .padding(.horizontal, 20)
            Spacer()
            // The touch areas are much bigger than the pictures and almost meet: a near miss used to land on the video
            // behind them, which hid the controls instead.
            HStack(spacing: 6) {
                Button { seek(by: -10) } label: { bigButton("gobackward.10", 34, width: 80) }
                Button { togglePause() } label: { bigButton(st.paused ? "play.fill" : "pause.fill", 46, width: 96) }
                Button { seek(by: 10) } label: { bigButton("goforward.10", 34, width: 80) }
                if let next = nextVideo {
                    Button { playNext(next) } label: { bigButton("forward.end.fill", 28, width: 80) }
                }
            }
            Spacer()
            HStack(spacing: 12) {
                Text(formatTime(pos)).font(.caption.monospacedDigit())
                Slider(value: Binding(get: { pos }, set: { dragValue = $0 }),
                       in: 0...max(st.duration, max(pos, 1)),
                       onEditingChanged: { editing in
                           if editing {
                               engine.touched()
                               dragValue = st.position
                               dragging = true
                               hideTask?.cancel()
                           } else {
                               engine.player("mpv-set-prop", ["time-pos", dragValue])
                               st.time = dragValue
                               dragging = false
                               scheduleHide()
                           }
                       })
                    .tint(Theme.red)
                Text(st.duration > 0 ? "-" + formatTime(max(0, st.duration - pos)) : "--:--").font(.caption.monospacedDigit())
            }
            .padding(.horizontal, 24)
            .padding(.bottom, 14)
        }
        .foregroundColor(.white)
        .buttonStyle(PlayerButtonStyle())
    }

    private func bigButton(_ icon: String, _ size: CGFloat, width: CGFloat) -> some View {
        Image(systemName: icon).font(.system(size: size)).frame(width: width, height: 96).contentShape(Rectangle())
    }

    /// The button changes at the tap; VLC can take a moment to follow.
    private func togglePause() {
        engine.touched()
        let pause = !st.paused
        st.paused = pause
        engine.player("mpv-set-prop", ["pause", pause])
        scheduleHide()
    }

    /// "episode" or "movie", for the sleep timer's last choice.
    private var sleepEndWord: String { meta?.type == "movie" ? "movie" : "episode" }

    /// Sleep timer: Off, 15 to 90 minutes, or the end of this episode. A moon, red with the minutes left while on.
    private var sleepMenu: some View {
        Menu {
            Section(sleep.minutesLeft > 0 ? "Sleep timer · \(sleep.minutesLeft) min left" : "Sleep timer") {
                ForEach(Array(sleep.choices(sleepEndWord).enumerated()), id: \.offset) { i, label in
                    Button {
                        engine.touched()
                        sleep.pick(i, for: .video)
                        scheduleHide()
                    } label: { Label(label, systemImage: i == sleep.chosen ? "checkmark" : "") }
                }
            }
        } label: {
            HStack(spacing: 4) {
                Image(systemName: sleep.isOn ? "moon.zzz.fill" : "moon.zzz").font(.title3)
                if sleep.minutesLeft > 0 { Text("\(sleep.minutesLeft)m").font(.caption.weight(.semibold).monospacedDigit()) }
            }
            .foregroundColor(sleep.isOn ? Theme.red : .white)
            .frame(minWidth: 44, minHeight: 44)
            .contentShape(Rectangle())
        }
    }

    private var trackMenu: some View {
        let addon = engine.addonSubs
        let on = addon?.current(st.sid)
        return Menu {
            if !st.audio.isEmpty {
                Section("Audio") {
                    ForEach(st.audio) { t in
                        Button { engine.pickAudio(t.id) } label: {
                            Label(t.label, systemImage: t.id == st.aid ? "checkmark" : "")
                        }
                    }
                }
            }
            Section("Subtitles") {
                Button {
                    engine.userPicked()
                    engine.player("mpv-set-prop", ["sid", "no"])
                } label: { Label("Off", systemImage: st.sid < 0 && on == nil ? "checkmark" : "") }
                ForEach(st.subs.filter { addon?.owns($0.id) != true }) { t in
                    Button {
                        engine.userPicked()
                        engine.player("mpv-set-prop", ["sid", t.id])
                    } label: { Label(t.label, systemImage: t.id == st.sid ? "checkmark" : "") }
                }
                if addon != nil {
                    Button {
                        showSubs = true
                        hideTask?.cancel()
                    } label: { Label(on.map { "\($0.label) · \($0.detail)" } ?? "From your addons…", systemImage: on != nil ? "checkmark" : "") }
                }
            }
        } label: {
            Image(systemName: "captions.bubble").font(.title2).frame(width: 48, height: 48).contentShape(Rectangle())
        }
    }

    // MARK: - Skip Intro / Next Episode

    private enum SkipKind { case intro, recap, credits }

    private var nextVideo: Video? { meta?.next(after: engine.playVideo) }

    private func skipKind(_ t: Double) -> SkipKind? {
        guard let s = skip, st.started, st.error == nil, !dragging, Store.skipButtons else { return nil }
        if let i = s.intro, i.contains(t) { return .intro }
        if let r = s.recap, r.contains(t) { return .recap }
        if let o = s.outro, t >= o.start, st.duration <= 0 || t < st.duration - 1 {
            if nextVideo != nil { return nil } // the Up Next card takes over
            if o.contains(t), st.duration > 0, o.end < st.duration - 5 { return .credits }
        }
        return nil
    }

    @ViewBuilder private func skipButton(_ pos: Double) -> some View {
        if let kind = skipKind(pos) {
            VStack {
                Spacer()
                HStack {
                    Spacer()
                    Button {
                        switch kind {
                        case .intro: if let s = skip?.intro { seek(to: s.end) }
                        case .recap: if let s = skip?.recap { seek(to: s.end) }
                        case .credits: if let s = skip?.outro { seek(to: s.end) }
                        }
                    } label: {
                        Text(kind == .intro ? "Skip Intro" : kind == .recap ? "Skip Recap" : "Skip Credits")
                            .font(.headline).foregroundColor(.black)
                            .padding(.horizontal, 20).padding(.vertical, 12)
                            .background(RoundedRectangle(cornerRadius: 6).fill(Color.white))
                    }
                    .padding(.trailing, 28)
                    .padding(.bottom, controls ? 70 : 28)
                }
            }
        }
    }

    // MARK: - Up Next

    /// Where the Up Next countdown stands (the rules are in android/src/com/codio/tv/ui/UpNext.java and DESIGN.md).
    private struct UpNextState {
        /// A countdown is running: `left` seconds to go, `fraction` 0...1 of it done.
        var counting: Bool
        var left: Double
        var fraction: Double
        /// The countdown ran out: start the next episode now.
        var fire: Bool
    }

    private func upNext(_ t: Double) -> UpNextState? {
        guard !upNextDismissed, st.started, st.error == nil, !dragging, nextVideo != nil else { return nil }
        let settings = engine.store.settings
        let beforeEnd = (settings["nextVideoNotificationDuration"] as? NSNumber)?.doubleValue ?? 35000
        // The sleep timer waits for the end of this episode: the card shows, but doesn't count down.
        let byItself = ((settings["bingeWatching"] as? Bool) ?? true) && !sleep.waitsForEnd(of: .video)
        // The timing is in Codio's shared core (core/src/player.rs).
        var outro: JSON = [:]
        if Store.skipButtons, let o = skip?.outro { outro["outro"] = ["start": o.start, "end": o.end] }
        let args: JSON = ["skip": outro, "t": t, "duration": st.duration, "hasNext": true, "beforeEndMs": beforeEnd, "playsByItself": byItself]
        guard let m = Core.call("playerMoment", args) as? JSON, let u = m["upNext"] as? JSON else { return nil }
        return UpNextState(counting: (u["counting"] as? Bool) ?? false, left: jdouble(u, "left") ?? 0,
                           fraction: jdouble(u, "fraction") ?? 0, fire: (u["fire"] as? Bool) ?? false)
    }

    @ViewBuilder private func upNextCard(_ pos: Double) -> some View {
        if let c = upNext(pos), let n = nextVideo, let m = meta {
            VStack {
                Spacer()
                HStack {
                    Spacer()
                    HStack(spacing: 12) {
                        RemoteImage(url: n.thumbnail ?? m.background ?? m.poster)
                            .frame(width: 124, height: 70)
                            .clipped()
                            .overlay(alignment: .bottomLeading) {
                                if c.counting || c.fraction >= 1 {
                                    GeometryReader { g in
                                        ZStack(alignment: .leading) {
                                            Rectangle().fill(Color.black.opacity(0.6))
                                            Rectangle().fill(Theme.red).frame(width: g.size.width * c.fraction)
                                        }
                                    }
                                    .frame(height: 4)
                                }
                            }
                            .clipShape(RoundedRectangle(cornerRadius: 6))
                        VStack(alignment: .leading, spacing: 3) {
                            Text(c.counting ? "Up Next in \(Int(max(1, c.left.rounded(.up))))" : "Up Next")
                                .font(.footnote.weight(.bold)).foregroundColor(.white).monospacedDigit()
                            Text("S\(n.season) E\(n.episode)" + (n.title.isEmpty ? "" : "  ·  " + n.title))
                                .font(.footnote).foregroundColor(Theme.body).lineLimit(1)
                            HStack(spacing: 8) {
                                Button { playNext(n) } label: {
                                    Label("Play now", systemImage: "play.fill")
                                        .font(.footnote.weight(.bold)).foregroundColor(.black)
                                        .padding(.horizontal, 12).frame(minHeight: 40)
                                        .background(RoundedRectangle(cornerRadius: 6).fill(Color.white))
                                }
                                Button { upNextDismissed = true; engine.touched() } label: {
                                    Text("Watch credits")
                                        .font(.footnote.weight(.bold)).foregroundColor(.white)
                                        .padding(.horizontal, 12).frame(minHeight: 40)
                                        .background(RoundedRectangle(cornerRadius: 6).fill(Color.white.opacity(0.2)))
                                }
                            }
                            .buttonStyle(.plain)
                            .padding(.top, 3)
                        }
                        .frame(maxWidth: 250, alignment: .leading)
                    }
                    .padding(8)
                    .background(RoundedRectangle(cornerRadius: 10).fill(Theme.card.opacity(0.94)))
                    .padding(.trailing, 28)
                    .padding(.bottom, controls ? 70 : 24)
                }
            }
        }
    }

    private func loadSkip() {
        let vid = engine.playVideo
        guard let vid = vid, vid != skipFor else { return }
        skipFor = vid
        skip = nil
        autoSkipped = []
        skipStart.reset()
        upNextDismissed = false
        upNextFired = false
        let m = meta
        Task {
            if let m = m, !m.full, m.type == "series" { await engine.store.loadMeta(m) }
            let t = await SkipTimes.load(meta: m, vid: vid)
            if engine.playVideo == vid { skip = t }
        }
    }

    /// Settings, Playback, Auto-skip: 1 = intros and recaps, 2 = also credits (straight to the next episode).
    private func autoSkip(_ t: Double) {
        let mode = UserDefaults.standard.integer(forKey: "auto_skip")
        guard skipStart.settled(st.started, t) else { return }
        guard mode > 0, let s = skip, st.error == nil, !st.paused, !dragging else { return }
        let done = autoSkipped.union(skipStart.inside(s))
        // The rule is in Codio's shared core (core/src/player.rs).
        let args: JSON = ["skip": s.json, "t": t, "hasNext": nextVideo != nil, "autoSkip": mode, "done": Array(done), "startedAt": 0]
        guard let m = Core.call("playerMoment", args) as? JSON, let what = m["auto"] as? String else { return }
        autoSkipped.insert(what)
        if let toast = m["toast"] as? String { engine.show(toast: toast) }
        if what == "credits" {
            if let n = nextVideo { playNext(n, byItself: true) }
        } else if let to = jdouble(m, "autoTo") {
            seek(to: to)
        }
    }

    // MARK: - helpers

    private func seek(by s: Double) {
        engine.touched()
        var goal = max(0, (seekGoal ?? st.position) + s)
        if st.duration > 0 { goal = min(goal, max(0, st.duration - 1)) }
        seekGoal = goal
        seekTask?.cancel()
        seekTask = Task {
            try? await Task.sleep(nanoseconds: 350_000_000)
            guard !Task.isCancelled else { return }
            seek(to: goal)
        }
        scheduleHide()
    }

    private func seek(to t: Double) {
        seekTask?.cancel()
        seekGoal = nil
        engine.player("mpv-set-prop", ["time-pos", t])
        st.time = t
        scheduleHide()
    }

    private func playNext(_ v: Video, byItself: Bool = false) {
        guard let m = meta else { return }
        if byItself { engine.playNextByItself(m, v.id) } else { engine.play(m, v.id) }
    }

    /// Sideways drag scrubs (a full swipe across = 3 minutes); a downward swipe closes the player.
    private func pan(_ dx: CGFloat, _ dy: CGFloat, _ width: CGFloat, _ ended: Bool) {
        engine.touched()
        if !dragging, !ended, abs(dx) > 24, abs(dx) > abs(dy) {
            dragging = true
            dragStart = st.position
            withAnimation { controls = true }
            hideTask?.cancel()
        }
        if dragging {
            let span = 180.0 * Double(dx / max(width, 1))
            dragValue = min(max(0, dragStart + span), max(st.duration, dragStart + span))
            if ended {
                dragging = false
                seek(to: dragValue)
                scheduleHide()
            }
        } else if ended, dy > 120, dy > abs(dx) {
            engine.stopPlayer()
        }
    }

    /// The controls come up at the first touch, without waiting to see whether a second tap follows.
    private func toggleControls() {
        engine.touched()
        if !controls {
            withAnimation(.easeOut(duration: 0.1)) { controls = true }
            scheduleHide()
            return
        }
        tapTask?.cancel()
        tapTask = Task {
            try? await Task.sleep(nanoseconds: 280_000_000)
            guard !Task.isCancelled, Date().timeIntervalSince(doubleTapAt) > 0.6 else { return }
            withAnimation(.easeOut(duration: 0.15)) { controls = false }
        }
    }

    private func scheduleHide() {
        hideTask?.cancel()
        hideTask = Task {
            try? await Task.sleep(nanoseconds: 4_000_000_000)
            if !Task.isCancelled, !st.paused, !dragging {
                withAnimation(.easeOut(duration: 0.25)) { controls = false }
            }
        }
    }
}

/// Shows the press at once, so a tap is seen even while VLC is busy.
private struct PlayerButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .opacity(configuration.isPressed ? 0.5 : 1)
            .scaleEffect(configuration.isPressed ? 0.9 : 1)
            .animation(.easeOut(duration: 0.08), value: configuration.isPressed)
    }
}

/// The source list for one movie/episode (auto-play's picks first).
struct SourcesView: View {
    @EnvironmentObject var engine: Engine
    @EnvironmentObject var store: Store
    @ObservedObject private var hub = SourcesHub.shared
    @Environment(\.dismiss) private var dismiss
    let meta: Meta
    let videoId: String

    var body: some View {
        NavigationStack {
            let s = hub.current.flatMap { $0.key == meta.type + "/" + meta.id + "/" + videoId ? $0 : nil }
            List {
                if let s = s {
                    ForEach(s.list) { src in
                        Button {
                            dismiss()
                            engine.play(meta, videoId, source: src)
                        } label: { row(src) }
                        .listRowBackground(Theme.card)
                    }
                    if s.loading {
                        HStack { ProgressView().tint(Theme.red); Text("Still asking your addons…").foregroundColor(Theme.dim) }
                            .listRowBackground(Theme.card)
                    } else if s.list.isEmpty {
                        Text("No playable sources (Codio only plays debrid and direct links).").foregroundColor(Theme.dim)
                            .listRowBackground(Theme.card)
                    }
                } else {
                    HStack { ProgressView().tint(Theme.red); Text("Finding sources…").foregroundColor(Theme.dim) }
                        .listRowBackground(Theme.card)
                }
            }
            .scrollContentBackground(.hidden)
            .background(Theme.bg.ignoresSafeArea())
            .navigationTitle("Sources")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Close") { dismiss() } }
            }
        }
        .preferredColorScheme(.dark)
        .onAppear { engine.prefetch(meta, videoId) }
    }

    private func row(_ s: Source) -> some View {
        HStack(alignment: .top, spacing: 10) {
            VStack(spacing: 4) {
                Text(s.qualityLabel ?? "?").font(.caption.bold()).foregroundColor(.white)
                    .padding(.horizontal, 6).padding(.vertical, 3)
                    .background(RoundedRectangle(cornerRadius: 4).fill(s.rank == 0 ? Theme.red : Theme.raised))
                if s.cached { Image(systemName: "bolt.fill").font(.caption).foregroundColor(.yellow) }
            }
            .frame(width: 48)
            VStack(alignment: .leading, spacing: 3) {
                Text((s.name ?? s.addon ?? "Source").replacingOccurrences(of: "\n", with: " "))
                    .font(.subheadline.weight(.semibold)).foregroundColor(.white).lineLimit(2)
                if let d = s.description {
                    Text(d).font(.caption).foregroundColor(Theme.dim).lineLimit(4)
                }
                if let a = s.addon { Text(a).font(.caption2).foregroundColor(Theme.faint) }
            }
        }
        .padding(.vertical, 4)
    }
}

/// A clear UIKit view that catches taps, double taps and drags over the video.
private struct TouchSurface: UIViewRepresentable {
    var onTap: () -> Void
    var onDoubleTap: (_ leftSide: Bool) -> Void
    var onPan: (_ dx: CGFloat, _ dy: CGFloat, _ width: CGFloat, _ ended: Bool) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> UIView {
        let v = UIView()
        v.backgroundColor = .clear
        v.isUserInteractionEnabled = true
        let c = context.coordinator
        let double = UITapGestureRecognizer(target: c, action: #selector(Coordinator.double(_:)))
        double.numberOfTapsRequired = 2
        let single = UITapGestureRecognizer(target: c, action: #selector(Coordinator.single(_:)))
        // Not single.require(toFail: double): that holds back every tap for a third of a second (see toggleControls).
        single.delegate = c
        let pan = UIPanGestureRecognizer(target: c, action: #selector(Coordinator.pan(_:)))
        v.addGestureRecognizer(double)
        v.addGestureRecognizer(single)
        v.addGestureRecognizer(pan)
        return v
    }

    func updateUIView(_ uiView: UIView, context: Context) { context.coordinator.parent = self }

    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        func gestureRecognizer(_ g: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool {
            other is UITapGestureRecognizer
        }

        var parent: TouchSurface
        init(_ p: TouchSurface) { parent = p }

        @objc func single(_ g: UITapGestureRecognizer) { parent.onTap() }

        @objc func double(_ g: UITapGestureRecognizer) {
            guard let v = g.view else { return }
            parent.onDoubleTap(g.location(in: v).x < v.bounds.width / 2)
        }

        @objc func pan(_ g: UIPanGestureRecognizer) {
            guard let v = g.view else { return }
            let t = g.translation(in: v)
            let ended = g.state == .ended || g.state == .cancelled || g.state == .failed
            parent.onPan(t.x, t.y, v.bounds.width, ended)
        }
    }
}

/// The addons' subtitles for the video that plays, asked for when this opens.
struct SubtitleSheet: View {
    @EnvironmentObject var st: PlayerState
    @Environment(\.dismiss) private var dismiss
    @ObservedObject var subs: AddonSubs

    var body: some View {
        NavigationStack {
            Group {
                if let rows = subs.rows, !rows.isEmpty {
                    List(rows) { r in
                        Button {
                            subs.choose(r)
                            dismiss()
                        } label: {
                            HStack {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(r.label).foregroundColor(.white)
                                    Text(r.detail).font(.caption).foregroundColor(Theme.dim)
                                }
                                Spacer()
                                if subs.waitingFor(r) {
                                    ProgressView().tint(Theme.red)
                                } else if subs.on(r, st.sid) {
                                    Image(systemName: "checkmark").foregroundColor(Theme.red)
                                }
                            }
                            .contentShape(Rectangle())
                        }
                        .listRowBackground(Theme.raised)
                    }
                    .scrollContentBackground(.hidden)
                } else if subs.rows != nil {
                    Text("Your addons have no subtitles for this video.").font(.subheadline).foregroundColor(Theme.dim).padding(30)
                } else {
                    VStack(spacing: 14) {
                        ProgressView().tint(Theme.red)
                        Text("Looking for subtitles…").font(.subheadline).foregroundColor(Theme.dim)
                    }
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Color.black.ignoresSafeArea())
            .navigationTitle("Subtitles from your addons")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .navigationBarTrailing) { Button("Done") { dismiss() } } }
        }
        .preferredColorScheme(.dark)
        .onAppear { subs.load() }
    }
}
