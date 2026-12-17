import SwiftUI

struct UsageSection: View {
    let table: ModelUsageTable
    @Binding var preferCost: Bool

    @State private var showAll = false
    @State private var selectedModel: String?
    @State private var hovered: Int?
    @State private var pinned: Int?
    @Environment(\.colorScheme) private var scheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var chinese: Bool { L10n.language == .zhHans }
    private var costLabel: String { chinese ? "预估费用" : "Est. cost" }
    private var highlighted: Int? { hovered ?? pinned }

    var body: some View {
        VStack(spacing: 0) {
            if let id = selectedModel, let entry = table.all.first(where: { $0.model.id == id }) {
                detail(entry)
            } else {
                header
                if table.all.isEmpty {
                    Text(L10n.t(.noModelUsageToday))
                        .font(.system(size: 12))
                        .foregroundStyle(Color.planSecondary)
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                } else if showAll {
                    allModels
                } else {
                    HStack(spacing: 16) {
                        ring
                        VStack(spacing: 0) {
                            ForEach(table.visible.indices, id: \.self) { index in
                                legendRow(index)
                            }
                        }
                    }
                    .frame(height: 112)
                    .animation(reduceMotion ? nil : .easeOut(duration: 0.14), value: highlighted)
                }
            }
        }
        .frame(height: 163, alignment: .top)
        .overlay(alignment: .bottom) { Color.planRule.frame(height: 0.5) }
        .monospacedDigit()
        .lineLimit(1)
        .onChange(of: table.byCost) { clearSelection() }
        .onChange(of: table.visible.map(\.id)) { clearSelection() }
    }

    private func clearSelection() {
        hovered = nil
        pinned = nil
    }

