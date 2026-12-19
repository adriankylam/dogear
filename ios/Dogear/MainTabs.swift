import SwiftUI

/// The app's tabs. For the owner: My tasks, Alerts (Howl), Feeds (Paws), Shopping (Satchel's lists)
/// and Notes. Home (the dashboard) is not a tab: a floating house button at the top of the screen
/// opens it as a sheet (HomeButton). The Inbox is a row at the top of My tasks. People invited to a
/// shared space get My tasks, Inbox and Notes (Home, Feeds and Shopping are the owner's own).
/// Web screens have no back button: the tab bar moves between them, and a swipe in from the left
/// edge goes back a screen (public/assets/swipeback.js). The order is set in Settings.
enum AppTab: String, Hashable, Identifiable {
    case home, tasks, inbox, alerts, feeds, shop, browse, settings
    var id: String { rawValue }
    var label: String {
        switch self {
        case .home: return "Home"
        case .tasks: return "My tasks"
        case .inbox: return "Inbox"
        case .alerts: return "Alerts"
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
        case .alerts: return "bell"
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
        case .alerts: return "#/alerts"
        case .feeds: return "#/feeds"
        case .shop: return "#/shop"
        case .browse, .settings: return ""
        }
    }
}

/// The tab bar's order and which tabs show, set in Settings > Tabs and kept on this iPhone as
/// "tasks,-feeds,..." (a leading "-" hides that tab). Tabs this person doesn't have are left
/// out (so "home" and "settings", saved before Home and Settings left the tab bar, are dropped);
/// tabs missing from the saved order go at the end, shown (Alerts, added later, goes after My
/// tasks). Settings opens from a small gear: in the Home sheet for the owner, in the Notes
/// toolbar for invited people. If every tab is switched off, My tasks still shows.
enum TabLayout {
    static let owner: [AppTab] = [.tasks, .alerts, .feeds, .shop, .browse]
    static let member: [AppTab] = [.tasks, .inbox, .browse]

    /// Every tab this person has, in order, with whether it shows.
    static func all(_ saved: String, owner isOwner: Bool) -> [(tab: AppTab, shown: Bool)] {
        let allowed = isOwner ? owner : member
        var out: [(tab: AppTab, shown: Bool)] = []
        for part in saved.split(separator: ",") {
            let hidden = part.hasPrefix("-")
            if let t = AppTab(rawValue: String(hidden ? part.dropFirst() : part)), allowed.contains(t), !out.contains(where: { $0.tab == t }) {
                out.append((t, !hidden))
            }
        }
        for t in allowed where !out.contains(where: { $0.tab == t }) {
            // Alerts came later: an order saved before it gets it right after My tasks.
            if t == .alerts, let i = out.firstIndex(where: { $0.tab == .tasks }) { out.insert((t, true), at: i + 1) }
            else { out.append((t, true)) }
        }
        return out
    }

    /// The tabs that show, in order.
    static func order(_ saved: String, owner isOwner: Bool) -> [AppTab] {
        let shown = all(saved, owner: isOwner).filter(\.shown).map(\.tab)
        return shown.isEmpty ? [.tasks] : shown
    }

    static func save(_ tabs: [(tab: AppTab, shown: Bool)]) -> String {
        tabs.map { ($0.shown ? "" : "-") + $0.tab.rawValue }.joined(separator: ",")
    }
}

@MainActor
final class TabState: ObservableObject {
    static let shared = TabState()
    @Published var selected: AppTab = .tasks
    /// The Home sheet is up (the floating house button, or a start screen / link to Home).
    @Published var showHome = false
    /// The Home sheet holds the shared web view. Set as the sheet opens and cleared once it has
    /// gone, so the web view stays in the sheet while it slides away.
    @Published var homeActive = false
    /// The screen the Home sheet opens on ("#/home", or an alert when the Alerts tab is off).
    @Published var homeRoute = AppTab.home.route
    /// Settings is up (the small gear in the Home sheet or the Notes toolbar).
    @Published var showSettings = false

    /// The tab whose screen holds the shared web view now.
    var showing: AppTab { homeActive ? .home : selected }

    func openHome(_ route: String = AppTab.home.route) {
        homeRoute = route
        homeActive = true
        showHome = true
    }
}

