import XCTest
@testable import Dogear

final class PairLinkTests: XCTestCase {
    let token = "dg1_" + String(repeating: "aB3", count: 13) + "x"

    func testLockFollowsTheLockAfterChoice() {
        let now = Date(timeIntervalSince1970: 1_000_000)
        // Never left (first start, or closed while open): lock.
        XCTAssertTrue(AppLock.shouldLock(leftAt: nil, now: now, delay: 3600))
        // "Straight away" always locks.
        XCTAssertTrue(AppLock.shouldLock(leftAt: now, now: now, delay: 0))
        // Within the chosen time: stay open, even after iOS closed the app.
        XCTAssertFalse(AppLock.shouldLock(leftAt: now.addingTimeInterval(-299), now: now, delay: 300))
        XCTAssertTrue(AppLock.shouldLock(leftAt: now.addingTimeInterval(-300), now: now, delay: 300))
        // Clock went backwards: lock to be safe.
        XCTAssertTrue(AppLock.shouldLock(leftAt: now.addingTimeInterval(60), now: now, delay: 300))
    }

    func testAlertRoutesOpenInATabNotInNotes() {
        XCTAssertTrue(MainTabs.isTabRoute("#/alerts/42", owner: true))
        XCTAssertTrue(MainTabs.isTabRoute("#/feeds/s/all/a/7", owner: true))
        XCTAssertTrue(MainTabs.isTabRoute("#/tasks", owner: false))
        XCTAssertFalse(MainTabs.isTabRoute("#/alerts/42", owner: false))
        XCTAssertFalse(MainTabs.isTabRoute("pg00000001", owner: true))
    }

    func testTabOrderKeepsOnlyThisPersonsTabs() {
        // Home is the floating button now, never a tab (an order saved with it drops it).
        XCTAssertEqual(TabLayout.order("", owner: true), [.tasks, .alerts, .feeds, .shop, .browse])
        XCTAssertEqual(TabLayout.order("feeds,tasks", owner: true), [.feeds, .tasks, .alerts, .shop, .browse])
        XCTAssertEqual(TabLayout.order("feeds,browse,inbox,nonsense,browse", owner: false), [.browse, .inbox, .tasks])
        XCTAssertEqual(TabLayout.order("home,-shop,-settings", owner: true), [.tasks, .alerts, .feeds, .browse])
        // An order saved before the Alerts tab existed gets it after My tasks.
        XCTAssertEqual(TabLayout.order("home,tasks,feeds,shop,browse,settings", owner: true), [.tasks, .alerts, .feeds, .shop, .browse])
        XCTAssertFalse(TabLayout.all("home,tasks", owner: true).contains { $0.tab == .home })
        XCTAssertEqual(TabLayout.order("-alerts,home", owner: true).contains(.alerts), false)
        XCTAssertEqual(TabLayout.save([(.shop, false), (.tasks, true), (.browse, false)]), "-shop,tasks,-browse")
        // Settings is a gear now, not a tab; with every tab off, My tasks still shows.
        XCTAssertFalse(TabLayout.all("settings,tasks", owner: false).contains { $0.tab == .settings })
        XCTAssertEqual(TabLayout.order("-tasks,-inbox,-browse", owner: false), [.tasks])
    }

    func testReadsALinkCode() throws {
        let link = try XCTUnwrap(PairLink.parse("dogear://pair?server=https%3A%2F%2Fdogear.example.com&token=\(token)&name=Adrian%27s%20iPhone"))
        XCTAssertEqual(link.server.absoluteString, "https://dogear.example.com")
        XCTAssertEqual(link.token, token)
        XCTAssertEqual(link.name, "Adrian's iPhone")
    }

    func testRefusesBadCodes() {
        XCTAssertNil(PairLink.parse("https://dogear.example.com"))
        XCTAssertNil(PairLink.parse("dogear://pair?server=http%3A%2F%2Fdogear.example.com&token=\(token)"), "plain http")
        XCTAssertNil(PairLink.parse("dogear://pair?server=https%3A%2F%2Fdogear.example.com&token=short"))
        XCTAssertNil(PairLink.parse("dogear://pair?server=https%3A%2F%2Fdogear.example.com%2Fevil&token=\(token)"), "a path")
        XCTAssertNotNil(PairLink.parse("dogear://pair?server=http%3A%2F%2Flocalhost%3A8787&token=\(token)"), "localhost for testing")
    }
}

final class PageCacheTests: XCTestCase {
    func page(_ id: String, _ title: String, at: Double) -> PageSummary {
        PageSummary(id: id, parent_id: nil, kind: "page", title: title, icon: nil, pos: "a", fav: 0, template: 0, trashed_at: nil, updated_at: at)
    }

