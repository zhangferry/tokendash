import XCTest
@testable import TokenDash

final class HelpersFormattingTests: XCTestCase {
    func testPanelKeepsCentsAndMinorModelVersions() {
        let symbol = SettingsStore.shared.effectiveCurrency.symbol
        XCTAssertEqual(formatPanelCost(0.0001), "<" + symbol + "0.01")
        XCTAssertEqual(formatPanelCost(0), symbol + "0.00")
        XCTAssertEqual(shortModelName("claude-sonnet-4-6"), "Sonnet 4.6")
        XCTAssertEqual(shortModelName("claude-sonnet-4-20250514"), "Sonnet 4")
    }

    func testPanelResourcesAreBundled() {
        XCTAssertNotNil(PlanArtwork.day)
        XCTAssertNotNil(PlanArtwork.night)
        for provider in ["codex", "glm", "antigravity"] {
            XCTAssertNotNil(PlanArtwork.provider(provider, dark: false))
            XCTAssertNotNil(PlanArtwork.provider(provider, dark: true))
        }
    }

    func testFormatTokensUsesBillionsAtOneThousandMillion() {
        XCTAssertEqual(formatTokens(1_000_000_000), "1B")
        XCTAssertEqual(formatTokens(1_500_000_000), "1.5B")
        XCTAssertEqual(formatTokens(2_000_000_000), "2B")
        XCTAssertEqual(formatTokens(999_950_000), "1B")
    }

    private func day(_ month: Int, _ day: Int) -> Date {
        Calendar(identifier: .gregorian).date(from: DateComponents(year: 2026, month: month, day: day))!
    }

    func testDateLabelsUseEnglishMonthAndWeekdayNames() {
        XCTAssertEqual(weekdayShort(day(11, 5)), "Thu")
        XCTAssertEqual(shortDate(day(11, 5)), "Nov 5")
        XCTAssertNotNil(todayLabel().range(
            of: #"^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{1,2}, \d{2}:\d{2}$"#,
            options: .regularExpression))
    }

    func testLongResetCountdownUsesAnEnglishDate() {
        let future = Date().addingTimeInterval(10 * 24 * 60 * 60)
        let iso = ISO8601DateFormatter().string(from: future)
        let label = formatResetCountdown(iso)
        XCTAssertNotNil(label?.range(
            of: #"^on (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{1,2}$"#,
            options: .regularExpression))
    }

    func testChineseDateAndDimensionLabels() {
        let zh = Locale(identifier: AppLanguage.zhHans.localeIdentifier)
        XCTAssertEqual(weekdayShort(day(11, 5), locale: zh), "周四")
        XCTAssertEqual(shortDate(day(12, 3), locale: zh), "12月3日")
        XCTAssertEqual(CodingPlanSection.dimensionTitle(60, language: .zhHans), "1小时")
        XCTAssertEqual(CodingPlanSection.dimensionTitle(43200, language: .zhHans), "30天")
        XCTAssertEqual(CodingPlanSection.dimensionTitle(10080, language: .zhHans), "周")
        XCTAssertEqual(formatResetCountdown(ISO8601DateFormatter().string(from: Date().addingTimeInterval(133 * 60 + 30)), language: .zhHans), "2h 13m 后")
    }
}
