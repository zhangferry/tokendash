import SwiftUI

struct TrendSection: View {
    let history: UsageHistory
    @Binding var style: UsageHistory.Style
    @Binding var preferCost: Bool
    let showMetricPicker: Bool
    @State private var hovered: Date?
    @State private var pinned: Date?
    @Environment(\.colorScheme) private var scheme

    private var selected: Date? { hovered ?? pinned }

    var body: some View {
        VStack(spacing: 0) {
            header
            if !history.hasUsage {
                Text(L10n.t(.noHistoryYet))
                    .font(.system(size: 12))
                    .foregroundStyle(Color.planSecondary)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else if history.style == .bars {
                bars
            } else {
                heatmap
            }
        }
        .frame(height: 169, alignment: .top)
        .lineLimit(1)
        .onChange(of: style) {
            hovered = nil
            pinned = nil
        }
        .onChange(of: history.days.last?.date) {
            hovered = nil
            pinned = nil
        }
    }

    private var header: some View {
        let day = history.days.first { $0.date == selected }
        let period = L10n.t(history.style == .bars ? .historyDays : .historyWeeks)
        let metric = history.byCost ? L10n.t(.historyCost) : "Tokens"
        let caption = showMetricPicker ? period : "\(period) · \(metric)"
        return HStack(spacing: 8) {
            Text(L10n.t(.usageHistory))
                .font(.system(size: 15, weight: .bold))
                .fixedSize()
            Text(day.map(detail) ?? caption)
                .font(.system(size: 11, weight: day == nil ? .medium : .semibold))
                .monospacedDigit()
                .minimumScaleFactor(0.8)
                .foregroundStyle(day == nil ? Color.planSecondary : .planTint)
                .frame(maxWidth: .infinity, alignment: .leading)
                .help(summary)
            if showMetricPicker && day == nil {
                PlanPicker(titles: ["Tokens", L10n.t(.historyCost)], selected: history.byCost ? 1 : 0) {
                    preferCost = $0 == 1
                }
            }
            HStack(spacing: 1) {
                ForEach(UsageHistory.Style.allCases, id: \.self) { choice in
                    let active = choice == style
                    let title = L10n.t(choice == .bars ? .dailyBars : .calendarHeatmap)
                    Button { style = choice } label: {
                        Image(systemName: choice == .bars ? "chart.bar.fill" : "square.grid.3x3.fill")
                            .font(.system(size: 13, weight: .semibold))
                            .foregroundStyle(active ? (scheme == .dark ? Color.black : .white) : .planInk)
                            .frame(width: 31, height: 22)
                            .background(active ? Color.planTint : .clear, in: RoundedRectangle(cornerRadius: 6))
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(title)
                    .accessibilityAddTraits(active ? .isSelected : [])
                    .help(title)
                }
            }
            .padding(2)
            .background(Color.planSegment, in: RoundedRectangle(cornerRadius: 8))
        }
        .frame(height: 41)
    }

    private var summary: String {
        guard history.hasUsage else { return L10n.t(.noHistoryYet) }
        func formatted(_ amount: Double) -> String {
            if history.byCost { return formatPanelCost(amount) }
            return L10n.t(.tokensCount, formatTokens(Int(amount.rounded())))
        }
        var text = L10n.t(.historyTotal, formatted(history.total))
        if history.style == .bars { text += " · " + L10n.t(.dailyAverage, formatted(history.average)) }
        if history.priceUnavailable { text += "\n" + L10n.t(.missingHistoryPrices) }
        return text
    }

    private var bars: some View {
        VStack(spacing: 6) {
            HStack(alignment: .bottom, spacing: 2) {
                ForEach(history.days) { day in
                    let highlighted = day.date == (selected ?? history.days.last?.date)
                    let fraction = history.fraction(day)
                    dayButton(day) {
                        RoundedRectangle(cornerRadius: 2.5)
                            .fill(fraction == 0 ? Color.planTrack : Color.planFill.opacity(highlighted ? 1 : 0.53))
                            .frame(height: max(2, 95 * fraction))
                            .overlay {
                                if selected == day.date && fraction == 0 {
                                    Capsule().stroke(Color.planInk, lineWidth: 1.5)
                                }
                            }
                            .frame(height: 95, alignment: .bottom)
                    }
                }
            }
            .background {
                VStack(spacing: 0) {
                    ForEach(0..<2) { _ in
                        Spacer()
                        Color.planRule.opacity(0.75).frame(height: 0.5)
                    }
                    Spacer()
                }
            }
            GeometryReader { geo in
                let step = (geo.size.width + 2) / CGFloat(max(1, history.days.count))
                ForEach([0, 7, 14, 21, 29], id: \.self) { index in
                    if history.days.indices.contains(index) {
                        let center = (CGFloat(index) + 0.5) * step - 1
                        Text(shortDate(history.days[index].date))
                            .frame(width: 56, alignment: index == 0 ? .leading : index == 29 ? .trailing : .center)
                            .offset(x: min(max(0, center - 28), geo.size.width - 56))
                    }
                }
            }
            .frame(height: 14)
            .font(.system(size: 10.5, weight: .medium))
            .foregroundStyle(Color.planSecondary)
        }
        .padding(.top, 5)
    }

    private var heatmap: some View {
        HStack(alignment: .top, spacing: 5) {
            VStack(spacing: 2.5) {
                ForEach(0..<7) { index in
                    if history.days.indices.contains(index) {
                        Text(index.isMultiple(of: 2) ? weekdayShort(history.days[index].date) : "")
                            .frame(width: 25, height: 12, alignment: .leading)
                    }
                }
            }
            .font(.system(size: 10))
            .padding(.top, 19)
            VStack(spacing: 0) {
                monthAxis
                HStack(alignment: .top, spacing: 3) {
                    ForEach(0..<UsageHistory.weekCount, id: \.self) { week in
                        VStack(spacing: 2.5) {
                            ForEach(history.days.dropFirst(week * 7).prefix(7)) { day in
                                dayButton(day) {
                                    RoundedRectangle(cornerRadius: 2.5)
                                        .fill(Color.historyScale[history.intensity(day)])
                                        .frame(height: 12)
                                        .overlay {
                                            if selected == day.date {
                                                RoundedRectangle(cornerRadius: 2.5)
                                                    .stroke(Color.planInk, lineWidth: 1.5)
                                            }
                                        }
                                }
                            }
                            .frame(maxWidth: .infinity)
                        }
                    }
                }
            }
        }
        .foregroundStyle(Color.planSecondary)
        .padding(.top, 1)
    }

    private var monthAxis: some View {
        let calendar = Calendar(identifier: .gregorian)
        // The first visible month may have only a few days left. Reserve
        // two columns per label, anchoring the last month inside the grid.
        let starts = history.days.indices.filter { index in
            index == 0 || calendar.component(.day, from: history.days[index].date) == 1
        }
        return GeometryReader { geo in
            let step = (geo.size.width + 3) / CGFloat(UsageHistory.weekCount)
            ForEach(starts, id: \.self) { index in
                if index != 0 || (starts.dropFirst().first ?? 14) >= 14 {
                    Text(history.days[index].date.formatted(.dateTime.locale(uiLocale()).month(.abbreviated)))
                        .font(.system(size: 10.5, weight: .medium))
                        .fixedSize()
                        .offset(x: min(step * CGFloat(index / 7), geo.size.width - 25))
                }
            }
        }
        .frame(height: 19)
    }

    private func dayButton<Mark: View>(_ day: TrendPoint, @ViewBuilder mark: () -> Mark) -> some View {
        Button {
            pinned = pinned == day.date ? nil : day.date
        } label: {
            mark().contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { inside in
            if inside { hovered = day.date } else if hovered == day.date { hovered = nil }
        }
        .accessibilityLabel(detail(day))
        .accessibilityAddTraits(pinned == day.date ? .isSelected : [])
    }

    private func detail(_ day: TrendPoint) -> String {
        let cost = day.costAvailable ? formatPanelCost(day.cost) : "—"
        return "\(shortDate(day.date)) · \(formatTokens(day.tokens)) · \(cost)"
    }
}

private extension Color {
    static let historyScale: [Color] = [.planSegment, .planFill.opacity(0.24), .planFill.opacity(0.46),
                                        .planFill.opacity(0.71), .planFill]
}

func weekdayShort(_ date: Date, locale: Locale = uiLocale()) -> String {
    date.formatted(.dateTime.locale(locale).weekday(.abbreviated))
}

func shortDate(_ date: Date, locale: Locale = uiLocale()) -> String {
    date.formatted(.dateTime.locale(locale).month(.abbreviated).day())
}
