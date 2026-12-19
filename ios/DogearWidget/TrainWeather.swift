import SwiftUI
import AppIntents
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
    var settings: TrainWidgetSettings = TrainWidgetSettings()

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

struct TrainWeatherProvider: AppIntentTimelineProvider {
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

    func snapshot(for settings: TrainWidgetSettings, in context: Context) async -> TrainWeatherEntry {
        if context.isPreview { return TrainWeatherEntry(date: .now, data: Self.sample, problem: nil, settings: settings) }
        return await load(settings).first ?? TrainWeatherEntry(date: .now, data: Self.sample, problem: nil, settings: settings)
    }

    func timeline(for settings: TrainWidgetSettings, in context: Context) async -> Timeline<TrainWeatherEntry> {
        let entries = await load(settings)
        // Ask again in 15 minutes (5 if it failed); in between, one entry a minute counts down.
        let again = Date().addingTimeInterval(entries.first?.data == nil ? 5 * 60 : 15 * 60)
        return Timeline(entries: entries, policy: .after(again))
    }

    private func load(_ settings: TrainWidgetSettings) async -> [TrainWeatherEntry] {
        guard let link = Keychain.load(), link.token.hasPrefix("dg1_") else {
            return [TrainWeatherEntry(date: .now, data: nil, problem: "Open Dogear once to show your trains here.", settings: settings)]
        }
        do {
            let raw = try await APIClient(link: link).request("GET", "hub/widget")
            let data = try TrainWeatherData.decode(raw)
            let start = Calendar.current.dateInterval(of: .minute, for: .now)?.start ?? .now
            return [TrainWeatherEntry(date: .now, data: data, problem: nil, settings: settings)]
                + (1...15).map { TrainWeatherEntry(date: start.addingTimeInterval(Double($0) * 60), data: data, problem: nil, settings: settings) }
        } catch {
            return [TrainWeatherEntry(date: .now, data: nil, problem: "Couldn't reach Dogear.", settings: settings)]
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
        .modifier(LookScheme(scheme: isAccessory ? nil : look.scheme))
        .widgetURL(URL(string: "dogear://home"))
        .containerBackground(isAccessory ? AnyShapeStyle(.fill.tertiary) : look.background(weather), for: .widget)
    }

    private var settings: TrainWidgetSettings { entry.settings }
    private var look: WidgetLook { settings.look }
    private var isAccessory: Bool { [.accessoryInline, .accessoryCircular, .accessoryRectangular].contains(family) }
    /// Late times and the umbrella stay readable on the coloured backgrounds.
    private var lateColor: Color { look.onColour ? Color(hex: 0xFFD38A) : .orange }
    private var umbrellaColor: Color { look.onColour ? .white : .blue }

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
            switch settings.trains {
            case .both:
                head(arrow: "arrow.right", title: cityHeading, weather: true, dot: false)
                smallRows(entry.upcoming, count: 3, empty: problemText)
                Divider().padding(.vertical, 2)
                head(arrow: "arrow.left", title: backHeading, weather: false, dot: true)
                smallRows(entry.upcomingBack, count: 3, empty: backProblem)
            case .toCity:
                head(arrow: "arrow.right", title: cityHeading, weather: true, dot: true)
                smallRows(entry.upcoming, count: 6, empty: problemText)
            case .toFairfield:
                head(arrow: "arrow.left", title: backHeading, weather: true, dot: true)
                smallRows(entry.upcomingBack, count: 6, empty: backProblem)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .center)
    }

    private var cityHeading: String { train?.toward.map { "To \($0)" } ?? "To the city" }
    private var backProblem: String { entry.data?.back?.error ?? "No trains home soon" }

