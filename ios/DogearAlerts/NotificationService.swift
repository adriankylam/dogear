import Intents
import UIKit
import UserNotifications

/// Sets the app icon number and adds a Howl alert's picture before iOS shows it. The picture link
/// (https://howl.adrianlam.com/i/<id>.<key>) is unguessable and needs no sign-in.
///
/// When Howl names the sending app, the alert becomes a communication notification, like
/// Pushover's: the app's icon (Home Assistant, Sonarr…) is the big picture, and Dogear's icon
/// sits small in its corner. That needs the Communication Notifications capability; without it
/// iOS shows the plain banner.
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
            if let app = howl?["app"] as? [String: Any], let styled = await Self.asFromApp(app, content: content) {
                self.content = nil
                contentHandler(styled)
                return
            }
            contentHandler(content)
        }
    }

    // MARK: - The sending app's icon

    /// The alert, restyled as a message from the app. Nil when iOS won't (no capability).
    private static func asFromApp(_ app: [String: Any], content: UNMutableNotificationContent) async -> UNNotificationContent? {
        guard let id = app["id"] as? String, let name = app["name"] as? String, !name.isEmpty else { return nil }
        var picture: Data?
        if let text = app["icon"] as? String, let url = URL(string: text), url.scheme == "https" {
            picture = try? await URLSession.shared.data(from: url).0
        }
        if picture == nil { picture = drawIcon(emoji: app["emoji"] as? String, name: name) }
        let image = picture.map { INImage(imageData: $0) }

        // The banner's bold line is the app's name (the sender); the alert's own title, when it
        // has one that differs, moves to the line under it.
        if !content.title.isEmpty, content.title != name { content.subtitle = content.title }
        else if content.subtitle == name { content.subtitle = "" }

        let sender = INPerson(
            personHandle: INPersonHandle(value: "howl-app-\(id)", type: .unknown),
            nameComponents: nil, displayName: name, image: image,
            contactIdentifier: nil, customIdentifier: "howl-app-\(id)")
        let intent = INSendMessageIntent(
            recipients: nil, outgoingMessageType: .outgoingMessageText, content: content.body,
            speakableGroupName: nil, conversationIdentifier: "howl-app-\(id)", serviceName: nil,
            sender: sender, attachments: nil)
        if let image { intent.setImage(image, forParameterNamed: \.sender) }
        let interaction = INInteraction(intent: intent, response: nil)
        interaction.direction = .incoming
        try? await interaction.donate()
        return try? content.updating(from: intent)
    }

    /// An emoji icon (or the app's first letter) on a light square, for apps without a picture.
    private static func drawIcon(emoji: String?, name: String) -> Data? {
        let size = CGSize(width: 120, height: 120)
        let format = UIGraphicsImageRendererFormat()
        format.scale = 2
        let picture = UIGraphicsImageRenderer(size: size, format: format).image { _ in
            let rect = CGRect(origin: .zero, size: size)
            let isEmoji = !(emoji ?? "").isEmpty
            (isEmoji ? UIColor(red: 0.96, green: 0.95, blue: 0.93, alpha: 1) : UIColor(red: 0.86, green: 0.15, blue: 0.15, alpha: 1)).setFill()
            UIBezierPath(rect: rect).fill()
            let text = isEmoji ? emoji! : String(name.prefix(1)).uppercased()
            let font = UIFont.systemFont(ofSize: isEmoji ? 72 : 64, weight: .semibold)
            let attrs: [NSAttributedString.Key: Any] = [.font: font, .foregroundColor: UIColor.white]
            let box = (text as NSString).size(withAttributes: attrs)
            (text as NSString).draw(at: CGPoint(x: (size.width - box.width) / 2, y: (size.height - box.height) / 2), withAttributes: attrs)
        }
        return picture.pngData()
    }

    // MARK: - Pictures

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
