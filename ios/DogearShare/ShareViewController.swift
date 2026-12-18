import SwiftUI
import UIKit
import UniformTypeIdentifiers

// "Dogear" in the Share sheet: one button that sends a web page (or text) to
//   Task   a Dogear task; the words are read like quick add ("tomorrow 5pm #Home p1"), the link goes in its notes
//   Note   a Dogear page with the link, any selected text as a quote, and your note
//   Paws   Paws' Saved list, to read later (owner only)
//   Scout  a page in the Scout wiki's Inbox book (owner only)
// Safari hands over the page's title and selected text through Preprocess.js.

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

enum ShareTarget: String, CaseIterable, Identifiable {
    case task, note, paws, scout
    var id: String { rawValue }
    var label: String {
        switch self {
        case .task: return "Task"
        case .note: return "Note"
        case .paws: return "Paws"
        case .scout: return "Scout"
        }
    }
    var ownerOnly: Bool { self == .paws || self == .scout }
    var button: String {
        switch self {
        case .task: return "Add task"
        case .note: return "Save note"
        case .paws: return "Save"
        case .scout: return "Add page"
        }
    }
}

@MainActor
final class ShareModel: ObservableObject {
    @Published var title = ""
    @Published var note = ""
    @Published var selection = ""
    @Published var link: URL?
    @Published var state: State = .editing
    @Published var target: ShareTarget {
        didSet { UserDefaults.standard.set(target.rawValue, forKey: "shareTarget") }
    }
    enum State: Equatable { case editing, sending, added(String), failed(String) }

    let device = Keychain.load()
    var isOwner: Bool { device?.token.hasPrefix("dg1_") ?? false }
    var targets: [ShareTarget] { ShareTarget.allCases.filter { isOwner || !$0.ownerOnly } }

    init() {
        let saved = ShareTarget(rawValue: UserDefaults.standard.string(forKey: "shareTarget") ?? "") ?? .task
        target = saved
        if saved.ownerOnly && !isOwner { target = .task }
    }

