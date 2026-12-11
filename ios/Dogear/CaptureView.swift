import SwiftUI

/// Quick capture: a title and some text, saved as a new page.
struct CaptureView: View {
    @EnvironmentObject private var session: Session
    let done: (String?) -> Void
    @State private var title = ""
    @State private var text = ""
    @State private var saving = false
    @State private var problem: String?
    @FocusState private var focus: Bool

    var body: some View {
        NavigationStack {
            Form {
                TextField("Title", text: $title).font(.title3.weight(.semibold)).focused($focus)
                TextField("Write something", text: $text, axis: .vertical).lineLimit(6...20)
                if let problem { Text(problem).foregroundStyle(.red) }
            }
            .navigationTitle("New note")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { done(nil) } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") { Task { await save() } }
                        .disabled(saving || (title.isEmpty && text.isEmpty))
                }
            }
            .onAppear { focus = true }
        }
    }

    private func save() async {
        guard let link = session.link else { return }
        saving = true
        defer { saving = false }
        do {
            let id = try await APIClient(link: link).createPage(title: title, text: text)
            UINotificationFeedbackGenerator().notificationOccurred(.success)
            done(id)
        } catch {
            problem = "Not saved: \(error.localizedDescription)"
        }
    }
}
