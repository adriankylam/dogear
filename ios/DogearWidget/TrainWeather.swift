import SwiftUI
import WidgetKit

// "Next train" on the Home Screen and Lock Screen: the next trains from home toward the city
// (adrianlam.com's departures board, the same stops as Dogear's Home) and the weather in
// Fairfield now, from GET /api/app/v1/hub/widget. Owner only (the board is the owner's).
// The widget asks every 15 minutes and counts the minutes down on its own in between.

struct TrainDeparture: Decodable, Hashable {
    let at: Date
    let live: Bool
    let late: Int
    let cancelled: Bool
    let platform: String?
    let destination: String?
}

struct TrainBoard: Decodable {
    let stop: String?
    let toward: String?
    let departures: [TrainDeparture]
    let stale: Bool?
    let error: String?
    let disruption: String?
}

struct WidgetWeather: Decodable {
    let place: String?
    let temp: Int?
    let code: Int?
    let text: String?
    let day: Bool?
    let max: Int?
    let min: Int?
    let rain: Int?
    /// Rain likely in the next 3 hours (server decides). Nil from older servers.
    var rainSoon: Bool? = nil
}

/// The homepage's uptime dot: Kennel's checked sites and how many are down.
struct WidgetSites: Decodable {
    let total: Int
    let down: Int
}

struct TrainWeatherData: Decodable {
    let train: TrainBoard?
    /// Trains home (from the city), with the time each reaches the station. Nil from older servers.
    var back: TrainBoard? = nil
    let weather: WidgetWeather?
    var sites: WidgetSites? = nil

    static func decode(_ data: Data) throws -> TrainWeatherData {
        let d = JSONDecoder()
        d.dateDecodingStrategy = .custom { dec in
            let s = try dec.singleValueContainer().decode(String.self)
            let f = ISO8601DateFormatter()
            f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
            if let date = f.date(from: s) { return date }
            f.formatOptions = [.withInternetDateTime]
            if let date = f.date(from: s) { return date }
            throw DecodingError.dataCorrupted(.init(codingPath: dec.codingPath, debugDescription: "Bad date \(s)"))
        }
        return try d.decode(TrainWeatherData.self, from: data)
    }
}

struct TrainWeatherEntry: TimelineEntry {
    let date: Date
    let data: TrainWeatherData?
    let problem: String?

    /// Trains still to come at this entry's time (a train that left a minute ago is gone).
    var upcoming: [TrainDeparture] {
        (data?.train?.departures ?? []).filter { $0.at.timeIntervalSince(date) > -30 }
    }

    var next: TrainDeparture? { upcoming.first { !$0.cancelled } }

    /// Trains home still to come at this entry's time.
    var upcomingBack: [TrainDeparture] {
        (data?.back?.departures ?? []).filter { $0.at.timeIntervalSince(date) > -30 }
    }

    func minutes(_ d: TrainDeparture) -> Int { max(0, Int((d.at.timeIntervalSince(date) / 60).rounded(.down))) }

    func when(_ d: TrainDeparture) -> String {
        if d.cancelled { return "Cancelled" }
        let m = minutes(d)
        return m == 0 ? "Now" : m < 60 ? "\(m) min" : TrainWords.clock(d.at)
    }
}

enum TrainWords {
    static func clock(_ date: Date) -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_AU")
        f.timeZone = TimeZone(identifier: "Australia/Melbourne")
        f.dateFormat = "h:mm"
        return f.string(from: date)
    }

    /// Open-Meteo's weather code as an SF Symbol.
    static func symbol(_ code: Int?, day: Bool) -> String {
        switch code ?? -1 {
        case 0: return day ? "sun.max.fill" : "moon.stars.fill"
        case 1, 2: return day ? "cloud.sun.fill" : "cloud.moon.fill"
        case 3: return "cloud.fill"
        case 45, 48: return "cloud.fog.fill"
        case 51...57: return "cloud.drizzle.fill"
        case 61...67, 80...82: return "cloud.rain.fill"
        case 71...77, 85, 86: return "cloud.snow.fill"
        case 95...99: return "cloud.bolt.rain.fill"
        default: return "thermometer.medium"
        }
    }
}

