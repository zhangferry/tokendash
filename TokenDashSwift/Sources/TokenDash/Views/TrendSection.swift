import SwiftUI

/// Hovering a miniature bar replaces the weekly summary with that day.
struct TrendSection: View {
    let trend: [TrendPoint]
    let showCost: Bool
    let expandedHeight: CGFloat
    @Binding var hoveredDate: String?

    private var useCost: Bool {
        showCost && trend.allSatisfy(\.costAvailable)
    }

    private func value(_ point: TrendPoint) -> Double {
        useCost ? point.cost : Double(point.tokens)
    }

    private func formatted(_ amount: Double) -> String {
        useCost ? formatPanelCost(amount) : formatTokens(Int(amount))
    }

    private var weekLabel: String { L10n.language == .zhHans ? "7 天" : "7 days" }

    var body: some View {
        let selected = trend.first { $0.date == hoveredDate }
        let amounts = trend.map(value)
        let total = amounts.reduce(0, +)
        let peak = amounts.max() ?? 0
        let activeDays = max(1, trend.filter { $0.tokens > 0 }.count)

        HStack(spacing: 6) {
            Image(systemName: "chart.bar")
                .font(.system(size: 12))
                .foregroundStyle(Color.planSecondary)
            if trend.isEmpty || trend.allSatisfy({ $0.tokens == 0 && $0.cost == 0 }) {
                Text(L10n.t(.noHistoryYet))
                    .font(.system(size: 11.5))
                    .foregroundStyle(Color.planSecondary)
                Spacer()
            } else {
                Text(selected.map { shortDate($0.date) } ?? weekLabel)
                    .font(.system(size: 11.5, weight: .medium))
                    .foregroundStyle(Color.planSecondary)
                Text(formatted(selected.map(value) ?? total))
                    .font(.system(size: 14, weight: .bold))
                    .monospacedDigit()
                    .minimumScaleFactor(0.78)
                    .help(L10n.t(.weekAndDailyAvg, formatted(total), formatted(total / Double(activeDays))))
                Spacer(minLength: 0)
                if expandedHeight == 0 {
                    HStack(spacing: 0) {
                        ForEach(trend) { point in
                            dayBar(point, peak: peak)
                        }
                    }
                    .onHover { if !$0 { hoveredDate = nil } }
                }
            }
        }
        .lineLimit(1)
    }

    var expandedBars: some View {
        let peak = trend.map(value).max() ?? 0
        return HStack(spacing: 0) {
            ForEach(trend) { point in
                VStack(spacing: 7) {
                    dayBar(point, peak: peak)
                    Text(weekdayShort(point.date))
                        .foregroundStyle(Color.planSecondary)
                        .font(.system(size: 11, weight: .medium))
                }
                .frame(maxWidth: .infinity)
                .contentShape(Rectangle())
                .onHover { if $0 { hoveredDate = point.date } }
            }
        }
        .frame(height: expandedHeight, alignment: .top)
        .onHover { if !$0 { hoveredDate = nil } }
    }

    private func dayBar(_ point: TrendPoint, peak: Double) -> some View {
        let amount = value(point)
        let proportion = peak > 0 ? amount / peak : 0
        let highlight = point.date == (hoveredDate ?? trend.last?.date)
        let detail = shortDate(point.date) + " · " + L10n.t(.tokensCount, formatTokens(point.tokens))
            + (point.costAvailable ? " · " + L10n.t(.estimatedAmount, formatPanelCost(point.cost)) : "")

        let expanded = expandedHeight > 0
        let height = expanded ? expandedHeight - 36 : 25
        return RoundedRectangle(cornerRadius: expanded ? 4 : 1.5)
            .fill(amount > 0 ? Color.planFill.opacity(highlight ? 1 : 0.34) : Color.planTrack)
            .frame(width: expanded ? 29 : 10, height: max(2, height * proportion))
            .frame(width: expanded ? 42 : 13, height: height, alignment: .bottom)
            .contentShape(Rectangle())
            .onHover { if $0 { hoveredDate = point.date } }
            .help(detail)
            .accessibilityLabel(detail)
    }
}

/// "2026-06-13" → "Fri" / "周四" (short weekday in the UI language).
func weekdayShort(_ yyyy_mm_dd: String, locale: Locale = uiLocale()) -> String {
    let parse = DateFormatter()
    parse.locale = Locale(identifier: "en_US_POSIX")
    parse.dateFormat = "yyyy-MM-dd"
    guard let d = parse.date(from: yyyy_mm_dd) else { return "" }
    return uiDateFormatter(locale: locale, pattern: "EEE", template: "EE").string(from: d)
}

/// "2026-06-13" → "Jun 13" / "6月13日".
func shortDate(_ yyyy_mm_dd: String, locale: Locale = uiLocale()) -> String {
    let parse = DateFormatter()
    parse.locale = Locale(identifier: "en_US_POSIX")
    parse.dateFormat = "yyyy-MM-dd"
    guard let date = parse.date(from: yyyy_mm_dd) else { return yyyy_mm_dd }
    return uiDateFormatter(locale: locale, pattern: "MMM d", template: "MMMd").string(from: date)
}
