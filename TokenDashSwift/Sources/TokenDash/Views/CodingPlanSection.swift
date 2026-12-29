import SwiftUI

extension QuotaWindow {
    fileprivate var isFiveHourLimit: Bool {
        durationMins.map { $0 == 300 } ?? (shortWindowTag(self) == "5h")
    }

    fileprivate var isWeeklyLimit: Bool {
        durationMins.map { $0 == 10080 } ?? (shortWindowTag(self) == "7d")
    }

    var showsPeriodLabel: Bool { !isFiveHourLimit && !isWeeklyLimit }
}

/// Every limit line adds its natural height. The popover handles scrolling
/// when all the providers and their model families exceed the screen.
struct CodingPlanSection: View {
    @Environment(\.colorScheme) private var colorScheme
    let rows: [Row]
    let displayTime: Date
    let codexResets: CodexResets

    private static let labelWidth: CGFloat = 114
    private static let columnGap: CGFloat = 13
    private static let headerHeight: CGFloat = 34
    private static let lineHeight: CGFloat = 34
    private static let warningHeight: CGFloat = 18
    private static let bottomInset: CGFloat = 6

    enum Line {
        case paired(fiveHours: QuotaWindow, weekly: QuotaWindow)
        case fullWidth(QuotaWindow)
    }

    struct Row: Identifiable {
        let id: String
        let provider: String
        let title: String
        let plan: String?
        let isSecondary: Bool
        let stale: Bool
        let lastSuccess: Date?
        let windows: [QuotaWindow]
        let status: QuotaProviderStatus?

        func paceHeadroom(for window: QuotaWindow, at now: Date) -> Double {
            guard !stale, window.isUnlimited != true else { return 0 }
            let own = timedHeadroom(for: window, at: now)
            // Rolling 5h limits may have no single reset. Don't reuse an expired one.
            if window.resetsAt != nil && own == nil { return 0 }

            // Rows are grouped by provider and model. Never borrow from another group.
            guard window.isFiveHourLimit,
                  windows.filter(\.isFiveHourLimit).count == 1,
                  windows.filter(\.isWeeklyLimit).count == 1,
                  let week = windows.first(where: \.isWeeklyLimit),
                  let weeklyRoom = timedHeadroom(for: week, at: now)
            else { return own ?? 0 }

            guard weeklyRoom > 0 else { return 0 }
            let ratio: Double
            if let shortLimit = window.limit, shortLimit > 0, let weeklyLimit = week.limit, weeklyLimit > 0 {
                ratio = Double(weeklyLimit) / Double(shortLimit)
            } else if let estimate = window.estimatedWeeklyToFiveHourRatio, estimate.isFinite, estimate > 0 {
                ratio = estimate
            } else {
                return own ?? 0
            }
            let available = max(0, min(window.remainingPercent, 100 - window.usedPercent))
            return min(available, weeklyRoom * ratio)
        }

        // A zero allowance is meaningful. Only missing or invalid data returns nil.
        private func timedHeadroom(for window: QuotaWindow, at now: Date) -> Double? {
            guard window.isUnlimited != true, let reset = window.resetsAt.flatMap(parseISO),
                  reset > now else { return nil }
            let period: TimeInterval
            if window.isFiveHourLimit { period = 5 * 3600 }
            else if window.isWeeklyLimit { period = 7 * 24 * 3600 }
            else { return nil }
            let left = reset.timeIntervalSince(now)
            guard left <= period else { return nil }
            let elapsedPercent = 100 * (period - left) / period
            return max(0, min(window.remainingPercent, elapsedPercent - max(0, window.usedPercent)))
        }

        /// Pair periods only within this model family. Extra periods keep their
        /// own labels and never create a sparse third column for other services.
        var lines: [Line] {
            let short = windows.firstIndex(where: \.isFiveHourLimit)
            let week = windows.firstIndex(where: \.isWeeklyLimit)
            guard let short, let week else { return windows.map(Line.fullWidth) }
            let rest = windows.indices.filter { $0 != short && $0 != week }
            return [.paired(fiveHours: windows[short], weekly: windows[week])]
                + rest.map { .fullWidth(windows[$0]) }
        }
    }