    /// A heading row: arrow and where to, then (if switched on) the weather and the status dot.
    private func head(arrow: String, title: String, weather showWeather: Bool, dot: Bool) -> some View {
        HStack(spacing: 3) {
            Image(systemName: arrow)
            Text(title).lineLimit(1).minimumScaleFactor(0.7)
            Spacer(minLength: 2)
            if showWeather && settings.showWeather {
                Image(systemName: symbol).symbolRenderingMode(.multicolor).font(.caption2)
                Text(temp).font(.caption.weight(.bold)).foregroundStyle(.primary).widgetAccentable()
                if let hi = weather?.max { Text("/\(hi)°").font(.system(size: 10, weight: .semibold)) }
                if weather?.rainSoon == true {
                    Image(systemName: "umbrella.fill").font(.system(size: 9)).foregroundStyle(umbrellaColor)
                        .accessibilityLabel("Rain soon")
                }
            }
            if dot && settings.showSites { sitesDot }
        }
        .font(.system(size: 10.5, weight: .semibold)).foregroundStyle(.secondary)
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

    @ViewBuilder private func smallRows(_ list: [TrainDeparture], count: Int, empty: String) -> some View {
        if list.isEmpty {
            Text(empty).font(.caption2).foregroundStyle(.secondary).lineLimit(2)
        } else {
            ForEach(list.prefix(count), id: \.self) { d in
                HStack(alignment: .firstTextBaseline, spacing: 4) {
                    Text(shortWhen(d))
                        .font(.system(size: 13, weight: .bold).monospacedDigit())
                        .strikethrough(d.cancelled)
                        .foregroundStyle(d.cancelled ? .red : .primary)
                        .lineLimit(1).minimumScaleFactor(0.8)
                        .widgetAccentable()
                    Spacer(minLength: 2)
                    Text(shortDetail(d)).font(.system(size: 10).monospacedDigit())
                        .foregroundStyle(d.late > 0 ? lateColor : .secondary).lineLimit(1)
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
                            Text(detail(d)).font(.caption2).foregroundStyle(d.late > 0 ? lateColor : .secondary).lineLimit(1)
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
            if settings.showWeather { mediumWeather }
        }
    }

    @ViewBuilder private var mediumWeather: some View {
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
        AppIntentConfiguration(kind: "DogearTrainWeather", intent: TrainWidgetSettings.self, provider: TrainWeatherProvider()) { entry in
            TrainWeatherView(entry: entry)
        }
        .configurationDisplayName("Next train")
        .description("Your next trains to the city and the weather in Fairfield.")
        .supportedFamilies([.systemSmall, .systemMedium, .accessoryRectangular, .accessoryInline, .accessoryCircular])
    }
}

// MARK: - Edit Widget (Adrian 19 Dec): background colour, which trains, weather, status dot.

enum WidgetLook: String, AppEnum {
    case auto, light, dark, blue, weather

    static var typeDisplayRepresentation: TypeDisplayRepresentation = "Background"
    static var caseDisplayRepresentations: [WidgetLook: DisplayRepresentation] = [
        .auto: "Match iPhone (light or dark)",
        .light: "Light",
        .dark: "Dark grey",
        .blue: "Dogear blue",
        .weather: "Follows the weather",
    ]

    /// White text on these.
    var onColour: Bool { self == .blue || self == .weather }

    var scheme: ColorScheme? {
        switch self {
        case .auto: return nil
        case .light: return .light
        case .dark, .blue, .weather: return .dark
        }
    }

    func background(_ w: WidgetWeather?) -> AnyShapeStyle {
        switch self {
        case .auto: return AnyShapeStyle(.fill.tertiary)
        case .light: return AnyShapeStyle(Color(hex: 0xF2F2F4))
        case .dark: return AnyShapeStyle(Color(hex: 0x1C1C1E))
        case .blue: return Self.gradient(0x4278E0, 0x386BD4)
        case .weather:
            if w?.day == false { return Self.gradient(0x1F2A48, 0x0D1222) }
            if (w?.code ?? 0) >= 3 || w?.rainSoon == true { return Self.gradient(0x8D97A5, 0x5C6672) }
            return Self.gradient(0x4A9BE8, 0x2B6CC4)
        }
    }

    private static func gradient(_ top: UInt32, _ bottom: UInt32) -> AnyShapeStyle {
        AnyShapeStyle(LinearGradient(colors: [Color(hex: top), Color(hex: bottom)], startPoint: .top, endPoint: .bottom))
    }
}

enum WidgetTrains: String, AppEnum {
    case both, toCity, toFairfield

    static var typeDisplayRepresentation: TypeDisplayRepresentation = "Trains"
    static var caseDisplayRepresentations: [WidgetTrains: DisplayRepresentation] = [
        .both: "Both ways (3 each)",
        .toCity: "To the city only (6)",
        .toFairfield: "To Fairfield only (6)",
    ]
}

struct TrainWidgetSettings: WidgetConfigurationIntent {
    static var title: LocalizedStringResource = "Next train"
    static var description = IntentDescription("Choose the colours and what the widget shows.")

    @Parameter(title: "Background", default: .auto) var look: WidgetLook
    @Parameter(title: "Trains", default: .both) var trains: WidgetTrains
    @Parameter(title: "Weather", default: true) var showWeather: Bool
    @Parameter(title: "Sites status dot", default: true) var showSites: Bool

    init() {}
}

private struct LookScheme: ViewModifier {
    let scheme: ColorScheme?
    @ViewBuilder func body(content: Content) -> some View {
        if let scheme { content.environment(\.colorScheme, scheme) } else { content }
    }
}

private extension Color {
    init(hex: UInt32) {
        self.init(red: Double((hex >> 16) & 0xFF) / 255, green: Double((hex >> 8) & 0xFF) / 255, blue: Double(hex & 0xFF) / 255)
    }
}
