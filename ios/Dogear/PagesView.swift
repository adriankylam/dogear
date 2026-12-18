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
                    Section(header: SectionHead(title: "Pages")) {
                        ForEach(Array(hits)) { row($0) }
                        if hits.isEmpty { Text("No page titles match").foregroundStyle(.secondary).listRowBackground(Color(uiColor: .dogearBackground)) }
                    }
                } else {
                    Section {
                        if spaces.count > 1 {
                            Menu {
                                ForEach(spaces) { sp in
                                    Button { chosenSpace = sp.id } label: {
                                        if sp.id == space { Label("\(sp.symbol) \(sp.label)", systemImage: "checkmark") } else { Text("\(sp.symbol) \(sp.label)") }
                                    }
                                }
                            } label: {
                                actionLabel(icon: Text(spaceInfo?.symbol ?? "•"), title: "\(spaceInfo?.label ?? "Space") ▾")
                            }
                            .listRowInsets(EdgeInsets(top: 0, leading: 16, bottom: 0, trailing: 16))
                            .listRowBackground(Color(uiColor: .dogearBackground))
                            .listRowSeparatorTint(Color(uiColor: .miniLine))
                        }
                        actionRow(icon: Image(systemName: "square.and.pencil"), title: "New note") { capturing = true }
                        actionRow(icon: Image(systemName: "plus.circle"), title: "New task") { addingTask = true }
                    }
                    Section(header: SectionHead(title: "Tasks")) {
                        // My tasks and the Inbox are tabs; the rest of the task screens are here.
                        linkRow("#/tasks/filters", icon: Image(systemName: "line.3.horizontal.decrease.circle"), title: "Filters and labels")
                        linkRow("#/tasks/done", icon: Image(systemName: "checkmark.seal"), title: "Done")
                        linkRow("#/tasks/progress", icon: Image(systemName: "chart.bar"), title: "Progress")
                    }
                    let favs = visible.filter(\.isFavourite).sorted { $0.displayTitle < $1.displayTitle }
                    if !favs.isEmpty {
                        Section(header: SectionHead(title: "Favourites")) { ForEach(favs) { row($0) } }
                    }
                    let recent = visible.sorted { $0.updated_at > $1.updated_at }.prefix(5)
                    if !recent.isEmpty {
                        Section(header: SectionHead(title: "Recent")) { ForEach(Array(recent)) { row($0) } }
                    }
                    Section(header: SectionHead(title: "Notes")) {
                        // Pages with sub-pages are drawn by OutlineGroup itself, so give its rows the app
                        // background too (they were black in dark mode).
                        OutlineGroup(tree, children: \.children) { node in row(node.page) }
                            .listRowBackground(Color(uiColor: .dogearBackground))
                            .listRowSeparatorTint(Color(uiColor: .miniLine))
                        if stored.pages.isEmpty {
                            Text(problem == nil ? "Loading…" : "No pages yet").foregroundStyle(.secondary)
                                .listRowBackground(Color(uiColor: .dogearBackground))
                        }
                    }
                }
                if let problem {
                    Section { Label(problem, systemImage: "wifi.exclamationmark").foregroundStyle(.secondary).listRowBackground(Color(uiColor: .dogearBackground)) }
                }
            }
            .environment(\.defaultMinListRowHeight, 44)
            // Styled like the other tabs (Adrian, 18 Dec): no title bar, plain rows on the app background,
            // small grey section labels, and a top row of a find box plus round buttons ending in Home.
            .listStyle(.plain)
            .scrollContentBackground(.hidden)
            .background(Color(uiColor: .dogearBackground))
            .safeAreaInset(edge: .top, spacing: 0) { topRow }
            .toolbar(.hidden, for: .navigationBar)
            .refreshable { await refresh() }
            .navigationDestination(for: String.self) { id in
                EditorView(route: id.isEmpty ? nil : id)
                    .ignoresSafeArea(edges: .bottom)
                    .navigationBarTitleDisplayMode(.inline)
                    .toolbar(.visible, for: .navigationBar)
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

    /// Find box, then round buttons: switch space (if more than one), new note, new task, Home.
    /// Same as the web tabs' top bar (Adrian, 18 Dec): the first row beside the 44 pt round Home button,
    /// nothing else. Here the first row is the find box.
    private var topRow: some View {
        HStack(spacing: 12) {
            if !isOwner { SettingsGear() }
            HStack(spacing: 8) {
                Image(systemName: "magnifyingglass").foregroundStyle(Color(uiColor: .miniMuted))
                TextField("Find a page", text: $query)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                if !query.isEmpty {
                    Button { query = "" } label: { Image(systemName: "xmark.circle.fill").foregroundStyle(.tertiary) }
                        .buttonStyle(.plain).accessibilityLabel("Clear")
                }
            }
            .padding(.horizontal, 14)
            .frame(height: 42)
            .font(.system(size: 16))
            .foregroundStyle(Color(uiColor: .miniText))
            .background(Color(uiColor: .miniSurface), in: RoundedRectangle(cornerRadius: 10))
            .overlay(RoundedRectangle(cornerRadius: 10).stroke(Color(uiColor: .miniLine), lineWidth: 1))
            if isOwner {
                Button { TabState.shared.openHome() } label: { WebHomeButton() }
                    .buttonStyle(.plain).accessibilityLabel("Home")
            }
        }
        .padding(.horizontal, 12)
        .padding(.top, 8)
        .padding(.bottom, 6)
        .background(Color(uiColor: .dogearBackground))
    }

    private func row(_ p: PageSummary) -> some View {
        linkRow(p.id, icon: Text(p.icon?.isEmpty == false ? p.icon! : (p.kind == "db" ? "🗂️" : "📄")), title: p.displayTitle)
    }

    private func actionLabel(icon: some View, title: String) -> some View {
        HStack(spacing: 12) {
            icon.font(.system(size: 17)).foregroundStyle(Color(uiColor: .miniMuted)).frame(width: 24)
            Text(title).font(.system(size: 16)).foregroundStyle(Color(uiColor: .miniText)).lineLimit(1)
            Spacer(minLength: 0)
        }
        .frame(minHeight: 44)
        .contentShape(Rectangle())
    }

    private func actionRow(icon: some View, title: String, run: @escaping () -> Void) -> some View {
        Button(action: run) { actionLabel(icon: icon, title: title) }
            .buttonStyle(.plain)
            .listRowInsets(EdgeInsets(top: 0, leading: 16, bottom: 0, trailing: 16))
            .listRowBackground(Color(uiColor: .dogearBackground))
            .listRowSeparatorTint(Color(uiColor: .miniLine))
    }

    /// One row as the web tabs draw it: 16 pt text, thin rule, no chevron, no grey press highlight.
    private func linkRow(_ route: String, icon: some View, title: String) -> some View {
        Button { path.append(route) } label: {
            HStack(spacing: 12) {
                icon.font(.system(size: 17)).foregroundStyle(Color(uiColor: .miniMuted)).frame(width: 24)
                Text(title).font(.system(size: 16)).foregroundStyle(Color(uiColor: .miniText)).lineLimit(1)
                Spacer(minLength: 0)
            }
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .listRowInsets(EdgeInsets(top: 0, leading: 16, bottom: 0, trailing: 16))
        .listRowBackground(Color(uiColor: .dogearBackground))
        .listRowSeparatorTint(Color(uiColor: .miniLine))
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

/// Section label like the web tabs' (small, grey, capitals).
private struct SectionHead: View {
    let title: String
    var body: some View {
        Text(title.uppercased())
            .font(.system(size: 13, weight: .semibold))
            .tracking(0.6)
            .foregroundStyle(Color(uiColor: .miniMuted))
    }
}

/// The 44 pt round button the web tabs use (Home, sort, search).
struct RoundIcon: View {
    var system: String? = nil
    var text: String? = nil
    var body: some View {
        Group {
            if let system { Image(systemName: system).font(.system(size: 17, weight: .regular)) } else { Text(text ?? "").font(.system(size: 17)) }
        }
        .foregroundStyle(Color(uiColor: .miniText))
        .frame(width: 44, height: 44)
        .background(Circle().fill(Color(uiColor: .miniSurface)))
        .overlay(Circle().stroke(Color(uiColor: .miniLine), lineWidth: 1))
        .contentShape(Circle())
    }
}

/// The web tabs' Home button exactly: 44 pt circle, surface fill, thin ring, outline house drawn from the
/// same path as the web icon (M4 11.5 12 5l8 6.5M6.5 10v9h11v-9, 24-unit box, 1.8 stroke).
struct WebHomeButton: View {
    var body: some View {
        WebHouse()
            .stroke(Color(uiColor: .miniText), style: StrokeStyle(lineWidth: 1.8 * 22 / 24, lineCap: .round, lineJoin: .round))
            .frame(width: 22, height: 22)
            .frame(width: 44, height: 44)
            .background(Circle().fill(Color(uiColor: .miniSurface)))
            .overlay(Circle().stroke(Color(uiColor: .miniLine), lineWidth: 1))
            .contentShape(Circle())
    }
}

private struct WebHouse: Shape {
    func path(in r: CGRect) -> Path {
        let k = r.width / 24
        func pt(_ x: CGFloat, _ y: CGFloat) -> CGPoint { CGPoint(x: r.minX + x * k, y: r.minY + y * k) }
        var p = Path()
        p.move(to: pt(4, 11.5)); p.addLine(to: pt(12, 5)); p.addLine(to: pt(20, 11.5))
        p.move(to: pt(6.5, 10)); p.addLine(to: pt(6.5, 19)); p.addLine(to: pt(17.5, 19)); p.addLine(to: pt(17.5, 10))
        return p
    }
}
