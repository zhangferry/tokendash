import XCTest
@testable import TokenDash

final class CodingPlanTableTests: XCTestCase {
    private func window(_ id: String, label: String, mins: Int?, used: Double, model: String? = nil) -> QuotaWindow {
        QuotaWindow(id: id, label: label, usedPercent: used, remainingPercent: 100 - used,
                    used: nil, limit: nil, durationMins: mins, resetsAt: nil, isUnlimited: nil, modelName: model)
    }

    private func quota(_ provider: String, name: String, plan: String? = nil,
                       state: String = "ok", windows: [QuotaWindow]) -> QuotaSnapshot {
        QuotaSnapshot(provider: provider, displayName: name, planName: plan,
                      fetchedAt: "2026-12-02T01:00:00.000Z", freshness: "cached",
                      windows: windows, status: QuotaProviderStatus(state: state, message: nil, category: nil))
    }

    func testProviderRowsKeepTheirOwnWindowsAndPeriods() {
        let section = CodingPlanSection(quotas: [
            quota("codex", name: "OpenAI Codex", windows: [
                window("c1", label: "Codex · Weekly", mins: 10080, used: 7),
                window("c2", label: "Codex · 5-Hour", mins: 300, used: 38),
            ]),
            quota("glm", name: "GLM Coding Plan", plan: "Pro", windows: [
                window("g1", label: "5-Hour Window", mins: 300, used: 23),
                window("g2", label: "Weekly", mins: 10080, used: 27),
                window("g3", label: "MCP · Monthly", mins: nil, used: 0),
            ]),
        ])
        let rows = section.rows

        // MCP limits are hidden and each row retains only its own periods.
        XCTAssertEqual(rows.map(\.title), ["OpenAI Codex", "GLM"])
        XCTAssertEqual(rows[0].windows.map(\.durationMins), [300, 10080])
        XCTAssertEqual(rows[0].windows.map(\.usedPercent), [38, 7])
        XCTAssertEqual(rows[1].windows.map(\.durationMins), [300, 10080])
        XCTAssertEqual(rows[1].windows.map(\.usedPercent), [23, 27])
        XCTAssertEqual(rows[1].plan, "Pro")
        for row in rows {
            XCTAssertEqual(row.lines.count, 1)
            guard case .paired(let left, let right) = row.lines.first else {
                return XCTFail("A weekly and five-hour limit should share one line")
            }
            XCTAssertEqual(left.durationMins, 300)
            XCTAssertEqual(right.durationMins, 10080)
        }
    }

    func testMonthlyOnlyProviderHasOneWindowWithoutCreatingAnEmptySharedColumn() {
        let section = CodingPlanSection(quotas: [
            quota("codex", name: "OpenAI Codex", windows: [
                window("c1", label: "Monthly", mins: 43200, used: 0),
            ]),
            quota("glm", name: "GLM Coding Plan", windows: [
                window("g1", label: "5-Hour Window", mins: 300, used: 12),
                window("g2", label: "Weekly", mins: 10080, used: 20),
            ]),
        ])

        let rows = section.rows
        XCTAssertEqual(rows[0].windows.map(\.durationMins), [43200])
        XCTAssertEqual(rows[1].windows.map(\.durationMins), [300, 10080])
        guard case .fullWidth(let monthly) = rows[0].lines.first else { return XCTFail("Missing full-width period") }
        XCTAssertEqual(monthly.durationMins, 43200)
    }

    func testWeeklyOnlyAndUncommonDurationsKeepTheirOwnProgressBars() {
        let week = window("week", label: "Weekly", mins: 10080, used: 32)
        let short = window("short", label: "5h", mins: 300, used: 5)
        let month = window("month", label: "30-Day", mins: 43200, used: 1)
        let section = CodingPlanSection(quotas: [
            quota("codex", name: "Codex", windows: [week]),
            quota("glm", name: "GLM", windows: [month, week, short]),
        ])
        guard case .fullWidth(let only) = section.rows[0].lines.first else { return XCTFail("Missing weekly limit") }
        XCTAssertEqual(only.id, "week")
        let lines = section.rows[1].lines
        XCTAssertEqual(lines.count, 2)
        guard case .paired(let left, let right) = lines.first, case .fullWidth(let last) = lines.last
        else { return XCTFail("The extra limit should span the row below the pair") }
        XCTAssertEqual([left.id, right.id, last.id], ["short", "week", "month"])
    }

    func testLegacyPeriodsAndSeparateModelFamiliesStayDistinct() {
        let plans = CodingPlanSection(quotas: [quota("claude", name: "Claude", windows: [
            window("a", label: "Weekly", mins: nil, used: 80),
            window("b", label: "5-Hour", mins: nil, used: 43),
            window("c", label: "Weekly · Opus", mins: 10080, used: 22),
        ])])
        guard case .paired(let left, let right) = plans.rows[0].lines.first,
              case .fullWidth(let opus) = plans.rows[1].lines.first else { return XCTFail("Wrong family grouping") }
        XCTAssertEqual([left.id, right.id, opus.id], ["b", "a", "c"])
    }

