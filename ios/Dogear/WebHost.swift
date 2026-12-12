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

    private func makeWebView() -> WKWebView {
        let config = WKWebViewConfiguration()
        config.setURLSchemeHandler(assets, forURLScheme: Self.scheme)
        config.websiteDataStore = .default()
        let controller = WKUserContentController()
        // Tell the page it's inside the app before any of its scripts run.
        controller.addUserScript(WKUserScript(
            source: "document.documentElement.dataset.shell = 'ios';",
            injectionTime: .atDocumentStart, forMainFrameOnly: true))
        controller.add(self, name: "dogear")
        config.userContentController = controller
        let view = WKWebView(frame: .zero, configuration: config)
        view.navigationDelegate = self
        view.allowsBackForwardNavigationGestures = false
        view.scrollView.contentInsetAdjustmentBehavior = .never
        view.isOpaque = false
        view.backgroundColor = .systemBackground
        #if DEBUG
        view.isInspectable = true
        #endif
        assets.onSignedOut = { [weak self] message in
            Task { @MainActor in self?.session?.signOut(reason: message) }
        }
        return view
    }

    func configure(link: PairLink, session: Session) {
        self.session = session
        assets.link = link
        if !loaded {
            loaded = true
            webView.load(URLRequest(url: Self.origin))
        }
    }

    /// Shows a page (by id) or a route such as "#/tasks/today" in the editor.
    func show(route: String) {
        let hash = route.hasPrefix("#") ? route : "#/p/\(route)"
        if webView.url == nil { webView.load(URLRequest(url: URL(string: hash, relativeTo: Self.origin)!)); return }
        webView.evaluateJavaScript("location.hash = \(Self.jsString(hash))")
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
        default:
            break
        }
    }
}

/// The editor screen: the shared web view, full screen.
struct EditorView: UIViewRepresentable {
    let route: String?
    @EnvironmentObject var session: Session

    func makeUIView(context: Context) -> UIView {
        let host = UIView()
        host.backgroundColor = .systemBackground
        return host
    }

    func updateUIView(_ host: UIView, context: Context) {
        guard let link = session.link else { return }
        let web = WebHost.shared
        web.configure(link: link, session: session)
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
        }
        if let route, context.coordinator.shown != route {
            context.coordinator.shown = route
            web.show(route: route)
        }
    }

    func makeCoordinator() -> Coordinator { Coordinator() }
    final class Coordinator { var shown: String? }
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

    /// The live shared stylesheet, so the app picks up style changes like the website does.
    /// The last copy is kept for offline use; the bundled copy is the first-run fallback.
    private func stylesheet(_ task: WKURLSchemeTask) {
        let cached = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent("mini.css")
        var req = URLRequest(url: Self.liveStylesheet)
        req.timeoutInterval = 4
        URLSession.shared.dataTask(with: req) { data, res, _ in
            let headers = ["Content-Type": "text/css; charset=utf-8"]
            if let data, (res as? HTTPURLResponse)?.statusCode == 200, !data.isEmpty {
                try? data.write(to: cached, options: .atomic)
                return self.finish(task, status: 200, headers: headers, body: data)
            }
            let fallback = (try? Data(contentsOf: cached)) ?? (try? Data(contentsOf: self.root.appendingPathComponent("shared/mini.css"))) ?? Data()
            self.finish(task, status: 200, headers: headers, body: fallback)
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
