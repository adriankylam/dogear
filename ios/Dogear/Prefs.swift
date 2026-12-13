import SwiftUI
import LocalAuthentication
import UIKit

/// Choices kept on this iPhone (UserDefaults). The editor's own settings (font, width, offline
/// copy) live in the editor and are opened from Settings > Editor settings.
enum Prefs {
    static let appearance = "appearance"
    static let start = "startScreen"
    static let space = "space"
    static let reminders = "remindersOn"
    static let lock = "lockOn"
    static let lockDelay = "lockDelay"
    static let lastPage = "lastPage"
    static let tabOrder = "tabOrder"

    /// Reminders are on unless turned off.
    static var remindersOn: Bool {
        UserDefaults.standard.object(forKey: reminders) as? Bool ?? true
    }
}

enum Appearance: String, CaseIterable, Identifiable {
    case system, light, dark
    var id: String { rawValue }
    var label: String {
        switch self {
        case .system: return "Match iPhone"
        case .light: return "Light"
        case .dark: return "Dark"
        }
    }
    var scheme: ColorScheme? {
        switch self {
        case .system: return nil
        case .light: return .light
        case .dark: return .dark
        }
    }
    var uiStyle: UIUserInterfaceStyle {
        switch self {
        case .system: return .unspecified
        case .light: return .light
        case .dark: return .dark
        }
    }
}

enum StartScreen: String, CaseIterable, Identifiable {
    // Tasks come first: the app opens on the main task list unless changed in Settings.
    // (The stored value stays "today" so earlier choices keep working.)
    case today, home, inbox, feeds, shop, pages, last
    static let standard = StartScreen.today
    var id: String { rawValue }
    var label: String {
        switch self {
        case .pages: return "Notes (page list)"
        case .today: return "My tasks (main list)"
        case .home: return "Home (dashboard)"
        case .inbox: return "Task inbox"
        case .feeds: return "Feeds"
        case .shop: return "Shopping"
        case .last: return "Last page I had open"
        }
    }
    /// What to open on start, or nil to stay on the page list.
    var route: String? {
        switch self {
        case .pages: return nil
        case .today: return "#/tasks"
        case .home: return "#/home"
        case .inbox: return "#/tasks/inbox"
        case .feeds: return "#/feeds"
        case .shop: return "#/shop"
        case .last:
            let id = UserDefaults.standard.string(forKey: Prefs.lastPage) ?? ""
            return id.isEmpty ? nil : id
        }
    }
}

enum LockDelay: Int, CaseIterable, Identifiable {
    case now = 0, oneMinute = 60, fiveMinutes = 300, fifteenMinutes = 900, hour = 3600,
         fourHours = 14400, eightHours = 28800, day = 86400, week = 604800
    var id: Int { rawValue }
    var label: String {
        switch self {
        case .now: return "Straight away"
        case .oneMinute: return "After 1 minute"
        case .fiveMinutes: return "After 5 minutes"
        case .fifteenMinutes: return "After 15 minutes"
        case .hour: return "After 1 hour"
        case .fourHours: return "After 4 hours"
        case .eightHours: return "After 8 hours"
        case .day: return "After 1 day"
        case .week: return "After 1 week"
        }
    }
}

/// Face ID (or the iPhone passcode) before the app shows anything, when the lock is on.
@MainActor
final class AppLock: ObservableObject {
    static let shared = AppLock()
    @Published private(set) var locked: Bool
    @Published var problem: String?
    private var leftAt: Date?
    private var checking = false

    init() {
        locked = UserDefaults.standard.bool(forKey: Prefs.lock)
    }

