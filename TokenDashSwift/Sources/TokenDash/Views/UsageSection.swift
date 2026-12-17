import SwiftUI

struct UsageSection: View {
    let summary: TodaySummary?
    let models: [ModelRow]
    let height: CGFloat

    @State private var preferCost = false
    @State private var showAll = false
    @State private var selectedModel: String?
    @Environment(\.colorScheme) private var scheme

    private var chinese: Bool { L10n.language == .zhHans }
    private var compact: Bool { height < 190 }
    private var titleHeight: CGFloat { compact ? 37 : 47 }
    private var stripHeight: CGFloat { compact ? 8 : 12 }
    private var columnsHeight: CGFloat { compact ? 25 : 33 }
    private var costLabel: String { chinese ? "预估费用" : "Est. cost" }

    var body: some View {
        let table = ModelUsageTable(models: models, summary: summary, height: height, preferCost: preferCost)
        VStack(spacing: 0) {
            if let id = selectedModel, let entry = table.all.first(where: { $0.model.id == id }) {
                detail(entry)
            } else {
                header(table)
                if table.all.isEmpty {
                    Text(L10n.t(.noModelUsageToday))
                        .font(.system(size: 12))
                        .foregroundStyle(Color.planSecondary)
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                } else {
                    distribution(table)
                    if showAll {
                        ScrollView {
                            LazyVStack(spacing: 0, pinnedViews: .sectionHeaders) {
                                Section {
                                    rows(table.all, table: table, rowHeight: 30)
                                } header: {
                                    columns(table).background(Color.planSurface)
                                }
                            }
                        }
                        .id(table.byCost)
                    } else {
                        columns(table)
                        let space = height - titleHeight - stripHeight - columnsHeight - 8
                        let rowHeight = min(42, max(19, space / CGFloat(table.visible.count)))
                        rows(table.visible, table: table, rowHeight: rowHeight)
                    }
                }
            }
        }
        .frame(height: height, alignment: .top)
        .monospacedDigit()
        .lineLimit(1)
    }

    private func header(_ table: ModelUsageTable) -> some View {
        HStack {
            if showAll { backButton { showAll = false } }
            Text(showAll ? (chinese ? "所有模型" : "All models") : (chinese ? "模型用量" : "Model usage"))
                .font(.system(size: 15, weight: .bold))
            Spacer()
            if table.supportsCost {
                PlanPicker(titles: ["Tokens", chinese ? "费用" : "Cost"], selected: table.byCost ? 1 : 0) {
                    preferCost = $0 == 1
                }
            } else if summary?.costAvailable == false || models.contains(where: { !$0.costAvailable }) {
                Text(L10n.t(.partialEstimate)).font(.system(size: 11)).foregroundStyle(Color.planSecondary)
            }
        }
        .frame(height: titleHeight)
    }

