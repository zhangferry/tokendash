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
    private let watch = CodexResetWatch(id: "hint", observedAt: "2026-12-27T01:18:00Z",
                                        expiresAt: "2026-12-27T01:40:00Z")
    private func recovery(announcementId: String? = nil, watchId: String? = nil,
                          detectedAt: String = "2026-12-27T01:19:00Z", used: Double = 0,
                          resetsAt: String = "2027-01-03T01:18:00Z") -> CodexResetRecovery {
        CodexResetRecovery(id: "week", detectedAt: detectedAt, previousUsedPercent: 27, usedPercent: used,
                           resetsAt: resetsAt, announcementId: announcementId, watchId: watchId)
    }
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

    func testOneSwitchGatesAlertsAndIncompleteRecoveryDoesNotBreakDecoding() throws {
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

    func testUnscheduledWatchNotifiesOnlyOnceAndCanBeUpgradedToACountdown() throws {
        let response = snapshot(.init(watch: watch))
        XCTAssertNil(notifications.pending(response, enabled: false, at: now, language: .zhHans))
        let hint = try XCTUnwrap(notifications.pending(response, enabled: true, at: now, language: .zhHans))
        XCTAssertEqual(hint.focus, .plan)
        XCTAssertEqual(hint.title, "Codex 额外重置提醒")
        XCTAssertEqual(hint.body, "近期可能会重置额度，具体时间尚未确定。")
        let english = try XCTUnwrap(notifications.pending(response, enabled: true, at: now, language: .english))
        XCTAssertEqual(english.title, "Possible Codex reset")
        XCTAssertEqual(english.body, "An extra reset may be coming. No time has been confirmed.")
        let both = snapshot(.init(announcement: announcement, watch: watch))
        XCTAssertEqual(notifications.pending(both, enabled: true, at: now, language: .english)?.body,
                       "Extra reset in 22h 40m.")
        notifications.delivered(hint, at: now)
        XCTAssertNil(notifications.pending(response, enabled: true, at: now, language: .english))
        XCTAssertEqual(notifications.pending(both, enabled: true, at: now, language: .english)?.focus, .advance)
    }

    func testMissedResetIncludesActualPercentagesAndOnlySuccessfulDeliveryCounts() throws {
        let response = snapshot(.init(recovery: recovery(announcementId: announcement.id, watchId: watch.id)),
                                freshness: "cached")
        XCTAssertNil(notifications.pending(response, enabled: false, at: now, language: .zhHans))
        let notice = try XCTUnwrap(notifications.pending(response, enabled: true, at: now, language: .zhHans))
        XCTAssertEqual(notice.focus, .plan)
        XCTAssertEqual(notice.title, "Codex 周额度已重置")
        XCTAssertEqual(notice.body, "本周已用额度从 27% 降至 0%。")
        let english = try XCTUnwrap(notifications.pending(response, enabled: true, at: now, language: .english))
        XCTAssertEqual(english.title, "Codex weekly limit reset")
        XCTAssertEqual(english.body, "Weekly usage dropped from 27% to 0%.")
        notifications.delivered(notice, at: now)
        XCTAssertNil(notifications.pending(response, enabled: true, at: now, language: .english))
    }

    func testDeliveredPreviewOrWatchSuppressesOnlyItsOwnRecoveryAfterExpiry() throws {
        for preview in [CodexResets(announcement: announcement), CodexResets(watch: watch)] {
            UserDefaults(suiteName: suite)?.removePersistentDomain(forName: suite)
            let notice = try XCTUnwrap(notifications.pending(snapshot(preview), enabled: true,
                                                               at: now, language: .zhHans))
            let later = now.addingTimeInterval(86_400)
            let timestamp = "2026-12-28T01:20:00Z"
            let linked = recovery(announcementId: announcement.id, watchId: watch.id, detectedAt: timestamp)
            let response = snapshot(.init(recovery: linked), fetchedAt: timestamp)
            XCTAssertNotNil(notifications.pending(response, enabled: true, at: later, language: .zhHans))
            notifications.delivered(notice, at: now)
            XCTAssertNil(notifications.pending(response, enabled: true, at: later, language: .zhHans))
            let other = recovery(announcementId: "another", watchId: "unrelated", detectedAt: timestamp)
            let different = snapshot(.init(recovery: other), fetchedAt: timestamp)
            XCTAssertNotNil(notifications.pending(different, enabled: true, at: later, language: .zhHans))
        }
    }

    func testRecoveryClearsLinkedHintsAndCombinesWithExpiringCredit() throws {
        let event = recovery(announcementId: announcement.id, watchId: watch.id, used: 1.7)
        let response = snapshot(.init(announcement: announcement, availableCount: 1, credits: [credit],
                                     watch: watch, recovery: event))
        let notice = try XCTUnwrap(notifications.pending(response, enabled: true, at: now, language: .english))
        XCTAssertEqual(notice.focus, .expiry)
        XCTAssertEqual(notice.deadlines.keys.sorted(), ["expiry.one", "recovery.week"])
        XCTAssertTrue(notice.body.hasSuffix("Weekly usage dropped from 27% to 2%."))
        XCTAssertFalse(notice.body.contains("Extra reset in"))
    }

    func testRejectsInvalidOrOutOfWindowNotificationOnlyEvents() {
        let current = "2026-12-27T01:20:00Z"
        let future = "2026-12-27T01:21:00Z"
        for data in [
            CodexResets(watch: .init(id: "a", observedAt: future, expiresAt: "2026-12-28T00:00:00Z")),
            CodexResets(watch: .init(id: "b", observedAt: "2026-12-27T01:01:00Z", expiresAt: current)),
            CodexResets(recovery: recovery(detectedAt: "2026-12-26T01:20:00Z")),
            CodexResets(recovery: recovery(detectedAt: future)),
            CodexResets(recovery: recovery(resetsAt: current)),
            CodexResets(recovery: recovery(used: 27)),
            CodexResets(recovery: recovery(used: -1)),
        ] {
            XCTAssertNil(notifications.pending(snapshot(data), enabled: true, at: now, language: .english))
        }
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
