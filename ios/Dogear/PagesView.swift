import SwiftUI

/// The native page list: favourites, recent pages and the page tree. Opening a page shows the
/// editor (the web view). The list is kept on the device and only changes are fetched.
struct PagesView: View {
    @EnvironmentObject private var session: Session
    private var isOwner: Bool { session.link?.token.hasPrefix("dg1_") ?? false }
    @State private var stored = PageCache.load()
    @State private var path: [String] = []
    @State private var query = ""
    @State private var capturing = false
    @State private var problem: String?
    @State private var addingTask = false
    @State private var started = false
    @ObservedObject private var actions = QuickActions.shared
    @AppStorage(Prefs.start) private var start = StartScreen.standard.rawValue
    @AppStorage(Prefs.space) private var chosenSpace = ""

    struct Node: Identifiable, Hashable {
        let page: PageSummary
        var children: [Node]?
        var id: String { page.id }
    }

    private var spaces: [SpaceInfo] { stored.spaces ?? [] }
    /// The space the list shows: the one picked, if this person still has it, else their private one.
    private var space: String? {
        if spaces.contains(where: { $0.id == chosenSpace }) { return chosenSpace }
        return stored.personal ?? spaces.first?.id
    }
    private var spaceInfo: SpaceInfo? { spaces.first { $0.id == space } }

    private var visible: [PageSummary] {
        let pages = stored.pages
        let shown = space
        let personal = stored.personal
        return pages.values.filter { p in
            guard !p.isTrashed, !p.isTemplate else { return false }
            // Only the space being shown (pages from older servers have no space: private).
            if let shown, (p.space_id ?? personal ?? shown) != shown { return false }
            // Rows of a database are listed in the database, not in the tree.
            if let parent = p.parent_id, pages[parent]?.kind == "db" { return false }
            return true
        }
    }

    private var tree: [Node] {
        let all = visible
        let ids = Set(all.map(\.id))
        let byParent = Dictionary(grouping: all) { p in p.parent_id.flatMap { ids.contains($0) ? $0 : nil } ?? "" }
        func build(_ parent: String, depth: Int) -> [Node] {
            (byParent[parent] ?? []).sorted { $0.pos < $1.pos }.map { p in
                let kids = depth < 12 ? build(p.id, depth: depth + 1) : []
                return Node(page: p, children: kids.isEmpty ? nil : kids)
            }
        }
        return build("", depth: 0)
    }

