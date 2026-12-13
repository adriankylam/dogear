import Foundation
import Security
import UserNotifications

/// The number on Dogear's app icon. The person picks what counts (Settings > App icon badge):
/// to-dos due today or overdue, unread feed articles, unread Howl alerts. The server adds them up
/// (GET /api/app/v1/quick/badge?parts=...). The choice is kept in the shared Keychain group, so
/// the alerts notification extension can set the same number when a push arrives.
enum BadgePart: String, CaseIterable, Identifiable {
    case tasks, feeds, alerts
    var id: String { rawValue }
    var label: String {
        switch self {
        case .tasks: return "To-dos due today or overdue"
        case .feeds: return "Unread articles in Feeds"
        case .alerts: return "Unread Howl alerts"
        }
    }
    /// Feeds are the owner's only (Howl alerts are each person's own).
    var ownerOnly: Bool { self == .feeds }
}

enum Badge {
    private static let service = "com.adrianlam.dogear.badge"
    static let defaultParts: Set<BadgePart> = [.tasks, .alerts]

    private static func base() -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: "parts"]
    }

    static func parts() -> Set<BadgePart> {
        var query = base()
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var out: AnyObject?
        guard SecItemCopyMatching(query as CFDictionary, &out) == errSecSuccess,
              let data = out as? Data, let text = String(data: data, encoding: .utf8) else { return defaultParts }
        return Set(text.split(separator: ",").compactMap { BadgePart(rawValue: String($0)) })
    }

    static func setParts(_ parts: Set<BadgePart>) {
        SecItemDelete(base() as CFDictionary)
        var query = base()
        query[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        query[kSecValueData as String] = Data(parts.map(\.rawValue).sorted().joined(separator: ",").utf8)
        if let group = Keychain.group {
            var shared = query
            shared[kSecAttrAccessGroup as String] = group
            if SecItemAdd(shared as CFDictionary, nil) == errSecSuccess { return }
        }
        SecItemAdd(query as CFDictionary, nil)
    }

    static func query(_ parts: Set<BadgePart>) -> String {
        parts.map(\.rawValue).sorted().joined(separator: ",")
    }

    /// The badge number from the server for the chosen parts (nil when it can't be reached).
    static func total(link: PairLink, parts: Set<BadgePart>? = nil) async -> Int? {
        let want = parts ?? Self.parts()
        if want.isEmpty { return 0 }
        guard let data = try? await APIClient(link: link).request("GET", "quick/badge", query: [
            URLQueryItem(name: "parts", value: query(want)),
            URLQueryItem(name: "tz", value: TimeZone.current.identifier),
        ]), let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return nil }
        return (obj["total"] as? NSNumber)?.intValue
    }

    /// Fetches the number and puts it on the icon. Offline: leaves the icon as it is.
    static func refresh(link: PairLink) async {
        guard let n = await total(link: link) else { return }
        try? await UNUserNotificationCenter.current().setBadgeCount(n)
    }
}
