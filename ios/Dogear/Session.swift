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

    /// dogear://pair?... links this iPhone; dogear://tasks (from the widget) opens the task list.
    func open(url: URL) {
        switch url.host {
        case "pair": pair(with: url.absoluteString)
        case "tasks": openRoute = "#/tasks"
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
