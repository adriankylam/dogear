import SwiftUI
import WidgetKit

// Howl glances: a script sends a short status (title, text, subtext, count, percent) to
// howl.adrianlam.com/1/glances.json, and this widget shows the latest. Howl sends a silent
// push when it changes; the widget also looks again every 15 minutes.

struct Glance: Decodable {
    let device: String?
    let title: String?
    let text: String?
    let subtext: String?
    let count: Int?
    let percent: Int?
    let updated: Double
}

private struct GlancesResponse: Decodable { let glances: [Glance] }

struct GlanceEntry: TimelineEntry {
    let date: Date
    let glance: Glance?
    let problem: String?
}

struct GlanceProvider: TimelineProvider {
    func placeholder(in context: Context) -> GlanceEntry {
        GlanceEntry(date: .now, glance: Glance(device: "", title: "Backups", text: "All good", subtext: "Last run 2:00 AM", count: 9, percent: 72, updated: Date().timeIntervalSince1970 * 1000), problem: nil)
    }

    func getSnapshot(in context: Context, completion: @escaping (GlanceEntry) -> Void) {
        if context.isPreview { completion(placeholder(in: context)); return }
        Task { completion(await load()) }
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<GlanceEntry>) -> Void) {
        Task { completion(Timeline(entries: [await load()], policy: .after(Date().addingTimeInterval(15 * 60)))) }
    }

    private func load() async -> GlanceEntry {
        guard let link = Keychain.load(), link.token.hasPrefix("dg1_") else {
            return GlanceEntry(date: .now, glance: nil, problem: "Open Dogear once to show Howl glances here.")
        }
        do {
            let data = try await APIClient(link: link).request("GET", "alerts/glances")
            let list = try JSONDecoder().decode(GlancesResponse.self, from: data).glances
            let pick = list.first { ($0.device ?? "").isEmpty } ?? list.max { $0.updated < $1.updated }
            return GlanceEntry(date: .now, glance: pick, problem: pick == nil ? "No glance yet. Send one to /1/glances.json." : nil)
        } catch {
            return GlanceEntry(date: .now, glance: nil, problem: "Couldn't reach Howl.")
        }
    }
}

struct GlanceView: View {
    @Environment(\.widgetFamily) private var family
    let entry: GlanceEntry

    var body: some View {
        Group {
            if let g = entry.glance {
                switch family {
                case .accessoryCircular: circular(g)
                case .accessoryInline: Text([g.title, g.text].compactMap { $0 }.joined(separator: ": "))
                default: card(g)
                }
            } else {
                Text(entry.problem ?? "").font(.caption).foregroundStyle(.secondary)
            }
        }
        .widgetURL(URL(string: "dogear://alerts"))
        .containerBackground(.fill.tertiary, for: .widget)
    }

    @ViewBuilder private func circular(_ g: Glance) -> some View {
        if let p = g.percent {
            Gauge(value: Double(p), in: 0...100) { Text("") } currentValueLabel: { Text("\(p)") }.gaugeStyle(.accessoryCircularCapacity)
        } else {
            ZStack { AccessoryWidgetBackground(); Text(g.count.map(String.init) ?? "–").font(.title2.bold()) }
        }
    }

    private func card(_ g: Glance) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            if let t = g.title { Text(t).font(.caption.weight(.semibold)).foregroundStyle(.secondary).lineLimit(1) }
            if let c = g.count { Text("\(c)").font(.system(size: 30, weight: .bold, design: .rounded)) }
            if let t = g.text { Text(t).font(.subheadline).lineLimit(2) }
            if let s = g.subtext { Text(s).font(.caption2).foregroundStyle(.secondary).lineLimit(2) }
            if let p = g.percent { ProgressView(value: Double(p), total: 100) }
            Spacer(minLength: 0)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

struct HowlGlanceWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "HowlGlance", provider: GlanceProvider()) { entry in
            GlanceView(entry: entry)
        }
        .configurationDisplayName("Howl glance")
        .description("The latest status your scripts sent to Howl.")
        .supportedFamilies([.systemSmall, .accessoryRectangular, .accessoryCircular, .accessoryInline])
    }
}
