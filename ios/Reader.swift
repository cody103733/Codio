import PhotosUI
import UIKit
import UniformTypeIdentifiers
import WebKit

/// Lantern's Go server, linked into the app. It answers on this device only.
enum Server {
    static let folder = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("Lantern")

    static func start() -> Result<URL, Failure> {
        read(LanternStart(mutable(Bundle.main.bundlePath), mutable(folder.path), Int32(TimeZone.current.secondsFromGMT())))
    }
    static func wake() -> Result<URL, Failure> { read(LanternWake()) }

    struct Failure: Error { let text: String }

    /// Go only reads these strings while the call lasts, and there are two for each launch, so they are not freed.
    private static func mutable(_ s: String) -> UnsafeMutablePointer<CChar>? { strdup(s) }
    private static func read(_ p: UnsafeMutablePointer<CChar>?) -> Result<URL, Failure> {
        guard let p else { return .failure(Failure(text: "Lantern did not start.")) }
        defer { free(p) }
        let s = String(cString: p)
        if let u = URL(string: s), !s.hasPrefix("!") { return .success(u) }
        return .failure(Failure(text: String(s.dropFirst())))
    }
}

final class ReaderController: UIViewController {
    private(set) var web: WKWebView!
    private var address: URL?
    private var photos = Date.distantPast // when the page last asked for a picture
    private var saved: [ObjectIdentifier: URL] = [:] // files being downloaded
    private var picked: (([URL]?) -> Void)?

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = UIColor { $0.userInterfaceStyle == .dark ? UIColor(red: 0.04, green: 0.07, blue: 0.07, alpha: 1) : UIColor(red: 0.92, green: 0.94, blue: 0.93, alpha: 1) }
        let c = WKWebViewConfiguration()
        c.allowsInlineMediaPlayback = true
        c.mediaTypesRequiringUserActionForPlayback = []
        c.userContentController.add(Messages(self), name: "lantern")
        web = WKWebView(frame: view.bounds, configuration: c)
        web.navigationDelegate = self
        web.uiDelegate = self
        web.isOpaque = false
        web.backgroundColor = .clear
        web.scrollView.contentInsetAdjustmentBehavior = .never
        web.scrollView.bounces = false
        web.scrollView.isScrollEnabled = false // the page scrolls its own parts
        web.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(web)
        // The page keeps clear of the notch by itself. It ends where the keyboard begins.
        let toEdge = web.bottomAnchor.constraint(equalTo: view.bottomAnchor)
        toEdge.priority = .defaultHigh
        bottom = toEdge
        NSLayoutConstraint.activate([
            web.topAnchor.constraint(equalTo: view.topAnchor), toEdge,
            web.leadingAnchor.constraint(equalTo: view.leadingAnchor), web.trailingAnchor.constraint(equalTo: view.trailingAnchor),
        ])
        NotificationCenter.default.addObserver(self, selector: #selector(keyboard), name: UIResponder.keyboardWillChangeFrameNotification, object: nil)
        DispatchQueue.global(qos: .userInitiated).async {
            let r = Server.start()
            DispatchQueue.main.async { self.open(r) }
        }
    }

    private var bottom: NSLayoutConstraint!
    @objc private func keyboard(_ n: Notification) {
        guard let end = (n.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? NSValue)?.cgRectValue, let window = view.window else { return }
        let frame = view.convert(window.convert(end, from: window.screen.coordinateSpace), from: window)
        // A floating keyboard on iPad covers part of the page and does not move it.
        let docked = frame.maxY >= view.bounds.maxY - 1 && frame.width >= view.bounds.width - 1
        bottom.constant = docked ? -max(0, view.bounds.maxY - frame.minY) : 0
        view.layoutIfNeeded()
    }

    private func open(_ r: Result<URL, Server.Failure>) {
        switch r {
        case .success(let u):
            if u != address { address = u; web.load(URLRequest(url: u)) }
        case .failure(let e):
            let a = UIAlertController(title: "Lantern could not start", message: e.text, preferredStyle: .alert)
            a.addAction(UIAlertAction(title: "OK", style: .default))
            present(a, animated: true)
        }
    }

