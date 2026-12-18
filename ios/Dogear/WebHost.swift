import SwiftUI
import WebKit

/// One web view for the whole app, kept alive so the editor's offline data and sync stay warm.
/// It loads the web app bundled in the app (Web/) from dogear-app://localhost, and the scheme
/// handler below sends /api/* to the server with this device's token (the page never sees it).
@MainActor
final class WebHost: NSObject, WKNavigationDelegate, WKScriptMessageHandler {
    static let shared = WebHost()
    static let scheme = "dogear-app"
    static let origin = URL(string: "dogear-app://localhost/")!

    private(set) lazy var webView: WKWebView = makeWebView()
    private let assets = WebAssets()
    weak var session: Session?
    private var loaded = false
    /// The web screen has one to go back to (swipeback.js tells us). While it does, the Notes
    /// tab's native edge swipe is off so the page's own swipe goes back a page first; at the
    /// first screen the native swipe pops back to the page list as usual.
    private var webCanGoBack = false

    /// The web theme to use: "system" follows the iPhone; Light or Dark from the app's Settings.
    static func themeMode() -> String {
        Appearance(rawValue: UserDefaults.standard.string(forKey: Prefs.appearance) ?? "")?.rawValue ?? "system"
    }

    static func themeScript() -> String {
        themeJS(themeMode())
    }

    /// Shared template 1.5+: no saved choice; a forced mode is a short override in
    /// sessionStorage "mini:theme-now"; none means follow the device.
    static func themeJS(_ mode: String) -> String {
        mode == "system"
            ? "try { sessionStorage.removeItem('mini:theme-now'); } catch (e) {}"
            : "try { sessionStorage.setItem('mini:theme-now', '\(mode)'); } catch (e) {}"
    }

    /// Called when Appearance changes in Settings, so the open page follows at once.
    func applyTheme() {
        let mode = Self.themeMode()
        webView.evaluateJavaScript(Self.themeJS(mode) + " try { if (window.MiniTheme) MiniTheme.set('\(mode)'); } catch (e) {}")
    }

    /// Scripts that run before the page's own: it's inside the app, its light or dark, and
    /// anything else the signed-in person needs (the Home button's room, for the owner).
    private func installScripts(extra: String = "") {
        let controller = webView.configuration.userContentController
        // Tell the page it's inside the app before any of its scripts run.
        controller.addUserScript(WKUserScript(
            source: "document.documentElement.dataset.shell = 'ios';" + extra,
            injectionTime: .atDocumentStart, forMainFrameOnly: true))
        // Light or dark comes from the iPhone (or the app's own Appearance setting), never from a
        // choice saved in the web pages.
        controller.addUserScript(WKUserScript(
            source: Self.themeScript(), injectionTime: .atDocumentStart, forMainFrameOnly: true))
    }

    private func makeWebView() -> WKWebView {
        let config = WKWebViewConfiguration()
        config.setURLSchemeHandler(assets, forURLScheme: Self.scheme)
        config.websiteDataStore = .default()
        let controller = WKUserContentController()
        controller.add(self, name: "dogear")
        config.userContentController = controller
        let view = WKWebView(frame: .zero, configuration: config)
        view.navigationDelegate = self
        view.allowsBackForwardNavigationGestures = false
        view.scrollView.contentInsetAdjustmentBehavior = .never
        view.isOpaque = false
        view.backgroundColor = .dogearBackground
        view.underPageBackgroundColor = .dogearBackground
        #if DEBUG
        view.isInspectable = true
        #endif
        assets.onSignedOut = { [weak self] message in
            Task { @MainActor in self?.session?.signOut(reason: message) }
        }
        return view
    }

