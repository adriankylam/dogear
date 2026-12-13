import SwiftUI

/// The app's tabs, like a phone to-do app: the task list first, the Inbox, and Browse for
/// notes, collections and Settings. Task screens have no back button; the tab bar moves between them.
enum AppTab: String, Hashable {
    case tasks, inbox, browse
}

@MainActor
final class TabState: ObservableObject {
    static let shared = TabState()
    @Published var selected: AppTab = .tasks
}

struct MainTabs: View {
    @EnvironmentObject private var session: Session
    @ObservedObject private var tabs = TabState.shared
    @ObservedObject private var actions = QuickActions.shared
    @AppStorage(Prefs.start) private var start = StartScreen.standard.rawValue
    @State private var started = false

    var body: some View {
        TabView(selection: $tabs.selected) {
            EditorView(route: "#/tasks", tab: .tasks)
                .background(Color(uiColor: .systemBackground))
                .tabItem { Label("My tasks", systemImage: "checkmark.circle") }
                .tag(AppTab.tasks)
            EditorView(route: "#/tasks/inbox", tab: .inbox)
                .background(Color(uiColor: .systemBackground))
                .tabItem { Label("Inbox", systemImage: "tray") }
                .tag(AppTab.inbox)
            PagesView()
                .tabItem { Label("Browse", systemImage: "square.grid.2x2") }
                .tag(AppTab.browse)
        }
        .onAppear {
            guard !started else { return }
            started = true
            if actions.pending != nil { pickTabForAction(); return }
            if session.openRoute != nil { open(session.openRoute); return }
            switch StartScreen(rawValue: start) ?? .standard {
            case .today: tabs.selected = .tasks
            case .inbox: tabs.selected = .inbox
            case .pages, .last: tabs.selected = .browse
            }
        }
        .onChange(of: actions.pending) { _, _ in pickTabForAction() }
        .onChange(of: session.openRoute) { _, route in open(route) }
    }

    /// Task screens open in their tab; pages open in Browse (PagesView takes those).
    private func open(_ route: String?) {
        guard let route else { return }
        if route == "#/tasks" || route.hasPrefix("#/tasks/today") || route.hasPrefix("#/tasks/upcoming") {
            tabs.selected = .tasks; session.openRoute = nil
        } else if route == "#/tasks/inbox" {
            tabs.selected = .inbox; session.openRoute = nil
        } else {
            tabs.selected = .browse
        }
    }

    /// Home Screen quick actions: "My tasks" is a tab; new note and new task are on Browse.
    private func pickTabForAction() {
        switch actions.pending {
        case .some(QuickActions.today): actions.pending = nil; tabs.selected = .tasks
        case nil: break
        default: tabs.selected = .browse
        }
    }
}
