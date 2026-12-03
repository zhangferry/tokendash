import SwiftUI

/// Web dashboard URL, tagged with the app language so the page follows it.
func dashboardURL(port: Int) -> URL? {
    URL(string: "http://127.0.0.1:\(port)?lang=\(SettingsStore.shared.language.resolved.webTag)")
}

struct ActionButtons: View {
    @Environment(AppState.self) private var state
    @State private var isDashboardHovered = false
    @State private var isSettingsHovered = false

    var body: some View {
        HStack(spacing: 0) {
            Button {
                guard state.isDaemonReady, let url = dashboardURL(port: state.daemonPort) else { return }
                NSWorkspace.shared.open(url)
            } label: {
                Label(L10n.t(.dashboard), systemImage: "chart.bar")
                    .font(.system(size: 11, weight: .medium))
                    .foregroundStyle(.primary.opacity(isDashboardHovered ? 0.65 : 0.45))
                    .frame(maxWidth: .infinity)
                    .frame(height: 32)
                    .background(isDashboardHovered ? Color.primary.opacity(0.04) : Color.clear)
            }
            .buttonStyle(.plain)
            .disabled(!state.isDaemonReady)
            .help(state.isDaemonReady ? L10n.t(.openWebDashboard) : L10n.t(.startingService))
            .onHover { hovering in isDashboardHovered = hovering }

            Rectangle()
                .fill(Color.dividerColor)
                .frame(width: 0.5)

            Button {
                state.showSettings = true
            } label: {
                Label(L10n.t(.settings), systemImage: "gearshape")
                    .font(.system(size: 11, weight: .medium))
                    .foregroundStyle(.primary.opacity(isSettingsHovered ? 0.65 : 0.45))
                    .frame(maxWidth: .infinity)
                    .frame(height: 32)
                    .background(isSettingsHovered ? Color.primary.opacity(0.04) : Color.clear)
            }
            .buttonStyle(.plain)
            .onHover { hovering in isSettingsHovered = hovering }
        }
        .frame(height: 32)
    }
}
