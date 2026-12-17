import SwiftUI

/// Web dashboard URL, tagged with the app language so the page follows it.
func dashboardURL(port: Int) -> URL? {
    URL(string: "http://127.0.0.1:\(port)?lang=\(SettingsStore.shared.language.resolved.webTag)")
}

struct ActionButtons: View {
    let showCost: Bool
    let weekHeight: CGFloat
    @Environment(AppState.self) private var state
    @State private var isDashboardHovered = false
    @State private var hoveredDate: String?

    var body: some View {
        let trend = TrendSection(trend: state.trend, showCost: showCost, expandedHeight: weekHeight, hoveredDate: $hoveredDate)
        return VStack(spacing: 0) {
            HStack(spacing: 14) {
                trend
                Color.planRule.frame(width: 0.5, height: 22)
                dashboardButton
            }
            .frame(height: 50)
            if weekHeight > 0 { trend.expandedBars }
        }
        .overlay(alignment: .top) { Color.planRule.frame(height: 0.5) }
    }

    private var dashboardButton: some View {
        Button {
            guard state.isDaemonReady, let url = dashboardURL(port: state.daemonPort) else { return }
            NSWorkspace.shared.open(url)
        } label: {
            HStack(spacing: 6) {
                Text(L10n.t(.dashboard))
                    .font(.system(size: 12, weight: .semibold))
                Image(systemName: "arrow.up.right")
                    .font(.system(size: 11, weight: .semibold))
            }
            .foregroundStyle(Color.planTint)
            .opacity(isDashboardHovered ? 0.7 : 1)
            .fixedSize()
            .frame(height: 32)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(!state.isDaemonReady)
        .help(state.isDaemonReady ? L10n.t(.openWebDashboard) : L10n.t(.startingService))
        .onHover { isDashboardHovered = $0 }
    }
}