    /// Starts the editor on first use. The first screen goes in the URL itself: setting
    /// location.hash while the page is still loading is lost, and the editor then opened the
    /// last notes page instead of the task list.
    func configure(link: PairLink, session: Session, route: String? = nil) {
        self.session = session
        assets.link = link
        if !loaded {
            loaded = true
            // The owner has the floating Home button: web screens leave room for it at the top right.
            // Feeds puts its own Home circle in its header (fabFeeds), so the floating one doesn't
            // cover the top of the Feeds scroll bar (Adrian, 18 Dec).
            let fab = link.token.hasPrefix("dg1_") ? "document.documentElement.dataset.fab = 'home'; document.documentElement.dataset.fabFeeds = '1'; document.documentElement.dataset.homeInline = '1';" : "delete document.documentElement.dataset.fab;"
            webView.configuration.userContentController.removeAllUserScripts()
            installScripts(extra: fab)
            webView.load(URLRequest(url: Self.url(for: route)))
        }
    }

    static func url(for route: String?) -> URL {
        guard let route, !route.isEmpty else { return origin }
        let hash = route.hasPrefix("#") ? route : "#/p/\(route)"
        return URL(string: hash, relativeTo: origin)!.absoluteURL
    }

    /// Shows a page (by id) or a route such as "#/tasks" in the editor.
    func show(route: String) {
        let hash = route.hasPrefix("#") ? route : "#/p/\(route)"
        // Still loading: load straight to the route rather than racing the page's own start.
        if webView.isLoading, webView.url?.fragment == String(hash.dropFirst()) { return }
        if webView.url == nil || webView.isLoading { webView.load(URLRequest(url: Self.url(for: route))); return }
        // A screen opened from the app (a tab, the page list) starts a new back stack.
        let h = Self.jsString(hash)
        webView.evaluateJavaScript("try { window.dogearNav && dogearNav.fresh(\(h)); } catch (e) {} location.hash = \(h)")
    }

    /// Turns the native swipe-back of the navigation stack holding the web view off while the
    /// web screen has its own back (see webCanGoBack). Called again when the web view moves.
    func applyNativeBack() {
        var responder: UIResponder? = webView
        while let r = responder, !(r is UIViewController) { responder = r.next }
        guard let nav = (responder as? UIViewController)?.navigationController else { return }
        nav.interactivePopGestureRecognizer?.isEnabled = !webCanGoBack
    }

    /// Fetches task changes now, so a task added by the native New task sheet shows in
    /// My tasks at once (the page otherwise syncs once a minute).
    func refreshTasks() {
        guard loaded, !webView.isLoading else { return }
        webView.evaluateJavaScript("window.dogearSyncTasks && window.dogearSyncTasks()")
    }

    /// Clears the bundled page's stored notes and starts fresh (after signing out).
    func reset() {
        assets.link = nil
        loaded = false
        WKWebsiteDataStore.default().removeData(
            ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(), modifiedSince: .distantPast) {}
        webView.loadHTMLString("", baseURL: nil)
    }

    /// Removes the editor's offline copy on this iPhone and starts it again (stays linked).
    func clearOffline() async {
        await WKWebsiteDataStore.default().removeData(
            ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(), modifiedSince: .distantPast)
        if loaded { webView.load(URLRequest(url: Self.origin)) }
    }

    static func jsString(_ s: String) -> String {
        let data = try? JSONSerialization.data(withJSONObject: [s])
        let arr = data.flatMap { String(data: $0, encoding: .utf8) } ?? "[\"\"]"
        return String(arr.dropFirst().dropLast())
    }

    // Links to other sites open in Safari; the editor itself stays on dogear-app://.
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
        guard let url = action.request.url else { return .cancel }
        if url.scheme == Self.scheme || url.scheme == "about" { return .allow }
        if action.targetFrame?.isMainFrame == false { return .cancel }
        if ["http", "https", "mailto", "tel"].contains(url.scheme ?? "") {
            await UIApplication.shared.open(url)
        }
        return .cancel
    }

    // Messages from the page: window.webkit.messageHandlers.dogear.postMessage({ type: ... })
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let body = message.body as? [String: Any], let type = body["type"] as? String else { return }
        switch type {
        case "signout":
            session?.signOut(reason: nil)
        case "haptic":
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
        case "home":
            TabState.shared.openHome()
        case "nav":
            webCanGoBack = (body["back"] as? Bool) ?? false
            applyNativeBack()
        default:
            break
        }
    }
}

