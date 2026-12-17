import XCTest
@testable import TokenDash

final class UsageHistoryTests: XCTestCase {
    private var calendar: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "America/Los_Angeles")!
        return calendar
    }

    private func entry(_ date: String, tokens: Int, cost: Double, priced: Bool = true) -> DailyEntry {
        DailyEntry(date: date, inputTokens: tokens, outputTokens: 0, cacheCreationTokens: 0,
                   cacheReadTokens: 0, totalTokens: tokens, totalCost: cost, modelsUsed: nil,
                   modelBreakdowns: nil, costAvailable: priced)
    }

    func testPartialWeekIsMondayFirstAndStopsAtToday() throws {
        let today = try XCTUnwrap(calendar.date(from: DateComponents(year: 2026, month: 12, day: 17, hour: 21)))
        let responses = [
            DailyResponse(daily: [entry("2026-12-17", tokens: 300, cost: 1), entry("2026-12-18", tokens: 99, cost: 7)]),
            DailyResponse(daily: [entry("2026-12-17", tokens: 150, cost: 1.5),
                                  entry("2026-08-03", tokens: 50, cost: 2)])
        ]
        let points = UsageHistory.aggregate(responses, complete: true, through: today, calendar: calendar)
        XCTAssertEqual(points.count, 19 * 7 + 4)
        XCTAssertEqual(calendar.component(.weekday, from: try XCTUnwrap(points.first?.date)), 2)
        XCTAssertEqual(points.first?.tokens, 50)
        XCTAssertEqual(points.last?.date, calendar.startOfDay(for: today))
        XCTAssertEqual(points.last?.tokens, 450)
        XCTAssertEqual(points.last?.cost, 2.5)
        XCTAssertEqual(points.dropLast().last?.tokens, 0)
        let bars = UsageHistory(trend: points, style: .bars, preferCost: false)
        XCTAssertEqual(bars.days.count, 30)
        XCTAssertEqual(bars.total, 450)
        XCTAssertEqual(bars.average, 15, "Include quiet days in the daily average")
        let heatmap = UsageHistory(trend: points, style: .heatmap, preferCost: true)
        XCTAssertEqual(heatmap.total, 4.5)
        XCTAssertTrue(heatmap.byCost)
    }

    func testWeekRolloverAndDaylightSavingTime() throws {
        let sunday = try XCTUnwrap(calendar.date(from: DateComponents(year: 2026, month: 3, day: 8, hour: 23)))
        let monday = try XCTUnwrap(calendar.date(byAdding: .hour, value: 2, to: sunday))
        let full = UsageHistory.aggregate([], complete: true, through: sunday, calendar: calendar)
        let rolled = UsageHistory.aggregate([], complete: true, through: monday, calendar: calendar)
        XCTAssertEqual(full.count, 140)
        XCTAssertEqual(rolled.count, 134)
        XCTAssertEqual(full[7].date, rolled.first?.date)
        XCTAssertEqual(rolled.dropLast().last?.date, calendar.startOfDay(for: sunday))
        XCTAssertEqual(rolled.last?.date, calendar.startOfDay(for: monday))
        XCTAssertTrue(rolled.allSatisfy { calendar.component(.hour, from: $0.date) == 0 })
    }

    func testIncompletePricingOnlyAffectsSelectedPeriod() throws {
        let today = try XCTUnwrap(calendar.date(from: DateComponents(year: 2026, month: 12, day: 17)))
        let responses = [
            DailyResponse(daily: [entry("2026-12-17", tokens: 9, cost: 3), entry("2026-10-01", tokens: 5, cost: 2)]),
            DailyResponse(daily: [entry("2026-10-01", tokens: 1, cost: 0, priced: false)])
        ]
        let days = UsageHistory.aggregate(responses, complete: true, through: today, calendar: calendar)
        let bars = UsageHistory(trend: days, style: .bars, preferCost: true)
        XCTAssertTrue(bars.byCost)
        XCTAssertTrue(bars.supportsCost)
        XCTAssertEqual(bars.total, 3)
        let grid = UsageHistory(trend: days, style: .heatmap, preferCost: true)
        XCTAssertFalse(grid.byCost)
        XCTAssertFalse(grid.supportsCost)
        XCTAssertTrue(grid.priceUnavailable)
        XCTAssertEqual(grid.total, 15)
        let partial = UsageHistory.aggregate(responses, complete: false, through: today, calendar: calendar)
        XCTAssertTrue(partial.allSatisfy { !$0.costAvailable })
    }

    func testHistoryCostDoesNotRequireActivityTodayAndZeroCostDaysStayEmpty() {
        let days = [
            TrendPoint(date: Date(timeIntervalSince1970: 0), tokens: 5, cost: 3),
            TrendPoint(date: Date(timeIntervalSince1970: 86400), tokens: 12, cost: 0),
            TrendPoint(date: Date(timeIntervalSince1970: 172800), tokens: 0, cost: 0)
        ]
        let bars = UsageHistory(trend: days, style: .bars, preferCost: true)
        XCTAssertTrue(bars.supportsCost)
        XCTAssertTrue(bars.byCost)
        XCTAssertEqual(days.map(bars.fraction), [1, 0, 0])
        XCTAssertEqual(bars.total, 3)
    }

    func testEmptyAndIntensityScale() {
        let empty = UsageHistory(trend: [], style: .bars, preferCost: false)
        XCTAssertFalse(empty.hasUsage)
        XCTAssertEqual(empty.average, 0)
        let days = [0, 1, 25, 26, 50, 75, 100].map { TrendPoint(date: Date(), tokens: $0, cost: 0) }
        let grid = UsageHistory(trend: days, style: .heatmap, preferCost: false)
        XCTAssertEqual(days.map(grid.intensity), [0, 1, 1, 2, 2, 3, 4])
        XCTAssertEqual(empty.intensity(days[0]), 0)
    }

    func testGrowingPanelKeepsAnchorAndRespectsDockAndScreenEdges() {
        let anchor = CGRect(x: -56, y: 814, width: 48, height: 32)
        let visible = CGRect(x: -1440, y: 60, width: 1440, height: 758)
        let base = PanelLayout.frame(height: 640, anchor: anchor, visible: visible)
        let large = PanelLayout.frame(height: 816, anchor: anchor, visible: visible)
        XCTAssertEqual(base.maxY, anchor.minY)
        XCTAssertEqual(base.height, 640)
        XCTAssertEqual(large.maxY, base.maxY)
        XCTAssertEqual(large.maxX, visible.maxX - 4)
        XCTAssertEqual(large.width, 380)
        XCTAssertEqual(large.minY, visible.minY + 4)
    }
}
