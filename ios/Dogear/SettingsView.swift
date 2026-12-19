import SwiftUI
import UserNotifications

/// The app's own settings. The editor's settings (font, width, import and export) open in the editor.
struct SettingsView: View {
    @EnvironmentObject private var session: Session
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    @ObservedObject private var lock = AppLock.shared

    /// True when Settings is its own tab (no Done button).
    var inTab = false
    /// Opens a route in the editor after this sheet closes.
    let openInEditor: (String) -> Void

    @AppStorage(Prefs.appearance) private var appearance = Appearance.system.rawValue
    @AppStorage(Prefs.start) private var start = StartScreen.standard.rawValue
    @AppStorage(Prefs.reminders) private var reminders = true
    @AppStorage(Prefs.lock) private var lockOn = false
    @AppStorage(Prefs.lockDelay) private var lockDelay = LockDelay.now.rawValue

    @State private var permission: UNAuthorizationStatus = .notDetermined
    @State private var note: String?
    @State private var confirmUnlink = false
    @State private var confirmClear = false
    @State private var working = false

    private var isOwner: Bool { session.link?.token.hasPrefix("dg1_") ?? false }

    private var version: String {
        let v = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "?"
        let b = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "?"
        return "\(v) (build \(b))"
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Picker("Appearance", selection: $appearance) {
                        ForEach(Appearance.allCases) { Text($0.label).tag($0.rawValue) }
                    }
                    Picker("Open to", selection: $start) {
                        ForEach(StartScreen.allCases.filter { $0 != .home && (isOwner || ![.feeds, .shop].contains($0)) }) { Text($0.label).tag($0.rawValue) }
                    }
                    NavigationLink("Tabs") { TabOrderView(owner: session.link?.token.hasPrefix("dg1_") ?? false) }
                    NavigationLink("App icon badge") { BadgeSettingsView(owner: session.link?.token.hasPrefix("dg1_") ?? false) }
                } header: { Text("General") }

                Section {
                    Toggle("Task reminders", isOn: $reminders)
                        .onChange(of: reminders) { _, on in Task { await remindersChanged(on) } }
                    if reminders {
                        switch permission {
                        case .denied:
                            Button("Allow notifications in iOS Settings") {
                                if let url = URL(string: UIApplication.openSettingsURLString) { openURL(url) }
                            }
                        case .notDetermined:
                            Button("Allow notifications") { Task { await ask() } }
                        default:
                            Button("Send a test reminder") { Task { await testReminder() } }
                        }
                    }
                } header: { Text("Reminders") } footer: {
                    Text(reminders
                         ? "Reminders are set on this iPhone, so they arrive on time even with no signal."
                         : "No task reminders will show on this iPhone.")
                }

                if isOwner {
                    Section {
                        NavigationLink("Parcel alerts") { ParcelAlertsView() }
                    } footer: {
                        Text("Deliveries from Paws Parcels: which updates, sounds, quiet hours and a morning summary.")
                    }
                }

                Section {
                    Toggle("Lock with \(AppLock.methodName)", isOn: Binding(
                        get: { lockOn },
                        set: { on in Task { await setLock(on) } }))
                        .disabled(!AppLock.available && !lockOn)
                    if lockOn {
                        Picker("Lock", selection: $lockDelay) {
                            ForEach(LockDelay.allCases) { Text($0.label).tag($0.rawValue) }
                        }
                    }
                } header: { Text("Privacy") } footer: {
                    Text(AppLock.available
                         ? "Asks for \(AppLock.methodName) when Dogear opens or comes back."
                         : "Set a passcode on this iPhone to use the lock.")
                }

                Section {
                    Button("Open the full editor") { close(then: "") }
                    Button("Editor settings") { close(then: "#/settings") }
                    Button("Clear the offline copy") { confirmClear = true }.disabled(working)
                } header: { Text("Storage") } footer: {
                    Text("Clearing removes the notes kept on this iPhone for offline use and downloads them again. Edits not yet sent are lost, so do this online.")
                }

                Section {
                    LabeledContent("Server", value: session.link?.server.host ?? "")
                    LabeledContent("This iPhone", value: session.link?.name ?? "")
                    LabeledContent("Version", value: version)
                    Button("Unlink this iPhone", role: .destructive) { confirmUnlink = true }
                } header: { Text("Account") }