/// The editor screen: the shared web view, full screen. There is one web view, so the screen
/// that is showing (its tab is the selected one) holds it; switching tabs moves it across.
struct EditorView: UIViewRepresentable {
    let route: String?
    var tab: AppTab = .browse
    @EnvironmentObject var session: Session
    @ObservedObject private var tabs = TabState.shared

    func makeUIView(context: Context) -> UIView {
        let host = UIView()
        host.backgroundColor = .dogearBackground
        return host
    }

    func updateUIView(_ host: UIView, context: Context) {
        guard let link = session.link else { return }
        let active = tabs.showing == tab
        defer { context.coordinator.active = active }
        guard active else { return }
        let web = WebHost.shared
        web.configure(link: link, session: session, route: route)
        // Coming back to this tab: show its screen again (another tab may have moved the editor on).
        if !context.coordinator.active { context.coordinator.shown = nil }
        if web.webView.superview !== host {
            web.webView.removeFromSuperview()
            web.webView.translatesAutoresizingMaskIntoConstraints = false
            host.addSubview(web.webView)
            NSLayoutConstraint.activate([
                web.webView.leadingAnchor.constraint(equalTo: host.leadingAnchor),
                web.webView.trailingAnchor.constraint(equalTo: host.trailingAnchor),
                web.webView.topAnchor.constraint(equalTo: host.topAnchor),
                web.webView.bottomAnchor.constraint(equalTo: host.bottomAnchor),
            ])
            // Once it's in the new screen's view controller, set that stack's swipe-back.
            DispatchQueue.main.async { web.applyNativeBack() }
        }
        if let route, context.coordinator.shown != route {
            context.coordinator.shown = route
            web.show(route: route)
        }
    }

    func makeCoordinator() -> Coordinator { Coordinator() }
    final class Coordinator { var shown: String?; var active = false }
}

/// Serves the bundled web app, the shared stylesheet (live, with an offline copy) and proxies
/// /api/* to the server with the device token.
final class WebAssets: NSObject, @preconcurrency WKURLSchemeHandler, @unchecked Sendable {
    var link: PairLink? {
        get { lock.withLock { _link } }
        set { lock.withLock { _link = newValue } }
    }
    var onSignedOut: ((String) -> Void)?

    private var _link: PairLink?
    private let lock = NSLock()
    private var running = Set<ObjectIdentifier>()
    private let root = Bundle.main.resourceURL!.appendingPathComponent("Web")
    static let liveStylesheet = URL(string: "https://adrianlam.com/shared/1/mini.css")!

    // The same policy as the website (public/_headers), for pages served from the app.
    static let csp = "default-src 'none'; script-src 'self'; style-src 'self'; style-src-attr 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; worker-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'"