    /// iOS may have closed the server's socket while the app was away.
    func wake() {
        guard address != nil else { return }
        DispatchQueue.global(qos: .userInitiated).async {
            let r = Server.wake()
            DispatchQueue.main.async { self.open(r) }
        }
    }

    /// Notes are saved a moment after typing stops. This saves what is still waiting.
    func saveBeforeSleep() {
        endSave()
        saving = UIApplication.shared.beginBackgroundTask { [weak self] in self?.endSave() }
        // Not callAsyncJavaScript: its Swift version needs a library that iOS 18 does not have at the linked path.
        web.evaluateJavaScript("Promise.resolve(window.lanternSave?.()).finally(() => webkit.messageHandlers.lantern.postMessage({ saved: true })); 0") { [weak self] _, e in
            if e != nil { self?.endSave() }
        }
    }

    private var saving = UIBackgroundTaskIdentifier.invalid
    private func endSave() {
        if saving != .invalid { UIApplication.shared.endBackgroundTask(saving); saving = .invalid }
    }

    // MARK: requests from the page

    fileprivate func receive(_ m: [String: Any]) {
        if let t = m["theme"] as? String {
            let style: UIUserInterfaceStyle = t == "dark" ? .dark : t == "" ? .unspecified : .light
            if overrideUserInterfaceStyle != style { overrideUserInterfaceStyle = style }
        }
        if m["photos"] != nil { photos = Date() }
        if m["saved"] != nil { endSave() }
        if let t = m["copy"] as? String { UIPasteboard.general.string = t }
        if let t = m["print"] as? String { printPage(t) }
    }

    private func printPage(_ title: String) {
        let p = UIPrintInteractionController.shared, info = UIPrintInfo.printInfo()
        info.jobName = title
        info.outputType = .general
        p.printInfo = info
        p.printFormatter = web.viewPrintFormatter()
        let done: UIPrintInteractionController.CompletionHandler = { [weak self] _, _, _ in
            self?.web.evaluateJavaScript("dispatchEvent(new Event('afterprint'))")
        }
        if traitCollection.userInterfaceIdiom == .pad {
            p.present(from: CGRect(x: view.bounds.midX, y: 60, width: 1, height: 1), in: view, animated: true, completionHandler: done)
        } else {
            p.present(animated: true, completionHandler: done)
        }
    }

    fileprivate func share(_ file: URL) {
        let s = UIActivityViewController(activityItems: [file], applicationActivities: nil)
        s.popoverPresentationController?.sourceView = view
        s.popoverPresentationController?.sourceRect = CGRect(x: view.bounds.midX, y: view.bounds.midY, width: 1, height: 1)
        s.popoverPresentationController?.permittedArrowDirections = []
        s.completionWithItemsHandler = { _, _, _, _ in try? FileManager.default.removeItem(at: file.deletingLastPathComponent()) }
        present(s, animated: true)
    }
}

/// Keeps the page from holding on to the controller.
private final class Messages: NSObject, WKScriptMessageHandler {
    weak var to: ReaderController?
    init(_ to: ReaderController) { self.to = to }
    func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage) {
        if m.frameInfo.isMainFrame, let b = m.body as? [String: Any] { to?.receive(b) }
    }
}

extension ReaderController: WKNavigationDelegate, WKUIDelegate {
    func webView(_ w: WKWebView, decidePolicyFor a: WKNavigationAction, decisionHandler done: @escaping (WKNavigationActionPolicy) -> Void) {
        if a.shouldPerformDownload { return done(.download) }
        guard let u = a.request.url else { return done(.cancel) }
        if u.scheme == "about" || u.scheme == "blob" || (u.host == address?.host && u.port == address?.port) { return done(.allow) }
        if a.navigationType == .linkActivated { UIApplication.shared.open(u) }
        done(.cancel)
    }

    func webView(_ w: WKWebView, decidePolicyFor r: WKNavigationResponse, decisionHandler done: @escaping (WKNavigationResponsePolicy) -> Void) {
        done(r.canShowMIMEType ? .allow : .download)
    }

