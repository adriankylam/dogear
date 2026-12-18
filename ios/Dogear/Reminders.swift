import Foundation
import UserNotifications
import BackgroundTasks

/// A task as the iPhone app needs it for reminders.
struct TaskSummary: Codable, Identifiable {
    let id: String
    var title: String
    var due: String?
    var time: String?
    var done_at: Double?
    var remind_at: Double?
}

struct TasksResponse: Decodable {
    let now: Double
    let full: Bool
    let tasks: [TaskSummary]
    let gone: [String]
}

/// Task reminders as local notifications: they fire on time even with no signal, and need no
/// push setup. The list is refreshed when the app opens and in the background now and then.
enum Reminders {
    static let refreshID = "com.adrianlam.dogear.reminders"
    static let max = 60 // iOS keeps up to 64 pending notifications per app

    struct Stored: Codable { var since: Double; var tasks: [String: TaskSummary] }

    static var file: URL {
        FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("tasks.json")
    }

    static func load() -> Stored {
        guard let data = try? Data(contentsOf: file), let s = try? JSONDecoder().decode(Stored.self, from: data) else { return Stored(since: 0, tasks: [:]) }
        return s
    }

    static func save(_ s: Stored) {
        try? FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        if let data = try? JSONEncoder().encode(s) { try? data.write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication]) }
    }

    static func clear() {
        try? FileManager.default.removeItem(at: file)
        UNUserNotificationCenter.current().removeAllPendingNotificationRequests()
    }

    static func merge(_ stored: Stored, _ r: TasksResponse) -> Stored {
        var s = stored
        if r.full { s.tasks = [:] }
        for t in r.tasks { s.tasks[t.id] = t }
        for id in r.gone { s.tasks[id] = nil }
        s.since = r.now
        return s
    }

    /// The next reminders to schedule, soonest first.
    static func upcoming(_ s: Stored, now: Date = Date()) -> [TaskSummary] {
        let ms = now.timeIntervalSince1970 * 1000
        return s.tasks.values
            .filter { $0.done_at == nil && ($0.remind_at ?? 0) > ms }
            .sorted { ($0.remind_at ?? 0) < ($1.remind_at ?? 0) }
            .prefix(max).map { $0 }
    }

    static func askPermission() async -> Bool {
        (try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge])) ?? false
    }

    /// Fetches task changes and schedules the next reminders.
    @discardableResult
    static func refresh(link: PairLink) async -> Bool {
        var stored = load()
        do {
            let data = try await APIClient(link: link).request("GET", "tasks", query: [URLQueryItem(name: "since", value: String(Int64(stored.since)))])
            stored = merge(stored, try JSONDecoder().decode(TasksResponse.self, from: data))
            save(stored)
        } catch {
            // Offline: schedule from what's kept.
        }
        await schedule(stored)
        await Badge.refresh(link: link)
        return true
    }

    static func schedule(_ s: Stored) async {
        let center = UNUserNotificationCenter.current()
        let settings = await center.notificationSettings()
        guard settings.authorizationStatus == .authorized || settings.authorizationStatus == .provisional else { return }
        center.removeAllPendingNotificationRequests()
        guard Prefs.remindersOn else { return }
        for t in upcoming(s) {
            let content = UNMutableNotificationContent()
            content.title = t.title.isEmpty ? "Task" : t.title
            content.body = t.time.map { "Due \($0)" } ?? "Due today"
            content.sound = .default
            content.threadIdentifier = "tasks"
            content.userInfo = ["route": "#/tasks", "task": t.id]
            let when = Date(timeIntervalSince1970: (t.remind_at ?? 0) / 1000)
            let parts = Calendar.current.dateComponents([.year, .month, .day, .hour, .minute], from: when)
            let req = UNNotificationRequest(identifier: "task-\(t.id)", content: content,
                                            trigger: UNCalendarNotificationTrigger(dateMatching: parts, repeats: false))
            try? await center.add(req)
        }
    }

    // ---- Background refresh, so reminders added on the web reach the phone ----
    static func registerBackground() {
        BGTaskScheduler.shared.register(forTaskWithIdentifier: refreshID, using: nil) { task in
            guard let task = task as? BGAppRefreshTask else { return }
            scheduleBackground()
            let work = Task {
                if let link = Keychain.load() { await refresh(link: link) }
                task.setTaskCompleted(success: true)
            }
            task.expirationHandler = { work.cancel() }
        }
    }

    static func scheduleBackground() {
        let req = BGAppRefreshTaskRequest(identifier: refreshID)
        req.earliestBeginDate = Date(timeIntervalSinceNow: 30 * 60)
        try? BGTaskScheduler.shared.submit(req)
    }
}

/// Opens the app at the right place when a reminder is tapped.
final class NotificationRouter: NSObject, UNUserNotificationCenterDelegate {
    static let shared = NotificationRouter()
    /// Set once the app's window is up. A tap that opened the app before then is kept in
    /// `waiting` and opened as soon as it is set.
    @MainActor var open: ((String) -> Void)? {
        didSet { if let open, let route = waiting { waiting = nil; open(route) } }
    }
    @MainActor private var waiting: String?
    @MainActor func go(_ route: String) { if let open { open(route) } else { waiting = route } }

    // The completion-handler versions, not the `async` ones: iOS calls the async versions off the
    // main thread and then finishes them there too, and UIKit stops the app ("Call must be made on
    // main thread") when the finish of a tap on a notification is reported from a background
    // thread. That is the crash on opening an alert. Everything here now runs, and finishes, on
    // the main thread.
    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                                withCompletionHandler completionHandler: @escaping () -> Void) {
        Task { @MainActor in
            defer { completionHandler() }
            if await Howl.respond(response, open: { route in NotificationRouter.shared.go(route) }) { return }
            go(response.notification.request.content.userInfo["route"] as? String ?? "#/tasks")
        }
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                                withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        completionHandler([.banner, .sound, .list])
    }
}
