import UserNotifications

/// Sets the app icon number and adds a Howl alert's picture before iOS shows it. The picture link
/// (https://howl.adrianlam.com/i/<id>.<key>) is unguessable and needs no sign-in.
final class NotificationService: UNNotificationServiceExtension {
    private var handler: ((UNNotificationContent) -> Void)?
    private var content: UNMutableNotificationContent?

    override func didReceive(_ request: UNNotificationRequest, withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void) {
        handler = contentHandler
        let content = (request.content.mutableCopy() as? UNMutableNotificationContent) ?? UNMutableNotificationContent()
        self.content = content
        let howl = request.content.userInfo["howl"] as? [String: Any]
        Task {
            // The app icon number (Settings > App icon badge). Offline: leave the icon as it is.
            if let link = Keychain.load(), let total = await Badge.total(link: link) {
                content.badge = NSNumber(value: total)
            }
            if let text = howl?["image"] as? String, let url = URL(string: text), url.scheme == "https" {
                await Self.attachPicture(url, to: content)
            }
            contentHandler(content)
        }
    }

    private static func attachPicture(_ url: URL, to content: UNMutableNotificationContent) async {
        guard let (file, response) = try? await URLSession.shared.download(from: url),
              let type = (response as? HTTPURLResponse)?.value(forHTTPHeaderField: "Content-Type") else { return }
        let ext = type.contains("png") ? "png" : type.contains("gif") ? "gif" : type.contains("webp") ? "webp" : "jpg"
        let dest = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + "." + ext)
        do {
            try FileManager.default.moveItem(at: file, to: dest)
            content.attachments = [try UNNotificationAttachment(identifier: "picture", url: dest)]
        } catch {}
    }

    /// Out of time: show the alert without its picture.
    override func serviceExtensionTimeWillExpire() {
        if let handler, let content { handler(content) }
    }
}
