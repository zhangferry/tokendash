import Foundation

/// One refresh supplies both charts. A week starts on Monday, and the last
/// column stops at today so future days never count as zero-usage days.
struct UsageHistory {
    enum Style: String, CaseIterable { case bars, heatmap }
    static let weekCount = 20
    static let barCount = 30

    let style: Style
    let days: [TrendPoint]
    let supportsCost: Bool
    let byCost: Bool
    let priceUnavailable: Bool
    let peak: Double
    let total: Double
    var average: Double { days.isEmpty ? 0 : total / Double(days.count) }
    let hasUsage: Bool

    init(trend: [TrendPoint], style: Style, preferCost: Bool) {
        self.style = style
        let range = style == .bars ? Array(trend.suffix(Self.barCount)) : trend
        days = range
        // Never present a partial price as a full period's spend.
        hasUsage = range.contains { $0.tokens > 0 || $0.cost > 0 }
        supportsCost = hasUsage && range.allSatisfy(\.costAvailable)
        priceUnavailable = preferCost && hasUsage && !supportsCost
        let useCost = preferCost && supportsCost
        byCost = useCost
        let amounts = range.map { useCost ? $0.cost : Double($0.tokens) }
        peak = amounts.max() ?? 0
        total = amounts.reduce(0, +)
    }

    func fraction(_ day: TrendPoint) -> Double {
        guard peak > 0 else { return 0 }
        return min(1, max(0, (byCost ? day.cost : Double(day.tokens)) / peak))
    }

    func intensity(_ day: TrendPoint) -> Int {
        Int(ceil(fraction(day) * 4))
    }

    static func aggregate(_ responses: [DailyResponse], complete: Bool, through now: Date = Date(),
                          calendar: Calendar = Calendar(identifier: .gregorian)) -> [TrendPoint] {
        let today = calendar.startOfDay(for: now)
        let daysSinceMonday = (calendar.component(.weekday, from: today) + 5) % 7
        let lookback = (weekCount - 1) * 7 + daysSinceMonday
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = calendar.timeZone
        formatter.dateFormat = "yyyy-MM-dd"
        struct Totals {
            var tokens = 0
            var cost = 0.0
            var priced = true
        }
        var totals: [String: Totals] = [:]
        for response in responses {
            for entry in response.daily {
                var day = totals[entry.date] ?? Totals()
                day.tokens += entry.totalTokens
                day.cost += entry.totalCost
                day.priced = day.priced && entry.costAvailable != false
                totals[entry.date] = day
            }
        }
        return (0...lookback).reversed().compactMap { offset in
            guard let date = calendar.date(byAdding: .day, value: -offset, to: today) else { return nil }
            let day = totals[formatter.string(from: date)] ?? Totals()
            return TrendPoint(date: date, tokens: day.tokens, cost: day.cost, costAvailable: complete && day.priced)
        }
    }
}
