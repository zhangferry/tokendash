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

    func testColumnsAreDerivedFromDurationAndSharedAcrossProviders() {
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
        let table = section.buildTable(section.quotas)

        // Shortest window first; MCP limits never become a column.
        XCTAssertEqual(table.columns.map(\.title), ["5h", "Wk"])
        XCTAssertEqual(table.rows.map(\.title), ["OpenAI Codex", "GLM"])
        XCTAssertEqual(table.rows[0].cells["dur:300"]?.usedPercent, 38)
        XCTAssertEqual(table.rows[1].cells["dur:10080"]?.usedPercent, 27)
        XCTAssertEqual(table.rows[1].plan, "Pro")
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
        let table = section.buildTable(section.quotas)

        XCTAssertEqual(table.rows.map(\.title), ["Claude and GPT", "Antigravity"])
        // The provider's own (Gemini) row is the lead; alternative families are indented.
        XCTAssertTrue(table.rows[0].isSecondary)
        XCTAssertFalse(table.rows[1].isSecondary)
        XCTAssertEqual(table.rows[1].cells["dur:300"]?.usedPercent, 27.8)
        XCTAssertEqual(table.rows[0].cells["dur:10080"]?.usedPercent, 50)
        XCTAssertEqual(table.rows.count, 2)
        XCTAssertEqual(table.columns.map(\.title), ["5h", "Wk"])
    }

    func testProvidersWithoutUsableWindowsBecomeMessageRows() {
        let section = CodingPlanSection(quotas: [
            quota("kimi", name: "Kimi", state: "auth_failed", windows: []),
            quota("glm", name: "GLM Coding Plan", windows: [
                window("g1", label: "5-Hour Window", mins: 300, used: 10),
            ]),
        ])
        let table = section.buildTable(section.quotas)

        XCTAssertEqual(table.rows.count, 2)
        XCTAssertEqual(table.rows[0].status?.state, "auth_failed")
        XCTAssertTrue(table.rows[0].cells.isEmpty)
        XCTAssertEqual(table.columns.map(\.title), ["5h"])
    }

    func testDimensionTitles() {
        XCTAssertEqual(CodingPlanSection.dimensionTitle(300), "5h")
        XCTAssertEqual(CodingPlanSection.dimensionTitle(10080), "Wk")
        XCTAssertEqual(CodingPlanSection.dimensionTitle(60), "1h")
        XCTAssertEqual(CodingPlanSection.dimensionTitle(43200), "30d")
        XCTAssertEqual(CodingPlanSection.dimensionTitle(90), "90m")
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