    static let types: [String: String] = [
        "html": "text/html; charset=utf-8", "js": "text/javascript; charset=utf-8", "css": "text/css; charset=utf-8",
        "svg": "image/svg+xml", "png": "image/png", "ico": "image/x-icon", "json": "application/json",
        "webmanifest": "application/manifest+json", "txt": "text/plain; charset=utf-8",
    ]

    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        lock.withLock { _ = running.insert(ObjectIdentifier(task)) }
        let url = task.request.url!
        let path = url.path.isEmpty ? "/" : url.path
        if path.hasPrefix("/api/") { return proxy(task, path: path, query: url.query) }
        if path == "/shared/mini.css" { return stylesheet(task) }
        serveFile(task, path: path)
    }

    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {
        lock.withLock { _ = running.remove(ObjectIdentifier(task)) }
    }

    private func isRunning(_ task: WKURLSchemeTask) -> Bool {
        lock.withLock { running.contains(ObjectIdentifier(task)) }
    }

    private func finish(_ task: WKURLSchemeTask, status: Int, headers: [String: String], body: Data) {
        DispatchQueue.main.async {
            guard self.isRunning(task) else { return }
            let res = HTTPURLResponse(url: task.request.url!, statusCode: status, httpVersion: "HTTP/1.1", headerFields: headers)!
            task.didReceive(res)
            task.didReceive(body)
            task.didFinish()
            self.lock.withLock { _ = self.running.remove(ObjectIdentifier(task)) }
        }
    }

    private func fail(_ task: WKURLSchemeTask, _ error: Error) {
        DispatchQueue.main.async {
            guard self.isRunning(task) else { return }
            task.didFailWithError(error)
            self.lock.withLock { _ = self.running.remove(ObjectIdentifier(task)) }
        }
    }

    private func serveFile(_ task: WKURLSchemeTask, path: String) {
        var rel = path.hasSuffix("/") ? path + "index.html" : path
        rel = String(rel.drop(while: { $0 == "/" }))
        let file = root.appendingPathComponent(rel).standardizedFileURL
        guard file.path.hasPrefix(root.standardizedFileURL.path), let data = try? Data(contentsOf: file) else {
            return finish(task, status: 404, headers: ["Content-Type": "text/plain"], body: Data("Not found".utf8))
        }
        var headers = ["Content-Type": Self.types[file.pathExtension.lowercased()] ?? "application/octet-stream",
                       "Cache-Control": "no-cache", "X-Content-Type-Options": "nosniff"]
        if file.pathExtension == "html" { headers["Content-Security-Policy"] = Self.csp }
        finish(task, status: 200, headers: headers, body: data)
    }

    /// The shared stylesheet. The last copy (or the bundled one) is served at once, so the editor
    /// never waits on the network to start (the page's scripts wait for this file); the live copy
    /// is then fetched in the background and used from the next start, like the website's updates.
    private func stylesheet(_ task: WKURLSchemeTask) {
        let headers = ["Content-Type": "text/css; charset=utf-8"]
        let kept = (try? Data(contentsOf: Self.keptStylesheet)) ?? (try? Data(contentsOf: root.appendingPathComponent("shared/mini.css"))) ?? Data()
        finish(task, status: 200, headers: headers, body: kept)
        Self.refreshStylesheet()
    }

    static let keptStylesheet = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent("mini.css")
    private static let refreshLock = NSLock()
    nonisolated(unsafe) private static var lastRefresh = Date.distantPast

    /// At most once an hour.
    static func refreshStylesheet() {
        let due: Bool = refreshLock.withLock {
            guard Date().timeIntervalSince(lastRefresh) > 3600 else { return false }
            lastRefresh = Date()
            return true
        }
        guard due else { return }
        var req = URLRequest(url: liveStylesheet)
        req.timeoutInterval = 15
        URLSession.shared.dataTask(with: req) { data, res, _ in
            guard let data, (res as? HTTPURLResponse)?.statusCode == 200, !data.isEmpty,
                  String(data: data.prefix(2048), encoding: .utf8)?.contains("<html") != true else { return }
            try? data.write(to: keptStylesheet, options: .atomic)
        }.resume()
    }

    private static let forwardRequestHeaders = ["Content-Type", "Accept", "X-Dogear", "If-None-Match"]
    private static let forwardResponseHeaders = ["Content-Type", "Cache-Control", "Content-Disposition", "ETag", "Retry-After", "Content-Security-Policy", "X-Content-Type-Options"]

    /// /api/v1/* goes to /api/app/v1/* with the device token; /api/public/* goes as it is.
    private func proxy(_ task: WKURLSchemeTask, path: String, query: String?) {
        guard let link else {
            return finish(task, status: 401, headers: ["Content-Type": "application/json"],
                          body: Data(#"{"error":{"code":"device_signin","message":"This device isn't linked yet"}}"#.utf8))
        }
        let serverPath: String
        if path.hasPrefix("/api/v1/") { serverPath = "/api/app/v1/" + path.dropFirst("/api/v1/".count) }
        else if path.hasPrefix("/api/public/") { serverPath = path }
        else { return finish(task, status: 404, headers: ["Content-Type": "application/json"], body: Data(#"{"error":{"code":"not_found","message":"Not found"}}"#.utf8)) }

        var parts = URLComponents(url: link.server, resolvingAgainstBaseURL: false)!
        parts.percentEncodedPath = serverPath
        parts.percentEncodedQuery = query
        var req = URLRequest(url: parts.url!)
        let original = task.request
        req.httpMethod = original.httpMethod ?? "GET"
        for name in Self.forwardRequestHeaders {
            if let v = original.value(forHTTPHeaderField: name) { req.setValue(v, forHTTPHeaderField: name) }
        }
        if serverPath.hasPrefix("/api/app/") { req.setValue("Bearer \(link.token)", forHTTPHeaderField: "Authorization") }
        req.httpBody = original.httpBody ?? original.httpBodyStream.map(Self.readAll)
        req.timeoutInterval = 30

        URLSession.shared.dataTask(with: req) { data, res, error in
            if let error { return self.fail(task, error) }
            guard let http = res as? HTTPURLResponse else { return self.fail(task, URLError(.badServerResponse)) }
            var headers: [String: String] = [:]
            for name in Self.forwardResponseHeaders {
                if let v = http.value(forHTTPHeaderField: name) { headers[name] = v }
            }
            let body = data ?? Data()
            if http.statusCode == 401, let err = try? JSONDecoder().decode(APIError.self, from: body), err.error.code == "device_signin" {
                self.onSignedOut?(err.error.message ?? "This device was removed.")
            }
            self.finish(task, status: http.statusCode, headers: headers, body: body)
        }.resume()
    }

    private static func readAll(_ stream: InputStream) -> Data {
        var data = Data()
        stream.open()
        defer { stream.close() }
        var buffer = [UInt8](repeating: 0, count: 64 * 1024)
        while stream.hasBytesAvailable {
            let n = stream.read(&buffer, maxLength: buffer.count)
            if n <= 0 { break }
            data.append(buffer, count: n)
        }
        return data
    }
}

extension UIColor {
    /// The app's page colour: white, and in dark mode Reeder's dark grey (#1E1E1E), not black.
    /// The web pages use the same values (--ios-bg in app.css).
    static let dogearBackground = UIColor { $0.userInterfaceStyle == .dark ? UIColor(red: 30 / 255, green: 30 / 255, blue: 30 / 255, alpha: 1) : .white }
    // The web tabs' shared colours (adrianlam.com/shared/1/mini.css --mini-*), so native screens match them.
    static let miniSurface = UIColor { $0.userInterfaceStyle == .dark ? UIColor(red: 26 / 255, green: 30 / 255, blue: 37 / 255, alpha: 1) : .white }
    static let miniLine = UIColor { $0.userInterfaceStyle == .dark ? UIColor(red: 47 / 255, green: 54 / 255, blue: 64 / 255, alpha: 1) : UIColor(red: 217 / 255, green: 222 / 255, blue: 229 / 255, alpha: 1) }
    static let miniText = UIColor { $0.userInterfaceStyle == .dark ? UIColor(red: 230 / 255, green: 232 / 255, blue: 235 / 255, alpha: 1) : UIColor(red: 31 / 255, green: 41 / 255, blue: 51 / 255, alpha: 1) }
    static let miniMuted = UIColor { $0.userInterfaceStyle == .dark ? UIColor(red: 154 / 255, green: 161 / 255, blue: 173 / 255, alpha: 1) : UIColor(red: 91 / 255, green: 98 / 255, blue: 112 / 255, alpha: 1) }
}
