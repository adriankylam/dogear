import Foundation

/// The parts of a page the native screens need (the editor itself reads full pages in the web view).
struct PageSummary: Codable, Identifiable, Hashable {
    let id: String
    var parent_id: String?
    var kind: String
    var title: String
    var icon: String?
    var pos: String
    var fav: Int?
    var template: Int?
    var trashed_at: Double?
    var updated_at: Double
    /// The space the page is in (a private space or a shared one); nil from older servers.
    var space_id: String?

    var displayTitle: String { title.isEmpty ? "Untitled" : title }
    var isFavourite: Bool { (fav ?? 0) != 0 }
    var isTemplate: Bool { (template ?? 0) != 0 }
    var isTrashed: Bool { trashed_at != nil }

    enum CodingKeys: String, CodingKey { case id, parent_id, kind, title, icon, pos, fav, template, trashed_at, updated_at, space_id }

    init(id: String, parent_id: String?, kind: String, title: String, icon: String?, pos: String,
         fav: Int?, template: Int?, trashed_at: Double?, updated_at: Double, space_id: String? = nil) {
        self.id = id; self.parent_id = parent_id; self.kind = kind; self.title = title; self.icon = icon
        self.pos = pos; self.fav = fav; self.template = template; self.trashed_at = trashed_at; self.updated_at = updated_at
        self.space_id = space_id
    }

    // The server sends fav and template as true/false; the saved copy on the phone uses 0/1.
    // Both are read here, so a change on either side can't stop the list loading.
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        parent_id = try c.decodeIfPresent(String.self, forKey: .parent_id)
        kind = (try? c.decodeIfPresent(String.self, forKey: .kind)) ?? "page"
        title = (try? c.decodeIfPresent(String.self, forKey: .title)) ?? ""
        icon = try? c.decodeIfPresent(String.self, forKey: .icon)
        pos = (try? c.decodeIfPresent(String.self, forKey: .pos)) ?? ""
        fav = Self.flag(c, .fav)
        template = Self.flag(c, .template)
        trashed_at = try? c.decodeIfPresent(Double.self, forKey: .trashed_at)
        updated_at = (try? c.decodeIfPresent(Double.self, forKey: .updated_at)) ?? 0
        space_id = try? c.decodeIfPresent(String.self, forKey: .space_id)
    }

    private static func flag(_ c: KeyedDecodingContainer<CodingKeys>, _ key: CodingKeys) -> Int? {
        if let b = try? c.decodeIfPresent(Bool.self, forKey: key) { return b ? 1 : 0 }
        if let i = try? c.decodeIfPresent(Int.self, forKey: key) { return i }
        return nil
    }
}

/// A space: the person's private one, or a shared one (Family...) with their role in it.
struct SpaceInfo: Codable, Identifiable, Hashable {
    let id: String
    var name: String
    var icon: String?
    var kind: String
    var role: String?

    var isPersonal: Bool { kind == "personal" }
    var label: String { isPersonal ? "Private" : name }
    var symbol: String { icon?.isEmpty == false ? icon! : (isPersonal ? "🔒" : "👥") }
}

struct TreeResponse: Decodable {
    let now: Double
    let full: Bool
    let pages: [PageSummary]
    let gone: [String]
    var spaces: [SpaceInfo]? = nil
    var personal: String? = nil
}

struct APIError: LocalizedError, Decodable {
    struct Body: Decodable { let code: String?; let message: String? }
    let error: Body
    var status: Int = 0
    var errorDescription: String? { error.message ?? "Something went wrong (\(status))" }
    enum CodingKeys: String, CodingKey { case error }
}

/// Talks to /api/app/v1 with this device's token.
struct APIClient {
    let link: PairLink
    var session: URLSession = .shared

    func request(_ method: String, _ path: String, query: [URLQueryItem] = [], json: Any? = nil) async throws -> Data {
        var parts = URLComponents(url: link.server.appendingPathComponent("api/app/v1/" + path), resolvingAgainstBaseURL: false)!
        if !query.isEmpty { parts.queryItems = query }
        var req = URLRequest(url: parts.url!)
        req.httpMethod = method
        req.setValue("Bearer \(link.token)", forHTTPHeaderField: "Authorization")
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        req.timeoutInterval = 20
        if let json {
            req.httpBody = try JSONSerialization.data(withJSONObject: json)
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        let (data, res) = try await session.data(for: req)
        let status = (res as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(status) else {
            var err = (try? JSONDecoder().decode(APIError.self, from: data)) ?? APIError(error: .init(code: nil, message: nil))
            err.status = status
            throw err
        }
        return data
    }

    func tree(since: Double) async throws -> TreeResponse {
        let data = try await request("GET", "tree", query: [URLQueryItem(name: "since", value: String(Int64(since)))])
        return try JSONDecoder().decode(TreeResponse.self, from: data)
    }

    /// Makes a page with a title and plain-text paragraphs. Returns its id.
    func createPage(title: String, text: String, parent: String? = nil) async throws -> String {
        let id = Self.newID()
        let blocks: [[String: Any]] = text
            .components(separatedBy: "\n")
            .map { line in ["id": Self.newID(10), "type": "p", "text": Self.escape(line)] }
        var body: [String: Any] = ["id": id, "title": title, "content": text.isEmpty ? [] : blocks]
        if let parent { body["parent_id"] = parent }
        _ = try await request("POST", "pages", json: body)
        return id
    }

    static func newID(_ n: Int = 16) -> String {
        let abc = Array("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789")
        return String((0..<n).map { _ in abc[Int.random(in: 0..<abc.count)] })
    }

    /// Block text is HTML: keep what was typed as plain text.
    static func escape(_ s: String) -> String {
        s.replacingOccurrences(of: "&", with: "&amp;")
            .replacingOccurrences(of: "<", with: "&lt;")
            .replacingOccurrences(of: ">", with: "&gt;")
    }
}

/// The page list, kept on the device so it shows at once and only changes are fetched.
enum PageCache {
    struct Stored: Codable {
        var since: Double
        var pages: [String: PageSummary]
        var spaces: [SpaceInfo]? = nil
        var personal: String? = nil
    }

    static var file: URL {
        FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("page-list.json")
    }

    static func load() -> Stored {
        guard let data = try? Data(contentsOf: file), let s = try? JSONDecoder().decode(Stored.self, from: data) else {
            return Stored(since: 0, pages: [:])
        }
        return s
    }

    static func save(_ s: Stored) {
        try? FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        if let data = try? JSONEncoder().encode(s) { try? data.write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication]) }
    }

    static func clear() { try? FileManager.default.removeItem(at: file) }

    /// Applies a tree response (full or changes only) to the stored list.
    static func merge(_ stored: Stored, _ r: TreeResponse) -> Stored {
        var s = stored
        if r.full { s.pages = [:] }
        for p in r.pages { s.pages[p.id] = p }
        for id in r.gone { s.pages[id] = nil }
        if let spaces = r.spaces { s.spaces = spaces; s.personal = r.personal }
        s.since = r.now
        return s
    }
}