struct TrainWeatherProvider: TimelineProvider {
    static let sample: TrainWeatherData = {
        let now = Date()
        return TrainWeatherData(
            train: TrainBoard(stop: "Fairfield", toward: "City", departures: [
                TrainDeparture(at: now.addingTimeInterval(4 * 60), live: true, late: 0, cancelled: false, platform: "1", destination: "Flinders Street"),
                TrainDeparture(at: now.addingTimeInterval(16 * 60), live: true, late: 2, cancelled: false, platform: "1", destination: "Flinders Street"),
                TrainDeparture(at: now.addingTimeInterval(28 * 60), live: false, late: 0, cancelled: false, platform: "1", destination: "Flinders Street"),
            ], stale: false, error: nil, disruption: nil),
            back: TrainBoard(stop: "Fairfield", toward: nil, departures: [
                TrainDeparture(at: now.addingTimeInterval(9 * 60), live: true, late: 0, cancelled: false, platform: "2", destination: "Hurstbridge"),
                TrainDeparture(at: now.addingTimeInterval(27 * 60), live: true, late: 1, cancelled: false, platform: "2", destination: "Hurstbridge"),
                TrainDeparture(at: now.addingTimeInterval(45 * 60), live: false, late: 0, cancelled: false, platform: "2", destination: "Hurstbridge"),
            ], stale: false, error: nil, disruption: nil),
            weather: WidgetWeather(place: "Fairfield", temp: 22, code: 2, text: "Partly cloudy", day: true, max: 27, min: 14, rain: 20, rainSoon: true),
            sites: WidgetSites(total: 12, down: 0))
    }()

    func placeholder(in context: Context) -> TrainWeatherEntry {
        TrainWeatherEntry(date: .now, data: Self.sample, problem: nil)
    }

    func getSnapshot(in context: Context, completion: @escaping (TrainWeatherEntry) -> Void) {
        if context.isPreview { completion(placeholder(in: context)); return }
        Task { completion(await load().first ?? placeholder(in: context)) }
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<TrainWeatherEntry>) -> Void) {
        Task {
            let entries = await load()
            // Ask again in 15 minutes (5 if it failed); in between, one entry a minute counts down.
            let again = Date().addingTimeInterval(entries.first?.data == nil ? 5 * 60 : 15 * 60)
            completion(Timeline(entries: entries, policy: .after(again)))
        }
    }

    private func load() async -> [TrainWeatherEntry] {
        guard let link = Keychain.load(), link.token.hasPrefix("dg1_") else {
            return [TrainWeatherEntry(date: .now, data: nil, problem: "Open Dogear once to show your trains here.")]
        }
        do {
            let raw = try await APIClient(link: link).request("GET", "hub/widget")
            let data = try TrainWeatherData.decode(raw)
            let start = Calendar.current.dateInterval(of: .minute, for: .now)?.start ?? .now
            return [TrainWeatherEntry(date: .now, data: data, problem: nil)]
                + (1...15).map { TrainWeatherEntry(date: start.addingTimeInterval(Double($0) * 60), data: data, problem: nil) }
        } catch {
            return [TrainWeatherEntry(date: .now, data: nil, problem: "Couldn't reach Dogear.")]
        }
    }
}

struct TrainWeatherView: View {
    @Environment(\.widgetFamily) private var family
    let entry: TrainWeatherEntry

    var body: some View {
        Group {
            switch family {
            case .accessoryInline: Text(inlineText)
            case .accessoryCircular: circular
            case .accessoryRectangular: rectangular
            case .systemMedium: medium
            default: small
            }
        }
        .widgetURL(URL(string: "dogear://home"))
        .containerBackground(.fill.tertiary, for: .widget)
    }

    private var weather: WidgetWeather? { entry.data?.weather }
    private var train: TrainBoard? { entry.data?.train }

    private var temp: String { weather?.temp.map { "\($0)°" } ?? "–" }
    private var symbol: String { TrainWords.symbol(weather?.code, day: weather?.day ?? true) }
    private var heading: String {
        [train?.stop, train?.toward.map { "to \($0)" }].compactMap { $0 }.joined(separator: " ")
    }

    private var inlineText: String {
        if let n = entry.next { return "🚆 \(entry.when(n)) · \(temp)" }
        return entry.data == nil ? "Dogear" : "No trains soon · \(temp)"
    }