    func read(_ items: [NSExtensionItem]) async {
        var pageTitle = ""
        for item in items {
            if let text = item.attributedContentText?.string, !text.isEmpty, title.isEmpty { title = text }
            for provider in item.attachments ?? [] {
                // Safari: the page's own title, address and selected text (Preprocess.js).
                if provider.hasItemConformingToTypeIdentifier(UTType.propertyList.identifier),
                   let dict = try? await provider.loadItem(forTypeIdentifier: UTType.propertyList.identifier) as? NSDictionary,
                   let page = dict[NSExtensionJavaScriptPreprocessingResultsKey] as? [String: Any] {
                    if let u = page["url"] as? String, let url = URL(string: u), url.scheme?.hasPrefix("http") == true { link = url }
                    if let t = page["title"] as? String { pageTitle = t }
                    if let s = page["selection"] as? String { selection = s }
                } else if provider.hasItemConformingToTypeIdentifier(UTType.url.identifier),
                          let url = try? await provider.loadItem(forTypeIdentifier: UTType.url.identifier) as? URL {
                    if url.isFileURL { continue }
                    if link == nil { link = url }
                } else if provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier),
                          let text = try? await provider.loadItem(forTypeIdentifier: UTType.plainText.identifier) as? String {
                    if let url = URL(string: text.trimmingCharacters(in: .whitespacesAndNewlines)), url.scheme?.hasPrefix("http") == true { if link == nil { link = url } }
                    else if title.isEmpty { title = text }
                }
            }
        }
        if title.isEmpty || title == link?.absoluteString { title = pageTitle }
        if title.isEmpty, let link { title = link.host.map { "Read \($0)" } ?? "Read this" }
        title = String(title.prefix(300)).replacingOccurrences(of: "\n", with: " ")
        if selection.isEmpty == false, selection == title { selection = "" }
    }

    var canSend: Bool {
        let t = title.trimmingCharacters(in: .whitespacesAndNewlines)
        switch target {
        case .task, .note: return !t.isEmpty
        case .paws, .scout: return link != nil
        }
    }

    func send() async {
        guard let device else { state = .failed("Open Dogear once and link it, then share again."); return }
        let text = title.trimmingCharacters(in: .whitespacesAndNewlines)
        let api = APIClient(link: device)
        state = .sending
        do {
            switch target {
            case .task:
                var notes = [link?.absoluteString, note.isEmpty ? nil : note].compactMap { $0 }.joined(separator: "\n\n")
                if !selection.isEmpty { notes += (notes.isEmpty ? "" : "\n\n") + "“\(selection.prefix(2000))”" }
                let task = try await api.addTask(text: text, notes: notes.isEmpty ? nil : notes)
                state = .added(task.project.map { "Added to \($0.name)" } ?? "Added to the Inbox")
            case .note:
                _ = try await api.createClip(title: text, link: link, quote: selection, note: note)
                state = .added("Saved to Notes")
            case .paws:
                _ = try await api.share(to: "paws", link: link!, title: text, text: "", note: note)
                state = .added("Saved to Paws (Saved)")
            case .scout:
                let r = try await api.share(to: "scout", link: link!, title: text, text: selection, note: note)
                let book = r.book ?? "Inbox"
                state = .added("Added to Scout’s \(book)")
            }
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
                if model.targets.count > 1 {
                    Section {
                        Picker("Send to", selection: $model.target) {
                            ForEach(model.targets) { Text($0.label).tag($0) }
                        }
                        .pickerStyle(.segmented)
                        .disabled(model.state == .sending)
                    }
                }
                Section {
                    TextField(model.target == .task ? "Task" : "Title", text: $model.title, axis: .vertical)
                        .focused($focused)
                        .lineLimit(1...4)
                        .submitLabel(.done)
                    if model.target != .task || !model.selection.isEmpty || model.link != nil {
                        TextField("Add a note (optional)", text: $model.note, axis: .vertical).lineLimit(1...4)
                    }
                } footer: {
                    Text(footer)
                }
                if !model.selection.isEmpty, model.target != .paws {
                    Section("Selected text") { Text(model.selection).font(.footnote).lineLimit(5).foregroundStyle(.secondary) }
                }
                if let link = model.link {
                    Section("Link") { Text(link.absoluteString).font(.footnote).lineLimit(2).foregroundStyle(.secondary) }
                }
                switch model.state {
                case .added(let text): Section { Label(text, systemImage: "checkmark.circle.fill").foregroundStyle(.green) }
                case .failed(let text): Section { Label(text, systemImage: "exclamationmark.triangle").foregroundStyle(.red) }
                default: EmptyView()
                }
            }
            .navigationTitle("Send to \(model.target == .task || model.target == .note ? "Dogear" : model.target.label)")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel", action: done) }
                ToolbarItem(placement: .confirmationAction) {
                    if model.state == .sending { ProgressView() }
                    else if case .added = model.state { Button("Done", action: done) }
                    else {
                        Button(model.target.button) {
                            Task { await model.send(); if case .added = model.state { try? await Task.sleep(nanoseconds: 700_000_000); done() } }
                        }
                        .disabled(!model.canSend)
                    }
                }
            }
            .onAppear { focused = model.target == .task }
        }
    }

    private var footer: String {
        switch model.target {
        case .task: return "Words like tomorrow 5pm, #Collection, @label and p1 set the date, place, label and priority. The link goes in the task's notes."
        case .note: return "A new page in Notes with the link, any selected text as a quote, and your note."
        case .paws: return model.link == nil ? "Paws saves web pages. Share a page from Safari or another app." : "Saved in Paws to read later. Paws fetches the full article."
        case .scout: return model.link == nil ? "Scout saves web pages. Share a page from Safari or another app." : "A new page in Scout's Inbox book with the link, any selected text and your note."
        }
    }
}
