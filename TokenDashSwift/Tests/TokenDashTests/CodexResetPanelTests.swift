import XCTest
import SwiftUI
@testable import TokenDash

final class CodexResetPanelTests: XCTestCase {
    private let now = codexResetDate("2026-12-27T01:21:00Z")!
    private let news = CodexResetAnnouncement(id: "123", scheduledAt: "2026-12-28T00:00:00Z",
                                              sourceUrl: "https://x.com/thsottiaux/status/123")
    private let credit = CodexResetCredit(id: "c", expiresAt: "2026-12-28T01:21:00.000Z")

    private func quota(_ resets: CodexResets? = nil, used: Double = 82) -> QuotaSnapshot {
        let week = QuotaWindow(id: "codex_codex_primary", label: "Codex · Weekly", usedPercent: used,
                               remainingPercent: 100 - used, used: nil, limit: nil, durationMins: 10080,
                               resetsAt: "2026-12-30T01:21:00Z", isUnlimited: nil, modelName: nil)
        return QuotaSnapshot(provider: "codex", displayName: "OpenAI Codex", planName: nil,
                             fetchedAt: "2026-12-27T01:21:00Z", freshness: "live", windows: [week],
                             status: .init(state: "ok", message: nil, category: nil), codexResets: resets)
    }

    func testNoEmptySpaceWhenStaleOrExpiredAndOneLinePerLiveMessage() {
        let live = quota(.init(announcement: news, availableCount: 1, credits: [credit]))
        let before = CodingPlanSection(quotas: [quota()], displayTime: now).preferredHeight
        let visible = CodingPlanSection(quotas: [live], displayTime: now)
        XCTAssertEqual(visible.preferredHeight, before + 70)
        XCTAssertEqual(visible.codexResets.panelRowCount, 2)
        let deadline = news.deadline!
        XCTAssertEqual(CodingPlanSection(quotas: [live], displayTime: deadline.addingTimeInterval(-1)).preferredHeight, before + 70)
        XCTAssertEqual(CodingPlanSection(quotas: [live], displayTime: deadline).preferredHeight, before + 35)
        XCTAssertEqual(CodingPlanSection(quotas: [live], displayTime: now.addingTimeInterval(86400)).preferredHeight, before)
        XCTAssertEqual(CodingPlanSection(quotas: [live.stale()], displayTime: now).codexResets.panelRowCount, 0)
    }

    func testAnnouncementsNeverSwitchToCalendarDates() {
        XCTAssertEqual(compactDuration(minutes: 0, includeHoursAfterDays: true), "<1m")
        XCTAssertEqual(compactDuration(minutes: 45, includeHoursAfterDays: true), "45m")
        XCTAssertEqual(compactDuration(minutes: 135, includeHoursAfterDays: true), "2h 15m")
        XCTAssertEqual(compactDuration(minutes: 24 * 60, includeHoursAfterDays: true), "1d")
        XCTAssertEqual(compactDuration(minutes: 8 * 1440 + 360, includeHoursAfterDays: true), "8d 6h")
    }

    func testNotificationOnlyEventsDoNotTakeUpAnyExtraHeight() throws {
        let json = """
        {"watch":{"id":"new","observedAt":"2026-12-27T01:20:00Z","expiresAt":"2026-12-28T01:20:00Z"},
         "recovery":{"id":"week","detectedAt":"2026-12-27T01:18:00.000Z","previousUsedPercent":82,
                     "usedPercent":1,"resetsAt":"2027-01-03T01:15:00Z"}}
        """
        let data = try JSONDecoder().decode(CodexResets.self, from: Data(json.utf8))
        let plan = CodingPlanSection(quotas: [quota(data, used: 1)], displayTime: now)
        XCTAssertNotNil(plan.codexResets.watch)
        XCTAssertNotNil(plan.codexResets.recovery)
        XCTAssertEqual(plan.preferredHeight, CodingPlanSection(quotas: [quota()], displayTime: now).preferredHeight)
        XCTAssertEqual(plan.rows.first?.windows.first?.usedPercent, 1)
        XCTAssertEqual(plan.codexResets.panelRowCount, 0)
    }

    func testDisablingResetsRemovesBothRowsAndKeepsTheQuota() {
        let live = quota(.init(announcement: news, availableCount: 1, credits: [credit]))
        let off = CodingPlanSection(quotas: [live], displayTime: now, resetAlertsEnabled: false)
        XCTAssertEqual(off.codexResets.panelRowCount, 0)
        XCTAssertEqual(off.rows.first?.windows.first?.usedPercent, 82)
        XCTAssertEqual(off.preferredHeight, CodingPlanSection(quotas: [quota()], displayTime: now).preferredHeight)
        let on = CodingPlanSection(quotas: [live], displayTime: now, resetAlertsEnabled: true)
        XCTAssertEqual(on.codexResets.panelRowCount, 2)
        XCTAssertEqual(on.preferredHeight, off.preferredHeight + 70)
    }