    func testMergesChangesAndDeletions() {
        var s = PageCache.Stored(since: 0, pages: [:])
        s = PageCache.merge(s, TreeResponse(now: 10, full: true, pages: [page("a", "A", at: 1), page("b", "B", at: 2)], gone: []))
        XCTAssertEqual(s.pages.count, 2)
        s = PageCache.merge(s, TreeResponse(now: 20, full: false, pages: [page("a", "A2", at: 15)], gone: ["b"]))
        XCTAssertEqual(s.since, 20)
        XCTAssertEqual(s.pages["a"]?.title, "A2")
        XCTAssertNil(s.pages["b"])
    }

    func testDecodesTheServerTree() throws {
        let json = #"{"now":5,"full":true,"pages":[{"id":"x1","parent_id":null,"kind":"db","title":"","icon":null,"cover":null,"pos":"V","fav":true,"template":false,"props":{},"schema":{"props":[]},"share_key":null,"trashed_at":null,"trash_root":null,"rev":3,"created_at":1,"updated_at":4}],"gone":[],"totals":{},"limits":{}}"#
        let r = try JSONDecoder().decode(TreeResponse.self, from: Data(json.utf8))
        XCTAssertEqual(r.pages.first?.displayTitle, "Untitled")
        XCTAssertTrue(r.pages.first?.isFavourite == true)
    }