/// The floating Home button at the top right of the screen (owner only). Web screens leave room
/// for it (html[data-fab="home"] in app.css); the Notes tab has it in its toolbar instead, beside
/// its own buttons.
struct HomeButton: View {
    var body: some View {
        Button { TabState.shared.openHome() } label: {
            Image(systemName: "house")
                .font(.system(size: 17, weight: .semibold))
                .frame(width: 40, height: 40)
                .background(.regularMaterial, in: Circle())
                .overlay(Circle().strokeBorder(Color.primary.opacity(0.08)))
                .shadow(color: .black.opacity(0.12), radius: 6, y: 2)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Home")
    }
}

/// Home (the dashboard) in a sheet: swipe down or tap the close button to go back to the tab
/// underneath. A thin row above the page holds a small, faint Settings gear (left) and the close
/// button (right), so neither covers the page's own header.
struct HomeSheet: View {
    @ObservedObject private var tabs = TabState.shared
    var body: some View {
        VStack(spacing: 0) {
            HStack {
                SettingsGear()
                Spacer()
                Button { tabs.showHome = false } label: {
                    Image(systemName: "xmark")
                        .font(.system(size: 13, weight: .bold))
                        .foregroundStyle(.secondary)
                        .frame(width: 28, height: 28)
                        .background(Color(uiColor: .tertiarySystemFill), in: Circle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Close Home")
            }
            .padding(.horizontal, 14)
            .padding(.top, 14)
            .padding(.bottom, 2)
            EditorView(route: tabs.homeRoute, tab: .home)
        }
        .background(Color(uiColor: .dogearBackground))
        .ignoresSafeArea(edges: .bottom)
        .presentationDragIndicator(.visible)
    }
}

/// The small, quiet gear that opens Settings (it used to be a tab).
struct SettingsGear: View {
    var body: some View {
        Button { TabState.shared.showSettings = true } label: {
            Image(systemName: "gearshape")
                .font(.system(size: 15))
                .foregroundStyle(.tertiary)
                .frame(width: 28, height: 28)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Settings")
    }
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
        // Notes has the house in its toolbar (its own buttons sit where this would float).
        // No floating Home button: My tasks, Alerts, Shopping and Feeds draw the same Home circle
        // at the top right of the page (html[data-home-inline]); Notes has it in its toolbar.
        .sheet(isPresented: $tabs.showHome, onDismiss: { tabs.homeActive = false }) {
            HomeSheet()
                .environmentObject(session)
                // Settings opens over Home (its gear is there); from Notes it opens over the tabs.
                .sheet(isPresented: $tabs.showSettings) { settings }
        }
        .sheet(isPresented: Binding(get: { tabs.showSettings && !tabs.showHome }, set: { tabs.showSettings = $0 })) { settings }
        .onAppear {
            guard !started else { return }
            started = true
            if actions.pending != nil { pickTabForAction(); return }
            // Home no longer opens on start (Adrian, 19 Dec): an old "Home" choice becomes Feeds.
            if start == StartScreen.home.rawValue { start = StartScreen.feeds.rawValue }
            let shown = TabLayout.order(tabOrder, owner: isOwner)
            let pick: (AppTab) -> Void = { tabs.selected = shown.contains($0) ? $0 : (shown.first ?? .tasks) }
            // A link (the widget opens Home) still gets the start tab behind it, then opens on top.
            defer { if session.openRoute != nil { open(session.openRoute) } }
            if session.openRoute != nil { pick(isOwner ? .feeds : .tasks); return }
            switch StartScreen(rawValue: start) ?? .standard {
            case .home, .feeds: pick(isOwner ? .feeds : .tasks)
            case .today: pick(.tasks)
            case .inbox: showInbox()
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
        } else {
            EditorView(route: tab.route, tab: tab)
                .background(Color(uiColor: .dogearBackground))
        }
    }

    /// Settings in a sheet. "Open in the editor" links close it (and Home) and go to Notes.
    private var settings: some View {
        SettingsView { route in
            tabs.showSettings = false
            tabs.showHome = false
            tabs.selected = .browse
            session.openRoute = route
        }
        .environmentObject(session)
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
        if route != "#/home", !route.hasPrefix("#/alerts") { tabs.showHome = false }
        if route == "#/tasks" || route.hasPrefix("#/tasks/today") || route.hasPrefix("#/tasks/upcoming") {
            tabs.selected = .tasks; session.openRoute = nil
        } else if route == "#/tasks/inbox" {
            showInbox(); session.openRoute = nil
        } else if isOwner, route == "#/home" {
            tabs.openHome(); session.openRoute = nil
        } else if isOwner, route.hasPrefix("#/alerts") {
            // Howl alerts have their own tab; if it's switched off, the Home sheet shows them.
            session.openRoute = nil
            if TabLayout.order(tabOrder, owner: true).contains(.alerts) {
                tabs.showHome = false
                tabs.selected = .alerts
                if route != "#/alerts" { DispatchQueue.main.async { WebHost.shared.show(route: route) } }
            } else {
                tabs.openHome(route)
            }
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
