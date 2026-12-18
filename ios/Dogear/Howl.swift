import UIKit
import UserNotifications
import WidgetKit

/// Howl alerts (howl.adrianlam.com, Adrian's Pushover-style alert service) on this iPhone.
/// The owner's Dogear signs up for push (Apple's device token goes to Howl through Dogear's
/// /api/app/v1/alerts proxy), plays Howl's sounds (Sounds/*.wav), has an Acknowledge button
/// for emergency alerts, and shows the history in the Alerts tab (#/alerts; on Home if that tab is off).
/// Invited people's devices (cl1_ tokens) don't sign up: Howl is the owner's.
enum Howl {
    static let emergency = "HOWL_EMERGENCY"
    static let linkCategory = "HOWL_LINK"
    static let ackAction = "HOWL_ACK"
    static let openAction = "HOWL_OPEN_URL"

    static var categories: Set<UNNotificationCategory> {
        let ack = UNNotificationAction(identifier: ackAction, title: "Acknowledge", options: [])
        let open = UNNotificationAction(identifier: openAction, title: "Open link", options: [.foreground])
        return [
            UNNotificationCategory(identifier: emergency, actions: [ack, open], intentIdentifiers: [], options: [.customDismissAction]),
            UNNotificationCategory(identifier: linkCategory, actions: [open], intentIdentifiers: [], options: []),
        ]
    }

    /// The build's push environment: TestFlight and App Store builds use production.
    static var apnsEnvironment: String {
        #if DEBUG
        return "sandbox"
        #else
        return "production"
        #endif
    }

    /// Asks for notifications (no prompt if already answered) and for a push token. iOS answers
    /// in AppDelegate.didRegisterForRemoteNotifications, every launch, so Howl always has the
    /// current token.
    @MainActor
    static func register(link: PairLink?) async {
        guard link != nil else { return }
        UNUserNotificationCenter.current().setNotificationCategories(categories)
        let center = UNUserNotificationCenter.current()
        var settings = await center.notificationSettings()
        // Critical Alerts (Apple granted the entitlement): emergency Howl alerts ring through
        // silent mode and Focus. iOS asks about them in a prompt of its own, so phones that
        // already allowed notifications are asked once more, one time only.
        let opts: UNAuthorizationOptions = [.alert, .sound, .badge, .criticalAlert]
        if settings.authorizationStatus == .notDetermined {
            _ = try? await center.requestAuthorization(options: opts)
            UserDefaults.standard.set(true, forKey: "howl.criticalAsked")
            settings = await center.notificationSettings()
        } else if settings.authorizationStatus == .authorized,
                  settings.criticalAlertSetting != .enabled,
                  !UserDefaults.standard.bool(forKey: "howl.criticalAsked") {
            UserDefaults.standard.set(true, forKey: "howl.criticalAsked")
            _ = try? await center.requestAuthorization(options: opts)
            settings = await center.notificationSettings()
        }
        guard settings.authorizationStatus == .authorized || settings.authorizationStatus == .provisional else { return }
        UIApplication.shared.registerForRemoteNotifications()
    }

    static func didRegister(token: Data) async {
        // Anyone signed in: the owner, or someone Adrian added to Howl's People (Howl turns
        // away anyone else, and this tries again next launch).
        guard let link = Keychain.load() else { return }
        let hex = token.map { String(format: "%02x", $0) }.joined()
        if UserDefaults.standard.string(forKey: "howl.token") == hex,
           Date().timeIntervalSince1970 - UserDefaults.standard.double(forKey: "howl.sent") < 86400 { return }
        do {
            _ = try await APIClient(link: link).request("POST", "alerts/devices/ios", json: [
                "token": hex, "name": link.name, "env": apnsEnvironment,
            ])
            UserDefaults.standard.set(hex, forKey: "howl.token")
            UserDefaults.standard.set(Date().timeIntervalSince1970, forKey: "howl.sent")
        } catch {
            // Howl not connected yet, or offline: tried again next launch.
        }
    }

    /// Acknowledges an emergency alert (from the notification's button).
    static func acknowledge(id: Int) async {
        guard let link = Keychain.load() else { return }
        _ = try? await APIClient(link: link).request("POST", "alerts/messages/\(id)/ack", json: ["device": link.name])
    }

    /// Silent pushes: "clear" removes an alert someone acknowledged elsewhere (or that was
    /// cancelled); "glance" refreshes the Howl widget.
    static func handleBackground(_ userInfo: [AnyHashable: Any]) async -> UIBackgroundFetchResult {
        guard let howl = userInfo["howl"] as? [String: Any] else { return .noData }
        // A cleared or acknowledged alert changes the unread count on the icon.
        if let link = Keychain.load() { await Badge.refresh(link: link) }
        if let clear = howl["clear"] as? Int {
            let center = UNUserNotificationCenter.current()
            let ids = await center.deliveredNotifications()
                .filter { (($0.request.content.userInfo["howl"] as? [String: Any])?["id"] as? Int) == clear }
                .map(\.request.identifier)
            center.removeDeliveredNotifications(withIdentifiers: ids)
            return ids.isEmpty ? .noData : .newData
        }
        if howl["glance"] != nil {
            WidgetCenter.shared.reloadTimelines(ofKind: "HowlGlance")
            return .newData
        }
        return .noData
    }

    /// What tapping an alert does: its own button, or open the alert history.
    @MainActor
    static func respond(_ response: UNNotificationResponse, open: (@MainActor (String) -> Void)?) async -> Bool {
        guard let howl = response.notification.request.content.userInfo["howl"] as? [String: Any] else { return false }
        let id = howl["id"] as? Int
        switch response.actionIdentifier {
        case ackAction:
            if let id { await acknowledge(id: id) }
        case openAction:
            if let text = howl["url"] as? String, let url = URL(string: text) { await UIApplication.shared.open(url) }
        default:
            open?(id.map { "#/alerts/\($0)" } ?? "#/alerts")
        }
        return true
    }
}
