import XCTest
@testable import TokenDash

final class CodexResetNotificationTests: XCTestCase {
    private let now = codexResetDate("2026-12-27T01:20:00Z")!
    private let suite = "TokenDash.ResetTests.\(UUID())"
    private var notifications: CodexResetNotifications {
        CodexResetNotifications(defaults: UserDefaults(suiteName: suite)!)
    }
    private let credit = CodexResetCredit(id: "one", expiresAt: "2026-12-28T01:20:00.000Z")
    private let announcement = CodexResetAnnouncement(
        id: "post", scheduledAt: "2026-12-28T00:00:00Z", sourceUrl: "https://x.com/OpenAI/status/1")
    override func tearDown() {
        UserDefaults(suiteName: suite)?.removePersistentDomain(forName: suite)
        super.tearDown()
    }

    private func snapshot(_ resets: CodexResets, freshness: String = "live", status: String = "ok",
                          fetchedAt: String = "2026-12-27T01:20:00Z") -> QuotaSnapshot {
        QuotaSnapshot(provider: "codex", displayName: "OpenAI Codex", planName: nil, fetchedAt: fetchedAt,
                      freshness: freshness, windows: [],
                      status: QuotaProviderStatus(state: status, message: nil, category: nil),
                      codexResets: resets)
    }

    func testPreferencesPersistIndependentlyOfLowQuotaAlerts() throws {
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        let original = SettingsStore(defaults: defaults)
        XCTAssertTrue(original.codexResetAlertsEnabled)
        original.codexResetAlertsEnabled = false
        let restored = SettingsStore(defaults: defaults)
        XCTAssertFalse(restored.codexResetAlertsEnabled)
        XCTAssertTrue(restored.lowQuotaNotificationsEnabled)
        restored.codexResetAlertsEnabled = true
        restored.lowQuotaNotificationsEnabled = false
        XCTAssertTrue(SettingsStore(defaults: defaults).codexResetAlertsEnabled)
    }

    func testLegacyOptOutIsRespectedUntilTheNewSwitchIsChanged() throws {
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        for key in ["settings.codexAdvanceNotifications", "settings.codexExpiryNotifications"] {
            defaults.removePersistentDomain(forName: suite)
            defaults.set(false, forKey: key)
            let settings = SettingsStore(defaults: defaults)
            XCTAssertFalse(settings.codexResetAlertsEnabled)
            settings.codexResetAlertsEnabled = true
            XCTAssertTrue(SettingsStore(defaults: defaults).codexResetAlertsEnabled)
        }
    }

    func testCombinedAlertFocusesCreditAndPersistsOnlyAfterSuccessfulDelivery() throws {
        let response = snapshot(CodexResets(announcement: announcement, availableCount: 1, credits: [credit]))
        let first = try XCTUnwrap(notifications.pending(response, enabled: true, at: now, language: .zhHans))
        XCTAssertEqual(first.focus, .expiry)
        XCTAssertEqual(first.title, "Codex 重置提醒")
        XCTAssertTrue(first.body.contains("重置券"))
        XCTAssertTrue(first.body.hasSuffix("预计 22h 40m 后额外重置。"))
        XCTAssertEqual(first.deadlines.count, 2)
        XCTAssertNotNil(notifications.pending(response, enabled: true, at: now, language: .zhHans))
        notifications.delivered(first, at: now)
        XCTAssertNil(notifications.pending(response, enabled: true, at: now, language: .english))
    }

