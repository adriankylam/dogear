import AppIntents
import Foundation

// In both the app and the widget: iOS runs it in the widget, and the app needs to know it.

/// Ticks a task off from the widget. A repeating task moves on to its next date.
struct CompleteTaskFromWidget: AppIntent {
    static var title: LocalizedStringResource = "Complete a task"
    static var isDiscoverable = false

    @Parameter(title: "Task") var taskID: String

    init() {}
    init(taskID: String) { self.taskID = taskID }

    func perform() async throws -> some IntentResult {
        guard let link = Keychain.load() else { return .result() }
        _ = try? await APIClient(link: link).completeTask(id: taskID)
        return .result()
    }
}