    init(quotas: [QuotaSnapshot], displayTime: Date = .now, resetAlertsEnabled: Bool = true) {
        rows = quotas.flatMap(Self.providerRows)
        self.displayTime = displayTime
        let codex = quotas.first { $0.provider == "codex" && $0.freshness != "stale" && $0.status.state == "ok" }
        codexResets = resetAlertsEnabled && rows.contains(where: { $0.provider == "codex" })
            ? codex?.codexResets?.active(at: displayTime) ?? CodexResets() : CodexResets()
    }

    var hasActivePlans: Bool { rows.contains { !$0.windows.isEmpty } }

    var preferredHeight: CGFloat {
        guard !rows.isEmpty else { return 0 }
        // A provider with a status message and no windows still has one line.
        let count = rows.reduce(0) { $0 + max(1, $1.lines.count) }
        let warnings = rows.filter { $0.lastSuccess != nil }.count
        return Self.headerHeight + CGFloat(count) * Self.lineHeight
            + CGFloat(warnings) * Self.warningHeight + Self.bottomInset
            + CGFloat(codexResets.panelRowCount) * CodexResetMessages.lineHeight
    }

    private var chinese: Bool { L10n.language == .zhHans }

    var body: some View {
        if !rows.isEmpty {
            VStack(spacing: 0) {
                header
                ForEach(rows) { row in
                    providerView(row)
                        .overlay(alignment: .top) {
                            if !row.isSecondary && row.id != rows.first?.id {
                                Color.planRule.opacity(0.75).frame(height: 0.5)
                            }
                        }
                }
            }
            .padding(.bottom, Self.bottomInset)
            .overlay(alignment: .top) { Color.planRule.frame(height: 0.5) }
        }
    }

    // MARK: - Provider grouping

