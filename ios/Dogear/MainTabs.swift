import SwiftUI

/// The app's tabs. For the owner: Home (the dashboard), My tasks, Feeds (Paws), Shopping (Chow's
/// lists) and Notes. The Inbox is a row at the top of My tasks. People invited to a shared space
/// get My tasks, Inbox and Notes (Home, Feeds and Shopping are the owner's own).
/// Web screens have no back button; the tab bar moves between them.
enum AppTab: String, Hashable {
    case home, tasks, inbox, feeds, shop, browse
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

    /// Owner devices are paired with a Dogear device token (dg1_); invited people use a
    /// Collar token (cl1_).
    private var isOwner: Bool { session.link?.token.hasPrefix("dg1_") ?? false }

    var body: some View {
        TabView(selection: $tabs.selected) {
            if isOwner {
                EditorView(route: "#/home", tab: .home)
                    .background(Color(uiColor: .systemBackground))
                    .tabItem { Label("Home", systemImage: "house") }
                    .tag(AppTab.home)
            }
            EditorView(route: "#/tasks", tab: .tasks)
                .background(Color(uiColor: .systemBackground))
                .tabItem { Label("My tasks", systemImage: "checkmark.circle") }
                .tag(AppTab.tasks)
            if isOwner {
                EditorView(route: "#/feeds", tab: .feeds)
                    .background(Color(uiColor: .systemBackground))
                    .tabItem { Label("Feeds", systemImage: "dot.radiowaves.up.forward") }
                    .tag(AppTab.feeds)
                EditorView(route: "#/shop", tab: .shop)
                    .background(Color(uiColor: .systemBackground))
                    .tabItem { Label("Shopping", systemImage: "cart") }
                    .tag(AppTab.shop)
            } else {
                EditorView(route: "#/tasks/inbox", tab: .inbox)
                    .background(Color(uiColor: .systemBackground))
                    .tabItem { Label("Inbox", systemImage: "tray") }
                    .tag(AppTab.inbox)
            }
            PagesView()
                .tabItem { Label("Notes", systemImage: "square.grid.2x2") }
                .tag(AppTab.browse)
        }
        .onAppear {
            guard !started else { return }
            started = true
            if actions.pending != nil { pickTabForAction(); return }
            if session.openRoute != nil { open(session.openRoute); return }
            switch StartScreen(rawValue: start) ?? .standard {
            case .home: tabs.selected = isOwner ? .home : .tasks
            case .today: tabs.selected = .tasks
            case .inbox: showInbox()
            case .pages, .last: tabs.selected = .browse
            }
        }
        .onChange(of: actions.pending) { _, _ in pickTabForAction() }
        .onChange(of: session.openRoute) { _, route in open(route) }
    }

    /// The Inbox: its own tab for invited people, a screen inside My tasks for the owner.
    private func showInbox() {
        if isOwner {
            tabs.selected = .tasks
            DispatchQueue.main.async { WebHost.shared.show(route: "#/tasks/inbox") }
        } else {
            tabs.selected = .inbox
        }
    }

    /// Task, Home, Feeds and Shopping screens open in their tab; pages open in Notes
    /// (PagesView takes those).
    private func open(_ route: String?) {
        guard let route else { return }
        if route == "#/tasks" || route.hasPrefix("#/tasks/today") || route.hasPrefix("#/tasks/upcoming") {
            tabs.selected = .tasks; session.openRoute = nil
        } else if route == "#/tasks/inbox" {
            showInbox(); session.openRoute = nil
        } else if isOwner, route == "#/home" {
            tabs.selected = .home; session.openRoute = nil
        } else if isOwner, route.hasPrefix("#/feeds") {
            tabs.selected = .feeds; session.openRoute = nil
            if route != "#/feeds" { DispatchQueue.main.async { WebHost.shared.show(route: route) } }
        } else if isOwner, route.hasPrefix("#/shop") {
            tabs.selected = .shop; session.openRoute = nil
        } else {
            tabs.selected = .browse
        }
    }

    /// Home Screen quick actions: "My tasks" is a tab; new note and new task are on Notes.
    private func pickTabForAction() {
        switch actions.pending {
        case .some(QuickActions.today): actions.pending = nil; tabs.selected = .tasks
        case nil: break
        default: tabs.selected = .browse
        }
    }
}
