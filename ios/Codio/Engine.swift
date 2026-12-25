import UIKit
import WebKit

/// What the native screens drive: playing, sources, the account and the settings. The work is done by Codio's own
/// engine (NativeEngine, Playback and the shared core).
/// Before iPhone 0.27.0 the Codio web UI did it, hidden in a WKWebView. That page is only opened once more, to hand
/// over the account, library and settings it had saved. It still runs the app when the engine is switched back in
/// Settings (NativeEngine.on is false).
@MainActor
final class Engine: NSObject, ObservableObject, WKScriptMessageHandler, WKNavigationDelegate, WKUIDelegate {
    enum Overlay: Equatable {
        case none
        case loading
        case player
    }

    struct SourcesRequest: Identifiable {
        let meta: Meta
        let videoId: String
        var id: String { meta.id + "|" + videoId }
    }

    let store = Store()
    let playerState = PlayerState()
    let videoView = UIView()
    private(set) var webView: WKWebView?
    private(set) var shell: VlcShell!

    @Published var overlay: Overlay = .none
    @Published var loadingText = "Finding the best source…"
    @Published var sourcesRequest: SourcesRequest?
    @Published var toast: String?
    @Published private(set) var playMeta: Meta?
    @Published private(set) var playVideo: String?
    /// "How was it?" after a movie or a show's last episode.
    struct RatingRequest {
        let meta: Meta
        /// Codio asks, after a movie or a show's last episode.
        var asked = false
    }
    /// The rating card is open for this title.
    @Published var rating: RatingRequest?
    /// How far through the current video playback got (0...1).
    private var watchedFrac = 0.0

    /// "Are you still watching?": the next episode that was held back because nobody touched the phone for a while.
    struct StillWatching: Identifiable {
        let meta: Meta
        let videoId: String
        var id: String { videoId }
    }
    @Published var stillWatching: StillWatching?
    /// Episodes in a row that started by themselves (Up Next, end of episode), with nobody touching the player.
    private var autoRun = 0
    /// Settings > Playback > Still watching?: ask after this many episodes in a row by themselves (0 = never).
    static var stillWatchingAfter: Int {
        get { UserDefaults.standard.object(forKey: "still_watching") as? Int ?? 0 }
        set { UserDefaults.standard.set(newValue, forKey: "still_watching") }
    }
    /// The engine page was stopped by iOS during a video: play it again once the page is back.
    private var resumeAfterReload: (meta: Meta, videoId: String)?
    private var lastResumeAt = Date.distantPast

    /// A web page (player, source search) is driving instead of the native screens.
    private var webShown = false
    private var sawPlayer = false
    /// The "finding your stream" screen is up.
    private var playOverlay = false
    private var prefetchRoute: String?
    /// When the viewer closed the player (a late player page from the engine is ignored for a moment).
    private var exitedAt = Date.distantPast
    private var revealTask: Task<Void, Never>?
    private var toastTask: Task<Void, Never>?
    private var storageTask: Task<Void, Never>?
    /// Playing without the web page (NativeEngine.on).
    private lazy var playback = Playback(store: store, engine: NativeEngine.shared, host: Playback.Host(
        shell: { [weak self] in self?.shell },
        status: { [weak self] kind, text in
            guard let self = self, self.playOverlay else { return }
            if !text.isEmpty { self.loadingText = text }
        },
        started: { [weak self] in
            guard let self = self else { return }
            self.playOverlay = false
            self.overlay = .player
        },
        showList: { [weak self] m, vid in
            guard let self = self else { return }
            self.playOverlay = false
            self.overlay = .none
            self.sourcesRequest = SourcesRequest(meta: m, videoId: vid)
        },
        toast: { [weak self] text in self?.show(toast: text) },
        video: { [weak self] vid in self?.playVideo = vid },
        switching: { [weak self] text in
            guard let self = self else { return }
            self.loadingText = text
            self.playOverlay = true
            self.overlay = .loading
        }))

    static let version = (Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String) ?? "?"

    override init() {
        super.init()
        AddonHealth.shared.addons = { [weak self] in self?.store.addons ?? [] }
        AddonHealth.shared.tell = { [weak self] text in self?.show(toast: text) }
        SleepTimer.shared.stopVideo = { [weak self] in self?.sleepNow() }
        // Watching downloads counts toward the account: once their progress is in it, the core pulls the library.
        OfflineProgress.onPushed = { [weak self] in self?.ctx("SyncLibraryWithAPI") }
        OfflineProgress.authKey = { [weak self] in jstr(self?.store.profile["auth"] as? JSON, "key") }
        OfflineProgress.watchNetwork()
        videoView.backgroundColor = .black
        makeShell()
        Downloads.shared.engine = self
        Profiles.shared.engine = self
        NotificationCenter.default.addObserver(forName: UIApplication.didReceiveMemoryWarningNotification,
                                               object: nil, queue: .main) { [weak self] _ in
            // Low on memory: let go of the pictures held in memory (they stay on disk).
            clog("memory warning", "W")
            let c = URLCache.shared
            let cap = c.memoryCapacity
            c.memoryCapacity = 0
            c.memoryCapacity = cap
            Task { @MainActor in
                Pictures.shared.clear()
                self?.store.forgetDetails()
            }
        }
    }