    // Copied from a real /api/v1/tree answer with a shared space (stage 1 and 2 servers).
    func testDecodesSpacesAndKeepsThemInTheSavedCopy() throws {
        let json = #"{"now":1797064170133,"full":true,"pages":[{"id":"familypg01","space_id":"sp-family01","parent_id":null,"kind":"page","title":"Holidays","icon":null,"cover":null,"pos":"m","fav":false,"template":false,"props":null,"schema":null,"share_key":null,"edit_key":null,"trashed_at":null,"trash_root":false,"rev":1,"created_at":1797064170131,"updated_at":1797064170131}],"gone":[],"spaces":[{"id":"personal-owner","name":"Private","icon":null,"kind":"personal","owner_user":"owner","pos":"U","created_at":1797064170000,"updated_at":1797064170000,"role":"owner"},{"id":"sp-family01","name":"Family","icon":null,"kind":"shared","owner_user":"owner","pos":"m","created_at":1797064170129,"updated_at":1797064170129,"role":"owner"}],"personal":"personal-owner","user":{"id":"owner","owner":true},"totals":{"pages":1,"bytes":2,"files":0,"file_bytes":0},"limits":{"pages":20000}}"#
        let r = try JSONDecoder().decode(TreeResponse.self, from: Data(json.utf8))
        XCTAssertEqual(r.pages.first?.space_id, "sp-family01")
        XCTAssertEqual(r.spaces?.map(\.label), ["Private", "Family"])
        XCTAssertEqual(r.personal, "personal-owner")
        let s = PageCache.merge(PageCache.Stored(since: 0, pages: [:]), r)
        let again = try JSONDecoder().decode(PageCache.Stored.self, from: JSONEncoder().encode(s))
        XCTAssertEqual(again.spaces?.count, 2)
        XCTAssertEqual(again.pages["familypg01"]?.space_id, "sp-family01")
        // A list saved by an older app version (no spaces) still loads.
        let old = try JSONDecoder().decode(PageCache.Stored.self, from: Data(#"{"since":3,"pages":{}}"#.utf8))
        XCTAssertNil(old.spaces)
    }

    func testReadsCollarLinkCodes() {
        let cl = "cl1_" + String(repeating: "aB-_", count: 10) + "xyz"
        XCTAssertNotNil(PairLink.parse("dogear://pair?server=https://dogear.example.com&token=\(cl)&name=Kim"))
        XCTAssertNil(PairLink.parse("dogear://pair?server=https://dogear.example.com&token=cl1_short"))
    }

    func testOpensOnTodayByDefault() {
        XCTAssertEqual(StartScreen.standard, .feeds)
        XCTAssertEqual(StartScreen.allCases.first, .today)
    }

    func testReadsTheSavedCopyWithNumbers() throws {
        let json = #"{"id":"x2","parent_id":null,"kind":"page","title":"T","icon":null,"pos":"a","fav":1,"template":0,"trashed_at":null,"updated_at":4}"#
        let p = try JSONDecoder().decode(PageSummary.self, from: Data(json.utf8))
        XCTAssertTrue(p.isFavourite)
        XCTAssertFalse(p.isTemplate)
        let again = try JSONDecoder().decode(PageSummary.self, from: JSONEncoder().encode(p))
        XCTAssertEqual(again, p)
    }

    func testEscapesTypedText() {
        XCTAssertEqual(APIClient.escape("a < b & <i>"), "a &lt; b &amp; &lt;i&gt;")
    }
}

final class ReminderTests: XCTestCase {
    func testSchedulesOnlyOpenFutureReminders() {
        let now = Date(timeIntervalSince1970: 1_000_000)
        let ms = now.timeIntervalSince1970 * 1000
        var s = Reminders.Stored(since: 0, tasks: [:])
        s = Reminders.merge(s, TasksResponse(now: ms, full: true, tasks: [
            TaskSummary(id: "a", title: "Later", due: nil, time: nil, done_at: nil, remind_at: ms + 7200_000),
            TaskSummary(id: "b", title: "Soon", due: nil, time: nil, done_at: nil, remind_at: ms + 60_000),
            TaskSummary(id: "c", title: "Done", due: nil, time: nil, done_at: ms, remind_at: ms + 60_000),
            TaskSummary(id: "d", title: "Past", due: nil, time: nil, done_at: nil, remind_at: ms - 60_000),
            TaskSummary(id: "e", title: "None", due: nil, time: nil, done_at: nil, remind_at: nil),
        ], gone: []))
        XCTAssertEqual(Reminders.upcoming(s, now: now).map(\.id), ["b", "a"])
        s = Reminders.merge(s, TasksResponse(now: ms + 1, full: false, tasks: [], gone: ["b"]))
        XCTAssertEqual(Reminders.upcoming(s, now: now).map(\.id), ["a"])
    }
}

final class TaskIntentTests: XCTestCase {
    func task(_ title: String, due: String?, time: String? = nil) -> QuickTask {
        QuickTask(id: "t1234567", title: title, due: due, time: time, done: false, project: nil)
    }

    func testDecodesTheTasksAPI() throws {
        let json = #"{"today":"2026-12-12","tz":"Australia/Melbourne","tasks":[{"id":"abc12345","title":"Bins","notes":"","due":"2026-12-12","time":"18:00","repeat":"every week","priority":1,"labels":["home"],"done":false,"project":{"id":"p1234567","name":"Home"},"url":"https://dogear.example.com/#/tasks/p/p1234567"}]}"#
        let list = try JSONDecoder().decode(QuickList.self, from: Data(json.utf8))
        XCTAssertEqual(list.tasks.first?.project?.name, "Home")
        XCTAssertEqual(list.tasks.first?.time, "18:00")
    }

    func testSaysWhen() {
        XCTAssertEqual(TaskWords.when(task("a", due: "2026-12-12", time: "17:00"), today: "2026-12-12"), "today at 17:00")
        XCTAssertEqual(TaskWords.when(task("a", due: "2026-12-13"), today: "2026-12-12"), "tomorrow")
        XCTAssertEqual(TaskWords.when(task("a", due: "2026-12-10"), today: "2026-12-12"), "overdue since Thu 10 Dec")
        XCTAssertEqual(TaskWords.when(task("a", due: nil), today: "2026-12-12"), "")
    }

    func testSummary() {
        XCTAssertEqual(TaskWords.summary(QuickList(today: "2026-12-12", tasks: [])), "Nothing is due today.")
        let list = QuickList(today: "2026-12-12", tasks: [task("Westpac", due: "2026-12-10"), task("Bins", due: "2026-12-12")])
        XCTAssertEqual(TaskWords.summary(list), "2 tasks today, 1 overdue. Westpac, Bins.")
    }
}

final class PrefsTests: XCTestCase {
    override func tearDown() {
        UserDefaults.standard.removeObject(forKey: Prefs.lastPage)
        UserDefaults.standard.removeObject(forKey: Prefs.reminders)
    }

    func testStartScreens() {
        XCTAssertNil(StartScreen.pages.route)
        XCTAssertEqual(StartScreen.today.route, "#/tasks")
        XCTAssertEqual(StartScreen.inbox.route, "#/tasks/inbox")
        XCTAssertEqual(StartScreen.home.route, "#/home")
        UserDefaults.standard.removeObject(forKey: Prefs.lastPage)
        XCTAssertNil(StartScreen.last.route)
        UserDefaults.standard.set("page123", forKey: Prefs.lastPage)
        XCTAssertEqual(StartScreen.last.route, "page123")
    }

    func testRemindersAreOnUnlessTurnedOff() {
        UserDefaults.standard.removeObject(forKey: Prefs.reminders)
        XCTAssertTrue(Prefs.remindersOn)
        UserDefaults.standard.set(false, forKey: Prefs.reminders)
        XCTAssertFalse(Prefs.remindersOn)
    }

    func testAppearanceStyles() {
        XCTAssertNil(Appearance.system.scheme)
        XCTAssertEqual(Appearance.dark.uiStyle, .dark)
        XCTAssertEqual(Appearance(rawValue: "light"), .light)
    }
}
