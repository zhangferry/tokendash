import XCTest
@testable import TokenDash

final class L10nTests: XCTestCase {
    func testBothTablesCoverEveryKey() {
        let keys = Set(L10n.Key.allCases)
        XCTAssertEqual(Set(L10n.en.keys), keys, "en is missing: \(keys.subtracting(L10n.en.keys))")
        XCTAssertEqual(Set(L10n.zhHans.keys), keys, "zh-Hans is missing: \(keys.subtracting(L10n.zhHans.keys))")
    }

    func testNoTranslationIsAccidentallyEnglish() {
        // Keys whose Chinese entry equals the English one must be intentional
        // (symbols, "Agent", product names).
        let allowed: Set<L10n.Key> = [.hourlyRangeTodayShort, .hourlyRange3HoursShort, .hourlyRange15MinutesShort, .quotaHour, .quota5h, .quotaWeekly, .agents]
        for (key, english) in L10n.en {
            let chinese = L10n.zhHans[key] ?? ""
            if !allowed.contains(key) {
                XCTAssertNotEqual(chinese, english, "\(key) has the same text in both languages")
            }
        }
    }

    func testSystemLanguageResolvesFromPreferredLanguages() {
        XCTAssertEqual(AppLanguage.english.resolved, .english)
        XCTAssertEqual(AppLanguage.zhHans.resolved, .zhHans)
        XCTAssertEqual(AppLanguage.zhHans.webTag, "zh-CN")
        XCTAssertEqual(AppLanguage.english.localeIdentifier, "en_US")
    }

    func testDashboardSettingsLinkPreservesPortAndLanguage() throws {
        let dashboard = try XCTUnwrap(dashboardURL(port: 3459))
        let devices = try XCTUnwrap(dashboardURL(port: 3459, fragment: "ssh-devices"))
        XCTAssertNil(dashboard.fragment)
        XCTAssertEqual(devices.host, "127.0.0.1")
        XCTAssertEqual(devices.port, 3459)
        XCTAssertEqual(devices.query, "lang=\(SettingsStore.shared.language.resolved.webTag)")
        XCTAssertEqual(devices.fragment, "ssh-devices")
    }

    func testFormatCostConvertsToCNY() {
        XCTAssertEqual(formatCost(12.34, currency: .usd, rate: 6), "$12.3")
        XCTAssertEqual(formatCost(12.34, currency: .cny, rate: 6), "¥74.0")
        XCTAssertEqual(formatCost(0.01, currency: .cny, rate: 6), "¥0")
        XCTAssertEqual(formatCost(1.5, currency: .cny, rate: 6), "¥9.00")
    }
}
