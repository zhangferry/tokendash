import Foundation

extension ModelRow {
    /// Keep full identifiers until presentation. Abbreviating first could merge
    /// several model versions into a single row and lose their individual costs.
    static func aggregate(_ entries: [DailyEntry], complete: Bool) -> [ModelRow] {
        var totals: [String: ModelRow] = [:]
        for entry in entries {
            let models = entry.modelsUsed ?? []
            let parts = entry.modelBreakdowns ?? []
            let fallback = parts.isEmpty && models.count == 1 ? models[0] : ""
            var remaining = ModelRow(name: fallback, tokens: entry.totalTokens, cost: entry.totalCost,
                                     costAvailable: complete && entry.costAvailable != false,
                                     inputTokens: entry.inputTokens, outputTokens: entry.outputTokens,
                                     cacheReadTokens: entry.cacheReadTokens, cacheWriteTokens: entry.cacheCreationTokens)
            for part in parts {
                let tokens = part.inputTokens + part.outputTokens + part.cacheReadTokens + part.cacheCreationTokens
                let row = ModelRow(name: part.modelName, tokens: tokens, cost: part.cost,
                                   costAvailable: complete && part.costAvailable != false,
                                   inputTokens: part.inputTokens, outputTokens: part.outputTokens,
                                   cacheReadTokens: part.cacheReadTokens, cacheWriteTokens: part.cacheCreationTokens)
                totals[row.name, default: ModelRow(name: row.name, tokens: 0, cost: 0)].add(row)
                remaining.tokens -= tokens
                remaining.cost -= row.cost
                remaining.inputTokens -= row.inputTokens
                remaining.outputTokens -= row.outputTokens
                remaining.cacheReadTokens -= row.cacheReadTokens
                remaining.cacheWriteTokens -= row.cacheWriteTokens
            }
            // Unattributed usage still belongs in the daily denominator.
            if remaining.tokens > 0 {
                remaining.costAvailable = remaining.costAvailable && remaining.cost >= 0
                remaining.cost = max(0, remaining.cost)
                totals[fallback, default: ModelRow(name: fallback, tokens: 0, cost: 0)].add(remaining)
            }
        }
        return totals.values.filter { $0.tokens > 0 || $0.cost > 0 }
            .sorted { $0.tokens == $1.tokens ? $0.name < $1.name : $0.tokens > $1.tokens }
    }

    fileprivate mutating func add(_ other: ModelRow) {
        tokens += other.tokens
        cost += other.cost
        costAvailable = costAvailable && other.costAvailable
        inputTokens += other.inputTokens
        outputTokens += other.outputTokens
        cacheReadTokens += other.cacheReadTokens
        cacheWriteTokens += other.cacheWriteTokens
    }
}

/// The full ranking and its folded display always share the same denominator.
struct ModelUsageTable {
    struct Entry: Identifiable {
        let model: ModelRow
        let colorIndex: Int?
        var isOther: Bool { colorIndex == nil }
        var id: String? { isOther ? nil : model.id }
    }

    let all: [Entry]
    let visible: [Entry]
    let supportsCost: Bool
    let byCost: Bool
    private let total: Double

    init(models: [ModelRow], summary: TodaySummary?, height: CGFloat, preferCost: Bool) {
        let cost = models.reduce(0) { $0 + $1.cost }
        let tokens = models.reduce(0) { $0 + $1.tokens }
        let priced = summary?.costAvailable != false && models.allSatisfy(\.costAvailable) && cost > 0
        supportsCost = priced
        byCost = preferCost && priced
        total = byCost ? cost : Double(tokens)

        // Assign colors once in token order so a cost sort moves the swatch
        // with the model rather than recoloring the same model.
        var entries = models.enumerated().map { Entry(model: $0.element, colorIndex: $0.offset) }
        if byCost { entries.sort { $0.model.cost > $1.model.cost } }
        all = entries
        let capacity = height >= 280 ? 6 : height >= 230 ? 5 : height >= 190 ? 4 : 3
        if entries.count <= capacity {
            visible = entries
        } else {
            let tail = entries.dropFirst(capacity - 1)
            let combined = tail.reduce(into: ModelRow(name: "", tokens: 0, cost: 0)) { $0.add($1.model) }
            visible = Array(entries.prefix(capacity - 1)) + [Entry(model: combined, colorIndex: nil)]
        }
    }

    func share(_ row: ModelRow) -> Double {
        guard total > 0 else { return 0 }
        return (byCost ? row.cost : Double(row.tokens)) / total
    }
}