                if let note {
                    Section { Text(note).foregroundStyle(.secondary) }
                }
            }
            .navigationTitle("Settings")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if !inTab { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
            }
            .task { await loadPermission() }
            .confirmationDialog("Unlink this iPhone?", isPresented: $confirmUnlink, titleVisibility: .visible) {
                Button("Unlink", role: .destructive) { dismiss(); session.signOut() }
            } message: {
                Text("Your notes stay in Dogear. To link again, make a new code on the web. To stop the old key working, remove this iPhone in Settings on the web too.")
            }
            .confirmationDialog("Clear the offline copy?", isPresented: $confirmClear, titleVisibility: .visible) {
                Button("Clear and download again", role: .destructive) { Task { await clearOffline() } }
            }
        }
    }

    private func close(then route: String) {
        dismiss()
        openInEditor(route)
    }

    private func loadPermission() async {
        permission = await UNUserNotificationCenter.current().notificationSettings().authorizationStatus
    }

    private func ask() async {
        _ = await Reminders.askPermission()
        await loadPermission()
        if let link = session.link { await Reminders.refresh(link: link) }
    }

    private func remindersChanged(_ on: Bool) async {
        if on, let link = session.link {
            await Reminders.refresh(link: link)
            note = "Reminders are on."
        } else {
            UNUserNotificationCenter.current().removeAllPendingNotificationRequests()
            note = "Reminders are off on this iPhone."
        }
        await loadPermission()
    }

    private func testReminder() async {
        let content = UNMutableNotificationContent()
        content.title = "Test reminder"
        content.body = "Task reminders from Dogear look like this."
        content.sound = .default
        content.userInfo = ["route": "#/tasks"]
        let req = UNNotificationRequest(identifier: "test-\(UUID().uuidString)", content: content,
                                        trigger: UNTimeIntervalNotificationTrigger(timeInterval: 5, repeats: false))
        do {
            try await UNUserNotificationCenter.current().add(req)
            note = "A test reminder will show in 5 seconds. Leave the app to see it as a banner."
        } catch {
            note = "Couldn't set it: \(error.localizedDescription)"
        }
    }

    private func setLock(_ on: Bool) async {
        if on {
            if await lock.turnOn() { lockOn = true; note = nil }
            else { note = lock.problem ?? "The lock wasn't turned on." }
        } else {
            lockOn = false
        }
    }

    private func clearOffline() async {
        working = true
        defer { working = false }
        await WebHost.shared.clearOffline()
        PageCache.clear()
        note = "The offline copy was cleared. Pull down on the page list to load it again."
    }
}

/// Settings > Tabs: drag the tabs into order and switch off the ones to hide.
struct TabOrderView: View {
    let owner: Bool
    @AppStorage(Prefs.tabOrder) private var saved = ""
    @State private var tabs: [(tab: AppTab, shown: Bool)] = []

    var body: some View {
        List {
            Section {
                ForEach(tabs, id: \.tab) { item in
                    Toggle(isOn: Binding(
                        get: { item.shown },
                        set: { on in
                            guard let i = tabs.firstIndex(where: { $0.tab == item.tab }) else { return }
                            tabs[i].shown = on
                            saved = TabLayout.save(tabs)
                        })) {
                        Label(item.tab.label, systemImage: item.tab.icon)
                    }
                }
                .onMove { from, to in
                    tabs.move(fromOffsets: from, toOffset: to)
                    saved = TabLayout.save(tabs)
                }
            } footer: {
                Text("Drag to change the order; switch a tab off to hide it. iPhone shows five tabs; with more, the last ones go under More. Settings is the small gear on Home (or on Notes).")
            }
            Section {
                Button("Back to the standard tabs") {
                    saved = ""
                    tabs = TabLayout.all("", owner: owner)
                }
                .disabled(saved.isEmpty)
            }
        }
        .environment(\.editMode, .constant(.active))
        .navigationTitle("Tabs")
        .navigationBarTitleDisplayMode(.inline)
        .onAppear { tabs = TabLayout.all(saved, owner: owner) }
    }
}

/// Which counts add up to the number on the app icon.
struct BadgeSettingsView: View {
    let owner: Bool
    @EnvironmentObject private var session: Session
    @State private var parts = Badge.parts()
    @State private var now: Int?

    var body: some View {
        Form {
            Section {
                ForEach(BadgePart.allCases.filter { owner || !$0.ownerOnly }) { part in
                    Toggle(part.label, isOn: Binding(
                        get: { parts.contains(part) },
                        set: { on in
                            if on { parts.insert(part) } else { parts.remove(part) }
                            Badge.setParts(parts)
                            Task { await update() }
                        }))
                }
            } footer: {
                Text(now.map { "The icon shows \($0) now. It updates when you open or leave Dogear, and in the background." }
                     ?? "The icon updates when you open or leave Dogear, and in the background. Turn everything off for no number.")
            }
        }
        .navigationTitle("App icon badge")
        .task { await update() }
    }

    private func update() async {
        _ = try? await UNUserNotificationCenter.current().requestAuthorization(options: [.badge])
        guard let link = session.link else { return }
        now = await Badge.total(link: link, parts: parts)
        try? await UNUserNotificationCenter.current().setBadgeCount(now ?? 0)
    }
}
