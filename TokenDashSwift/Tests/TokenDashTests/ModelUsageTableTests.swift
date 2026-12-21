import XCTest
@testable import TokenDash

final class ModelUsageTableTests: XCTestCase {
    private let models = (1...7).map { ModelRow(name: "model-\($0)", tokens: 8 - $0, cost: Double($0)) }

    func testRingKeepsFourLegendRowsAndUsesWholeDayShares() {
        let table = ModelUsageTable(models: models, summary: nil, preferCost: false)
        XCTAssertEqual(table.all.count, 7)
        XCTAssertEqual(table.visible.count, 4)
        XCTAssertEqual(table.visible.last?.isOther, true)
        XCTAssertEqual(table.visible.reduce(0) { $0 + $1.model.tokens }, 28)
        XCTAssertEqual(table.visible.reduce(0) { $0 + $1.model.cost }, 28)
        XCTAssertEqual(table.total, 28)
        XCTAssertEqual(table.share(table.visible[0].model), 0.25)
        XCTAssertEqual(table.visible.reduce(0) { $0 + table.share($1.model) }, 1, accuracy: 1e-10)
        XCTAssertEqual(table.slices.first, 0..<0.25)
        XCTAssertEqual(table.slices.last!.upperBound, 1, accuracy: 1e-10)
        XCTAssertEqual(table.slices.firstIndex { $0.contains(0.25) }, 1)
    }

    func testZeroCostSliceDoesNotClaimAnyPartOfTheRing() {
        var four = Array(models.prefix(4))
        four[0].cost = 0
        let table = ModelUsageTable(models: four, summary: nil, preferCost: true)
        XCTAssertFalse(table.visible.contains(where: \.isOther))
        XCTAssertEqual(table.slices.last, 1..<1)
        XCTAssertEqual(table.visible.map(table.swatch), [3, 2, 1, 0])
    }

    func testCostRankingKeepsDistinctSwatchesWhenTailOvertakesLeader() {
        var repriced = models
        repriced[1].cost = 100
        let table = ModelUsageTable(models: repriced, summary: nil, preferCost: true)
        XCTAssertEqual(table.swatch(for: table.visible[0]), 1)
        XCTAssertEqual(Set(table.visible.map(table.swatch)), [0, 1, 2, 3])
    }

    func testCostSortMovesModelColorsAndRegroupsOther() {
        let table = ModelUsageTable(models: models, summary: nil, preferCost: true)
        XCTAssertTrue(table.byCost)
        XCTAssertEqual(table.visible[0].model.name, "model-7")
        XCTAssertEqual(table.visible[0].colorIndex, 6)
        XCTAssertEqual(table.share(table.visible[0].model), 0.25)
        XCTAssertEqual(table.visible.last?.model.cost, 10)
        XCTAssertEqual(table.visible.last?.model.tokens, 22)
    }

    func testUnknownPriceDisablesCostRankingAndPropagatesToFoldedRow() {
        var partial = models
        partial[6].costAvailable = false
        let table = ModelUsageTable(models: partial, summary: nil, preferCost: true)
        XCTAssertTrue(table.isPartial)
        XCTAssertFalse(table.supportsCost)
        XCTAssertFalse(table.byCost)
        XCTAssertEqual(table.visible.first?.model.name, "model-1")
        XCTAssertEqual(table.visible.last?.model.costAvailable, false)
    }

    func testSingleModelLegacySummaryRetainsItsIdentityAndKnownZeroPrice() {
        let entry = DailyEntry(date: "today", inputTokens: 4, outputTokens: 6,
                               cacheCreationTokens: 0, cacheReadTokens: 0, totalTokens: 10, totalCost: 0,
                               modelsUsed: ["local"], modelBreakdowns: nil, costAvailable: true)
        let rows = ModelRow.aggregate([entry], complete: true)
        XCTAssertEqual(rows.map(\.name), ["local"])
        XCTAssertEqual(rows.first?.costAvailable, true)
        XCTAssertEqual(rows.first?.outputTokens, 6)
        let table = ModelUsageTable(models: rows, summary: nil, preferCost: true)
        XCTAssertFalse(table.byCost)
        XCTAssertEqual(table.share(rows[0]), 1)
        XCTAssertEqual(table.slices, [0..<1])
    }

    func testAggregationPreservesNamesDetailsAndUnattributedTokens() {
        let breakdowns = ["claude-sonnet-4-5", "claude-sonnet-4-6"].map {
            ModelBreakdown(modelName: $0, inputTokens: 12, outputTokens: 4,
                           cacheCreationTokens: 3, cacheReadTokens: 1, cost: 2)
        }
        let entry = DailyEntry(date: "today", inputTokens: 34, outputTokens: 8,
                               cacheCreationTokens: 6, cacheReadTokens: 2, totalTokens: 50, totalCost: 5,
                               modelsUsed: nil, modelBreakdowns: breakdowns)
        let rows = ModelRow.aggregate([entry, entry], complete: true)
        XCTAssertEqual(rows.map(\.name), ["claude-sonnet-4-5", "claude-sonnet-4-6", ""])
        XCTAssertEqual(rows.map(\.tokens), [40, 40, 20])
        XCTAssertEqual(rows[0].cacheReadTokens, 2)
        XCTAssertEqual(rows[0].cacheWriteTokens, 6)
        XCTAssertEqual(rows[2].inputTokens, 20)
        XCTAssertEqual(rows[2].cost, 2)
        let table = ModelUsageTable(models: rows, summary: nil, preferCost: false)
        XCTAssertFalse(table.visible.contains(where: \.isOther))
        XCTAssertEqual(table.share(rows[0]), 0.4)
    }

    func testAggregationUsesBreakdownTotalWhenPresent() {
        // The provider already counts cached tokens in its input total.
        let breakdown = ModelBreakdown(totalTokens: 500, modelName: "local",
                                       inputTokens: 400, outputTokens: 100,
                                       cacheCreationTokens: 0, cacheReadTokens: 300, cost: 0)
        let entry = DailyEntry(date: "today", inputTokens: 400, outputTokens: 100,
                               cacheCreationTokens: 0, cacheReadTokens: 300, totalTokens: 500, totalCost: 0,
                               modelsUsed: ["local"], modelBreakdowns: [breakdown])
        let rows = ModelRow.aggregate([entry], complete: true)
        XCTAssertEqual(rows.map(\.name), ["local"])
        XCTAssertEqual(rows.first?.tokens, 500)
    }
}