    private func backButton(_ action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: "chevron.left")
                .font(.system(size: 12, weight: .semibold))
                .frame(width: 22, height: 22)
                .background(Color.planTrack, in: RoundedRectangle(cornerRadius: 6))
        }
        .buttonStyle(.plain)
        .accessibilityLabel(chinese ? "返回" : "Back")
    }

    private func distribution(_ table: ModelUsageTable) -> some View {
        let segments = (showAll ? table.all : table.visible).filter { table.share($0.model) > 0 }
        let gap: CGFloat = segments.count > 10 ? 0 : 1.5
        return GeometryReader { geometry in
            let width = geometry.size.width - CGFloat(max(segments.count - 1, 0)) * gap
            HStack(spacing: gap) {
                ForEach(segments) { entry in
                    color(entry).frame(width: max(0, width) * CGFloat(table.share(entry.model)))
                        .help("\(name(entry)) · \(percent(entry, table))")
                }
            }
            .clipShape(Capsule())
        }
        .frame(height: stripHeight)
        .accessibilityHidden(true)
    }

    private func columns(_ table: ModelUsageTable) -> some View {
        HStack(spacing: 0) {
            Text(L10n.t(.model))
            Spacer()
            numbers("Tokens", table.byCost ? (chinese ? "费用占比" : "Cost %") : (chinese ? "占比" : "Share"), costLabel)
        }
        .font(.system(size: 10.8, weight: .medium))
        .foregroundStyle(Color.planSecondary)
        .frame(height: columnsHeight)
        .overlay(alignment: .bottom) { Color.planRule.frame(height: 0.5) }
    }

    private func numbers(_ tokens: String, _ share: String, _ price: String) -> some View {
        HStack(spacing: 0) {
            Text(tokens).frame(width: 66, alignment: .trailing)
            Text(share).fontWeight(.semibold).frame(width: 60, alignment: .trailing)
            Text(price).frame(width: 74, alignment: .trailing)
        }
        .minimumScaleFactor(0.75)
    }

    private func rows(_ entries: [ModelUsageTable.Entry], table: ModelUsageTable, rowHeight: CGFloat) -> some View {
        ForEach(entries) { entry in
            Button {
                if entry.isOther {
                    showAll = true
                } else {
                    selectedModel = entry.model.id
                }
            } label: {
                HStack(spacing: 0) {
                    Circle().fill(color(entry)).frame(width: 9, height: 9).padding(.trailing, 8)
                    Text(name(entry)).fontWeight(.semibold).truncationMode(.middle)
                    if entry.isOther {
                        Image(systemName: "chevron.right")
                            .font(.system(size: 9, weight: .medium))
                            .foregroundStyle(Color.planSecondary)
                            .padding(.leading, 5)
                    }
                    Spacer(minLength: 4)
                    numbers(tokens(entry.model.tokens), percent(entry, table), price(entry.model))
                }
                .font(.system(size: compact ? 12 : 12.5, weight: .medium))
                .frame(height: rowHeight)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .help(entry.isOther ? (chinese ? "显示全部模型" : "Show all models") : fullName(entry.model))
            .overlay(alignment: .bottom) {
                if entry.id != entries.last?.id { Color.planRule.opacity(0.85).frame(height: 0.5) }
            }
        }
    }

    private func detail(_ entry: ModelUsageTable.Entry) -> some View {
        let row = entry.model
        return VStack(spacing: 0) {
            HStack {
                backButton { selectedModel = nil }
                Text(fullName(row)).truncationMode(.middle).help(fullName(row))
                Spacer(minLength: 4)
                Text(price(row)).fixedSize().foregroundStyle(Color.planSecondary)
            }
            .font(.system(size: 13, weight: .semibold))
            .frame(height: titleHeight)
            detailRow(L10n.t(.input), row.inputTokens, row.tokens, .planFill)
            detailRow(L10n.t(.output), row.outputTokens, row.tokens, .outputColor)
            detailRow(chinese ? "缓存读取" : "Cache read", row.cacheReadTokens, row.tokens, .cachedColor)
            detailRow(chinese ? "缓存写入" : "Cache write", row.cacheWriteTokens, row.tokens, .purple)
        }
    }

    private func detailRow(_ label: String, _ amount: Int, _ total: Int, _ tint: Color) -> some View {
        let ratio = CGFloat(amount) / CGFloat(max(total, 1))
        return HStack(spacing: 10) {
            Text(label).frame(width: 85, alignment: .leading)
            GeometryReader { geometry in
                Capsule().fill(Color.planTrack)
                    .overlay(alignment: .leading) {
                        Capsule().fill(tint).frame(width: geometry.size.width * min(1, max(0, ratio)))
                    }
            }.frame(height: 5)
            Text(tokens(amount)).frame(width: 65, alignment: .trailing)
            Text(formatPercent(Double(ratio) * 100)).frame(width: 55, alignment: .trailing)
        }
        .font(.system(size: 12, weight: .medium))
        .frame(height: min(38, (height - titleHeight - 8) / 4))
    }

    private func name(_ entry: ModelUsageTable.Entry) -> String {
        if entry.isOther { return chinese ? "其他" : "Other" }
        return shortModelName(fullName(entry.model))
    }

    private func fullName(_ model: ModelRow) -> String {
        model.name.isEmpty ? (chinese ? "未归类" : "Unattributed") : model.name
    }

    private func percent(_ entry: ModelUsageTable.Entry, _ table: ModelUsageTable) -> String {
        let share = table.share(entry.model) * 100
        if share > 0 && share < 0.1 { return "<0.1%" }
        return String(format: table.byCost || share.rounded() != share ? "%.1f%%" : "%.0f%%", share)
    }

    private func tokens(_ value: Int) -> String {
        if (1_000_000..<10_000_000).contains(value) {
            return String(format: "%.2fM", Double(value) / 1_000_000)
        }
        return formatTokens(value).replacingOccurrences(of: ".0K", with: "K")
    }

    private func price(_ row: ModelRow) -> String {
        guard row.costAvailable else { return "—" }
        return formatPanelCost(row.cost)
    }

    private func color(_ entry: ModelUsageTable.Entry) -> Color {
        guard let index = entry.colorIndex else { return scheme == .dark ? Color(white: 0.59) : Color(white: 0.67) }
        switch index % 5 {
        case 0: return .planFill
        case 1: return .outputColor
        case 2: return .cachedColor
        case 3: return Color(red: 0.68, green: 0.50, blue: 0.90)
        default: return Color(red: 0.21, green: 0.73, blue: 0.81)
        }
    }
}
