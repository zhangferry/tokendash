import SwiftUI

struct HeaderView: View {
    @Environment(AppState.self) private var state
    @Environment(\.colorScheme) private var scheme
    let showCost: Bool

    var body: some View {
        ZStack {
            Color(red: 0.05, green: 0.20, blue: 0.32)
            (scheme == .dark ? PlanArtwork.night : PlanArtwork.day)?
                .resizable().scaledToFill().frame(width: 380, height: 135).clipped()
            LinearGradient(colors: [Color(red: 0.02, green: 0.1, blue: 0.19).opacity(0.36), .clear, .clear, .clear],
                           startPoint: .top, endPoint: .bottom)
            LinearGradient(colors: [Color(red: 0.02, green: 0.14, blue: 0.23).opacity(0.32), .clear, .clear],
                           startPoint: .leading, endPoint: .trailing)
            VStack(alignment: .leading, spacing: 0) {
                toolbar
                Spacer(minLength: 2)
                let summary = state.todaySummary
                let amount = summary.map { showCost ? formatPanelCost($0.cost) : formatTokens($0.tokens) } ?? "—"
                Text(amount)
                    .font(.system(size: 36, weight: .bold)).tracking(-1.2)
                    .minimumScaleFactor(0.7).frame(height: 39)
                    .accessibilityLabel(showCost ? amount : "\(amount) \(L10n.t(.tokensToday))")
                if showCost {
                    Text(L10n.t(.costToday))
                        .font(.system(size: 15, weight: .semibold)).frame(height: 19)
                }
                Text(summary.map(subtitle) ?? " ")
                    .font(.system(size: 12.5, weight: .medium)).frame(height: 19).padding(.top, 4)
            }
            .lineLimit(1)
            .foregroundStyle(.white)
            .shadow(color: .black.opacity(0.18), radius: 2, y: 1)
            .padding(.horizontal, 18).padding(.top, 11).padding(.bottom, showCost ? 12 : 19)
        }
        .frame(width: 380, height: 135).clipped()
        .overlay(alignment: .bottom) {
            PaperEdge().fill(Color.planSurface, style: FillStyle(eoFill: true))
                .frame(height: 11)
                .allowsHitTesting(false)
                .accessibilityHidden(true)
        }
    }

    private func subtitle(_ summary: TodaySummary) -> String {
        let amount = showCost ? L10n.t(.tokensAmount, formatTokens(summary.tokens))
            : summary.costAvailable ? formatPanelCost(summary.cost) : L10n.t(.partialEstimate)
        let rate = L10n.t(.cacheRate, formatPercent(summary.cacheRate))
        return "\(amount)  ·  \(rate)"
    }

    private var toolbar: some View {
        HStack(spacing: 7) {
            Image(systemName: "waveform.path.ecg")
                .font(.system(size: 14, weight: .semibold))
                .foregroundStyle(Color(red: 0.075, green: 0.23, blue: 0.34))
                .frame(width: 21, height: 21).background(.white, in: Circle())
            Text("TokenDash").font(.system(size: 16, weight: .bold))
            Spacer(minLength: 1)
            if let updated = state.usageUpdatedAt {
                let time = uiDateFormatter(pattern: "HH:mm", template: "Hm").string(from: updated)
                Text(L10n.t(.updatedTime, time))
                    .font(.system(size: 11.5, weight: .medium)).monospacedDigit()
                    .help(updated.formatted(date: .abbreviated, time: .standard))
            }
            Button { state.badgeUpdater?.refreshNow() } label: {
                Image(systemName: "arrow.clockwise")
                    .font(.system(size: 14, weight: .medium))
                    .symbolEffect(.pulse, isActive: state.isRefreshing)
                    .frame(width: 24, height: 24).contentShape(Rectangle())
            }
            .disabled(state.isRefreshing || !state.isDaemonReady)
            .help(L10n.t(state.isRefreshing ? .refreshingUsageData : .refreshUsageData))
            Button { state.showSettings = true } label: {
                Image(systemName: "gearshape").font(.system(size: 15, weight: .medium))
                    .frame(width: 24, height: 24).contentShape(Rectangle())
            }
            .help(L10n.t(.settings))
        }
        .buttonStyle(.plain)
        .frame(height: 24)
    }
}

/// A shallow torn-paper edge shared by both landscapes. The fine dry-brush
/// marks follow the same contour so the edge stays still during refreshes.
private struct PaperEdge: Shape {
    private static let edge: Path = {
        // Points in the 380 × 11 pt strip. Vary the grain at half-point
        // intervals, with a few broken streaks where the brush lifts.
        let heights: [CGFloat] = [6, 5.2, 5.5, 5, 5.7, 5.9, 6.6, 8.2, 8.9, 8.6,
                                  7.6, 6.3, 6, 6.8, 7.4, 7, 6.3, 5, 3.9, 2]
        var seed: UInt32 = 42
        func grain() -> CGFloat {
            seed = seed &* 1_664_525 &+ 1_013_904_223
            return CGFloat(seed >> 16) / 65_535
        }
        var edge = Path(), flecks = Path()
        edge.move(to: CGPoint(x: 0, y: 11))
        for sample in 0...760 {
            let offset = CGFloat(sample) / 2
            let segment = min(sample / 40, heights.count - 2)
            let fraction = offset / 20 - CGFloat(segment)
            let base = heights[segment] + (heights[segment + 1] - heights[segment]) * fraction
            let dry = (42...127).contains(offset) || (212...250).contains(offset) || (310...370).contains(offset)
            edge.addLine(to: CGPoint(x: offset, y: base + (grain() - 0.5) * (dry ? 1.15 : 0.65)))
            if dry && grain() < 0.20 {
                let fleckY = base + (grain() > 0.25 ? -1 : 1) * (0.6 + grain() * 1.4)
                flecks.addEllipse(in: CGRect(x: offset, y: fleckY,
                                             width: 0.4 + grain() * 3.8, height: 0.25 + grain() * 0.7))
            }
        }
        edge.addLine(to: CGPoint(x: 380, y: 11))
        edge.closeSubpath()
        edge.addPath(flecks)
        return edge
    }()

    func path(in rect: CGRect) -> Path {
        Self.edge.applying(.init(scaleX: rect.width / 380, y: rect.height / 11))
    }
}
