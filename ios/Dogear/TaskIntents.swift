import AppIntents
import Foundation

// Siri, Shortcuts and Spotlight actions for Dogear's tasks. They use the tasks API at
// /api/app/v1/quick/* with this device's link, so they work without opening the app.
//   "Add a task in Dogear"  -> asks what, understands "Buy milk tomorrow 5pm #Home @shops p1"
//   "Today in Dogear"       -> reads out what's due today and overdue
// In Shortcuts, "Add a task in Dogear" takes text from the Share sheet too
// (a shortcut set to "Show in Share Sheet" passes the shared text or link to it).

struct QuickTask: Decodable, Hashable {
    struct Project: Decodable, Hashable { let id: String; let name: String }
    let id: String
    let title: String
    let due: String?
    let time: String?
    let done: Bool
    let project: Project?
}

struct QuickList: Decodable { let today: String; let tasks: [QuickTask] }
private struct QuickOne: Decodable { let task: QuickTask }

extension APIClient {
    func addTask(text: String, timeZone: TimeZone = .current) async throws -> QuickTask {
        let data = try await request("POST", "quick/tasks", query: [URLQueryItem(name: "tz", value: timeZone.identifier)], json: ["text": text])
        return try JSONDecoder().decode(QuickOne.self, from: data).task
    }

    func tasks(view: String = "today", timeZone: TimeZone = .current) async throws -> QuickList {
        let data = try await request("GET", "quick/tasks", query: [URLQueryItem(name: "view", value: view), URLQueryItem(name: "tz", value: timeZone.identifier)])
        return try JSONDecoder().decode(QuickList.self, from: data)
    }

    func completeTask(id: String, timeZone: TimeZone = .current) async throws -> QuickTask {
        let data = try await request("POST", "quick/tasks/\(id)/complete", query: [URLQueryItem(name: "tz", value: timeZone.identifier)])
        return try JSONDecoder().decode(QuickOne.self, from: data).task
    }
}

enum TaskWords {
    /// "today", "tomorrow", "Fri 19 Dec", with " at 17:00" when there's a time.
    static func when(_ t: QuickTask, today: String? = nil, now: Date = Date()) -> String {
        guard let due = t.due else { return "" }
        let f = DateFormatter()
        f.calendar = Calendar(identifier: .gregorian)
        f.locale = Locale(identifier: "en_AU_POSIX")
        f.dateFormat = "yyyy-MM-dd"
        let todayStr = today ?? f.string(from: now)
        let tomorrow = f.date(from: todayStr).flatMap { Calendar(identifier: .gregorian).date(byAdding: .day, value: 1, to: $0) }.map { f.string(from: $0) }
        var day: String
        if due == todayStr { day = "today" }
        else if due == tomorrow { day = "tomorrow" }
        else if let d = f.date(from: due) {
            let out = DateFormatter()
            out.locale = Locale(identifier: "en_AU")
            out.dateFormat = "EEE d MMM"
            day = (due < todayStr ? "overdue since " : "") + out.string(from: d)
        } else { day = due }
        if let time = t.time { day += " at \(time)" }
        return day
    }

    static func summary(_ list: QuickList) -> String {
        if list.tasks.isEmpty { return "Nothing is due today." }
        let late = list.tasks.filter { ($0.due ?? "") < list.today }.count
        let head = "\(list.tasks.count) task\(list.tasks.count == 1 ? "" : "s") today" + (late > 0 ? ", \(late) overdue" : "") + "."
        let names = list.tasks.prefix(8).map { $0.title }.joined(separator: ", ")
        return list.tasks.count > 8 ? "\(head) \(names), and \(list.tasks.count - 8) more." : "\(head) \(names)."
    }
}

enum IntentFailure: LocalizedError {
    case notLinked
    var errorDescription: String? { "Dogear isn't linked on this iPhone yet. Open Dogear and scan the link code from Settings on the web." }
}

private func client() throws -> APIClient {
    guard let link = Keychain.load() else { throw IntentFailure.notLinked }
    return APIClient(link: link)
}

struct AddTaskIntent: AppIntent {
    static var title: LocalizedStringResource = "Add a task"
    static var description = IntentDescription("Adds a task to Dogear. Words like \"tomorrow 5pm\", \"every week\", \"#Project\", \"@label\" and \"p1\" set its date, repeat, project, label and priority.")
    static var openAppWhenRun = false

    @Parameter(title: "Task", inputOptions: String.IntentInputOptions(capitalizationType: .sentences, multiline: false), requestValueDialog: "What's the task?")
    var text: String

    static var parameterSummary: some ParameterSummary { Summary("Add \(\.$text) to Dogear") }

    func perform() async throws -> some IntentResult & ReturnsValue<String> & ProvidesDialog {
        let task = try await client().addTask(text: text)
        let when = TaskWords.when(task)
        let where_ = task.project.map { " in \($0.name)" } ?? ""
        return .result(value: task.id, dialog: "Added \"\(task.title)\"\(where_)\(when.isEmpty ? "" : ", \(when)").")
    }
}

struct TodayTasksIntent: AppIntent {
    static var title: LocalizedStringResource = "Today's tasks"
    static var description = IntentDescription("Lists Dogear tasks due today and overdue.")
    static var openAppWhenRun = false

    func perform() async throws -> some IntentResult & ReturnsValue<[String]> & ProvidesDialog {
        let list = try await client().tasks(view: "today")
        return .result(value: list.tasks.map { $0.title }, dialog: IntentDialog(stringLiteral: TaskWords.summary(list)))
    }
}

struct DogearShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(intent: AddTaskIntent(), phrases: [
            "Add a task in \(.applicationName)",
            "Add a \(.applicationName) task",
            "New task in \(.applicationName)",
        ], shortTitle: "Add a task", systemImageName: "checklist")
        AppShortcut(intent: TodayTasksIntent(), phrases: [
            "Today in \(.applicationName)",
            "What's due in \(.applicationName)",
            "\(.applicationName) tasks today",
        ], shortTitle: "Today's tasks", systemImageName: "calendar")
    }
}
