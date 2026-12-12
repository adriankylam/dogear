import SwiftUI

/// The native page list: favourites, recent pages and the page tree. Opening a page shows the
/// editor (the web view). The list is kept on the device and only changes are fetched.
struct PagesView: View {
    @EnvironmentObject private var session: Session
    @State private var stored = PageCache.load()
    @State private var path: [String] = []
    @State private var query = ""
    @State private var capturing = false
    @State private var problem: String?
    @State private var confirmUnlink = false
    @State private var addingTask = false
    @State private var showSettings = false
    @State private var started = false
    @ObservedObject private var actions = QuickActions.shared
    @AppStorage(Prefs.start) private var start = StartScreen.pages.rawValue

    struct Node: Identifiable, Hashable {
        let page: PageSummary
        var children: [Node]?
        var id: String { page.id }
    }

    private var visible: [PageSummary] {
        let pages = stored.pages
        return pages.values.filter { p in
            guard !p.isTrashed, !p.isTemplate else { return false }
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
                        NavigationLink(value: "#/tasks/today") { Label("Today", systemImage: "calendar") }
                        NavigationLink(value: "#/tasks/upcoming") { Label("Upcoming", systemImage: "calendar.badge.clock") }
                        NavigationLink(value: "#/tasks/inbox") { Label("Inbox", systemImage: "tray") }
                    }
                    let favs = visible.filter(\.isFavourite).sorted { $0.displayTitle < $1.displayTitle }
                    if !favs.isEmpty {
                        Section("Favourites") { ForEach(favs) { row($0) } }
                    }
                    let recent = visible.sorted { $0.updated_at > $1.updated_at }.prefix(5)
                    if !recent.isEmpty {
                        Section("Recent") { ForEach(Array(recent)) { row($0) } }
                    }
                    Section("Pages") {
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
            .navigationTitle("Dogear")
            .searchable(text: $query, prompt: "Find a page")
            .refreshable { await refresh() }
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Menu {
                        Button { path.append("") } label: { Label("Open the full editor", systemImage: "doc.richtext") }
                        Button { showSettings = true } label: { Label("Settings", systemImage: "gearshape") }
                        Divider()
                        Button("Unlink this iPhone", role: .destructive) { confirmUnlink = true }
                    } label: { Image(systemName: "ellipsis.circle") }
                    .accessibilityLabel("More")
                }
                ToolbarItemGroup(placement: .topBarTrailing) {
                    Button { addingTask = true } label: { Image(systemName: "checklist") }
                        .accessibilityLabel("New task")
                    Button { capturing = true } label: { Image(systemName: "square.and.pencil") }
                        .accessibilityLabel("New note")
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
            .sheet(isPresented: $showSettings) {
                SettingsView { route in
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) { path = [route] }
                }
            }
            .confirmationDialog("Unlink this iPhone?", isPresented: $confirmUnlink, titleVisibility: .visible) {
                Button("Unlink", role: .destructive) { session.signOut() }
            } message: {
                Text("Your notes stay in Dogear. To link again, make a new code on the web. To stop the old key working, remove this iPhone in Settings on the web too.")
            }
        }
        .task { await refresh() }
        .onAppear {
            if !started {
                started = true
                if actions.pending == nil, let route = (StartScreen(rawValue: start) ?? .pages).route { path = [route] }
            }
            runPending()
        }
        .onChange(of: actions.pending) { _, _ in runPending() }
        .onChange(of: path) { _, now in
            // Remember the last page (not task views) for "Open to: Last page I had open".
            if let last = now.last, !last.isEmpty, !last.hasPrefix("#") {
                UserDefaults.standard.set(last, forKey: Prefs.lastPage)
            }
        }
        .onChange(of: session.openRoute) { _, route in
            if let route { path = [route]; session.openRoute = nil }
        }
    }

    /// A Home Screen quick action (press and hold the app icon).
    private func runPending() {
        guard let action = actions.pending else { return }
        actions.pending = nil
        capturing = false
        addingTask = false
        showSettings = false
        switch action {
        case QuickActions.note:
            path = []
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { capturing = true }
        case QuickActions.task:
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { addingTask = true }
        case QuickActions.today:
            path = ["#/tasks/today"]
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