    /// "Face ID", "Touch ID" or "Passcode", for labels.
    static var methodName: String {
        let ctx = LAContext()
        _ = ctx.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: nil)
        switch ctx.biometryType {
        case .faceID: return "Face ID"
        case .touchID: return "Touch ID"
        default: return "Passcode"
        }
    }

    static var available: Bool {
        LAContext().canEvaluatePolicy(.deviceOwnerAuthentication, error: nil)
    }

    func wentToBackground() {
        if leftAt == nil { leftAt = Date() }
    }

    func cameBack() {
        defer { leftAt = nil }
        guard UserDefaults.standard.bool(forKey: Prefs.lock), let leftAt else { return }
        let delay = Double(UserDefaults.standard.integer(forKey: Prefs.lockDelay))
        if Date().timeIntervalSince(leftAt) >= delay { locked = true }
    }

    func unlock() async {
        guard locked, !checking else { return }
        checking = true
        defer { checking = false }
        let ctx = LAContext()
        ctx.localizedCancelTitle = "Not now"
        do {
            let ok = try await ctx.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: "Unlock your notes")
            if ok { locked = false; problem = nil }
        } catch {
            problem = (error as? LAError)?.code == .userCancel || (error as? LAError)?.code == .appCancel
                ? nil : error.localizedDescription
        }
    }

    /// Turning the lock on asks once, so it can't lock you out of a phone with no passcode.
    func turnOn() async -> Bool {
        let ctx = LAContext()
        do {
            return try await ctx.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: "Turn on the app lock")
        } catch {
            problem = error.localizedDescription
            return false
        }
    }
}

struct LockView: View {
    @ObservedObject var lock: AppLock

    var body: some View {
        VStack(spacing: 18) {
            Image("Logo").resizable().scaledToFit().frame(width: 72, height: 72)
            Text("Dogear is locked").font(.title3.weight(.semibold))
            Button {
                Task { await lock.unlock() }
            } label: {
                Label("Unlock with \(AppLock.methodName)", systemImage: AppLock.methodName == "Face ID" ? "faceid" : "lock.open")
                    .frame(maxWidth: 260)
            }
            .buttonStyle(.borderedProminent)
            .controlSize(.large)
            if let problem = lock.problem {
                Text(problem).font(.footnote).foregroundStyle(.secondary).multilineTextAlignment(.center)
            }
        }
        .padding(32)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color(uiColor: .systemBackground))
        .task { await lock.unlock() }
    }
}

/// Home Screen quick actions (press and hold the app icon). Kept here until the page list is
/// ready to act on them, so they work from a cold start too.
@MainActor
final class QuickActions: ObservableObject {
    static let shared = QuickActions()
    @Published var pending: String?

    static let note = "com.adrianlam.dogear.note"
    static let task = "com.adrianlam.dogear.task"
    static let today = "com.adrianlam.dogear.today"

    func handle(_ item: UIApplicationShortcutItem) {
        pending = item.type
    }
}

final class AppDelegate: NSObject, UIApplicationDelegate {
    func application(_ application: UIApplication, configurationForConnecting connectingSceneSession: UISceneSession,
                     options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        if let item = options.shortcutItem {
            Task { @MainActor in QuickActions.shared.handle(item) }
        }
        let config = UISceneConfiguration(name: nil, sessionRole: connectingSceneSession.role)
        config.delegateClass = SceneDelegate.self
        return config
    }

    // Howl alerts: iOS hands over the push token (Howl.register asks for it on each launch).
    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        Task { await Howl.didRegister(token: deviceToken) }
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {}

    // Silent Howl pushes: clear an acknowledged alert, refresh the glance widget.
    func application(_ application: UIApplication, didReceiveRemoteNotification userInfo: [AnyHashable: Any]) async -> UIBackgroundFetchResult {
        await Howl.handleBackground(userInfo)
    }
}

final class SceneDelegate: NSObject, UIWindowSceneDelegate {
    func windowScene(_ windowScene: UIWindowScene, performActionFor shortcutItem: UIApplicationShortcutItem,
                     completionHandler: @escaping (Bool) -> Void) {
        Task { @MainActor in QuickActions.shared.handle(shortcutItem) }
        completionHandler(true)
    }
}
