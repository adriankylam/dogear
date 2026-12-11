import SwiftUI
import UserNotifications

@main
struct DogearApp: App {
    @StateObject private var session = Session()
    @Environment(\.scenePhase) private var phase

    init() {
        Reminders.registerBackground()
        UNUserNotificationCenter.current().delegate = NotificationRouter.shared
    }

    var body: some Scene {
        WindowGroup {
            RootView()
                .environmentObject(session)
                .onOpenURL { session.open(url: $0) }
                .onAppear { NotificationRouter.shared.open = { session.openRoute = $0 } }
        }
        .onChange(of: phase) { _, now in
            guard now == .active || now == .background, let link = session.link else { return }
            if now == .background { Reminders.scheduleBackground() }
            Task { await Reminders.refresh(link: link) }
        }
    }
}

struct RootView: View {
    @EnvironmentObject private var session: Session

    var body: some View {
        if session.link == nil {
            PairView()
        } else {
            PagesView()
        }
    }
}
