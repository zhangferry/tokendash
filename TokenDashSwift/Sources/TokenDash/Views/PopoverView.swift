import SwiftUI

/// At normal density the plans and models split 332 pt. On quieter days
/// give the spare room to a labelled week chart, then shrink the panel.
struct PanelLayout {
    let plans: CodingPlanSection
    let warning: String?
    let showCost: Bool
    let modelsHeight: CGFloat
    let weekHeight: CGFloat
    let height: CGFloat

    init(state: AppState) {
        plans = CodingPlanSection(quotas: state.quotas)
        showCost = state.quotaLoadState == .loaded && plans.rows.isEmpty && state.todaySummary?.costAvailable == true
        warning = state.errorMessage ?? (state.quotaLoadState == .failed && plans.rows.isEmpty
            ? L10n.t(.quotaUnavailable) : nil)
        let available = 332 - plans.preferredHeight - (warning == nil ? 0 : 26)
        let count = state.models.count
        let natural = count <= 1 ? 136 : count == 2 ? 166 : 100 + 42 * CGFloat(count)
        let loading = state.isLoading || state.quotaLoadState == .loading
        let spare = loading ? 0 : max(0, available - natural)
        let hasHistory = state.trend.contains { $0.tokens > 0 || $0.cost > 0 }
        weekHeight = hasHistory && spare >= 72 ? min(124, spare) : 0
        modelsHeight = available - spare
        height = state.showSettings ? PopoverView.panelSize.height : PopoverView.panelSize.height - spare + weekHeight
    }
}

struct PopoverView: View {
    static let panelSize = NSSize(width: 380, height: 650)
    @Environment(AppState.self) private var state
    @Environment(\.colorScheme) private var systemScheme
    @Bindable private var settings = SettingsStore.shared
    var onHeightChange: (CGFloat) -> Void = { _ in }

    var body: some View {
        let layout = PanelLayout(state: state)
        return Group {
            if state.showSettings {
                SettingsView()
            } else {
                GeometryReader { proxy in
                    if proxy.size.height < layout.height {
                        ScrollView { mainContent(layout) }
                    } else {
                        mainContent(layout)
                    }
                }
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
        VStack(spacing: 0) {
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
                    layout.plans
                    UsageSection(summary: state.todaySummary, models: state.models, height: layout.modelsHeight)
                }
                ActionButtons(showCost: layout.showCost, weekHeight: layout.weekHeight)
            }
            .padding(.horizontal, 17)
        }
        .frame(width: Self.panelSize.width, height: layout.height)
    }
}
