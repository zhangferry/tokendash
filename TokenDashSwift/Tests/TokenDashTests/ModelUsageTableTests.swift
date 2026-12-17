import XCTest
@testable import TokenDash

final class ModelUsageTableTests: XCTestCase {
    private let models = (1...7).map { ModelRow(name: "model-\($0)", tokens: 8 - $0, cost: Double($0)) }

    func testAdaptiveRowsPreserveAllModelsAndUseWholeDayShares() {
        for (height, capacity) in [(332, 6), (246, 5), (209, 4), (155, 3)] {
            let table = ModelUsageTable(models: models, summary: nil, height: CGFloat(height), preferCost: false)
            XCTAssertEqual(table.all.count, 7)
            XCTAssertEqual(table.visible.count, capacity)
            XCTAssertEqual(table.visible.last?.isOther, true)
            XCTAssertEqual(table.visible.reduce(0) { $0 + $1.model.tokens }, 28)
            XCTAssertEqual(table.visible.reduce(0) { $0 + $1.model.cost }, 28)
            XCTAssertEqual(table.share(table.visible[0].model), 0.25)
            XCTAssertEqual(table.visible.reduce(0) { $0 + table.share($1.model) }, 1, accuracy: 1e-10)
        }
    }

    func testCostSortMovesModelColorsAndRegroupsOther() {
        let table = ModelUsageTable(models: models, summary: nil, height: 155, preferCost: true)
        XCTAssertTrue(table.byCost)
        XCTAssertEqual(table.visible[0].model.name, "model-7")
        XCTAssertEqual(table.visible[0].colorIndex, 6)
        XCTAssertEqual(table.share(table.visible[0].model), 0.25)
        XCTAssertEqual(table.visible.last?.model.cost, 15)
        XCTAssertEqual(table.visible.last?.model.tokens, 25)
    }

    func testUnknownPriceDisablesCostRankingAndPropagatesToFoldedRow() {
        var partial = models
        partial[6].costAvailable = false
        let table = ModelUsageTable(models: partial, summary: nil, height: 155, preferCost: true)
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
        let table = ModelUsageTable(models: rows, summary: nil, height: 332, preferCost: true)
        XCTAssertFalse(table.byCost)
        XCTAssertEqual(table.share(rows[0]), 1)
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
        let table = ModelUsageTable(models: rows, summary: nil, height: 155, preferCost: false)
        XCTAssertFalse(table.visible.contains(where: \.isOther))
        XCTAssertEqual(table.share(rows[0]), 0.4)
    }
}