    /// Opens the hidden web page (its server first), behind the native screens.
    private func openPage() {
        LocalServer.shared.start()
        if webView == nil {
            let page = makePage()
            webView = page
            if let parent = videoView.superview {
                page.frame = parent.bounds
                page.autoresizingMask = [.flexibleWidth, .flexibleHeight]
                parent.insertSubview(page, aboveSubview: videoView)
            }
        }
        webView?.load(URLRequest(url: LocalServer.baseURL))
    }

    /// The account has been handed over: the page and its server go away for good.
    private func closePage() {
        guard let page = webView else { return }
        clog("the web page is closed, Codio's own engine has everything", area: "engine")
        webView = nil
        page.navigationDelegate = nil
        page.uiDelegate = nil
        page.stopLoading()
        page.configuration.userContentController.removeScriptMessageHandler(forName: "codio")
        page.removeFromSuperview()
        LocalServer.shared.stop()
    }

    private func makePage() -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []
        let controller = WKUserContentController()
        controller.add(WeakHandler(self), name: "codio")
        LocalServer.shared.shim = Engine.shimSource() // goes into index.html's <head>, before the web UI's scripts
        config.userContentController = controller

        let webView = WKWebView(frame: CGRect(x: 0, y: 0, width: 1280, height: 720), configuration: config)
        webView.isOpaque = false
        webView.backgroundColor = .clear
        webView.scrollView.backgroundColor = .clear
        webView.alpha = 0 // never seen: the native screens and VLC are what the viewer sees
        webView.isUserInteractionEnabled = false
        webView.navigationDelegate = self
        webView.uiDelegate = self
        if #available(iOS 16.4, *) { webView.isInspectable = true }
        return webView
    }

    private func makeShell() {
        shell = VlcShell(view: videoView)
        shell.preferredAudio = { [weak self] in AudioLang.preferred(self?.store.settings["audioLanguage"]) }
        shell.subsAuto = { [weak self] in self?.store.subsAuto ?? false }
        shell.subtitleStyle = { [weak self] in self?.store.subtitleStyle ?? "" }
        shell.signal = { [weak self] name, arg in self?.playerSignal(name, arg) }
        shell.onNoSound = { [weak self] name in
            guard let self = self else { return }
            let reason = "This source's sound (\(name)) can't play on iPhone."
            if NativeEngine.on, self.playback.noSound(reason) { return }
            self.show(toast: reason + " Try another source.")
        }
        shell.onActiveChanged = { playing in UIApplication.shared.isIdleTimerDisabled = playing }
        shell.onLoad = { [weak self] in self?.playerState.reset(); self?.watchedFrac = 0 }
    }

    private static func shimSource() -> String {
        let prelude = """
        (function () {
            var h = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.codio;
            if (!h) return;
            var call = function (fn) {
                return function () { h.postMessage({ fn: fn, args: Array.prototype.slice.call(arguments) }); };
            };
            window.__codioNativeUi = true;
            window.__codioHasMpv = true;
            window.__codioIos = true;
            window.CodioNative = {
                postMessage: call('postMessage'), streams: call('streams'), userPick: call('userPick'),
                coreEvent: call('coreEvent'), playStatus: call('playStatus'), route: call('route'),
                requestExit: call('requestExit'), exitApp: call('exitApp'), showKeyboard: call('showKeyboard'),
                profileChanged: call('profileChanged'), log: call('log'),
                info: function () { return JSON.stringify({ version: 'ios', mpv: true, engine: 'vlc', hwdec: 'videotoolbox' }); }
            };
            // First run: Smart auto-play on with sources hidden, bitrate cap 70 Mbit/s (changeable in Settings).
            try {
                var ap = JSON.parse(localStorage.getItem('autoPlaySettings') || 'null');
                if (!ap) ap = { enabled: true, hideSources: true };
                if (typeof ap.maxBitrateMbps !== 'number') ap.maxBitrateMbps = 70;
                localStorage.setItem('autoPlaySettings', JSON.stringify(ap));
            } catch (e) {}
        })();
        """
        func resource(_ name: String) -> String {
            guard let url = Bundle.main.url(forResource: name, withExtension: "js"),
                  let js = try? String(contentsOf: url, encoding: .utf8) else {
                clog("missing \(name).js", "E", area: "engine")
                return ""
            }
            return js
        }
        // Codio's shared core (core/ in the repository, WebAssembly) first: the shim ranks sources with it, the same
        // code Windows and the Android apps use.
        return resource("codio-core") + "\n" + prelude + "\n" + resource("codio-android")
    }

    func start() {
        if NativeEngine.on {
            let engine = NativeEngine.shared
            engine.onChange = { [weak self] in self?.readStorage(after: 0.15) }
            engine.onEvent = { [weak self] name, message in self?.coreEvent(name, message) }
            if engine.adopted {
                readStorage()
                Task { await engine.sync() }
                pumpDownloads(after: 3)
                return
            }
            clog("first start on Codio's own engine: asking the web page for the account", area: "engine")
        }
        openPage()
    }

    /// Back in the app: the account may have changed on another device.
    func foreground() {
        if webView != nil { LocalServer.shared.ensureRunning() }
        if NativeEngine.on, NativeEngine.shared.adopted { Task { await NativeEngine.shared.syncIfOld() } }
    }

    private func pumpDownloads(after seconds: Double) {
        Task {
            try? await Task.sleep(nanoseconds: UInt64(seconds * 1e9))
            Downloads.shared.pump()
        }
    }

    // MARK: - JavaScript

    private func js(_ code: String, _ done: ((Any?) -> Void)? = nil) {
        guard let page = webView else {
            done?(nil)
            return
        }
        page.evaluateJavaScript(code) { value, _ in done?(value) }
    }

    func readStorage(after seconds: Double = 0) {
        storageTask?.cancel()
        storageTask = Task { [weak self] in
            if seconds > 0 { try? await Task.sleep(nanoseconds: UInt64(seconds * 1e9)) }
            guard let self = self, !Task.isCancelled else { return }
            if NativeEngine.on {
                let engine = NativeEngine.shared
                if engine.adopted {
                    self.closePage()
                    self.store.update(storage: engine.storage)
                    NewEpisodes.shared.sync(self.store)
                    Profiles.shared.profileChanged()
                    return
                }
                // The first start on Codio's own engine: it takes over what the web page saved.
                self.js("window.__codioNativeStorage ? window.__codioNativeStorage() : null") { [weak self] value in
                    guard !engine.adopted, self?.webView != nil else { return }
                    guard let s = value as? String, let o = parseJSON(s) as? JSON else {
                        self?.readStorage(after: 2) // the page isn't up yet
                        return
                    }
                    engine.adoptWeb(o)
                    Task { await engine.sync() }
                    self?.readStorage()
                    self?.pumpDownloads(after: 3)
                }
                return
            }
            self.js("window.__codioNativeStorage ? window.__codioNativeStorage() : null") { [weak self] value in
                guard let self = self, let s = value as? String, let o = parseJSON(s) as? JSON else { return }
                self.store.update(storage: o)
                NewEpisodes.shared.sync(self.store)
                Profiles.shared.profileChanged()
            }
        }
    }

    // MARK: - page -> app

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let body = message.body as? [String: Any], let fn = body["fn"] as? String else { return }
        let args = (body["args"] as? [Any]) ?? []
        let a0 = args.first as? String
        // Codio's own engine runs the app: the page only hands over what it had saved.
        if NativeEngine.on, !["postMessage", "log"].contains(fn) { return }
        switch fn {
        case "postMessage":
            if let s = a0 { shellMessage(s) }
        case "streams":
            if let s = a0, let o = parseJSON(s) as? JSON { store.sources = Sources.parse(o) }
        case "userPick":
            shell.userPickAt = Date()
        case "coreEvent":
            coreEvent(a0 ?? "", args.count > 1 ? args[1] as? String : nil)
        case "profileChanged":
            readStorage(after: 0.3)
        case "playStatus":
            playStatus(a0 ?? "none", args.count > 1 ? (args[1] as? String ?? "") : "")
        case "route":
            if let h = a0 { webRoute(h) }
        case "log":
            if args.count > 2, let l = (args[0] as? String)?.uppercased().first, let area = args[1] as? String, let m = args[2] as? String {
                ErrorLog.add(l == "E" || l == "W" ? l : "I", area, m)
            }
        default:
            break // requestExit / exitApp / showKeyboard: nothing to do on iPhone
        }
    }

    /// The Windows shell protocol, for the web player (Stremio's ShellVideo).
    private func shellMessage(_ text: String) {
        guard let obj = parseJSON(text) as? JSON else { return }
        let type = jint(obj, "type") ?? 0
        if type == 3 {
            func prop(_ n: String, _ v: String) -> [String] { ["", n, "", v] }
            let props: [Any] = [[String](), prop("shellVersion", "5.0.27"), prop("gpuVideoProcessing", "false"),
                                prop("cacheDirectoryPicker", "false"), prop("streamingServerUrl", ""),
                                prop("nativeInterfaceScale", "false"), prop("nativeAssSubtitles", "true")]
            sendShell(["id": 0, "object": "transport", "type": 3,
                       "data": ["transport": ["properties": props, "signals": [Any](), "methods": [["onEvent", ""]]]]])
            // The window is "visible" (the web UI pauses playback when it thinks the window was closed).
            sendShell(["id": 1, "object": "transport", "type": 1,
                       "args": ["win-visibility-changed", ["visible": true, "visibility": 1, "isFullscreen": true]]])
            return
        }
        guard type == 6, let args = obj["args"] as? [Any], let method = args.first as? String else { return }
        shell.handle(method: method, params: args.count > 1 ? args[1] : nil)
    }

    private func sendShell(_ message: JSON) {
        let json = toJSONString(message)
        js("window.__codioShellMessage && window.__codioShellMessage(\(jsQuote(json)))")
    }

    /// VLC -> the web player, and to the native player controls.
    private func playerSignal(_ name: String, _ arg: Any) {
        if NativeEngine.on { playback.signal(name, arg) } else { sendShell(["id": 1, "object": "transport", "type": 1, "args": [name, arg]]) }
        guard let o = arg as? JSON else { return }
        defer { if NativeEngine.on, name == "mpv-event-ended" { videoEnded(o) } }
        switch name {
        case "mpv-prop-change":
            if let n = jstr(o, "name"), let d = o["data"] { playerState.prop(n, d) }
            if jstr(o, "name") == "time-pos", let t = o["data"] as? NSNumber, let m = playMeta {
                WatchStats.tick(m, t.doubleValue)
                if offlinePlaying != nil, let v = playVideo { OfflineProgress.tick(m, v, t.doubleValue, playerState.duration) }
            }
            if jstr(o, "name") == "time-pos", playerState.duration > 60 {
                watchedFrac = max(watchedFrac, playerState.position / playerState.duration)
            }
            if jstr(o, "name") == "time-pos", let t = o["data"] as? NSNumber, t.doubleValue > 0.3, playOverlay {
                revealPlayer() // the picture is moving: take the loading screen away
            }
        case "mpv-event-ended":
            if let err = o["error"] as? JSON, jbool(err, "critical") == true {
                playerState.error = jstr(err, "message") ?? "This video could not be played."
                clog("video ended with an error: \(playerState.error ?? "")", "E", area: "player")
            } else if offlinePlaying != nil, jstr(o, "reason") == "eof" {
                saveOfflineProgress(ended: true)
            }
        default:
            break
        }
    }

    /// The video ran to its end: on to the next episode, or back to the title's page. The web player did this itself.
    private func videoEnded(_ o: JSON) {
        guard overlay == .player, let m = playMeta else { return }
        if let err = o["error"] as? JSON {
            if jbool(err, "critical") == true { return } // the next source is tried, or the message stays up
            show(toast: jstr(err, "message") ?? "Playback stopped unexpectedly.")
            stopPlayer()
            return
        }
        guard jstr(o, "reason") == "eof" else { return }
        let byItself = (store.settings["bingeWatching"] as? Bool) ?? true
        if byItself, m.type == "series", let next = m.next(after: playVideo) {
            playNextByItself(m, next.id)
        } else if SleepTimer.shared.stopsAtEnd(of: .video) {
            sleepNow()
        } else {
            stopPlayer()
        }
    }

    private func coreEvent(_ name: String, _ message: String?) {
        if name.hasPrefix("Error:") {
            let ev = String(name.dropFirst(6))
            if !["UserPulledFromAPI", "LibrarySyncWithAPIPlanned", "UserAddonsLocked"].contains(ev) {
                show(toast: (message?.isEmpty == false ? message! : "Something went wrong"))
            }
            return
        }
        switch name {
        case "AddonInstalled": show(toast: "Addon installed")
        case "AddonUninstalled": show(toast: "Addon removed")
        case "UserAuthenticated": show(toast: "Signed in")
        case "UserLoggedOut": show(toast: "Signed out")
        default: break
        }
        // While a video plays the core saves progress again and again; reading the whole library back each time
        // adds up over a night of episodes. The native screens read it when the player closes.
        if overlay != .none, !name.hasPrefix("User"), !name.hasPrefix("Addon"), !name.hasPrefix("Profile") { return }
        readStorage(after: 0.8)
    }

    func show(toast text: String) {
        toast = text
        toastTask?.cancel()
        toastTask = Task { [weak self] in
            try? await Task.sleep(nanoseconds: 2_500_000_000)
            if !Task.isCancelled { self?.toast = nil }
        }
    }

    // MARK: - native screens -> engine

    private static func detailRoute(_ m: Meta, _ vid: String?) -> String {
        "#/detail/" + urlEnc(m.type) + "/" + urlEnc(m.id) + "/" + urlEnc(vid ?? m.id)
    }

    /// Play with Smart auto-play: Codio's loading screen stays up while the engine searches and VLC starts.
    /// A finished download plays from the phone instead.
    func play(_ m: Meta, _ vid: String?, byItself: Bool = false) {
        if !byItself { autoRun = 0 }
        stillWatching = nil
        if let e = Downloads.shared.entry(m.type, m.id, vid ?? m.id), let url = Downloads.shared.fileURL(e) {
            playOffline(m, e, url)
            return
        }
        if offlinePlaying != nil { saveOfflineProgress(ended: false) }
        offlinePlaying = nil
        playMeta = m
        playVideo = vid ?? m.id
        loadingText = "Finding the best source…"
        playOverlay = true
        overlay = .loading
        if NativeEngine.on {
            playback.play(m, vid)
            return
        }
        // The show's name, so auto-play can tell a file of another show apart (codio-android.js __codioSourceFit).
        js("window.__codioNativeWant && window.__codioNativeWant(\(jsQuote(m.id)), \(jsQuote(m.name)))")
        showWeb(Engine.detailRoute(m, vid) + "?autoplay=1")
    }

    /// Play this source from the native source list.
    func play(_ m: Meta, _ vid: String, source: Source) {
        autoRun = 0
        stillWatching = nil
        playMeta = m
        playVideo = vid
        loadingText = "Starting" + (source.qualityLabel.map { " in " + $0 } ?? "") + "…"
        playOverlay = true
        overlay = .loading
        if NativeEngine.on {
            playback.play(m, vid, chosen: source)
            return
        }
        showWeb(source.href)
    }

    /// The next episode, started without the viewer (Up Next countdown, auto-skipped credits). After a few in a
    /// row with nobody touching the phone, Codio stops and asks "Are you still watching?" instead, so a phone
    /// left on overnight doesn't play all night.
    func playNextByItself(_ m: Meta, _ vid: String) {
        if SleepTimer.shared.stopsAtEnd(of: .video) {
            sleepNow()
            return
        }
        if askStillWatchingNow() {
            askStillWatching(m, vid)
            return
        }
        autoRun += 1
        clog("next episode by itself (\(autoRun) in a row)")
        play(m, vid, byItself: true)
    }

    /// The viewer touched the player: they're still there.
    func touched() { autoRun = 0 }

    /// Ask "Are you still watching?" before the next episode? The rule is Codio's shared core (core/src/still.rs); the
    /// count (autoRun) is kept here. Without the core nobody is asked.
    private func askStillWatchingNow() -> Bool {
        let r = Core.call("stillWatching", ["run": autoRun, "after": Engine.stillWatchingAfter]) as? JSON
        return r?["go"] as? Bool == false
    }

    private func askStillWatching(_ m: Meta, _ vid: String) {
        clog("still watching? (\(autoRun) episodes in a row by themselves)")
        autoRun = 0
        stopPlayer()
        stillWatching = StillWatching(meta: m, videoId: vid)
    }

    /// The sleep timer ran out (or was set to the end of the episode, which just ended): the video stops and goes
    /// back to its page. Music pauses through its own hook.
    func sleepNow() {
        clog("sleep timer stops the video")
        if overlay != .none || offlinePlaying != nil || webShown { stopPlayer() }
        SleepTimer.shared.videoClosed()
    }

    func cancelPlay() {
        if NativeEngine.on {
            playback.stop(save: false)
            playOverlay = false
            overlay = .none
            return
        }
        playOverlay = false
        showNative()
    }

    /// Load this movie/episode's sources in the background (the movie page runs hidden).
    func prefetch(_ m: Meta, _ vid: String?) {
        if NativeEngine.on {
            playback.sources(m, vid)
            return
        }
        guard !webShown else { return }
        let route = Engine.detailRoute(m, vid)
        guard route != prefetchRoute else { return }
        prefetchRoute = route
        js("window.__codioNativeGo && window.__codioNativeGo(\(jsQuote(route + "?prefetch=1")))")
    }

    func prefetchEnd() {
        if NativeEngine.on { return }
        guard prefetchRoute != nil, !webShown else { return }
        prefetchRoute = nil
        park()
    }

    /// Leave the player (back to the movie page).
    func stopPlayer() {
        WatchStats.stopped()
        if let id = offlinePlaying {
            Downloads.shared.savePosition(id, position: playerState.position, duration: playerState.duration)
            saveOfflineProgress(ended: false)
            offlinePlaying = nil
            shell.handle(method: "mpv-command", params: ["stop"])
            maybeAskRating()
            overlay = .none
            Downloads.shared.pump()
            return
        }
        if NativeEngine.on {
            playback.stop(save: true)
            SleepTimer.shared.videoClosed()
            maybeAskRating()
            playOverlay = false
            overlay = .none
            Downloads.shared.pump()
            return
        }
        // Leave right away: stop VLC, park the hidden page (that unmounts its player, which saves progress)
        // and keep any player page the engine opens in the next few seconds from taking over again.
        exitedAt = Date()
        shell.handle(method: "mpv-command", params: ["stop"])
        showNative()
    }

    /// A command for the video player (mpv-set-prop / mpv-command with their params).
    func player(_ method: String, _ params: [Any]) {
        shell.handle(method: method, params: params)
        // A seek in Codio's own controls: the core saves the new spot too (a rewind is then kept for Resume).
        if NativeEngine.on, method == "mpv-set-prop", params.first as? String == "time-pos", let t = params.last as? Double {
            playback.seeked(t)
        } else if NativeEngine.on, offlinePlaying == nil, method == "mpv-set-prop", params.first as? String == "sid" {
            playback.picked("sid", params.last)
        } else if method == "mpv-set-prop", params.first as? String == "time-pos", offlinePlaying == nil {
            js("window.__codioNativeSeek && window.__codioNativeSeek()")
        }
    }

    func userPicked() { shell.userPickAt = Date() }

    /// The viewer chose an audio track in the player menu.
    func pickAudio(_ id: Any) {
        shell.audioPicked = true
        shell.handle(method: "mpv-set-prop", params: ["aid", id])
        if NativeEngine.on, offlinePlaying == nil { playback.picked("aid", id) }
    }

    /// The addons' subtitles for the video that plays; nil when they can't be asked (a download, the old engine).
    var addonSubs: AddonSubs? {
        guard NativeEngine.on, offlinePlaying == nil, playback.active, playback.subs.available else { return nil }
        return playback.subs
    }

    /// Send an action to Codio's core, e.g. ["action": "Ctx", "args": ["action": "AddToLibrary", "args": ...]].
    func ctx(_ action: String, _ args: Any? = nil) {
        if NativeEngine.on {
            NativeEngine.shared.dispatch(action, args)
            return
        }
        var inner: JSON = ["action": action]
        if let a = args { inner["args"] = a }
        let json = toJSONString(["action": "Ctx", "args": inner] as JSON)
        js("window.__codioDispatch ? window.__codioDispatch(\(jsQuote(json))) : 'no-shim'") { value in
            clog("action \(action): \(value ?? "nil")")
        }
        readStorage(after: 1.2)
    }

    func saveAutoPlay() {
        if NativeEngine.on {
            NativeEngine.shared.setAutoPlay(store.autoPlay)
            return
        }
        let json = toJSONString(store.autoPlay)
        js("window.__codioNativeSetAutoPlay && window.__codioNativeSetAutoPlay(\(jsQuote(json)))")
    }

    // MARK: - web routes

    /// The download being played (no web player involved), or nil.
    private(set) var offlinePlaying: String?

    /// True while the engine page is busy with playback (a hidden source lookup must wait). Codio's own engine can
    /// look sources up while something plays.
    var webBusy: Bool { !NativeEngine.on && (webShown || playOverlay || offlinePlaying != nil) }

    /// Where the download playing now stopped, for the account (sent now with internet, or kept until there is some).
    private func saveOfflineProgress(ended: Bool) {
        guard offlinePlaying != nil, let m = playMeta, let v = playVideo, playerState.duration > 0 else { return }
        let pos = ended ? playerState.duration : playerState.position
        OfflineProgress.record(m, v, pos, playerState.duration, ended: ended)
        let key = jstr(store.profile["auth"] as? JSON, "key")
        Task { await OfflineProgress.flush(key) }
    }

    func playOffline(_ m: Meta, _ e: Downloads.Entry, _ url: URL) {
        if offlinePlaying != nil, offlinePlaying != e.id { saveOfflineProgress(ended: false) }
        if NativeEngine.on {
            playback.stop(save: true)
        } else {
            prefetchRoute = nil
            webShown = false
            park()
        }
        offlinePlaying = e.id
        playOverlay = false
        playMeta = m
        playVideo = e.videoId
        for p in ["time-pos", "duration", "pause", "paused-for-cache", "aid", "sid", "track-list"] {
            shell.handle(method: "mpv-observe-prop", params: p)
        }
        var cmd: [Any] = ["loadfile", url.absoluteString, "replace"]
        if e.position > 5 { cmd.append("start=\(e.position)") }
        shell.handle(method: "mpv-command", params: cmd)
        overlay = .player
    }

    /// Ask the hidden engine for a movie/episode's sources (for downloads). Waits until they're in, up to 45 s.
    func findSources(_ m: Meta, _ vid: String) async -> Sources? {
        if NativeEngine.on { return await playback.find(m, vid) }
        guard !webBusy else { return nil }
        prefetchRoute = nil
        prefetch(m, vid)
        let started = Date()
        var firstAt: Date?
        while Date().timeIntervalSince(started) < 45 {
            try? await Task.sleep(nanoseconds: 500_000_000)
            if webBusy { return nil }
            guard let s = store.sourcesFor(m, vid) else { continue }
            if firstAt == nil, !DownloadPick.options(s).isEmpty { firstAt = Date() }
            if !s.loading { prefetchEnd(); return s }
            if let f = firstAt, Date().timeIntervalSince(f) > 25 { prefetchEnd(); return s }
        }
        prefetchEnd()
        return store.sourcesFor(m, vid)
    }

    private func park() {
        js("window.__codioNativePark && window.__codioNativePark()")
    }

    private func showWeb(_ route: String) {
        webShown = true
        sawPlayer = false
        prefetchRoute = nil
        js("window.__codioNativeGo && window.__codioNativeGo(\(jsQuote(route)))")
    }

    /// Ask for stars once a movie, or a show's last episode, has been watched to the end.
    private func maybeAskRating() {
        defer { watchedFrac = 0 }
        guard let m = playMeta else { return }
        // Not while more is to come, aired or not.
        let later = m.type == "series" && (playVideo.map { m.video($0) != nil && m.hasLater($0) } ?? false)
        if Ratings.shared.ask(m, part: watchedFrac, hasNext: later) { rating = RatingRequest(meta: m, asked: true) }
    }

    private func showNative() {
        SleepTimer.shared.videoClosed()
        maybeAskRating()
        webShown = false
        playOverlay = false
        prefetchRoute = nil
        sawPlayer = false
        revealTask?.cancel()
        park()
        overlay = .none
        Downloads.shared.pump()
        // Progress is saved a moment after the player closes.
        readStorage(after: 1.5)
        Task { [weak self] in
            try? await Task.sleep(nanoseconds: 5_000_000_000)
            self?.readStorage()
        }
    }

    /// Where the web UI went: once playback has ended, or it reaches a page the native screens show, take over.
    private func webRoute(_ hash: String) {
        if hash.hasPrefix("#/player"), Date().timeIntervalSince(exitedAt) < 4 {
            webShown = false
            park()
            return
        }
        if !webShown {
            // Nothing may play behind the native screens (e.g. an auto-play the viewer backed out of).
            if hash.hasPrefix("#/player") || (hash.hasPrefix("#/detail/") && prefetchRoute == nil) { park() }
            return
        }
        if hash.hasPrefix("#/player") {
            sawPlayer = true
            let parts = (hash.split(separator: "?").first.map(String.init) ?? hash).components(separatedBy: "/")
            if parts.count >= 8 {
                let type = parts[5].removingPercentEncoding ?? parts[5]
                let id = parts[6].removingPercentEncoding ?? parts[6]
                let vid = parts[7].removingPercentEncoding ?? parts[7]
                if !playOverlay, let was = playMeta, id != was.id || vid != playVideo {
                    // The web player moved on by itself at the end of the video.
                    if id != was.id {
                        // Never into another title: only the next episode of what's playing may start by itself.
                        clog("stopped a jump from \(was.id) to \(id)")
                        stopPlayer()
                        return
                    }
                    if SleepTimer.shared.stopsAtEnd(of: .video) {
                        sleepNow()
                        return
                    }
                    if askStillWatchingNow() {
                        askStillWatching(was, vid)
                        return
                    }
                    autoRun += 1
                    clog("next episode by itself (\(autoRun) in a row)")
                }
                if playMeta?.id != id { playMeta = Meta(id: id, type: type) }
                playVideo = vid
            }
            if playOverlay {
                loadingText = "Starting…"
                // The player shows its own message if the video never starts.
                revealTask?.cancel()
                revealTask = Task { [weak self] in
                    try? await Task.sleep(nanoseconds: 25_000_000_000)
                    if !Task.isCancelled { self?.revealPlayer() }
                }
            } else {
                overlay = .player // e.g. the next episode started by itself
            }
            return
        }
        if hash.hasPrefix("#/detail/"), hash.contains("autoplay=1"), hash.contains("next=1") {
            // The episode ended and the player went on to the next one through auto-play (codio-android.js
            // __codioNextPath): Codio's loading screen while it picks and checks a source.
            if !playOverlay {
                let parts = (hash.split(separator: "?").first.map(String.init) ?? hash).components(separatedBy: "/")
                if parts.count >= 5 {
                    let type = parts[2].removingPercentEncoding ?? parts[2]
                    let id = parts[3].removingPercentEncoding ?? parts[3]
                    let vid = parts[4].removingPercentEncoding ?? parts[4]
                    if let was = playMeta {
                        // Same rules as the player moving on by itself (above): never into another title, and
                        // "Still watching?" after a few in a row.
                        if id != was.id {
                            clog("stopped a jump from \(was.id) to \(id)")
                            stopPlayer()
                            return
                        }
                        if SleepTimer.shared.stopsAtEnd(of: .video) {
                            sleepNow()
                            return
                        }
                        if askStillWatchingNow() {
                            askStillWatching(was, vid)
                            return
                        }
                        autoRun += 1
                        clog("next episode by itself through auto-play (\(autoRun) in a row)")
                    }
                    if playMeta?.id != id { playMeta = Meta(id: id, type: type) }
                    playVideo = vid
                }
                sawPlayer = false
                loadingText = "Finding the best source…"
                playOverlay = true
                overlay = .loading
            }
            return
        }
        let nativePage = hash.hasPrefix("#/codio-native") || hash == "#/" || hash.hasPrefix("#/?")
            || hash.hasPrefix("#/discover") || hash.hasPrefix("#/search") || hash.hasPrefix("#/library")
            || (hash.hasPrefix("#/detail/") && !hash.contains("autoplay=1") && !hash.contains("sources=1"))
        if sawPlayer || nativePage { showNative() }
    }

    private func revealPlayer() {
        revealTask?.cancel()
        guard playOverlay, webShown else { return }
        playOverlay = false
        overlay = .player
    }

    private func playStatus(_ kind: String, _ text: String) {
        guard playOverlay else { return }
        if kind == "manual" || kind == "list" {
            // Auto-play is off (or found nothing that fits): the viewer picks from Codio's own source list.
            let m = playMeta, vid = playVideo
            showNative()
            if let m = m { sourcesRequest = SourcesRequest(meta: m, videoId: vid ?? m.id) }
            return
        }
        if kind == "failed" {
            loadingText = text.isEmpty ? "No source could be played." : text
            return
        }
        if kind != "none", !text.isEmpty { loadingText = text }
    }

    // MARK: - navigation

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        park()
        if NativeEngine.on {
            readStorage(after: 1.0)
            return
        }
        readStorage(after: 1.0)
        readStorage(after: 4.0)
        if let r = resumeAfterReload {
            resumeAfterReload = nil
            Task { [weak self] in
                try? await Task.sleep(nanoseconds: 2_000_000_000)
                guard let self = self, self.overlay == .loading, self.playMeta?.id == r.meta.id else { return }
                self.play(r.meta, r.videoId, byItself: true)
            }
        }
        pumpDownloads(after: 6)
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = navigationAction.request.url else { return decisionHandler(.allow) }
        let local = url.host == "127.0.0.1" || ["about", "blob", "data"].contains(url.scheme ?? "")
        if !local, navigationAction.targetFrame?.isMainFrame == true {
            UIApplication.shared.open(url)
            return decisionHandler(.cancel)
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = navigationAction.request.url { UIApplication.shared.open(url) }
        return nil
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        // iOS can stop the page's process to save memory (in the background, or after many hours of episodes).
        // The page runs the player, so a video playing now would carry on with nothing behind it: no progress
        // saved, no next episode, and no way to stop it. Stop it, load the page again and pick the video back up.
        clog("engine page stopped by iOS", "W")
        if NativeEngine.on {
            openPage()
            return
        }
        if offlinePlaying == nil, overlay != .none, let m = playMeta, let v = playVideo {
            shell.handle(method: "mpv-command", params: ["stop"])
            webShown = false
            sawPlayer = false
            revealTask?.cancel()
            // Once only in a while, so a page that keeps failing can't loop.
            if Date().timeIntervalSince(lastResumeAt) > 120 {
                lastResumeAt = Date()
                resumeAfterReload = (m, v)
                playOverlay = true
                loadingText = "Picking up where you left off…"
                overlay = .loading
            } else {
                playOverlay = false
                overlay = .none
                show(toast: "Playback stopped")
            }
        }
        openPage()
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        if (error as NSError).code == NSURLErrorCancelled { return }
        Task { [weak self] in
            try? await Task.sleep(nanoseconds: 1_000_000_000)
            if let self = self, self.webView != nil { self.openPage() }
        }
    }
}

/// WKUserContentController keeps its handlers alive; this keeps it from keeping the engine alive.
final class WeakHandler: NSObject, WKScriptMessageHandler {
    weak var target: WKScriptMessageHandler?
    init(_ target: WKScriptMessageHandler) { self.target = target }
    func userContentController(_ c: WKUserContentController, didReceive message: WKScriptMessage) {
        target?.userContentController(c, didReceive: message)
    }
}
