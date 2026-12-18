import Foundation
import Security

@MainActor
final class Session: ObservableObject {
    @Published private(set) var link: PairLink?
    /// Set when the server says this device was removed, so the pairing screen can say why.
    @Published var notice: String?
    /// A page id or a route ("#/tasks") to open in the editor (from a reminder or a link).
    @Published var openRoute: String?

    init() {
        link = Keychain.load()
        // Older versions kept the link where only the app could read it; the widget and the
        // share sheet need it too.
        Keychain.shareIfNeeded()
        // App Store screenshots (.github/workflows/screenshots.yml) start the app with
        // -dogearPair <link code> and -dogearOpen <route or page id>, so no taps are needed.
        // Only launch arguments (simctl or Xcode) set these; nothing is stored for them.
        if let code = Session.argument("-dogearPair"), let parsed = PairLink.parse(code) {
            Keychain.save(parsed)
            link = parsed
        }
        openRoute = Session.argument("-dogearOpen")
    }

    private static func argument(_ name: String) -> String? {
        let args = ProcessInfo.processInfo.arguments
        guard let i = args.firstIndex(of: name), i + 1 < args.count else { return nil }
        return args[i + 1]
    }

    @discardableResult
    func pair(with text: String) -> Bool {
        guard let parsed = PairLink.parse(text) else { return false }
        Keychain.save(parsed)
        notice = nil
        link = parsed
        Task {
            if await Reminders.askPermission() { await Reminders.refresh(link: parsed) }
        }
        return true
    }

    /// dogear://pair?... links this iPhone; dogear://tasks (from the widget) opens the task list;
    /// dogear://home (the train and weather widget) opens Home.
    func open(url: URL) {
        switch url.host {
        case "pair": pair(with: url.absoluteString)
        case "tasks": openRoute = "#/tasks"
        case "alerts": openRoute = "#/alerts"
        case "home": openRoute = "#/home"
        default: break
        }
    }

    /// Forgets the link on this device. Notes stay on the server; the web copy's offline data is cleared.
    func signOut(reason: String? = nil) {
        Keychain.delete()
        PageCache.clear()
        Reminders.clear()
        WebHost.shared.reset()
        notice = reason
        link = nil
    }
}