    func testOneSwitchGatesBothEventsAndRecoveryIsIgnored() throws {
        let data = Data(#"{"recovery":{"id":"week","previousUsedPercent":82,"usedPercent":1}}"#.utf8)
        let reset = try JSONDecoder().decode(CodexResets.self, from: data)
        XCTAssertNil(notifications.pending(snapshot(reset), enabled: true, at: now, language: .zhHans))
        let response = snapshot(CodexResets(announcement: announcement, availableCount: 1, credits: [credit]), freshness: "cached")
        XCTAssertNil(notifications.pending(response, enabled: false, at: now, language: .zhHans))
        let resumed = notifications.pending(response, enabled: true, at: now, language: .english)
        XCTAssertEqual(resumed?.deadlines.count, 2)
        let preview = snapshot(CodexResets(announcement: announcement))
        let next = notifications.pending(preview, enabled: true, at: now, language: .english)
        XCTAssertEqual(next?.focus, .advance)
        XCTAssertEqual(next?.body, "Extra reset in 22h 40m.")
        XCTAssertEqual(next?.deadlines.count, 1)
    }

    func testEachCreditNotifiesOnceWithinTheLast24Hours() throws {
        let next = CodexResetCredit(id: "two", expiresAt: "2026-12-28T01:20:01Z")
        let response = snapshot(CodexResets(availableCount: 2, credits: [credit, next]))
        let before = now.addingTimeInterval(-1)
        XCTAssertNil(notifications.pending(response, enabled: true, at: before, language: .english))
        let first = try XCTUnwrap(notifications.pending(response, enabled: true, at: now, language: .english))
        XCTAssertEqual(first.deadlines.keys.sorted(), ["expiry.one"])
        XCTAssertTrue(first.body.hasPrefix("Reset credit expires"))
        XCTAssertFalse(first.body.contains("Redeem"))
        notifications.delivered(first, at: now)
        XCTAssertNil(notifications.pending(response, enabled: true, at: now, language: .english))
        let later = now.addingTimeInterval(1)
        XCTAssertNil(notifications.pending(response, enabled: true, at: later, language: .english))
        let remaining = snapshot(CodexResets(availableCount: 1, credits: [next]))
        let second = try XCTUnwrap(notifications.pending(remaining, enabled: true, at: later, language: .english))
        XCTAssertEqual(second.deadlines.keys.sorted(), ["expiry.two"])
        notifications.delivered(second, at: later)
        XCTAssertNil(notifications.pending(remaining, enabled: true, at: later, language: .english))
    }

    func testSameDeadlineHasOneMessageWithoutCountOrInstructions() throws {
        let same = CodexResetCredit(id: "two", expiresAt: credit.expiresAt)
        let response = snapshot(CodexResets(availableCount: 2, credits: [credit, same]))
        let notice = try XCTUnwrap(notifications.pending(response, enabled: true, at: now, language: .zhHans))
        XCTAssertEqual(notice.deadlines.keys.sorted(), ["expiry.one", "expiry.two"])
        XCTAssertFalse(notice.body.contains("张"))
        XCTAssertFalse(notice.body.contains("使用"))
        XCTAssertTrue(notice.body.hasSuffix("到期。"))
        notifications.delivered(notice, at: now)
        XCTAssertNil(notifications.pending(response, enabled: true, at: now, language: .zhHans))
    }

    func testNoAlertsOnStaleFailedOldOrExpiredData() {
        let active = CodexResets(announcement: announcement, availableCount: 1, credits: [credit])
        let expired = CodexResetCredit(id: "past", expiresAt: "2026-12-27T01:20:00Z")
        let unknown = CodexResetCredit(id: "unknown", expiresAt: nil)
        for response in [
            snapshot(active, freshness: "stale"),
            snapshot(active, status: "auth_failed"),
            snapshot(active, fetchedAt: "2026-12-27T01:00:00Z"),
            snapshot(CodexResets(availableCount: 3)),
            snapshot(CodexResets(availableCount: 2, credits: [expired, unknown])),
            snapshot(CodexResets(availableCount: 0, credits: [credit]))
        ] {
            XCTAssertNil(notifications.pending(response, enabled: true, at: now, language: .english))
        }
        let later = now.addingTimeInterval(86_400)
        let old = snapshot(active, fetchedAt: "2026-12-28T01:20:00Z")
        XCTAssertNil(notifications.pending(old, enabled: true, at: later, language: .english))
    }
}
