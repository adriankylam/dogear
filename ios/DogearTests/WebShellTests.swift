import XCTest
import WebKit
@testable import Dogear

/// The bundled web editor in the app's web view, with no server reachable (like airplane mode):
/// it must start, keep its data in IndexedDB on dogear-app://, and let a page be written.
@MainActor
final class WebShellTests: XCTestCase {
    func js(_ web: WKWebView, _ body: String) async throws -> Any? {
        try await web.callAsyncJavaScript(body, contentWorld: .page)
    }

    func waitFor(_ web: WKWebView, _ condition: String, seconds: Double = 20) async throws -> Bool {
        let end = Date().addingTimeInterval(seconds)
        while Date() < end {
            if (try? await js(web, "return !!(\(condition))")) as? Bool == true { return true }
            try await Task.sleep(nanoseconds: 200_000_000)
        }
        return false
    }

    func testEditorWorksWithNoServer() async throws {
        // Port 9 on localhost: nothing answers, so every /api call fails like it does offline.
        let link = PairLink(server: URL(string: "http://127.0.0.1:9")!, token: "dg1_" + String(repeating: "a", count: 40), name: "Test")
        let session = Session()
        let host = WebHost.shared
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 844))
        window.addSubview(host.webView)
        host.webView.frame = window.bounds
        window.makeKeyAndVisible()
        host.configure(link: link, session: session)

        // The first start of WebKit on a CI simulator can take well over 20 s (its web content
        // process alone took ~10 s in a failed run, and a passing run needed 45 s in all), so the
        // first boot gets a minute; nothing else in this test waits that long.
        let booted = try await waitFor(host.webView, "document.querySelector('#side') && document.documentElement.dataset.shell === 'ios'", seconds: 60)
        XCTAssertTrue(booted, "the bundled web app didn't start")
        let modules = try await js(host.webView, "return typeof document.querySelector('.de-side-body')?.innerHTML")
        XCTAssertEqual(modules as? String, "string")

        let idb = try await js(host.webView, """
            return await new Promise((resolve) => {
              const q = indexedDB.open('dogear-test', 1);
              q.onupgradeneeded = () => q.result.createObjectStore('kv');
              q.onsuccess = () => resolve('ok');
              q.onerror = () => resolve('error: ' + q.error);
            });
            """)
        XCTAssertEqual(idb as? String, "ok", "IndexedDB must work on dogear-app://")

        // Write a page with no server.
        _ = try await js(host.webView, "location.hash = '#/new'; return true")
        let editor = try await waitFor(host.webView, "document.querySelector('.de-title')")
        XCTAssertTrue(editor, "no editor for a new page")
        _ = try await js(host.webView, """
            const t = document.querySelector('.de-title');
            t.focus(); t.textContent = 'Written offline'; t.dispatchEvent(new InputEvent('input', { bubbles: true }));
            return true
            """)
        let queued = try await waitFor(host.webView, "document.querySelector('#status') && /sync|Offline|Not saved/.test(document.querySelector('#status').textContent)")
        XCTAssertTrue(queued, "the change should wait to be sent")
        // The page list picks up a new title after the editor's short save delay, so wait for it
        // rather than reading it at once (a slow simulator showed "Untitled" for a moment).
        let listed = try await waitFor(host.webView, "[...document.querySelectorAll('.de-ti-title')].some(e => e.textContent.includes('Written offline'))", seconds: 10)
        let title = try await js(host.webView, "return [...document.querySelectorAll('.de-ti-title')].map(e => e.textContent).join('|')")
        XCTAssertTrue(listed, "the new page should be in the page list: \(title ?? "nil")")

        // The shared stylesheet falls back to the bundled copy.
        let css = try await js(host.webView, "return getComputedStyle(document.documentElement).getPropertyValue('--mini-accent').trim()")
        XCTAssertFalse((css as? String ?? "").isEmpty, "shared stylesheet not loaded")
    }
}