    private var circular: some View {
        ZStack {
            AccessoryWidgetBackground()
            VStack(spacing: 0) {
                Image(systemName: "tram.fill").font(.caption2)
                if let n = entry.next {
                    Text(entry.minutes(n) < 60 ? "\(entry.minutes(n))" : TrainWords.clock(n.at)).font(.title3.bold()).minimumScaleFactor(0.6)
                    Text("min").font(.system(size: 9))
                } else { Text("–").font(.title3.bold()) }
            }
        }
    }

    private var rectangular: some View {
        VStack(alignment: .leading, spacing: 1) {
            HStack(spacing: 4) {
                Image(systemName: "tram.fill")
                Text(entry.upcoming.prefix(3).map { entry.when($0) }.joined(separator: ", ").ifEmpty(problemText)).lineLimit(1)
            }.font(.headline).widgetAccentable()
            Text(heading.ifEmpty("Next trains")).font(.caption).lineLimit(1)
            HStack(spacing: 3) {
                Image(systemName: symbol)
                Text("\(temp) \(weather?.text ?? "")").lineLimit(1)
            }.font(.caption)
        }
    }

    private var problemText: String {
        entry.problem ?? train?.error ?? "No trains soon"
    }

    /// Small (Adrian 18 Dec): split in two, 3 trains Fairfield to City on top and 3 trains
    /// City to Fairfield below (time they reach Fairfield), current temperature beside the heading,
    /// all centred top to bottom.
    private var small: some View {
        VStack(alignment: .leading, spacing: 1) {
            HStack(spacing: 3) {
                Image(systemName: "arrow.right")
                Text(train?.toward.map { "To \($0)" } ?? "To the city").lineLimit(1).minimumScaleFactor(0.7)
                Spacer(minLength: 2)
                Image(systemName: symbol).symbolRenderingMode(.multicolor).font(.caption2)
                Text(temp).font(.caption.weight(.bold)).foregroundStyle(.primary).widgetAccentable()
                if let hi = weather?.max { Text("/\(hi)°").font(.system(size: 10, weight: .semibold)) }
                if weather?.rainSoon == true {
                    Image(systemName: "umbrella.fill").font(.system(size: 9)).foregroundStyle(.blue)
                        .accessibilityLabel("Rain soon")
                }
            }
            .font(.system(size: 10.5, weight: .semibold)).foregroundStyle(.secondary)
            smallRows(entry.upcoming, empty: problemText)
            Divider().padding(.vertical, 2)
            HStack(spacing: 3) {
                Image(systemName: "arrow.left")
                Text(backHeading).lineLimit(1).minimumScaleFactor(0.7)
                Spacer(minLength: 2)
                sitesDot
            }
            .font(.system(size: 10.5, weight: .semibold)).foregroundStyle(.secondary)
            smallRows(entry.upcomingBack, empty: entry.data?.back?.error ?? "No trains home soon")
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .center)
    }

    /// The homepage's uptime dot: quiet green when every site is up, red with a count when not.
    @ViewBuilder private var sitesDot: some View {
        if let s = entry.data?.sites, s.total > 0 {
            HStack(spacing: 2) {
                Circle().fill(s.down > 0 ? Color.red : Color.green.opacity(0.7)).frame(width: 6, height: 6)
                if s.down > 0 { Text("\(s.down)").font(.system(size: 9, weight: .bold)).foregroundStyle(.red) }
            }
            .accessibilityLabel(s.down > 0 ? "\(s.down) of \(s.total) sites down" : "All sites up")
        }
    }

    private var backHeading: String {
        guard let stop = entry.data?.back?.stop else { return "Trains home" }
        return "To \(stop)"
    }

    @ViewBuilder private func smallRows(_ list: [TrainDeparture], empty: String) -> some View {
        if list.isEmpty {
            Text(empty).font(.caption2).foregroundStyle(.secondary).lineLimit(2)
        } else {
            ForEach(list.prefix(3), id: \.self) { d in
                HStack(alignment: .firstTextBaseline, spacing: 4) {
                    Text(shortWhen(d))
                        .font(.system(size: 13, weight: .bold).monospacedDigit())
                        .strikethrough(d.cancelled)
                        .foregroundStyle(d.cancelled ? .red : .primary)
                        .lineLimit(1).minimumScaleFactor(0.8)
                        .widgetAccentable()
                    Spacer(minLength: 2)
                    Text(shortDetail(d)).font(.system(size: 10).monospacedDigit())
                        .foregroundStyle(d.late > 0 ? .orange : .secondary).lineLimit(1)
                }
            }
        }
    }

