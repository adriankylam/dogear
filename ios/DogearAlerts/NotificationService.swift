import UserNotifications

/// Adds a Howl alert's picture to its notification before iOS shows it. The picture link
/// (https://howl.adrianlam.com/i/<id>.<key>) is unguessable and needs no sign-in.
final class NotificationService: UNNotificationServiceExtension {
    private var handler: ((UNNotificationContent) -> Void)?
    private var content: UNMutableNotificationContent?

    override func didReceive(_ request: UNNotificationRequest, withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void) {
        handler = contentHandler
        let content = (request.content.mutableCopy() as? UNMutableNotificationContent) ?? UNMutableNotificationContent()
        self.content = content
        guard let howl = request.content.userInfo["howl"] as? [String: Any],
              let text = howl["image"] as? String, let url = URL(string: text), url.scheme == "https" else {
            contentHandler(content); return
        }
        let task = URLSession.shared.downloadTask(with: url) { file, response, _ in
            defer { contentHandler(content) }
            guard let file, let type = (response as? HTTPURLResponse)?.value(forHTTPHeaderField: "Content-Type") else { return }
            let ext = type.contains("png") ? "png" : type.contains("gif") ? "gif" : type.contains("webp") ? "webp" : "jpg"
            let dest = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + "." + ext)
            do {
                try FileManager.default.moveItem(at: file, to: dest)
                content.attachments = [try UNNotificationAttachment(identifier: "picture", url: dest)]
            } catch {}
        }
        task.resume()
    }

    /// Out of time: show the alert without its picture.
    override func serviceExtensionTimeWillExpire() {
        if let handler, let content { handler(content) }
    }
}
