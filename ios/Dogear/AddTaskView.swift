import SwiftUI

/// Quick add for a task, with the same words as the web: "tomorrow 5pm", "every week",
/// "#Project", "@label", "p1".
struct AddTaskView: View {
    @EnvironmentObject private var session: Session
    let done: (Bool) -> Void
    @State private var text = ""
    @State private var saving = false
    @State private var problem: String?
    @State private var added: [String] = []
    @FocusState private var focus: Bool

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("e.g. Call the vet tomorrow 9am p1", text: $text, axis: .vertical)
                        .lineLimit(1...4)
                        .focused($focus)
                        .submitLabel(.done)
                        .onSubmit { Task { await save(another: true) } }
                } footer: {
                    Text("Words like tomorrow 5pm, every week, #Project, @label and p1 set the date, repeat, project, label and priority.")
                }
                if let problem { Section { Text(problem).foregroundStyle(.red) } }
                if !added.isEmpty {
                    Section("Added") { ForEach(added, id: \.self) { Text($0) } }
                }
            }
            .navigationTitle("New task")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(added.isEmpty ? "Cancel" : "Close") { done(!added.isEmpty) } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Add") { Task { await save(another: false) } }
                        .disabled(saving || text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
            }
            .onAppear { focus = true }
        }
    }

    /// Return on the keyboard adds the task and keeps the sheet open for the next one.
    private func save(another: Bool) async {
        let typed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let link = session.link, !typed.isEmpty, !saving else { return }
        saving = true
        defer { saving = false }
        do {
            let task = try await APIClient(link: link).addTask(text: typed)
            UINotificationFeedbackGenerator().notificationOccurred(.success)
            let when = TaskWords.when(task)
            added.insert(task.title + (when.isEmpty ? "" : ", \(when)"), at: 0)
            text = ""
            problem = nil
            Task { await Reminders.refresh(link: link) }
            if another { focus = true } else { done(true) }
        } catch {
            problem = "Not added: \(error.localizedDescription)"
        }
    }
}
