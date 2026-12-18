import AppIntents
import SwiftUI
import WidgetKit

// "My tasks" on the Home Screen and the Lock Screen: what's due today and overdue, with a tick
// box per task (iOS 17 runs the tick here, through the tasks API, without opening the app).
// Tapping elsewhere opens Dogear's task list.

struct TasksEntry: TimelineEntry {
    let date: Date
    let list: QuickList?
    let problem: String?
}

struct TasksProvider: TimelineProvider {
    func placeholder(in context: Context) -> TasksEntry {
        TasksEntry(date: .now, list: QuickList(today: "", tasks: [
            QuickTask(id: "a", title: "Book the plumber", due: nil, time: "09:30", done: false, project: nil),
            QuickTask(id: "b", title: "Send the invoice", due: nil, time: nil, done: false, project: nil),
        ]), problem: nil)
    }

    func getSnapshot(in context: Context, completion: @escaping (TasksEntry) -> Void) {
        if context.isPreview { completion(placeholder(in: context)); return }
        Task { completion(await load()) }
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<TasksEntry>) -> Void) {
        Task {
            let entry = await load()
            // Look again in 30 minutes, and just after midnight when "today" changes.
            let soon = Date().addingTimeInterval(30 * 60)
            let midnight = Calendar.current.startOfDay(for: Date().addingTimeInterval(86400)).addingTimeInterval(60)
            completion(Timeline(entries: [entry], policy: .after(min(soon, midnight))))
        }
    }

    private func load() async -> TasksEntry {
        guard let link = Keychain.load() else { return TasksEntry(date: .now, list: nil, problem: "Open Dogear once to show your tasks here.") }
        do {
            let list = try await APIClient(link: link).tasks(view: "today")
            return TasksEntry(date: .now, list: list, problem: nil)
        } catch {
            return TasksEntry(date: .now, list: nil, problem: "Couldn't reach Dogear.")
        }
    }
}

struct TasksWidgetView: View {
    @Environment(\.widgetFamily) private var family
    let entry: TasksEntry

    private var limit: Int {
        switch family {
        case .systemSmall: return 3
        case .systemMedium: return 4
        case .systemLarge: return 10
        default: return 1
        }
    }

    var body: some View {
        Group {
            switch family {
            case .accessoryInline:
                Text(inlineText)
            case .accessoryRectangular:
                VStack(alignment: .leading, spacing: 1) {
                    Text(countText).font(.headline).widgetAccentable()
                    ForEach((entry.list?.tasks ?? []).prefix(2), id: \.id) { t in Text(t.title).font(.caption).lineLimit(1) }
                    if entry.list == nil, let p = entry.problem { Text(p).font(.caption2).lineLimit(2) }
                }
            case .accessoryCircular:
                ZStack {
                    AccessoryWidgetBackground()
                    VStack(spacing: 0) {
                        Text("\(entry.list?.tasks.count ?? 0)").font(.title2.bold())
                        Image(systemName: "checklist").font(.caption2)
                    }
                }
            default:
                list
            }
        }
        .widgetURL(URL(string: "dogear://tasks"))
        .containerBackground(.fill.tertiary, for: .widget)
    }

    private var countText: String {
        let n = entry.list?.tasks.count ?? 0
        return n == 0 ? "All done today" : "\(n) task\(n == 1 ? "" : "s") today"
    }

    private var inlineText: String {
        guard let list = entry.list else { return "Dogear" }
        let late = list.tasks.filter { ($0.due ?? "") < list.today }.count
        return late > 0 ? "\(countText), \(late) overdue" : countText
    }

    private var list: some View {
        VStack(alignment: .leading, spacing: family == .systemSmall ? 4 : 6) {
            HStack {
                Text("My tasks").font(.headline)
                Spacer()
                if let n = entry.list?.tasks.count, n > 0 { Text("\(n)").font(.headline).foregroundStyle(.secondary) }
            }
            if let list = entry.list {
                if list.tasks.isEmpty {
                    Spacer()
                    Label("Nothing due today", systemImage: "checkmark.circle").font(.subheadline).foregroundStyle(.secondary)
                    Spacer()
                } else {
                    ForEach(list.tasks.prefix(limit), id: \.id) { t in row(t, today: list.today) }
                    if list.tasks.count > limit {
                        Text("+ \(list.tasks.count - limit) more").font(.caption).foregroundStyle(.secondary)
                    }
                    Spacer(minLength: 0)
                }
            } else {
                Spacer()
                Text(entry.problem ?? "").font(.footnote).foregroundStyle(.secondary)
                Spacer()
            }
        }
    }

    private func row(_ t: QuickTask, today: String) -> some View {
        HStack(spacing: 6) {
            Button(intent: CompleteTaskFromWidget(taskID: t.id)) {
                Image(systemName: "circle").font(family == .systemSmall ? .caption : .body)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Complete \(t.title)")
            VStack(alignment: .leading, spacing: 0) {
                Text(t.title).font(family == .systemSmall ? .caption : .subheadline).lineLimit(1)
                if family != .systemSmall, let when = detail(t, today: today) {
                    Text(when).font(.caption2).foregroundStyle((t.due ?? "") < today ? .red : .secondary).lineLimit(1)
                }
            }
        }
    }

    private func detail(_ t: QuickTask, today: String) -> String? {
        var parts: [String] = []
        if let due = t.due, due < today { parts.append(TaskWords.when(t, today: today)) } else if let time = t.time { parts.append(time) }
        if let p = t.project { parts.append(p.name) }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }
}

struct DogearTasksWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "DogearTasks", provider: TasksProvider()) { entry in
            TasksWidgetView(entry: entry)
        }
        .configurationDisplayName("My tasks")
        .description("What's due today and overdue. Tick tasks off right here.")
        .supportedFamilies([.systemSmall, .systemMedium, .systemLarge, .accessoryRectangular, .accessoryInline, .accessoryCircular])
    }
}

@main
struct DogearWidgets: WidgetBundle {
    var body: some Widget {
        DogearTasksWidget()
        HowlGlanceWidget()
        TrainWeatherWidget()
    }
}
