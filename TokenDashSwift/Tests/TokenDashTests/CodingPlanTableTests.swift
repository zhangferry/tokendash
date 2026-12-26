import XCTest
@testable import TokenDash

final class CodingPlanTableTests: XCTestCase {
    private func window(_ id: String, label: String, mins: Int?, used: Double, model: String? = nil,
                        reset: String? = nil, unlimited: Bool? = nil, remaining: Double? = nil,
                        limit: Int? = nil) -> QuotaWindow {
        QuotaWindow(id: id, label: label, usedPercent: used, remainingPercent: remaining ?? 100 - used,
                    used: nil, limit: limit, durationMins: mins, resetsAt: reset, isUnlimited: unlimited, modelName: model)
    }

    private func quota(_ provider: String, name: String, plan: String? = nil,
                       state: String = "ok", windows: [QuotaWindow]) -> QuotaSnapshot {
        QuotaSnapshot(provider: provider, displayName: name, planName: plan,
                      fetchedAt: "2026-12-02T01:00:00.000Z", freshness: "cached",
                      windows: windows, status: QuotaProviderStatus(state: state, message: nil, category: nil))
    }

    func testQuotaPercentDoesNotRoundPartialUsageToEmptyOrExhausted() {
        XCTAssertEqual([0, 0.4, 1, 50.2, 99, 99.8, 100].map(CodingPlanSection.quotaPercent),
                       ["0%", "<1%", "1%", "50%", "99%", ">99%", "100%"])
    }

    func testHatchingFillsOnlyTheGapBetweenUsageAndElapsedTime() throws {
        let now = try XCTUnwrap(ISO8601DateFormatter().date(from: "2026-12-22T14:00:00Z"))
        let reset = "2026-12-22T16:00:00Z"
        let short = window("a", label: "Primary", mins: 300, used: 40, reset: reset)
        let week = window("b", label: "Secondary", mins: 10080, used: 1, reset: "2026-12-22T15:00:00.000Z")
        let plan = quota("codex", name: "Codex", windows: [short, week])
        let row = try XCTUnwrap(CodingPlanSection(quotas: [plan]).rows.first)
        XCTAssertEqual(row.paceHeadroom(for: week, at: now), 98.40476, accuracy: 0.00001)
        XCTAssertEqual(row.paceHeadroom(for: short, at: now), 20)
        XCTAssertEqual(row.paceHeadroom(for: short, at: now.addingTimeInterval(1800)), 30)
        XCTAssertEqual(row.paceHeadroom(for: short, at: now.addingTimeInterval(5400)), 50)
        XCTAssertEqual(row.paceHeadroom(for: short, at: now.addingTimeInterval(7200)), 0)
        let stale = try XCTUnwrap(CodingPlanSection(quotas: [plan.stale()]).rows.first)
        XCTAssertEqual(stale.paceHeadroom(for: week, at: now), 0)
    }

    func testWeeklyHeadroomFollowsTheClockAndShrinksWithUsage() throws {
        let reset = "2026-12-27T10:00:00Z"
        let end = try XCTUnwrap(ISO8601DateFormatter().date(from: reset))
        func weekly(_ used: Double) -> QuotaWindow {
            window("week", label: "Weekly", mins: 10080, used: used, reset: reset)
        }
        let plan = quota("glm", name: "GLM", windows: [weekly(55)])
        let row = try XCTUnwrap(CodingPlanSection(quotas: [plan]).rows.first)
        func headroom(_ hoursLeft: Double, used: Double) -> Double {
            row.paceHeadroom(for: weekly(used), at: end.addingTimeInterval(-hoursLeft * 3600))
        }
        XCTAssertEqual(headroom(169, used: 0), 0)
        XCTAssertEqual(headroom(168, used: 0), 0)
        XCTAssertEqual(headroom(84, used: 20), 30)
        XCTAssertEqual(headroom(84, used: 50), 0)
        XCTAssertEqual(headroom(84, used: 60), 0)
        XCTAssertEqual(headroom(35.53, used: 55), 23.85, accuracy: 0.005)
        XCTAssertEqual(headroom(24, used: 50), 35.71429, accuracy: 0.00001)
        XCTAssertEqual(headroom(0, used: 1), 0)
    }

