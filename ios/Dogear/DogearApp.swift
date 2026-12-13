import SwiftUI
import UserNotifications
import WidgetKit

@main
struct DogearApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var appDelegate
    @StateObject private var session = Session()
    @StateObject private var lock = AppLock.shared
    @AppStorage(Prefs.appearance) private var appearance = Appearance.system.rawValue
    @Environment(\.scenePhase) private var phase

    init() {
        Reminders.registerBackground()
        UNUserNotificationCenter.current().delegate = NotificationRouter.shared
        UNUserNotificationCenter.current().setNotificationCategories(Howl.categories)
    }

    var body: some Scene {
        WindowGroup {
            ZStack {
                RootView()
                if lock.locked && session.link != nil { LockView(lock: lock).transition(.opacity) }
            }
            .environmentObject(session)
            .onOpenURL { session.open(url: $0) }
            .onAppear {
                NotificationRouter.shared.open = { session.openRoute = $0 }
                applyAppearance()
            }
            .onChange(of: appearance) { _, _ in applyAppearance() }
        }
        .onChange(of: phase) { _, now in
            if now == .background { lock.wentToBackground() }
            if now == .active { lock.cameBack() }
            guard now == .active || now == .background, let link = session.link else { return }
            if now == .background { Reminders.scheduleBackground(); WidgetCenter.shared.reloadAllTimelines() }
            Task { await Reminders.refresh(link: link) }
        }
    }
}

extension DogearApp {
    /// Sets the style on the window too, so the editor and sheets follow "Match iPhone" again
    /// after Light or Dark was picked.
    @MainActor func applyAppearance() {
        let style = (Appearance(rawValue: appearance) ?? .system).uiStyle
        for scene in UIApplication.shared.connectedScenes {
            for window in (scene as? UIWindowScene)?.windows ?? [] { window.overrideUserInterfaceStyle = style }
        }
        WebHost.shared.applyTheme()
    }
}

struct RootView: View {
    @EnvironmentObject private var session: Session

    var body: some View {
        if session.link == nil {
            PairView()
        } else {
            MainTabs()
        }
    }
}