    /// "14 min", or "1 h 02" an hour or more away (the clock time is beside it already).
    private func shortWhen(_ d: TrainDeparture) -> String {
        if d.cancelled { return "Cancelled" }
        let m = entry.minutes(d)
        return m == 0 ? "Now" : m < 60 ? "\(m) min" : String(format: "%d h %02d", m / 60, m % 60)
    }

    /// "9:51 · +2" beside a train in the small widget.
    private func shortDetail(_ d: TrainDeparture) -> String {
        var parts = [TrainWords.clock(d.at)]
        if d.late > 0 { parts.append("+\(d.late)") }
        return parts.joined(separator: " · ")
    }

    private var medium: some View {
        HStack(alignment: .top, spacing: 12) {
            VStack(alignment: .leading, spacing: 4) {
                Label(heading.ifEmpty("Next trains"), systemImage: "tram.fill")
                    .font(.caption.weight(.semibold)).foregroundStyle(.secondary).lineLimit(1)
                if entry.upcoming.isEmpty {
                    Spacer(minLength: 0)
                    Text(problemText).font(.footnote).foregroundStyle(.secondary).lineLimit(3)
                } else {
                    ForEach(entry.upcoming.prefix(3), id: \.self) { d in
                        HStack(alignment: .firstTextBaseline) {
                            Text(entry.when(d))
                                .font(.headline.monospacedDigit())
                                .strikethrough(d.cancelled)
                                .foregroundStyle(d.cancelled ? .red : .primary)
                            Spacer(minLength: 4)
                            Text(detail(d)).font(.caption2).foregroundStyle(d.late > 0 ? .orange : .secondary).lineLimit(1)
                        }
                    }
                }
                Spacer(minLength: 0)
                if let dis = train?.disruption {
                    Label(dis, systemImage: "exclamationmark.triangle.fill").font(.caption2).foregroundStyle(.orange).lineLimit(1)
                } else if train?.stale == true {
                    Text("Timetable times (not live)").font(.caption2).foregroundStyle(.secondary)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            Divider()
            VStack(alignment: .leading, spacing: 3) {
                Text(weather?.place ?? "Weather").font(.caption.weight(.semibold)).foregroundStyle(.secondary).lineLimit(1)
                HStack(spacing: 4) {
                    Image(systemName: symbol).symbolRenderingMode(.multicolor).font(.title2)
                    Text(temp).font(.system(size: 28, weight: .bold, design: .rounded))
                }
                if let t = weather?.text { Text(t).font(.caption).lineLimit(1) }
                if let hi = weather?.max, let lo = weather?.min { Text("H \(hi)°  L \(lo)°").font(.caption2).foregroundStyle(.secondary) }
                if let r = weather?.rain, r > 0 { Label("\(r)%", systemImage: "umbrella.fill").font(.caption2).foregroundStyle(.secondary) }
                Spacer(minLength: 0)
            }
            .frame(width: 96, alignment: .leading)
        }
    }

    /// "4:52 · plat 1 · 2 late" under a train.
    private func detail(_ d: TrainDeparture) -> String {
        var parts = [TrainWords.clock(d.at)]
        if let p = d.platform { parts.append("plat \(p)") }
        if d.late > 0 { parts.append("\(d.late) late") }
        if !d.live && !d.cancelled { parts.append("timetable") }
        return parts.joined(separator: " · ")
    }
}

private extension String {
    func ifEmpty(_ other: String) -> String { isEmpty ? other : self }
}

struct TrainWeatherWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "DogearTrainWeather", provider: TrainWeatherProvider()) { entry in
            TrainWeatherView(entry: entry)
        }
        .configurationDisplayName("Next train")
        .description("Your next trains to the city and the weather in Fairfield.")
        .supportedFamilies([.systemSmall, .systemMedium, .accessoryRectangular, .accessoryInline, .accessoryCircular])
    }
}