    private static func providerRows(_ quota: QuotaSnapshot) -> [Row] {
        guard quota.shouldDisplayPlan else { return [] }
        let title = quota.displayName.replacingOccurrences(
            of: #"(?i)\s*coding plan$"#, with: "", options: .regularExpression)
        let status = quota.status.state == "ok" ? nil : quota.status
        let shown = quota.windows.filter { !isMCPWindow($0) }
        guard !shown.isEmpty else {
            guard let status else { return [] }
            return [Row(id: quota.provider, provider: quota.provider, title: title, plan: quota.planName,
                        isSecondary: false, stale: false, lastSuccess: nil, windows: [], status: status)]
        }

        let stale = quota.freshness == "stale" || status != nil
        let groups = Dictionary(grouping: shown) { family(of: $0, provider: quota.provider) }
        // Empty key means the provider-wide quota, always above the model families.
        return groups.keys.sorted().enumerated().map { index, family in
            let lead = index == 0
            let label = family.isEmpty ? title : (lead ? "\(title) · \(family)" : family)
            let windows = (groups[family] ?? []).sorted {
                ($0.durationMins ?? .max) < ($1.durationMins ?? .max)
            }
            return Row(id: "\(quota.provider)#\(family)", provider: quota.provider, title: label,
                       plan: lead ? quota.planName : nil, isSecondary: !lead,
                       stale: stale, lastSuccess: lead && stale ? parseISO(quota.fetchedAt) : nil,
                       windows: windows, status: status)
        }
    }

    private static func family(of window: QuotaWindow, provider: String) -> String {
        // Older adapters put the family only in the human-readable label.
        let parts = window.label.components(separatedBy: " · ")
        if provider == "antigravity" {
            let name = window.modelName ?? ""
            if name == "Gemini Models" { return "" }
            return name.replacingOccurrences(of: #"(?i)\s+models$"#, with: "", options: .regularExpression)
                .replacingOccurrences(of: "Claude and GPT", with: "Claude & GPT")
        }
        if let model = window.modelName { return model }
        guard parts.count > 1 else { return "" }
        switch provider {
        case "claude", "minimax": return parts[1]
        case "codex":
            let key = parts[0].lowercased()
            return ["codex", "primary", "weekly", "monthly"].contains(key) ? "" : parts[0]
        default: return ""
        }
    }

    /// MCP/tool limits are independent of general coding usage.
    private static func isMCPWindow(_ window: QuotaWindow) -> Bool {
        let label = (window.id + " " + window.label).lowercased()
        return label.contains("mcp") || label.contains("time_limit") || label.contains("monthly-tool")
    }

    static func dimensionTitle(_ mins: Int, language: AppLanguage = .english) -> String {
        let zh = language == .zhHans
        if zh && mins == 10080 { return L10n.table(for: language)[.quotaWeekly]! }
        if mins % 1440 == 0 { return "\(mins / 1440)" + (zh ? "天" : "d") }
        if mins % 60 == 0 { return "\(mins / 60)" + (zh ? "小时" : "h") }
        return "\(mins)" + (zh ? "分钟" : "m")
    }

    private func period(_ window: QuotaWindow, long: Bool = false) -> String {
        guard let minutes = window.durationMins, minutes > 0 else { return shortWindowTag(window) }
        let short = Self.dimensionTitle(minutes, language: L10n.language)
        guard long else { return short }
        if chinese { return "\(short)额度" }
        if minutes % 1440 == 0 { return "\(minutes / 1440)-day limit" }
        if minutes % 60 == 0 { return "\(minutes / 60)-hour limit" }
        return "\(minutes)-minute limit"
    }

    // MARK: - Quota table

    private var header: some View {
        Text(chinese ? L10n.t(.codingPlans) : "Coding plans")
            .font(.system(size: 15, weight: .bold))
            .foregroundStyle(Color.planInk)
            .frame(maxWidth: .infinity, alignment: .leading)
            .frame(height: Self.headerHeight)
    }

    @ViewBuilder
    private func providerView(_ row: Row) -> some View {
        if row.windows.isEmpty, let status = row.status {
            Label("\(row.title) · \(statusMessage(status))", systemImage: "exclamationmark.triangle")
                .font(.system(size: 11))
                .foregroundStyle(Color.planSecondary)
                .lineLimit(1)
                .frame(maxWidth: .infinity, alignment: .leading)
                .frame(height: Self.lineHeight)
                .help(statusMessage(status))
        } else {
            VStack(spacing: 0) {
                if let date = row.lastSuccess {
                    let time = uiDateFormatter(pattern: "MMM d, HH:mm", template: "MMMdHm").string(from: date)
                    Text(L10n.t(.quotaRefreshFailed, time))
                        .font(.system(size: 11, weight: .medium))
                        .foregroundStyle(Color.cachedColor)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .frame(height: Self.warningHeight)
                        .help(row.status.map(statusMessage) ?? L10n.t(.stale))
                }
                ForEach(Array(row.lines.enumerated()), id: \.offset) { index, line in
                    HStack(spacing: Self.columnGap) {
                        HStack(spacing: 0) {
                            if index == 0 { providerLabel(row) }
                        }
                        .frame(width: Self.labelWidth, alignment: .leading)
                        switch line {
                        case .paired(let fiveHours, let weekly):
                            limitCell(row, fiveHours)
                            limitCell(row, weekly)
                        case .fullWidth(let window):
                            limitCell(row, window)
                        }
                    }
                    .frame(height: Self.lineHeight)
                }
                if row.provider == "codex", !row.isSecondary, codexResets.panelRowCount > 0 {
                    CodexResetMessages(data: codexResets, now: displayTime)
                }
            }
        }
    }

    private func providerLabel(_ row: Row) -> some View {
        HStack(spacing: 5) {
            if row.isSecondary {
                Image(systemName: "arrow.turn.down.right")
                    .font(.system(size: 9))
                    .frame(width: 15)
                    .foregroundStyle(Color.planSecondary)
            } else if let icon = PlanArtwork.provider(row.provider, dark: colorScheme == .dark) {
                icon.resizable().scaledToFit().frame(width: 15, height: 15)
            } else {
                Image(systemName: "chevron.left.forwardslash.chevron.right")
                    .font(.system(size: 11, weight: .semibold))
                    .frame(width: 15)
                    .foregroundStyle(Color.planSecondary)
            }
            Text(row.title)
                .font(.system(size: row.isSecondary ? 11 : 11.5,
                              weight: row.isSecondary ? .medium : .semibold))
                .foregroundStyle(row.isSecondary ? Color.planSecondary : .planInk)
                .layoutPriority(1)
            if row.stale, !row.isSecondary {
                Image(systemName: "clock.badge.exclamationmark")
                    .font(.system(size: 10))
                    .foregroundStyle(Color.cachedColor)
                    .accessibilityLabel(L10n.t(.stale))
                    .layoutPriority(2)
            } else if let plan = row.plan, !plan.isEmpty {
                ViewThatFits(in: .horizontal) {
                    Text(plan)
                        .font(.system(size: 10, weight: .semibold))
                        .padding(.horizontal, 4).padding(.vertical, 1)
                        .foregroundStyle(Color.planTint)
                        .background(Color.planTint.opacity(0.12), in: Capsule())
                        .fixedSize()
                    Color.clear.frame(width: 0, height: 0)
                }
            }
        }
        .lineLimit(1)
    }

    private func limitCell(_ row: Row, _ window: QuotaWindow) -> some View {
        let reset = window.resetsAt.flatMap { compactResetCountdown($0, language: L10n.language, now: displayTime) }
        return VStack(spacing: 4) {
            HStack(spacing: 4) {
                if window.showsPeriodLabel {
                    Text(period(window))
                        .font(.system(size: 10.5, weight: .medium))
                        .foregroundStyle(Color.planSecondary)
                        .padding(.trailing, 2)
                }
                Text(usageText(window))
                    .font(.system(size: 11.5, weight: .semibold))
                    .foregroundStyle(window.isUnlimited != true && window.usedPercent >= 80 ? Color.red : .planInk)
                    .fixedSize()
                Spacer(minLength: 0)
                if let reset {
                    HStack(spacing: 2) {
                        Image(systemName: "arrow.counterclockwise").font(.system(size: 8.5, weight: .medium))
                        Text(reset).font(.system(size: 10, weight: .medium)).minimumScaleFactor(0.82)
                    }
                    .foregroundStyle(Color.planSecondary)
                }
            }
            meter(window, headroom: row.paceHeadroom(for: window, at: displayTime)).frame(height: 4)
        }
        .frame(maxWidth: .infinity)
        .monospacedDigit()
        .lineLimit(1)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
        .accessibilityLabel(cellTooltip(row, window))
        .help(cellTooltip(row, window))
    }

    private func meter(_ window: QuotaWindow, headroom: Double) -> some View {
        GeometryReader { geo in
            let percentage = min(max(window.usedPercent, 0), 100)
            let usedWidth = geo.size.width * CGFloat(percentage / 100)
            let color = usageColor(percentage)
            ZStack(alignment: .leading) {
                Capsule().fill(Color.planTrack)
                if window.isUnlimited != true, usedWidth > 0 {
                    Capsule().fill(color).frame(width: max(1, usedWidth))
                }
                if headroom > 0 {
                    PaceHatch()
                        .stroke(color.opacity(0.8), lineWidth: 1.5)
                        .frame(width: geo.size.width * CGFloat(headroom / 100))
                        .clipped()
                        .offset(x: usedWidth)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .clipShape(Capsule())
                }
            }
            .animation(.easeOut(duration: 0.4), value: percentage)
        }
    }

    private struct PaceHatch: Shape {
        func path(in rect: CGRect) -> Path {
            Path { path in
                for x in stride(from: -1.0, to: rect.width + 1, by: 4) {
                    path.move(to: CGPoint(x: x, y: rect.height))
                    path.addLine(to: CGPoint(x: x + rect.height * 0.6, y: 0))
                }
            }
        }
    }

    private func usageText(_ window: QuotaWindow) -> String {
        if window.isUnlimited == true { return "∞" }
        return Self.quotaPercent(window.usedPercent)
    }

    static func quotaPercent(_ value: Double) -> String {
        if value > 0 && value < 1 { return "<1%" }
        if value > 99 && value < 100 { return ">99%" }
        return "\(Int(value.rounded()))%"
    }

    private func usageColor(_ usedPercent: Double) -> Color {
        if usedPercent >= 80 { return .red }
        if usedPercent >= 50 { return .orange }
        return Color.planFill
    }

    private func cellTooltip(_ row: Row, _ window: QuotaWindow) -> String {
        var parts = [row.title, row.plan, period(window, long: true)].compactMap { $0 }
        if window.durationMins == nil { parts.append(window.label) }
        parts.append(window.isUnlimited == true ? L10n.t(.unlimitedQuota) :
            L10n.t(.quotaUsage, Self.quotaPercent(window.usedPercent), Self.quotaPercent(window.remainingPercent)))
        if row.stale { parts.append(row.status.map(statusMessage) ?? L10n.t(.stale)) }
        if let iso = window.resetsAt, let date = parseISO(iso) {
            let absolute = uiDateFormatter(pattern: "HH:mm", template: "Hm").string(from: date)
            if let countdown = formatResetCountdown(iso, language: L10n.language) {
                parts.append(countdown == resetSoonSentinel
                             ? L10n.t(.resetsSoon)
                             : L10n.t(.resetsCountdown, countdown, absolute))
            } else {
                parts.append(L10n.t(.resetsAt, absolute))
            }
        }
        return parts.joined(separator: " — ")
    }

    private func statusMessage(_ status: QuotaProviderStatus) -> String {
        switch status.state {
        case "auth_failed": return L10n.t(.authFailed)
        case "upstream_unavailable": return L10n.t(.providerUnavailable)
        case "rate_limited": return L10n.t(.rateLimited)
        case "timed_out": return L10n.t(.timedOut)
        case "malformed_response": return L10n.t(.malformedResponse)
        default: return status.message ?? L10n.t(.unavailable)
        }
    }
}

private func parseISO(_ iso: String) -> Date? {
    let fractional = ISO8601DateFormatter()
    fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return fractional.date(from: iso) ?? ISO8601DateFormatter().date(from: iso)
}

/// Derive a short tag from a window: 5h / 7d / MCP / Opus. Only used for windows
/// without a `durationMins`.
func shortWindowTag(_ window: QuotaWindow) -> String {
    let label = (window.label + " " + window.id).lowercased()
    if label.contains("5-hour") || label.contains("5h") { return "5h" }
    if label.contains("weekly") || label.contains("7d") || label.contains("7-day") { return "7d" }
    if label.contains("monthly") || label.contains("30-day") || label.contains("30d") { return "30d" }
    if label.contains("opus") { return "Opus" }
    if label.contains("primary") { return "Now" }
    // Fallback: first token of the label.
    return window.label.split(separator: " ").first.map(String.init) ?? window.label
}

// MARK: - Countdown

/// Short form for the table cell: `42m` / `2h 13m` / `5d` / `Dec 8` / `12月8日`.
/// Units stay compact in every language (fixed column width).
func compactResetCountdown(_ iso: String, language: AppLanguage = .english, now: Date = .now) -> String? {
    guard let date = parseISO(iso) else { return nil }
    let mins = Int(date.timeIntervalSince(now) / 60)
    if mins < 1 { return language == .zhHans ? "即将" : "now" }
    if mins < 7 * 1440 { return compactDuration(minutes: mins) }
    return uiDateFormatter(locale: Locale(identifier: language.localeIdentifier), pattern: "MMM d", template: "MMMd")
        .string(from: date)
}

/// Announcements can be several days away and always stay relative.
func compactDuration(minutes: Int, includeHoursAfterDays: Bool = false) -> String {
    if minutes < 1 { return "<1m" }
    if minutes < 60 { return "\(minutes)m" }
    let hours = minutes / 60
    if hours < 24 { return minutes % 60 > 0 ? "\(hours)h \(minutes % 60)m" : "\(hours)h" }
    let remainder = includeHoursAfterDays && hours % 24 != 0 ? " \(hours % 24)h" : ""
    return "\(hours / 24)d" + remainder
}

/// Internal marker for a window that is already due; the tooltip maps it to
/// `.resetsSoon` so it never reaches the UI untranslated.
let resetSoonSentinel = "\u{0}soon"

/// Long form for the hover tooltip: `in 2h 13m`, `on Dec 8` / `2h 13m 后`, `12月8日`.
func formatResetCountdown(_ iso: String, language: AppLanguage = .english) -> String? {
    guard let resetsAt = parseISO(iso) else { return nil }
    let secs = resetsAt.timeIntervalSinceNow
    if secs <= 0 { return resetSoonSentinel }
    let mins = Int(secs / 60)
    let prefix = language == .zhHans ? "" : "in "
    let suffix = language == .zhHans ? " 后" : ""
    if mins < 60 { return "\(prefix)\(mins)m\(suffix)" }
    let hours = mins / 60
    let remMins = mins % 60
    if hours < 24 { return remMins > 0 ? "\(prefix)\(hours)h \(remMins)m\(suffix)" : "\(prefix)\(hours)h\(suffix)" }
    let days = hours / 24
    if days < 7 { return "\(prefix)\(days)d\(suffix)" }
    let dayLabel = uiDateFormatter(locale: Locale(identifier: language.localeIdentifier), pattern: "MMM d", template: "MMMd")
        .string(from: resetsAt)
    return language == .zhHans ? dayLabel : "on \(dayLabel)"
}
