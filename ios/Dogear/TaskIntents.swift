import AppIntents
import Foundation

// Siri, Shortcuts and Spotlight actions for Dogear's tasks. They use the tasks API at
// /api/app/v1/quick/* with this device's link, so they work without opening the app.
//   "Add a task in Dogear"  -> asks what, understands "Buy milk tomorrow 5pm #Home @shops p1"
//   "Today in Dogear"       -> reads out what's due today and overdue
// In Shortcuts, "Add a task in Dogear" takes text from the Share sheet too
// (a shortcut set to "Show in Share Sheet" passes the shared text or link to it).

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