    var body: some View {
        NavigationStack(path: $path) {
            List {
                if !query.isEmpty {
                    let q = query.lowercased()
                    let hits = visible.filter { $0.displayTitle.lowercased().contains(q) }
                        .sorted { $0.updated_at > $1.updated_at }.prefix(50)
                    Section("Pages") {
                        ForEach(Array(hits)) { row($0) }
                        if hits.isEmpty { Text("No page titles match").foregroundStyle(.secondary) }
                    }
                } else {
                    Section("Tasks") {
                        // My tasks and the Inbox are tabs; the rest of the task screens are here.
                        NavigationLink(value: "#/tasks/filters") { Label("Filters and labels", systemImage: "line.3.horizontal.decrease.circle") }
                        NavigationLink(value: "#/tasks/done") { Label("Done", systemImage: "checkmark.seal") }
                        NavigationLink(value: "#/tasks/progress") { Label("Progress", systemImage: "chart.bar") }
                    }
                    let favs = visible.filter(\.isFavourite).sorted { $0.displayTitle < $1.displayTitle }
                    if !favs.isEmpty {
                        Section("Favourites") { ForEach(favs) { row($0) } }
                    }
                    let recent = visible.sorted { $0.updated_at > $1.updated_at }.prefix(5)
                    if !recent.isEmpty {
                        Section("Recent") { ForEach(Array(recent)) { row($0) } }
                    }
                    Section("Notes") {
                        OutlineGroup(tree, children: \.children) { node in row(node.page) }
                        if stored.pages.isEmpty {
                            Text(problem == nil ? "Loading…" : "No pages yet").foregroundStyle(.secondary)
                        }
                    }
                }
                if let problem {
                    Section { Label(problem, systemImage: "wifi.exclamationmark").foregroundStyle(.secondary) }
                }
            }
            .listStyle(.insetGrouped)
            .navigationTitle(spaces.count > 1 ? "\(spaceInfo?.symbol ?? "") \(spaceInfo?.label ?? "Dogear")" : "Dogear")
            .toolbarTitleMenu {
                // Tap the title to switch space (shown when there is more than one).
                if spaces.count > 1 {
                    ForEach(spaces) { sp in
                        Button { chosenSpace = sp.id } label: {
                            if sp.id == space { Label("\(sp.symbol) \(sp.label)", systemImage: "checkmark") } else { Text("\(sp.symbol) \(sp.label)") }
                        }
                    }
                }
            }
            .searchable(text: $query, prompt: "Find a page")
            .refreshable { await refresh() }
            .toolbar {
                // Invited people have no Home sheet, so Settings' small gear lives here for them.
                if !isOwner {
                    ToolbarItem(placement: .topBarLeading) { SettingsGear() }
                }
                ToolbarItemGroup(placement: .topBarTrailing) {
                    // The other tabs have this as a floating button; here it joins the toolbar.
                    if isOwner {
                        Button { TabState.shared.openHome() } label: { Image(systemName: "house") }
                            .accessibilityLabel("Home")
                    }
                    Button { capturing = true } label: { Image(systemName: "square.and.pencil") }
                        .accessibilityLabel("New note")
                    Button { addingTask = true } label: { Image(systemName: "plus.circle.fill") }
                        .accessibilityLabel("New task")
                }
            }
            .navigationDestination(for: String.self) { id in
                EditorView(route: id.isEmpty ? nil : id)
                    .ignoresSafeArea(edges: .bottom)
                    .navigationBarTitleDisplayMode(.inline)
            }
            .sheet(isPresented: $capturing) {
                CaptureView { id in
                    capturing = false
                    Task { await refresh() }
                    if let id { path = [id] }
                }
            }
            .sheet(isPresented: $addingTask) {
                AddTaskView { _ in addingTask = false }
            }
        }
        .task { await refresh() }
        .onAppear {
            if !started {
                started = true
                // Task start screens are tabs (MainTabs); here only "Last page I had open".
                if actions.pending == nil, StartScreen(rawValue: start) == .last,
                   let route = StartScreen.last.route { path = [route] }
            }
            runPending()
            // A page asked for before this tab first showed (a notification or a link).
            if let route = session.openRoute, !MainTabs.isTabRoute(route, owner: isOwner) {
                path = [route]; session.openRoute = nil
            }
        }
        .onChange(of: actions.pending) { _, _ in runPending() }
        .onChange(of: path) { _, now in
            // Remember the last page (not task views) for "Open to: Last page I had open".
            if let last = now.last, !last.isEmpty, !last.hasPrefix("#") {
                UserDefaults.standard.set(last, forKey: Prefs.lastPage)
            }
        }
        .onChange(of: session.openRoute) { _, route in
            // MainTabs takes the task lists; any other route (a page) opens here.
            guard let route, !MainTabs.isTabRoute(route, owner: isOwner) else { return }
            path = [route]; session.openRoute = nil
        }
    }

    /// A Home Screen quick action (press and hold the app icon).
    private func runPending() {
        guard let action = actions.pending else { return }
        actions.pending = nil
        capturing = false
        addingTask = false
        switch action {
        case QuickActions.note:
            TabState.shared.selected = .browse
            path = []
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { capturing = true }
        case QuickActions.task:
            TabState.shared.selected = .browse
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { addingTask = true }
        case QuickActions.today:
            TabState.shared.selected = .tasks
        default:
            break
        }
    }

    private func row(_ p: PageSummary) -> some View {
        NavigationLink(value: p.id) {
            HStack(spacing: 10) {
                Text(p.icon?.isEmpty == false ? p.icon! : (p.kind == "db" ? "🗂️" : "📄"))
                    .frame(width: 26)
                Text(p.displayTitle).lineLimit(1)
            }
        }
    }

    private func refresh() async {
        guard let link = session.link else { return }
        do {
            let r = try await APIClient(link: link).tree(since: stored.since)
            stored = PageCache.merge(stored, r)
            PageCache.save(stored)
            problem = nil
        } catch let err as APIError where err.error.code == "device_signin" {
            session.signOut(reason: err.errorDescription)
        } catch let err as APIError {
            problem = "Dogear said: \(err.errorDescription ?? "error \(err.status)")"
        } catch is DecodingError {
            problem = "Dogear sent a list this app version can't read. Update the app in TestFlight."
        } catch {
            problem = stored.pages.isEmpty ? "Can't reach Dogear. Pull down to try again." : "Offline. Showing the list from your last visit."
        }
    }
}