    func webView(_ w: WKWebView, navigationAction a: WKNavigationAction, didBecome d: WKDownload) { d.delegate = self }
    func webView(_ w: WKWebView, navigationResponse r: WKNavigationResponse, didBecome d: WKDownload) { d.delegate = self }

    /// iOS ends the page's process when memory is short.
    func webViewWebContentProcessDidTerminate(_ w: WKWebView) { address = nil; reopen() }
    func webView(_ w: WKWebView, didFailProvisionalNavigation n: WKNavigation!, withError e: Error) {
        let code = (e as NSError).code
        if (e as NSError).domain == NSURLErrorDomain, code != NSURLErrorCancelled { DispatchQueue.main.asyncAfter(deadline: .now() + 1) { self.address = nil; self.reopen() } }
    }
    private func reopen() {
        DispatchQueue.global(qos: .userInitiated).async {
            let r = Server.wake()
            DispatchQueue.main.async { self.open(r) }
        }
    }

    /// Links to other sites open in the browser.
    func webView(_ w: WKWebView, createWebViewWith c: WKWebViewConfiguration, for a: WKNavigationAction, windowFeatures f: WKWindowFeatures) -> WKWebView? {
        if let u = a.request.url, u.scheme == "https" || u.scheme == "http" { UIApplication.shared.open(u) }
        return nil
    }

    /// Opens Files directly. Bible files have many endings that iOS does not know, so every file can be chosen.
    @available(iOS 18.4, *)
    func webView(_ w: WKWebView, runOpenPanelWith o: WKOpenPanelParameters, initiatedByFrame f: WKFrameInfo, completionHandler done: @escaping @MainActor ([URL]?) -> Void) {
        if Date().timeIntervalSince(photos) < 3 { // a picture for a note comes from the photo library
            photos = .distantPast
            var set = PHPickerConfiguration(); set.filter = .images; set.selectionLimit = 10
            let p = PHPickerViewController(configuration: set)
            p.delegate = self
            picked = done
            return present(p, animated: true)
        }
        let p = UIDocumentPickerViewController(forOpeningContentTypes: [.item], asCopy: true)
        p.allowsMultipleSelection = o.allowsMultipleSelection
        p.delegate = self
        picked = done
        present(p, animated: true)
    }
}

extension ReaderController: PHPickerViewControllerDelegate {
    func picker(_ p: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
        p.dismiss(animated: true)
        let done = picked; picked = nil
        let group = DispatchGroup(), lock = NSLock(); var files: [Int: URL] = [:]
        for (n, r) in results.enumerated() {
            group.enter()
            r.itemProvider.loadFileRepresentation(forTypeIdentifier: UTType.image.identifier) { url, _ in
                defer { group.leave() }
                guard let url else { return } // the file is only there until this returns
                let to = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + "." + url.pathExtension)
                if (try? FileManager.default.copyItem(at: url, to: to)) != nil { lock.lock(); files[n] = to; lock.unlock() }
            }
        }
        group.notify(queue: .main) { done?(files.isEmpty ? nil : files.sorted { $0.key < $1.key }.map(\.value)) }
    }
}

extension ReaderController: UIDocumentPickerDelegate {
    func documentPicker(_ c: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) { picked?(urls); picked = nil }
    func documentPickerWasCancelled(_ c: UIDocumentPickerViewController) { picked?(nil); picked = nil }
}

extension ReaderController: WKDownloadDelegate {
    func download(_ d: WKDownload, decideDestinationUsing r: URLResponse, suggestedFilename name: String, completionHandler done: @escaping (URL?) -> Void) {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let file = dir.appendingPathComponent(name)
        saved[ObjectIdentifier(d)] = file
        done(file)
    }
    func downloadDidFinish(_ d: WKDownload) {
        if let f = saved.removeValue(forKey: ObjectIdentifier(d)) { share(f) }
    }
    func download(_ d: WKDownload, didFailWithError e: Error, resumeData: Data?) {
        saved.removeValue(forKey: ObjectIdentifier(d))
        let a = UIAlertController(title: "The file could not be saved", message: e.localizedDescription, preferredStyle: .alert)
        a.addAction(UIAlertAction(title: "OK", style: .default))
        present(a, animated: true)
    }
}