    func testPaceHeadroomRespectsWindowTypeAndRemainingBalance() throws {
        let now = try XCTUnwrap(ISO8601DateFormatter().date(from: "2026-12-22T14:00:00Z"))
        let reset = "2026-12-22T16:00:00Z"
        let legacy = window("a", label: "Weekly · Opus", mins: nil, used: 0, reset: reset)
        let plan = quota("claude", name: "Claude", windows: [legacy])
        let row = try XCTUnwrap(CodingPlanSection(quotas: [plan]).rows.first)
        func headroom(_ limit: QuotaWindow) -> Double { row.paceHeadroom(for: limit, at: now) }
        XCTAssertEqual(headroom(legacy), 98.80952, accuracy: 0.00001)
        XCTAssertEqual(headroom(window("b", label: "5-Hour", mins: nil, used: 40, reset: reset, remaining: 2)), 2)
        XCTAssertEqual(headroom(window("c", label: "5h", mins: 300, used: 99.8, reset: reset, remaining: 1)), 0)
        for limit in [
            window("d", label: "Weekly", mins: 43200, used: 10, reset: reset),
            window("e", label: "Monthly", mins: nil, used: 20, reset: reset),
            window("f", label: "5h", mins: 300, used: 10, reset: nil),
            window("g", label: "5h", mins: 300, used: 10, reset: "invalid"),
            window("h", label: "5h", mins: 300, used: 100, reset: reset),
            window("i", label: "5h", mins: 300, used: 0, reset: reset, unlimited: true)
        ] {
            XCTAssertEqual(headroom(limit), 0, limit.id)
        }
    }

    func testFiveHourHeadroomUsesAvailableWeeklyCreditsEvenWithoutShortReset() throws {
        let now = try XCTUnwrap(ISO8601DateFormatter().date(from: "2026-12-22T14:00:00Z"))
        func allowance(used: Double, weeklyUsed: Double, reset: String? = nil, stale: Bool = false) throws -> Double {
            let short = window("short", label: "5h", mins: 300, used: used, reset: reset, limit: 12_000)
            let week = window("week", label: "Weekly", mins: 10080, used: weeklyUsed,
                              reset: "2026-12-23T14:00:00Z", limit: 60_000)
            let plan = quota("glm", name: "GLM", windows: [short, week])
            let row = try XCTUnwrap(CodingPlanSection(quotas: [stale ? plan.stale() : plan]).rows.first)
            return row.paceHeadroom(for: short, at: now)
        }
        XCTAssertEqual(try allowance(used: 0, weeklyUsed: 56), 100)
        XCTAssertEqual(try allowance(used: 30, weeklyUsed: 56, reset: "2026-12-22T18:00:00Z"), 70)
        XCTAssertEqual(try allowance(used: 30, weeklyUsed: 80), 28.57143, accuracy: 0.00001)
        XCTAssertEqual(try allowance(used: 0, weeklyUsed: 90, reset: "2026-12-22T15:00:00Z"), 0)
        XCTAssertEqual(try allowance(used: 100, weeklyUsed: 56), 0)
        XCTAssertEqual(try allowance(used: 0, weeklyUsed: 56, reset: "2026-12-22T13:00:00Z"), 0)
        XCTAssertEqual(try allowance(used: 0, weeklyUsed: 56, reset: "invalid"), 0)
        XCTAssertEqual(try allowance(used: 0, weeklyUsed: 56, stale: true), 0)
    }

    func testFiveHourHeadroomOnlyUsesAnUnambiguousComparableWeek() throws {
        let now = try XCTUnwrap(ISO8601DateFormatter().date(from: "2026-12-22T14:00:00Z"))
        let short = window("short", label: "5h", mins: 300, used: 40, reset: "2026-12-22T16:00:00Z", limit: 100)
        let weeklyReset = "2026-12-26T02:00:00Z"
        let week = window("week", label: "Weekly", mins: 10080, used: 40, reset: weeklyReset, limit: 300)
        func allowance(_ others: [QuotaWindow]) throws -> Double {
            let plan = quota("kimi", name: "Kimi", windows: [short] + others)
            let row = try XCTUnwrap(CodingPlanSection(quotas: [plan]).rows.first)
            return row.paceHeadroom(for: short, at: now)
        }
        XCTAssertEqual(try allowance([week]), 30)
        let other = window("alt", label: "Weekly", mins: 10080, used: 20, reset: weeklyReset, limit: 500)
        XCTAssertEqual(try allowance([week, other]), 20)
        XCTAssertEqual(try allowance([window("other", label: "Weekly", mins: 10080, used: 20,
                                                   model: "Other", reset: weeklyReset, limit: 500)]), 20)
        XCTAssertEqual(try allowance([window("noLimit", label: "Weekly", mins: 10080, used: 20, reset: weeklyReset)]), 20)
        XCTAssertEqual(try allowance([window("noReset", label: "Weekly", mins: 10080, used: 20, limit: 500)]), 20)
        XCTAssertEqual(try allowance([window("expired", label: "Weekly", mins: 10080, used: 20,
                                                   reset: "2026-12-21T14:00:00Z", limit: 500)]), 20)
    }

