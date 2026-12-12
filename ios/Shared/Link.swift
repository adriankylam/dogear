import Foundation
import Security

// Shared by the app, its widget and its share sheet: the device link and the API client.

/// What a link code (QR) holds: dogear://pair?server=https://dogear.example.com&token=dg1_...&name=iPhone
/// (dg1_ tokens are the owner's; people invited to shared spaces get cl1_ tokens from Collar).
struct PairLink: Codable, Equatable {
    let server: URL
    let token: String
    let name: String

    /// Reads a link code. Only https servers are accepted (http only for localhost while testing).
    static func parse(_ text: String) -> PairLink? {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let parts = URLComponents(string: trimmed),
              parts.scheme == "dogear", parts.host == "pair" else { return nil }
        let items = Dictionary((parts.queryItems ?? []).map { ($0.name, $0.value ?? "") }, uniquingKeysWith: { a, _ in a })
        guard let serverText = items["server"], let server = URL(string: serverText),
              let host = server.host, !host.isEmpty,
              let token = items["token"], token.range(of: #"^(dg1_[A-Za-z0-9]{40}|cl1_[A-Za-z0-9_-]{43})$"#, options: .regularExpression) != nil
        else { return nil }
        let local = host == "localhost" || host == "127.0.0.1"
        guard server.scheme == "https" || (server.scheme == "http" && local) else { return nil }
        guard server.path.isEmpty || server.path == "/" else { return nil }
        let name = (items["name"] ?? "").isEmpty ? "iPhone" : items["name"]!
        return PairLink(server: server, token: token, name: name)
    }
}

/// The device link lives in the Keychain (this device only, readable after the first unlock), in a
/// group the app, its widget and its share sheet can all read. If that group isn't available (a
/// build signed without it), the link is kept in the app's own place and the extensions ask the
/// person to open Dogear.
enum Keychain {
    static let service = "com.adrianlam.dogear.link"

    /// "<team id>.com.adrianlam.dogear.shared", worked out from where this app's own items go.
    static let group: String? = {
        let probe: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: "com.adrianlam.dogear.probe",
            kSecAttrAccount as String: "probe",
            kSecReturnAttributes as String: true,
        ]
        var out: AnyObject?
        var status = SecItemCopyMatching(probe as CFDictionary, &out)
        if status == errSecItemNotFound {
            var add = probe
            add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
            status = SecItemAdd(add as CFDictionary, &out)
        }
        guard status == errSecSuccess, let attrs = out as? [String: Any],
              let own = attrs[kSecAttrAccessGroup as String] as? String,
              let dot = own.firstIndex(of: "."), own.distance(from: own.startIndex, to: dot) == 10 else { return nil }
        return String(own[..<dot]) + ".com.adrianlam.dogear.shared"
    }()

    private static func base() -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: "device"]
    }

    static func save(_ link: PairLink) {
        guard let data = try? JSONEncoder().encode(link) else { return }
        delete()
        var query = base()
        query[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        query[kSecValueData as String] = data
        if let group {
            var shared = query
            shared[kSecAttrAccessGroup as String] = group
            if SecItemAdd(shared as CFDictionary, nil) == errSecSuccess { return }
        }
        SecItemAdd(query as CFDictionary, nil)
    }

    /// Looks in every group this app or extension can read.
    static func load() -> PairLink? {
        var query = base()
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var out: AnyObject?
        guard SecItemCopyMatching(query as CFDictionary, &out) == errSecSuccess, let data = out as? Data else { return nil }
        return try? JSONDecoder().decode(PairLink.self, from: data)
    }

    /// Moves a link saved by an older version into the shared group.
    static func shareIfNeeded() {
        guard let group, let link = load() else { return }
        var query = base()
        query[kSecAttrAccessGroup as String] = group
        query[kSecReturnAttributes as String] = true
        var out: AnyObject?
        if SecItemCopyMatching(query as CFDictionary, &out) == errSecSuccess { return }
        save(link)
    }

    static func delete() {
        SecItemDelete(base() as CFDictionary)
    }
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