    func testAntigravityModelFamiliesBecomeSeparateRows() {
        let section = CodingPlanSection(quotas: [
            quota("antigravity", name: "Antigravity", windows: [
                window("a1", label: "Claude and GPT models · Weekly", mins: 10080, used: 50, model: "Claude and GPT models"),
                window("a2", label: "Gemini Models · 5-Hour", mins: 300, used: 27.8, model: "Gemini Models"),
                window("a3", label: "Claude and GPT models · 5-Hour", mins: 300, used: 0, model: "Claude and GPT models"),
                window("a4", label: "Gemini Models · Weekly", mins: 10080, used: 7.8, model: "Gemini Models"),
            ]),
        ])
        let rows = section.rows

        XCTAssertEqual(rows.map(\.title), ["Antigravity", "Claude & GPT"])
        // The provider's own (Gemini) row is the lead; alternative families are indented.
        XCTAssertFalse(rows[0].isSecondary)
        XCTAssertTrue(rows[1].isSecondary)
        XCTAssertEqual(rows[0].windows.first(where: { $0.durationMins == 300 })?.usedPercent, 27.8)
        XCTAssertEqual(rows[1].windows.first(where: { $0.durationMins == 10080 })?.usedPercent, 50)
        XCTAssertEqual(rows.count, 2)
    }

    func testProvidersWithoutUsableWindowsBecomeMessageRows() {
        let section = CodingPlanSection(quotas: [
            quota("kimi", name: "Kimi", state: "auth_failed", windows: []),
            quota("glm", name: "GLM Coding Plan", windows: [
                window("g1", label: "5-Hour Window", mins: 300, used: 10),
            ]),
        ])
        let rows = section.rows

        XCTAssertEqual(rows.count, 2)
        XCTAssertEqual(rows[0].status?.state, "auth_failed")
        XCTAssertTrue(rows[0].windows.isEmpty)
        XCTAssertEqual(rows[1].windows.map(\.durationMins), [300])
    }

    func testNoVisiblePlanGivesModelUsageTheFullHeight() {
        let section = CodingPlanSection(quotas: [
            quota("codex", name: "Codex", windows: []),
            quota("kimi", name: "Kimi", state: "not_configured", windows: []),
            quota("glm", name: "GLM", windows: [window("mcp", label: "MCP · Monthly", mins: 43200, used: 85)]),
        ])
        XCTAssertEqual(CodingPlanSection(quotas: []).preferredHeight, 0)
        XCTAssertEqual(section.preferredHeight, 0)
        XCTAssertFalse(section.hasActivePlans)
    }

    func testHeightsDependOnVisibleWindowsAndRemainBounded() {
        let short = window("5h", label: "5-Hour", mins: 300, used: 0)
        let week = window("7d", label: "Weekly", mins: 10080, used: 1)
        let month = quota("codex", name: "OpenAI Codex", windows: [
            window("30d", label: "Codex · Weekly", mins: 43200, used: 0),
        ])
        let pair = quota("glm", name: "GLM", windows: [short, week])
        let families = quota("antigravity", name: "Antigravity", windows: [
            window("a", label: "5-Hour", mins: 300, used: 0, model: "Gemini Models"),
            window("b", label: "Weekly", mins: 10080, used: 0, model: "Gemini Models"),
            window("c", label: "5-Hour", mins: 300, used: 0, model: "Claude and GPT models"),
            window("d", label: "Weekly", mins: 10080, used: 50, model: "Claude and GPT models"),
        ])
        XCTAssertEqual(CodingPlanSection(quotas: [month]).preferredHeight, 86)
        XCTAssertEqual(CodingPlanSection(quotas: [pair]).preferredHeight, 92)
        XCTAssertEqual(CodingPlanSection(quotas: [families]).preferredHeight, 123)
        XCTAssertEqual(CodingPlanSection(quotas: [month, pair, families]).preferredHeight, 177)
        let overflow = CodingPlanSection(quotas: [month, pair, families,
            quota("kimi", name: "Kimi", windows: [short, week])])
        XCTAssertEqual(overflow.preferredHeight, 177)
        XCTAssertEqual(overflow.rows.flatMap(\.windows).count, 9)
        XCTAssertEqual(overflow.summaryRows.count, 4)
        XCTAssertEqual(overflow.summaryRows.first?.provider, "antigravity")
        XCTAssertEqual(overflow.summaryRows.first?.windows.map(\.usedPercent), [0, 50])
    }