    private var header: some View {
        HStack {
            if showAll { backButton { showAll = false } }
            Text(showAll ? (chinese ? "所有模型" : "All models") : (chinese ? "模型用量" : "Model usage"))
                .font(.system(size: 15, weight: .bold))
            Spacer()
            if table.supportsCost {
                PlanPicker(titles: ["Tokens", L10n.t(.historyCost)], selected: table.byCost ? 1 : 0) {
                    preferCost = $0 == 1
                }
            } else if table.isPartial {
                Text(L10n.t(.partialEstimate)).font(.system(size: 11)).foregroundStyle(Color.planSecondary)
            }
        }
        .frame(height: 41)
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

    private var ring: some View {
        let slices = table.slices
        return ZStack {
            if table.total == 0 {
                Circle().stroke(Color.planTrack, lineWidth: 15).frame(width: 92, height: 92)
            }
            ForEach(slices.indices, id: \.self) { index in
                let arc = slices[index]
                let span = arc.upperBound - arc.lowerBound
                // Narrow wedges keep a visible interior. A lone model has no seam.
                let inset = span == 1 ? 0 : min(0.0042, span / 4)
                if span > 0 {
                    Circle()
                        .trim(from: arc.lowerBound + inset, to: arc.upperBound - inset)
                        .stroke(color(table.visible[index]), lineWidth: highlighted == index ? 18 : 15)
                        .frame(width: 92, height: 92)
                        .rotationEffect(.degrees(-90))
                        .opacity(highlighted == nil || highlighted == index ? 1 : 0.26)
                }
            }
            readout
        }
        .frame(width: 112, height: 112)
        .contentShape(Rectangle())
        .onContinuousHover { phase in
            if case let .active(point) = phase {
                hovered = slice(at: point, in: slices)
            } else {
                hovered = nil
            }
        }
        .onTapGesture { point in
            let index = slice(at: point, in: slices)
            pinned = index == pinned ? nil : index
        }
        .accessibilityHidden(true) // The adjacent buttons expose the same values.
    }

    private func slice(at point: CGPoint, in slices: [Range<Double>]) -> Int? {
        let deltaX = point.x - 56, deltaY = point.y - 56
        guard (37...55).contains(hypot(deltaX, deltaY)) else { return nil }
        let angle = atan2(deltaX, -deltaY) / (2 * .pi)
        return slices.firstIndex { $0.contains(angle < 0 ? angle + 1 : angle) }
    }

    private var readout: some View {
        let entry = highlighted.flatMap { table.visible.indices.contains($0) ? table.visible[$0] : nil }
        let total = table.byCost ? formatPanelCost(table.total) : tokens(Int(table.total))
        return VStack(spacing: 2) {
            Text(entry.map(percent) ?? total)
                .font(.system(size: 18, weight: .bold))
                .tracking(-0.65)
                .foregroundStyle(Color.planInk)
            if let entry {
                Text(tokens(entry.model.tokens)).font(.system(size: 11, weight: .semibold))
                Text(price(entry.model))
            } else {
                Text(table.byCost ? costLabel : "Tokens")
            }
        }
        .font(.system(size: 10.5, weight: .medium))
        .foregroundStyle(Color.planSecondary)
        .minimumScaleFactor(0.7)
        .frame(width: 68)
    }

    private func legendRow(_ index: Int) -> some View {
        let entry = table.visible[index]
        let row = entry.model
        let active = highlighted == index
        let title = entry.isOther ? name(entry) : fullName(row)
        let amount = table.byCost ? price(row) : tokens(row.tokens)
        return Button {
            clearSelection()
            if entry.isOther { showAll = true } else { selectedModel = row.id }
        } label: {
            HStack(spacing: 6) {
                Circle().fill(color(entry)).frame(width: 8, height: 8)
                Text(name(entry))
                    .fontWeight(active ? .bold : .medium)
                    .truncationMode(.middle)
                    .frame(maxWidth: .infinity, alignment: .leading)
                Text(amount)
                    .font(.system(size: 11, weight: .medium))
                    .foregroundStyle(Color.planSecondary)
                    .minimumScaleFactor(0.75)
                    .frame(width: table.byCost ? 53 : 40, alignment: .trailing)
                Text(percent(entry))
                    .fontWeight(.semibold)
                    .minimumScaleFactor(0.85)
                    .frame(width: 43, alignment: .trailing)
            }
            .font(.system(size: 11.5))
            .frame(height: 27)
            .background {
                RoundedRectangle(cornerRadius: 6)
                    .fill(color(entry).opacity(active ? 0.11 : 0))
                    .padding(.horizontal, -6).padding(.vertical, 1)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { inside in
            if inside { hovered = index } else if hovered == index { hovered = nil }
        }
        .help(entry.isOther ? (chinese ? "显示全部模型" : "Show all models") : title)
        .accessibilityLabel("\(title), \(percent(entry)), \(tokens(row.tokens)) tokens, \(price(row))")
    }
}

// The full ranking and model details replace the chart in the same space.
private extension UsageSection {
    var allModels: some View {
        ScrollView {
            LazyVStack(spacing: 0, pinnedViews: .sectionHeaders) {
                Section {
                    ForEach(table.all) { entry in
                        Button { selectedModel = entry.model.id } label: {
                            HStack(spacing: 0) {
                                Circle().fill(color(entry)).frame(width: 8, height: 8).padding(.trailing, 7)
                                Text(name(entry)).fontWeight(.semibold).truncationMode(.middle)
                                Spacer(minLength: 4)
                                numbers(tokens(entry.model.tokens), percent(entry), price(entry.model))
                            }
                            .font(.system(size: 12, weight: .medium))
                            .frame(height: 30)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .help(fullName(entry.model))
                    }
                } header: {
                    columns.background(Color.planSurface)
                }
            }
        }
        .id(table.byCost)
        .padding(.bottom, 6)
    }

    var columns: some View {
        HStack(spacing: 0) {
            Text(L10n.t(.model))
            Spacer()
            numbers("Tokens", table.byCost ? (chinese ? "费用占比" : "Cost %") : (chinese ? "占比" : "Share"), costLabel)
        }
        .font(.system(size: 10.8, weight: .medium))
        .foregroundStyle(Color.planSecondary)
        .frame(height: 24)
        .overlay(alignment: .bottom) { Color.planRule.frame(height: 0.5) }
    }

    func numbers(_ tokens: String, _ share: String, _ price: String) -> some View {
        HStack(spacing: 0) {
            Text(tokens).frame(width: 66, alignment: .trailing)
            Text(share).fontWeight(.semibold).frame(width: 60, alignment: .trailing)
            Text(price).frame(width: 74, alignment: .trailing)
        }
        .minimumScaleFactor(0.75)
    }

    func detail(_ entry: ModelUsageTable.Entry) -> some View {
        let row = entry.model
        return VStack(spacing: 0) {
            HStack {
                backButton { selectedModel = nil }
                Text(fullName(row)).truncationMode(.middle).help(fullName(row))
                Spacer(minLength: 4)
                Text(price(row)).fixedSize().foregroundStyle(Color.planSecondary)
            }
            .font(.system(size: 13, weight: .semibold))
            .frame(height: 41)
            detailRow(L10n.t(.input), row.inputTokens, row.tokens, .planFill)
            detailRow(L10n.t(.output), row.outputTokens, row.tokens, .outputColor)
            detailRow(chinese ? "缓存读取" : "Cache read", row.cacheReadTokens, row.tokens, .cachedColor)
            detailRow(chinese ? "缓存写入" : "Cache write", row.cacheWriteTokens, row.tokens, .purple)
        }
    }

    func detailRow(_ label: String, _ amount: Int, _ total: Int, _ tint: Color) -> some View {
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
        .frame(height: 28)
    }

    func name(_ entry: ModelUsageTable.Entry) -> String {
        if entry.isOther {
            let count = table.all.count - table.visible.count + 1
            return chinese ? "其他 (\(count))" : "Other (\(count))"
        }
        return shortModelName(fullName(entry.model))
    }

    func fullName(_ model: ModelRow) -> String {
        model.name.isEmpty ? (chinese ? "未归类" : "Unattributed") : model.name
    }

    func percent(_ entry: ModelUsageTable.Entry) -> String {
        let share = table.share(entry.model) * 100
        if share > 0 && share < 0.1 { return "<0.1%" }
        return formatPercent(share)
    }

    func tokens(_ value: Int) -> String {
        return formatTokens(value).replacingOccurrences(of: ".0K", with: "K")
    }

    func price(_ row: ModelRow) -> String {
        guard row.costAvailable else { return "—" }
        return formatPanelCost(row.cost)
    }

    func color(_ entry: ModelUsageTable.Entry) -> Color {
        let dark = scheme == .dark
        switch table.swatch(for: entry) {
        case 0: return .planFill
        case 1: return dark ? Color(red: 0.50, green: 0.65, blue: 1.00) : Color(red: 0.34, green: 0.49, blue: 0.90)
        case 2: return dark ? Color(red: 0.74, green: 0.61, blue: 0.99) : Color(red: 0.59, green: 0.44, blue: 0.85)
        default: return dark ? Color(red: 1.00, green: 0.74, blue: 0.34) : Color(red: 0.87, green: 0.60, blue: 0.22)
        }
    }
}
