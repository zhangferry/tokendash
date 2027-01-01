import XCTest
@testable import TokenDash

@MainActor
final class UsageSourceCompletenessTests: XCTestCase {
    func testLegacyPayloadAndUnknownPriceDecodeSeparately() throws {
        let base = "\"date\":\"2026-11-05\",\"inputTokens\":10,\"outputTokens\":20,\"cacheCreationTokens\":0,\"cacheReadTokens\":0,\"totalTokens\":30,\"totalCost\":0"
        let old = try JSONDecoder().decode(DailyEntry.self, from: Data("{\(base)}".utf8))
        let unknown = try JSONDecoder().decode(DailyEntry.self, from: Data("{\(base),\"costAvailable\":false}".utf8))
        XCTAssertNil(old.costAvailable)
        XCTAssertEqual(unknown.costAvailable, false)
    }

    func testMixedSourcesKeepHealthyUsageAndShowPartialState() async {
        let state = AppState()
        let api = PartialUsageAPI(agents: ["claude", "deepseek"], failing: ["deepseek"])
        let updater = BadgeUpdater(state: state, client: api)
        await updater.performFullUpdate(forceRefresh: true, forceQuota: true)

        XCTAssertEqual(state.todaySummary?.tokens, 1200)
        XCTAssertEqual(state.todaySummary?.cacheWriteTokens, 300)
        XCTAssertEqual(state.todaySummary?.cacheRate ?? -1, 60, accuracy: 0.0001)
        XCTAssertEqual(state.todaySummary?.costAvailable, false)
        XCTAssertTrue(state.errorMessage?.contains("deepseek") == true)
        XCTAssertTrue(state.badgeAccessibilityLabel.contains(L10n.t(.partialEstimateShort)))
        XCTAssertEqual(state.models.first?.tokens, 1200, "Model totals must include cache writes")
        XCTAssertEqual(state.models.first?.costAvailable, false)
        XCTAssertEqual(state.trend.last?.costAvailable, false)
    }

    func testAllFailedRefreshPreservesPreviousSummaryAndBadge() async {
        let state = AppState()
        state.todaySummary = TodaySummary(tokens: 42, cost: 2, inputTokens: 20,
                                         outputTokens: 22, cacheReadTokens: 0, cacheRate: 0)
        state.badgeAccessibilityLabel = "previous badge"
        let api = PartialUsageAPI(agents: ["deepseek"], failing: ["deepseek"])
        let updater = BadgeUpdater(state: state, client: api)

        await updater.performFullUpdate(forceRefresh: true, forceQuota: true)
        XCTAssertEqual(state.todaySummary?.tokens, 42)
        XCTAssertEqual(state.badgeAccessibilityLabel, "previous badge")
        XCTAssertNotNil(state.errorMessage)

        await updater.performBadgeUpdate()
        XCTAssertEqual(state.badgeAccessibilityLabel, "previous badge")
        XCTAssertEqual(state.todaySummary?.tokens, 42)
        XCTAssertNotNil(state.errorMessage)
    }

    func testUnknownPriceKeepsTokensAndPropagatesToModelsAndTrend() async {
        let state = AppState()
        let api = PartialUsageAPI(agents: ["deepseek"], priceAvailable: false)
        let updater = BadgeUpdater(state: state, client: api)
        await updater.performFullUpdate(forceRefresh: true, forceQuota: true)

        XCTAssertEqual(state.todaySummary?.tokens, 1200)
        XCTAssertEqual(state.todaySummary?.costAvailable, false)
        XCTAssertEqual(state.models.first?.costAvailable, false)
        XCTAssertEqual(state.trend.last?.costAvailable, false)
        XCTAssertNil(state.errorMessage, "Unknown pricing does not mean the usage source failed")
        XCTAssertTrue(state.badgeAccessibilityLabel.contains(L10n.t(.partialEstimateShort)))
    }

    func testCoverageNotesDoNotMarkReadableSourceUnavailable() async {
        let state = AppState()
        let api = PartialUsageAPI(agents: ["claude", "antigravity"], noted: ["antigravity"])
        let updater = BadgeUpdater(state: state, client: api)
        await updater.performFullUpdate(forceRefresh: true, forceQuota: true)

        XCTAssertEqual(state.todaySummary?.tokens, 2400)
        XCTAssertNil(state.errorMessage, "A legacy-format history gap is not a read failure")
        XCTAssertFalse(state.badgeAccessibilityLabel.contains("unavailable"))
    }

