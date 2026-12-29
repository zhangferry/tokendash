import SwiftUI

/// Activity, model mix and history stay in place while quotas load or change.
struct PanelLayout {
    let plans: CodingPlanSection
    let warning: String?
    let showCost: Bool
    let height: CGFloat

    init(state: AppState) {
        plans = CodingPlanSection(quotas: state.quotas, displayTime: state.quotaDisplayTime,
                                  resetAlertsEnabled: SettingsStore.shared.codexResetAlertsEnabled)
        showCost = state.quotaLoadState == .loaded && plans.rows.isEmpty && state.todaySummary?.costAvailable == true
        warning = state.errorMessage ?? (state.quotaLoadState == .failed && plans.rows.isEmpty
            ? L10n.t(.quotaUnavailable) : nil)
        let extraHeight = plans.preferredHeight + (warning == nil ? 0 : 26)
        height = state.showSettings ? 650 : PopoverView.panelSize.height + extraHeight
    }

    /// Opening and live resizing share the same anchor, even on a secondary
    /// display or when the Dock reduces the available space below the icon.
    static func frame(height: CGFloat, anchor: NSRect, visible: NSRect) -> NSRect {
        let width = PopoverView.panelSize.width
        let top = min(anchor.minY, visible.maxY)
        let actualHeight = min(height, max(0, top - visible.minY - 4))
        let originX = min(max(anchor.midX - width / 2, visible.minX + 4), visible.maxX - width - 4)
        return NSRect(x: originX, y: top - actualHeight, width: width, height: actualHeight)
    }
}

struct PopoverView: View {
    static let panelSize = NSSize(width: 380, height: 600 + ActionButtons.height)
    @Environment(AppState.self) private var state
    @Environment(\.colorScheme) private var systemScheme
    @Bindable private var settings = SettingsStore.shared
    @State private var preferCost = false
    @AppStorage("settings.historyStyle") private var historyStyle: UsageHistory.Style = .bars
    var onHeightChange: (CGFloat) -> Void = { _ in }

    var body: some View {
        let layout = PanelLayout(state: state)
        return Group {
            if state.showSettings {
                SettingsView()
            } else {
                ScrollViewReader { scroll in
                    ScrollView(.vertical) {
                        mainContent(layout)
                    }
                    .onChange(of: state.quotaLoadState == .loading ? nil : state.codexResetFocus, initial: true) { _, focus in
                        guard let focus else { return }
                        let resets = layout.plans.codexResets
                        state.codexResetFocus = nil
                        if (focus == .expiry && resets.creditDeadline != nil) || (focus == .advance && resets.announcement != nil) {
                            DispatchQueue.main.async { scroll.scrollTo(focus, anchor: .center) }
                        } else if let row = layout.plans.rows.first(where: { $0.provider == "codex" }) {
                            DispatchQueue.main.async { scroll.scrollTo(row.id, anchor: .center) }
                        }
                    }
                }
                // A persistent macOS scrollbar otherwise takes width from the
                // fixed 380 pt artwork when a short screen clips the panel.
                .scrollIndicators(.never)
                .scrollBounceBehavior(.basedOnSize)
                .background(Color.planSurface)
                .foregroundStyle(Color.planInk)
            }
        }
        .frame(width: Self.panelSize.width)
        .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
        .environment(\.colorScheme, resolvedScheme ?? systemScheme)
        .preferredColorScheme(resolvedScheme)
        .onChange(of: layout.height, initial: true) { _, height in onHeightChange(height) }
    }

    private var resolvedScheme: ColorScheme? {
        switch settings.appearance {
        case .system: return nil
        case .light: return .light
        case .dark: return .dark
        }
    }

    private func mainContent(_ layout: PanelLayout) -> some View {
        let table = ModelUsageTable(models: state.models, summary: state.todaySummary, preferCost: preferCost)
        let history = UsageHistory(trend: state.trend, style: historyStyle, preferCost: preferCost)
        return VStack(spacing: 0) {
            HeaderView(showCost: layout.showCost)
            VStack(spacing: 0) {
                if let warning = layout.warning {
                    Label(warning, systemImage: "exclamationmark.triangle.fill")
                        .font(.system(size: 11, weight: .medium))
                        .foregroundStyle(Color.orange)
                        .lineLimit(1).help(warning)
                        .frame(maxWidth: .infinity, minHeight: 26, alignment: .leading)
                }
                if state.isLoading && state.todaySummary == nil {
                    HStack(spacing: 8) {
                        ProgressView().controlSize(.small)
                        Text(L10n.t(.loadingUsageData)).font(.callout)
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                } else {
                    HourlyChartView(data: state.hourlyData, pulseSamples: state.pulseSamples)
                    UsageSection(table: table, preferCost: $preferCost)
                    TrendSection(history: history, style: $historyStyle, preferCost: $preferCost,
                                 showMetricPicker: !table.supportsCost && history.supportsCost)
                    layout.plans
                }
                ActionButtons()
            }
            .padding(.horizontal, 17)
        }
        .frame(width: Self.panelSize.width, height: layout.height)
    }
}