    func testOnlyKnownDeadlinesInTheNext24HoursTakeSpace() {
        let partial = CodexResets(availableCount: 3, credits: [credit, .init(id: "b", expiresAt: nil)])
        let baseline = CodingPlanSection(quotas: [quota()], displayTime: now).preferredHeight
        let unknown = CodexResets(availableCount: 3, credits: [.init(id: "b", expiresAt: nil)])
        for data in [unknown, CodexResets(availableCount: 3), CodexResets(availableCount: 0, credits: [credit])] {
            let plan = CodingPlanSection(quotas: [quota(data)], displayTime: now)
            XCTAssertEqual(plan.preferredHeight, baseline)
        }
        XCTAssertNil(partial.active(at: now.addingTimeInterval(-1)).creditDeadline)
        XCTAssertEqual(partial.active(at: now).creditDeadline, credit.deadline)
        XCTAssertEqual(partial.active(at: credit.deadline!).panelRowCount, 0)
    }

    func testMultipleCreditsShareOneRowAndAdvanceAtExpiry() {
        let first = CodexResetCredit(id: "first", expiresAt: "2026-12-27T06:00:00Z")
        let data = quota(.init(availableCount: 2, credits: [credit, first]))
        let before = CodingPlanSection(quotas: [data], displayTime: now)
        let after = CodingPlanSection(quotas: [data], displayTime: first.deadline!)
        XCTAssertEqual(before.codexResets.creditDeadline, first.deadline)
        XCTAssertEqual(after.codexResets.creditDeadline, credit.deadline)
        XCTAssertEqual(before.codexResets.panelRowCount, 1)
        XCTAssertEqual(after.preferredHeight, before.preferredHeight)
    }

    @MainActor func testNotificationSettingsFitNativeWidth() throws {
        let preferences = SettingsStore.shared
        let original = preferences.language
        defer { preferences.language = original }
        let suite = "TokenDash.ResetSettings.\(UUID())"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let settings = SettingsStore(defaults: defaults)
        for language in [AppLanguage.zhHans, .english] {
            preferences.language = language
            settings.codexResetAlertsEnabled = language == .zhHans
            let view = SettingsView(settings: settings)
                .environment(AppState())
                .environment(\.colorScheme, language == .zhHans ? .light : .dark)
            // The settings scroll view and stepper are native AppKit controls.
            let host = NSHostingView(rootView: view)
            XCTAssertEqual(host.fittingSize.width, 380)
            if let dir = ProcessInfo.processInfo.environment["TOKENDASH_TEST_RENDER_DIR"] {
                host.frame = NSRect(x: 0, y: 0, width: 380, height: 820)
                host.layoutSubtreeIfNeeded()
                let rep = try XCTUnwrap(host.bitmapImageRepForCachingDisplay(in: host.bounds))
                host.cacheDisplay(in: host.bounds, to: rep)
                let png = rep.representation(using: .png, properties: [:])
                let name = language == .zhHans ? "settings.png" : "settings-en.png"
                try png?.write(to: URL(fileURLWithPath: dir).appendingPathComponent(name))
            }
        }
    }

    @MainActor func testRenderedRowsFitNativeWidth() throws {
        let preferences = SettingsStore.shared
        let original = preferences.language
        defer { preferences.language = original }
        let state = AppState()
        let data = CodexResets(announcement: news, availableCount: 1, credits: [credit])
        let cases: [(CodexResetKind?, AppLanguage)] = [
            (nil, .zhHans), (.expiry, .zhHans), (.advance, .zhHans),
            (.advance, .english), (.expiry, .english),
        ]
        for (selection, language) in cases {
            preferences.language = language
            let snapshot: QuotaSnapshot
            switch selection {
            case .advance: snapshot = quota(.init(announcement: news))
            case .expiry: snapshot = quota(.init(availableCount: 1, credits: [credit]))
            default: snapshot = quota(data)
            }
            let plans = CodingPlanSection(quotas: [snapshot], displayTime: now)
            let view = plans.frame(width: 346).padding(.horizontal, 17)
                .background(Color.planSurface).foregroundStyle(Color.planInk).environment(state)
                .environment(\.colorScheme, selection == .expiry ? .dark : .light)
            let renderer = ImageRenderer(content: view)
            renderer.scale = 2
            let image = try XCTUnwrap(renderer.cgImage)
            XCTAssertEqual(image.width, 760)
            XCTAssertEqual(image.height, Int(plans.preferredHeight * 2))
            if let dir = ProcessInfo.processInfo.environment["TOKENDASH_TEST_RENDER_DIR"] {
                let png = NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:])
                let name = (selection?.rawValue ?? "compact") + (language == .english ? "-en" : "")
                try png?.write(to: URL(fileURLWithPath: dir).appendingPathComponent(name + ".png"))
            }
        }
    }
}