    func testEstimatedRatiosRespectModelGroupsAndPreferReportedLimits() throws {
        let now = try XCTUnwrap(ISO8601DateFormatter().date(from: "2026-12-22T14:00:00Z"))
        let reset = "2026-12-26T02:00:00Z" // Half of the week has elapsed.
        let json = """
        {"id":"5h","label":"5h","usedPercent":40,"remainingPercent":60,"modelName":"Gemini Models",
         "durationMins":300,"resetsAt":"2026-12-22T16:00:00Z","estimatedWeeklyToFiveHourRatio":3.5}
        """
        let short = try JSONDecoder().decode(QuotaWindow.self, from: Data(json.utf8))
        let week = window("w", label: "Weekly", mins: 10080, used: 40, model: "Gemini Models", reset: reset)
        let other = "Claude and GPT models"
        var alt = window("alt", label: "5h", mins: 300, used: 20, model: other, reset: short.resetsAt)
        alt.estimatedWeeklyToFiveHourRatio = 5
        let altWeek = window("alt-w", label: "Weekly", mins: 10080, used: 15, model: other, reset: reset)
        let plan = quota("antigravity", name: "Antigravity", windows: [short, alt, altWeek, week])
        let rows = CodingPlanSection(quotas: [plan]).rows
        XCTAssertEqual(rows[0].paceHeadroom(for: short, at: now), 35)
        XCTAssertEqual(rows[1].paceHeadroom(for: alt, at: now), 80)
        XCTAssertEqual(rows[0].paceHeadroom(for: week, at: now), 10)
        var known = window("short", label: "5h", mins: 300, used: 40, reset: short.resetsAt, limit: 100)
        known.estimatedWeeklyToFiveHourRatio = 5
        let knownWeek = window("week", label: "Weekly", mins: 10080, used: 40, reset: reset, limit: 300)
        let knownPlan = quota("kimi", name: "Kimi", windows: [known, knownWeek])
        let row = try XCTUnwrap(CodingPlanSection(quotas: [knownPlan]).rows.first)
        XCTAssertEqual(row.paceHeadroom(for: known, at: now), 30)
    }

    func testWeeklySafetyLineStopsFiveHourHatchingEvenWhileLearning() throws {
        let now = try XCTUnwrap(ISO8601DateFormatter().date(from: "2026-12-22T14:00:00Z"))
        let short = window("short", label: "5h", mins: 300, used: 10, reset: "2026-12-22T16:00:00Z")
        let week = window("week", label: "Weekly", mins: 10080, used: 60, reset: "2026-12-26T02:00:00Z")
        let plan = quota("antigravity", name: "Antigravity", windows: [short, week])
        let row = try XCTUnwrap(CodingPlanSection(quotas: [plan]).rows.first)
        XCTAssertEqual(row.paceHeadroom(for: short, at: now), 0)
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
        XCTAssertEqual(section.preferredHeight, 142, "An extra period needs its own line under the pair")
    }

    func testOnlyUncommonPeriodsNeedInlineLabels() {
        XCTAssertFalse(window("short", label: "Primary", mins: 300, used: 8).showsPeriodLabel)
        XCTAssertFalse(window("week", label: "Secondary", mins: 10080, used: 9).showsPeriodLabel)
        XCTAssertFalse(window("short", label: "5-Hour", mins: nil, used: 0).showsPeriodLabel)
        XCTAssertFalse(window("week", label: "Weekly", mins: nil, used: 0).showsPeriodLabel)
        XCTAssertTrue(window("month", label: "Monthly", mins: 43200, used: 1).showsPeriodLabel)
        XCTAssertTrue(window("custom", label: "Weekly", mins: 1440, used: 5).showsPeriodLabel)
        XCTAssertTrue(window("custom", label: "Primary", mins: nil, used: 0).showsPeriodLabel)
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
        XCTAssertEqual(section.preferredHeight, 108)
    }

    func testNoVisiblePlanAddsNoHeight() {
        let section = CodingPlanSection(quotas: [
            quota("codex", name: "Codex", windows: []),
            quota("kimi", name: "Kimi", state: "not_configured", windows: []),
            quota("glm", name: "GLM", windows: [window("mcp", label: "MCP · Monthly", mins: 43200, used: 85)]),
        ])
        XCTAssertEqual(CodingPlanSection(quotas: []).preferredHeight, 0)
        XCTAssertEqual(section.preferredHeight, 0)
        XCTAssertFalse(section.hasActivePlans)
    }

