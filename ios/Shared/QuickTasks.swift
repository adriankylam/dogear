import Foundation

// Tasks through /api/app/v1/quick/* (Siri, the widget and the share sheet use these).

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
struct QuickOne: Decodable { let task: QuickTask }

extension APIClient {
    func addTask(text: String, notes: String? = nil, timeZone: TimeZone = .current) async throws -> QuickTask {
        var body: [String: Any] = ["text": text]
        if let notes, !notes.isEmpty { body["notes"] = notes }
        let data = try await request("POST", "quick/tasks", query: [URLQueryItem(name: "tz", value: timeZone.identifier)], json: body)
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


// The Share button's other targets: a Dogear page with the link, and Paws or Scout through
// POST /api/app/v1/hub/share (owner only).
struct ShareResult: Decodable { let ok: Bool; let to: String?; let url: String?; let book: String? }

extension APIClient {
    /// A page: your note, the selected text as a quote, then the link (title as its words).
    func createClip(title: String, link: URL?, quote: String, note: String) async throws -> String {
        let id = Self.newID()
        var blocks: [[String: Any]] = []
        for line in note.components(separatedBy: "\n") where !line.trimmingCharacters(in: .whitespaces).isEmpty {
            blocks.append(["id": Self.newID(10), "type": "p", "text": Self.escape(line)])
        }
        for line in quote.prefix(20000).components(separatedBy: "\n") where !line.trimmingCharacters(in: .whitespaces).isEmpty {
            blocks.append(["id": Self.newID(10), "type": "quote", "text": Self.escape(line)])
        }
        if let link {
            let href = Self.escape(link.absoluteString).replacingOccurrences(of: "\"", with: "&quot;")
            blocks.append(["id": Self.newID(10), "type": "p", "text": "<a href=\"\(href)\">\(Self.escape(link.host ?? link.absoluteString))</a>"])
        }
        _ = try await request("POST", "pages", json: ["id": id, "title": title, "content": blocks])
        return id
    }

    func share(to: String, link: URL, title: String, text: String, note: String) async throws -> ShareResult {
        let data = try await request("POST", "hub/share", json: ["to": to, "url": link.absoluteString, "title": title, "text": text, "note": note])
        return try JSONDecoder().decode(ShareResult.self, from: data)
    }
}
