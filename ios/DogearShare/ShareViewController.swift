import SwiftUI
import UIKit
import UniformTypeIdentifiers

// "Dogear" in the Share sheet: makes a task from shared text or a link. The words are read like
// quick add ("tomorrow 5pm #Home p1"); a shared link goes in the task's notes.

final class ShareViewController: UIViewController {
    override func viewDidLoad() {
        super.viewDidLoad()
        let model = ShareModel()
        let host = UIHostingController(rootView: ShareView(model: model, done: { [weak self] in self?.finish() }))
        addChild(host)
        host.view.frame = view.bounds
        host.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(host.view)
        host.didMove(toParent: self)
        Task { await model.read(extensionContext?.inputItems as? [NSExtensionItem] ?? []) }
    }

    private func finish() { extensionContext?.completeRequest(returningItems: nil) }
}

@MainActor
final class ShareModel: ObservableObject {
    @Published var title = ""
    @Published var link: URL?
    @Published var state: State = .editing
    enum State: Equatable { case editing, sending, added(String), failed(String) }

    func read(_ items: [NSExtensionItem]) async {
        for item in items {
            if let text = item.attributedContentText?.string, !text.isEmpty, title.isEmpty { title = text }
            for provider in item.attachments ?? [] {
                if provider.hasItemConformingToTypeIdentifier(UTType.url.identifier),
                   let url = try? await provider.loadItem(forTypeIdentifier: UTType.url.identifier) as? URL {
                    if url.isFileURL { continue }
                    link = url
                } else if provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier),
                          let text = try? await provider.loadItem(forTypeIdentifier: UTType.plainText.identifier) as? String {
                    if let url = URL(string: text.trimmingCharacters(in: .whitespacesAndNewlines)), url.scheme?.hasPrefix("http") == true { link = url }
                    else if title.isEmpty { title = text }
                }
            }
        }
        if title.isEmpty, let link { title = link.host.map { "Read \($0)" } ?? "Read this" }
        title = String(title.prefix(300)).replacingOccurrences(of: "\n", with: " ")
    }

    func send() async {
        guard let device = Keychain.load() else { state = .failed("Open Dogear once and link it, then share again."); return }
        let text = title.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return }
        state = .sending
        do {
            let task = try await APIClient(link: device).addTask(text: text, notes: link?.absoluteString)
            state = .added(task.project.map { "Added to \($0.name)" } ?? "Added to the Inbox")
        } catch {
            state = .failed(error.localizedDescription)
        }
    }
}

struct ShareView: View {
    @ObservedObject var model: ShareModel
    let done: () -> Void
    @FocusState private var focused: Bool

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("Task", text: $model.title, axis: .vertical)
                        .focused($focused)
                        .lineLimit(1...4)
                        .submitLabel(.done)
                } footer: {
                    Text("Words like tomorrow 5pm, #Collection, @label and p1 set the date, place, label and priority.")
                }
                if let link = model.link {
                    Section("Link (goes in the notes)") { Text(link.absoluteString).font(.footnote).lineLimit(2).foregroundStyle(.secondary) }
                }
                switch model.state {
                case .added(let text): Section { Label(text, systemImage: "checkmark.circle.fill").foregroundStyle(.green) }
                case .failed(let text): Section { Label(text, systemImage: "exclamationmark.triangle").foregroundStyle(.red) }
                default: EmptyView()
                }
            }
            .navigationTitle("Add to Dogear")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel", action: done) }
                ToolbarItem(placement: .confirmationAction) {
                    if model.state == .sending { ProgressView() }
                    else if case .added = model.state { Button("Done", action: done) }
                    else { Button("Add task") { Task { await model.send(); if case .added = model.state { try? await Task.sleep(nanoseconds: 700_000_000); done() } } }.disabled(model.title.trimmingCharacters(in: .whitespaces).isEmpty) }
                }
            }
            .onAppear { focused = true }
        }
    }
}
