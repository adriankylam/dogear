import SwiftUI

/// The app's tabs. For the owner: Home (the dashboard), My tasks, Feeds (Paws), Shopping (Chow's
/// lists) and Notes. The Inbox is a row at the top of My tasks. People invited to a shared space
/// get My tasks, Inbox and Notes (Home, Feeds and Shopping are the owner's own).
/// Web screens have no back button; the tab bar moves between them. The order is set in Settings.
enum AppTab: String, Hashable, Identifiable {
    case home, tasks, inbox, feeds, shop, browse, settings
    var id: String { rawValue }
    var label: String {
        switch self {
        case .home: return "Home"
        case .tasks: return "My tasks"
        case .inbox: return "Inbox"
        case .feeds: return "Feeds"
        case .shop: return "Shopping"
        case .browse: return "Notes"
        case .settings: return "Settings"
        }
    }
    var icon: String {
        switch self {
        case .home: return "house"
        case .tasks: return "checkmark.circle"
        case .inbox: return "tray"
        case .feeds: return "dot.radiowaves.up.forward"
        case .shop: return "cart"
        case .browse: return "square.grid.2x2"
        case .settings: return "gearshape"
        }
    }
    /// The web screen a tab shows (Notes is the native page list).
    var route: String {
        switch self {
        case .home: return "#/home"
        case .tasks: return "#/tasks"
        case .inbox: return "#/tasks/inbox"
        case .feeds: return "#/feeds"
        case .shop: return "#/shop"
        case .browse, .settings: return ""
        }
    }
}

/// The tab bar's order and which tabs show, set in Settings > Tabs and kept on this iPhone as
/// "home,tasks,-feeds,..." (a leading "-" hides that tab). Tabs this person doesn't have are left
/// out; tabs missing from the saved order go at the end, shown. Settings can't be hidden.
enum TabLayout {
    static let owner: [AppTab] = [.home, .tasks, .feeds, .shop, .browse, .settings]
    static let member: [AppTab] = [.tasks, .inbox, .browse, .settings]

    /// Every tab this person has, in order, with whether it shows.
    static func all(_ saved: String, owner isOwner: Bool) -> [(tab: AppTab, shown: Bool)] {
        let allowed = isOwner ? owner : member
        var out: [(tab: AppTab, shown: Bool)] = []
        for part in saved.split(separator: ",") {
            let hidden = part.hasPrefix("-")
            if let t = AppTab(rawValue: String(hidden ? part.dropFirst() : part)), allowed.contains(t), !out.contains(where: { $0.tab == t }) {
                out.append((t, !hidden || t == .settings))
            }
        }
        for t in allowed where !out.contains(where: { $0.tab == t }) { out.append((t, true)) }
        return out
    }

    /// The tabs that show, in order.
    static func order(_ saved: String, owner isOwner: Bool) -> [AppTab] {
        all(saved, owner: isOwner).filter(\.shown).map(\.tab)
    }

    static func save(_ tabs: [(tab: AppTab, shown: Bool)]) -> String {
        tabs.map { ($0.shown || $0.tab == .settings ? "" : "-") + $0.tab.rawValue }.joined(separator: ",")
    }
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
    @AppStorage(Prefs.tabOrder) private var tabOrder = ""
    @State private var started = false

    /// Owner devices are paired with a Dogear device token (dg1_); invited people use a
    /// Collar token (cl1_).
    private var isOwner: Bool { session.link?.token.hasPrefix("dg1_") ?? false }

    /// Routes a tab shows (tasks, Home, alerts, Feeds, Shopping). Everything else is a page,
    /// which the Notes tab opens. Both MainTabs and PagesView ask this, so a route is only
    /// ever handled once (an alert used to open in Home and in Notes at the same time).
    static func isTabRoute(_ route: String, owner: Bool) -> Bool {
        if route == "#/tasks" || route == "#/tasks/inbox" || route.hasPrefix("#/tasks/today") || route.hasPrefix("#/tasks/upcoming") { return true }
        guard owner else { return false }
        return route == "#/home" || ["#/alerts", "#/feeds", "#/shop"].contains { route.hasPrefix($0) }
    }

    var body: some View {
        TabView(selection: $tabs.selected) {
            ForEach(TabLayout.order(tabOrder, owner: isOwner)) { tab in
                page(tab)
                    .tabItem { Label(tab.label, systemImage: tab.icon) }
                    .tag(tab)
            }
        }
        .onAppear {
            guard !started else { return }
            started = true
            if actions.pending != nil { pickTabForAction(); return }
            if session.openRoute != nil { open(session.openRoute); return }
            let shown = TabLayout.order(tabOrder, owner: isOwner)
            let pick: (AppTab) -> Void = { tabs.selected = shown.contains($0) ? $0 : (shown.first ?? .tasks) }
            switch StartScreen(rawValue: start) ?? .standard {
            case .home: pick(isOwner ? .home : .tasks)
            case .today: pick(.tasks)
            case .inbox: showInbox()
            case .feeds: pick(isOwner ? .feeds : .tasks)
            case .shop: pick(isOwner ? .shop : .tasks)
            case .pages, .last: pick(.browse)
            }
        }
        .task { await Howl.register(link: session.link) }
        .onChange(of: actions.pending) { _, _ in pickTabForAction() }
        .onChange(of: session.openRoute) { _, route in open(route) }
    }

    @ViewBuilder private func page(_ tab: AppTab) -> some View {
        if tab == .browse {
            PagesView()
        } else if tab == .settings {
            // Settings is a tab of its own. "Open in the editor" links go to the Notes tab.
            SettingsView(inTab: true) { route in
                TabState.shared.selected = .browse
                session.openRoute = route
            }
        } else {
            EditorView(route: tab.route, tab: tab)
                .background(Color(uiColor: .systemBackground))
        }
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
        } else if isOwner, route.hasPrefix("#/alerts") {
            // Howl alerts live on the Home tab (its Alerts card opens the full list).
            tabs.selected = .home; session.openRoute = nil
            DispatchQueue.main.async { WebHost.shared.show(route: route) }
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