    @MainActor
    func testPanelGrowsForEveryVisibleLineIncludingModelFamilies() {
        let short = window("5h", label: "5-Hour", mins: 300, used: 0)
        let week = window("7d", label: "Weekly", mins: 10080, used: 1)
        let month = quota("codex", name: "OpenAI Codex", windows: [
            window("30d", label: "Codex · Monthly", mins: 43200, used: 0),
        ])
        let pair = quota("glm", name: "GLM", windows: [short, week])
        let families = quota("antigravity", name: "Antigravity", windows: [
            window("a", label: "5-Hour", mins: 300, used: 0, model: "Gemini Models"),
            window("b", label: "Weekly", mins: 10080, used: 0, model: "Gemini Models"),
            window("c", label: "5-Hour", mins: 300, used: 0, model: "Claude and GPT models"),
            window("d", label: "Weekly", mins: 10080, used: 50, model: "Claude and GPT models"),
        ])
        XCTAssertEqual(CodingPlanSection(quotas: [month]).preferredHeight, 74)
        XCTAssertEqual(CodingPlanSection(quotas: [pair]).preferredHeight, 74)
        XCTAssertEqual(CodingPlanSection(quotas: [families]).preferredHeight, 108)

        let state = AppState()
        state.quotaLoadState = .loaded
        state.isLoading = false
        XCTAssertEqual(PanelLayout(state: state).height, 640)
        state.quotas.append(month)
        XCTAssertEqual(PanelLayout(state: state).height, 714)
        state.quotas.append(pair)
        XCTAssertEqual(PanelLayout(state: state).height, 748)
        state.quotas.append(families)
        XCTAssertEqual(PanelLayout(state: state).height, 816)
        state.quotas.append(quota("kimi", name: "Kimi", windows: [short, week]))
        let expanded = PanelLayout(state: state)
        XCTAssertEqual(expanded.height, 850)
        XCTAssertEqual(expanded.plans.rows.map(\.title), ["OpenAI Codex", "GLM", "Antigravity", "Claude & GPT", "Kimi"])
        XCTAssertEqual(expanded.plans.rows.flatMap(\.windows).count, 9)
        state.errorMessage = "Partial data"
        XCTAssertEqual(PanelLayout(state: state).height, 876)
        state.showSettings = true
        XCTAssertEqual(PanelLayout(state: state).height, 650)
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
        XCTAssertEqual(plans.preferredHeight, 176, "Each distinct family has its own full-width line")
    }

    func testErrorAndStaleSnapshotsDoNotMasqueradeAsFreshLimits() {
        let error = CodingPlanSection(quotas: [quota("codex", name: "Codex", state: "timed_out", windows: [])])
        XCTAssertFalse(error.hasActivePlans)
        XCTAssertEqual(error.preferredHeight, 74)
        XCTAssertNil(error.rows[0].lastSuccess)
        let retained = CodingPlanSection(quotas: [quota("codex", name: "Codex", state: "timed_out", windows: [
            window("retained", label: "Weekly", mins: 10080, used: 9),
        ])])
        XCTAssertTrue(retained.hasActivePlans)
        XCTAssertTrue(retained.rows[0].stale)
        XCTAssertEqual(retained.rows[0].windows.first?.usedPercent, 9)
        XCTAssertEqual(retained.rows[0].lastSuccess, ISO8601DateFormatter().date(from: "2026-12-02T01:00:00Z"))
        XCTAssertEqual(retained.preferredHeight, 92)
    }

    func testFailedRefreshAddsOneTimestampAcrossModelFamilies() {
        let plan = quota("claude", name: "Claude", windows: [
            window("a", label: "Weekly", mins: 10080, used: 12),
            window("b", label: "Weekly · Opus", mins: 10080, used: 31),
        ])
        let cached = CodingPlanSection(quotas: [plan])
        let stale = CodingPlanSection(quotas: [plan.stale()])
        XCTAssertTrue(cached.rows.allSatisfy { $0.lastSuccess == nil })
        XCTAssertEqual(stale.rows.map { $0.lastSuccess != nil }, [true, false])
        XCTAssertEqual(stale.preferredHeight, cached.preferredHeight + 18)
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
    func testModelCountDoesNotResizeThePanel() {
        let state = AppState()
        state.isLoading = false
        state.quotaLoadState = .loaded
        XCTAssertEqual(PanelLayout(state: state).height, 640)
        state.models = [ModelRow(name: "A", tokens: 250, cost: 0.02)]
        XCTAssertEqual(PanelLayout(state: state).height, 640)
        state.models = (1...8).map { ModelRow(name: String($0), tokens: 250, cost: 0.02) }
        XCTAssertEqual(PanelLayout(state: state).height, 640)
        state.quotaLoadState = .failed
        XCTAssertEqual(PanelLayout(state: state).height, 666)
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