    func testSameLengthModelWindowsHaveDistinctFamilies() {
        let plans = CodingPlanSection(quotas: [
            quota("claude", name: "Claude Code", windows: [
                window("all", label: "Weekly", mins: 10080, used: 12),
                window("opus", label: "Weekly · Opus", mins: 10080, used: 31),
            ]),
            quota("minimax", name: "MiniMax Coding Plan", windows: [
                window("m2", label: "5-Hour · M2", mins: 300, used: 14),
                window("m1", label: "5-Hour · M1", mins: 300, used: 44),
            ]),
        ])
        XCTAssertEqual(plans.rows.map(\.title), ["Claude Code", "Opus", "MiniMax · M1", "M2"])
        XCTAssertEqual(plans.rows.map(\.isSecondary), [false, true, false, true])
        XCTAssertEqual(plans.rows.flatMap(\.windows).map(\.usedPercent), [12, 31, 44, 14])
        XCTAssertEqual(plans.preferredHeight, 177, "Each distinct family has its own full-width line")
    }

    func testErrorAndStaleSnapshotsDoNotMasqueradeAsFreshLimits() {
        let error = CodingPlanSection(quotas: [quota("codex", name: "Codex", state: "timed_out", windows: [])])
        XCTAssertFalse(error.hasActivePlans)
        XCTAssertGreaterThan(error.preferredHeight, 0)
        let retained = CodingPlanSection(quotas: [quota("codex", name: "Codex", state: "timed_out", windows: [
            window("retained", label: "Weekly", mins: 10080, used: 9),
        ])])
        XCTAssertTrue(retained.hasActivePlans)
        XCTAssertTrue(retained.rows[0].stale)
        XCTAssertEqual(retained.rows[0].windows.first?.usedPercent, 9)
    }

    func testDimensionTitles() {
        XCTAssertEqual(CodingPlanSection.dimensionTitle(300), "5h")
        XCTAssertEqual(CodingPlanSection.dimensionTitle(10080), "7d")
        XCTAssertEqual(CodingPlanSection.dimensionTitle(60), "1h")
        XCTAssertEqual(CodingPlanSection.dimensionTitle(43200), "30d")
        XCTAssertEqual(CodingPlanSection.dimensionTitle(90), "90m")
    }

    @MainActor
    func testPanelUsesCostOnlyWithConfirmedAbsenceOfPlansAndCompletePrices() {
        let state = AppState()
        state.todaySummary = TodaySummary(tokens: 100, cost: 1, inputTokens: 80, outputTokens: 20,
                                          cacheReadTokens: 0, cacheRate: 0)
        XCTAssertFalse(PanelLayout(state: state).showCost)
        state.quotaLoadState = .failed
        XCTAssertFalse(PanelLayout(state: state).showCost)
        state.quotaLoadState = .loaded
        XCTAssertTrue(PanelLayout(state: state).showCost)
        state.todaySummary?.costAvailable = false
        XCTAssertFalse(PanelLayout(state: state).showCost)
        state.todaySummary?.costAvailable = true
        state.quotas = [quota("codex", name: "Codex", windows: [window("w", label: "Monthly", mins: 43200, used: 3)])]
        XCTAssertFalse(PanelLayout(state: state).showCost)
    }

    @MainActor
    func testQuietDayExpandsHistoryWithoutBlankModelRows() {
        let state = AppState()
        state.isLoading = false
        state.quotaLoadState = .loaded
        state.trend = [TrendPoint(date: "2026-12-12", tokens: 250, cost: 0.02)]
        state.models = [ModelRow(name: "A", tokens: 250, cost: 0.02)]
        let sparse = PanelLayout(state: state)
        XCTAssertGreaterThan(sparse.weekHeight, 0)
        XCTAssertLessThan(sparse.height, PopoverView.panelSize.height)
        state.showSettings = true
        XCTAssertEqual(PanelLayout(state: state).height, PopoverView.panelSize.height)
        state.showSettings = false
        state.models = (1...8).map { ModelRow(name: String($0), tokens: 250, cost: 0.02) }
        XCTAssertEqual(PanelLayout(state: state).weekHeight, 0)
        XCTAssertEqual(PanelLayout(state: state).modelsHeight, 332)
    }

    func testCompactCountdownUsesShortUnits() {
        let iso = { (mins: Double) in ISO8601DateFormatter().string(from: Date().addingTimeInterval(mins * 60 + 30)) }  // +30s absorbs formatter/clock rounding
        XCTAssertEqual(compactResetCountdown(iso(42)), "42m")
        XCTAssertEqual(compactResetCountdown(iso(133)), "2h 13m")
        XCTAssertEqual(compactResetCountdown(iso(3 * 1440 + 30)), "3d")
        XCTAssertTrue(compactResetCountdown(iso(20 * 1440))!.contains(" "), "long horizons fall back to a calendar date")
        XCTAssertEqual(compactResetCountdown("not-a-date"), nil)
    }
}