    func testNoInstalledSourcesIsNotAllFailed() async {
        let state = AppState()
        let updater = BadgeUpdater(state: state, client: PartialUsageAPI(agents: []))
        await updater.performFullUpdate(forceRefresh: false, forceQuota: true)
        XCTAssertEqual(state.todaySummary?.tokens, 0)
        XCTAssertNil(state.errorMessage)
    }

    func testRemovingLastSourceClearsSameDayChartAndProjectsAfterWarmup() async {
        let state = AppState()
        let now = Date()
        state.usageUpdatedAt = now
        state.hourlyData = [TimeBucket(start: now, minutes: 5, tokens: 1200, isPeak: true)]
        state.projects = [ProjectRow(name: "dev · app", fullPath: "dev · app", input: 100,
                                     output: 200, cached: 600, total: 1200)]

        // Empty detail responses during warm-up can still have a positive daily total.
        let warmup = BadgeUpdater(state: state, client: PartialUsageAPI(agents: ["codex"]), now: { now })
        await warmup.performFullUpdate(forceRefresh: false, forceQuota: true)
        XCTAssertEqual(state.hourlyData.first?.tokens, 1200)
        XCTAssertEqual(state.projects.first?.total, 1200)

        let empty = BadgeUpdater(state: state, client: PartialUsageAPI(agents: []), now: { now })
        await empty.performFullUpdate(forceRefresh: true, forceQuota: true)
        XCTAssertEqual(state.todaySummary?.tokens, 0)
        XCTAssertTrue(state.hourlyData.allSatisfy { $0.tokens == 0 })
        XCTAssertTrue(state.projects.isEmpty)
    }
}

private actor PartialUsageAPI: APIClientProtocol {
    let agents: [String]
    let failing: Set<String>
    let priceAvailable: Bool
    let noted: Set<String>

    init(agents: [String], failing: Set<String> = [], priceAvailable: Bool = true, noted: Set<String> = []) {
        self.agents = agents
        self.failing = failing
        self.priceAvailable = priceAvailable
        self.noted = noted
    }

    private var legacyNote: [String]? {
        noted.isEmpty ? nil : ["4 legacy Antigravity .pb conversation(s) cannot be read offline; historical token coverage is incomplete."]
    }

    func getAgents() async throws -> AgentsResponse {
        AgentsResponse(available: agents, default: agents.first)
    }

    func getDaily(agent: String, refresh: Bool) async throws -> DailyResponse {
        try check(agent)
        let model = ModelBreakdown(modelName: "deepseek-flash", inputTokens: 100,
                                   outputTokens: 200, cacheCreationTokens: 300,
                                   cacheReadTokens: 600, cost: 2,
                                   costAvailable: priceAvailable)
        return DailyResponse(daily: [DailyEntry(date: todayString(), inputTokens: 100,
                                               outputTokens: 200, cacheCreationTokens: 300,
                                               cacheReadTokens: 600, totalTokens: 1200,
                                               totalCost: 2, modelsUsed: ["deepseek-flash"],
                                               modelBreakdowns: [model], costAvailable: priceAvailable)], coverageNotes: legacyNote)
    }

    func getBlocks(agent: String, refresh: Bool, granularity: BlocksGranularity) async throws -> BlocksResponse {
        try check(agent)
        return BlocksResponse(blocks: [], coverageNotes: legacyNote)
    }

    func getProjects(agent: String, refresh: Bool) async throws -> ProjectsResponse {
        try check(agent)
        return ProjectsResponse(projects: [:], coverageNotes: legacyNote)
    }

    func getQuota(refresh: Bool) async throws -> QuotaResponse { QuotaResponse(providers: []) }

    private func check(_ agent: String) throws {
        if failing.contains(agent) {
            throw NSError(domain: "test", code: 1, userInfo: [NSLocalizedDescriptionKey: "missing decoder"])
        }
    }
}
