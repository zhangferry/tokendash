import SwiftUI

/// The parent gives unused vertical space to the model list. Keep the same
/// height for a given set of windows, even when a percentage or reset changes.
struct CodingPlanSection: View {
    @Environment(\.colorScheme) private var colorScheme
    @State private var showAll = false
    let rows: [Row]

    private static let labelWidth: CGFloat = 117
    private static let columnGap: CGFloat = 15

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
        let windows: [QuotaWindow]
        let status: QuotaProviderStatus?

        var peakUsage: Double { windows.map(\.usedPercent).max() ?? -1 }

        /// Pair periods only within this model family. Extra periods keep their
        /// own labels and never create a sparse third column for other services.
        var lines: [Line] {
            let short = windows.firstIndex { window in
                window.durationMins.map { $0 == 300 } ?? (shortWindowTag(window) == "5h")
            }
            let week = windows.firstIndex { window in
                window.durationMins.map { $0 == 10080 } ?? (shortWindowTag(window) == "7d")
            }
            guard let short, let week else { return windows.map(Line.fullWidth) }
            let rest = windows.indices.filter { $0 != short && $0 != week }
            return [.paired(fiveHours: windows[short], weekly: windows[week])]
                + rest.map { .fullWidth(windows[$0]) }
        }
    }

    init(quotas: [QuotaSnapshot]) {
        rows = quotas.flatMap(Self.providerRows)
    }

    var hasActivePlans: Bool { rows.contains { !$0.windows.isEmpty } }

    private func lineCount(_ items: [Row]) -> Int {
        items.reduce(0) { $0 + max(1, $1.lines.count) }
    }

    var preferredHeight: CGFloat {
        if rows.isEmpty { return 0 }
        if !hasActivePlans { return min(177, CGFloat(rows.count) * 24 + 10) }
        if rows.count == 1 && rows[0].windows.count == 1 { return 86 }
        switch lineCount(rows) {
        case 1: return 92
        case 2: return 123
        case 3: return 145
        default: return 177
        }
    }

    private var chinese: Bool { L10n.language == .zhHans }
    private var overflows: Bool { hasActivePlans && lineCount(rows) > 4 }

    /// Keep the most constrained family per provider when the full list
    /// exceeds four lines. Its companion period still fits alongside it.
    var summaryRows: [Row] {
        let groups = Dictionary(grouping: rows, by: \.provider)
        return rows.filter { !$0.isSecondary }.map { row in
            guard let family = groups[row.provider]?.max(by: { $0.peakUsage < $1.peakUsage }),
                  let highest = family.windows.max(by: { $0.usedPercent < $1.usedPercent }) else { return row }
            let limits = family.lines.count == 1 ? family.windows : [highest]
            return Row(id: row.id, provider: row.provider, title: row.title, plan: row.plan,
                       isSecondary: false, stale: row.stale, windows: limits, status: row.status)
        }.sorted { $0.peakUsage > $1.peakUsage }
    }

    var body: some View {
        if !rows.isEmpty {
            let items = overflows && !showAll ? summaryRows : rows
            let count = lineCount(items)
            let needsScroll = hasActivePlans ? count > 4 : count > 6
            let paired = items.contains { $0.lines.count < $0.windows.count }
            VStack(spacing: 0) {
                if rows.count == 1, rows[0].windows.count == 1, let window = rows[0].windows.first {
                    singleWindow(rows[0], window)
                } else {
                    if needsScroll {
                        ScrollView(.vertical) {
                            LazyVStack(spacing: 0, pinnedViews: .sectionHeaders) {
                                Section {
                                    windowList(items, height: hasActivePlans ? 35 : 24)
                                } header: {
                                    if hasActivePlans { header(paired: paired).background(Color.planSurface) }
                                }
                            }
                        }
                        .id(showAll)
                    } else {
                        if hasActivePlans { header(paired: paired) }
                        let height = (preferredHeight - (hasActivePlans ? 39 : 10)) / CGFloat(count)
                        windowList(items, height: min(54, height))
                    }
                }
            }
            .frame(height: preferredHeight, alignment: hasActivePlans && lineCount(rows) > 1 ? .top : .center)
            .overlay(alignment: .bottom) { Color.planRule.frame(height: 0.5) }
        }
    }

    // MARK: - Provider grouping

    private static func providerRows(_ quota: QuotaSnapshot) -> [Row] {
        guard quota.status.state != "not_configured" else { return [] }
        let title = quota.displayName.replacingOccurrences(
            of: #"(?i)\s*coding plan$"#, with: "", options: .regularExpression)
        let status = quota.status.state == "ok" ? nil : quota.status
        let shown = quota.windows.filter { !isMCPWindow($0) }
        guard !shown.isEmpty else {
            guard let status else { return [] }
            return [Row(id: quota.provider, provider: quota.provider, title: title, plan: quota.planName,
                        isSecondary: false, stale: false, windows: [], status: status)]
        }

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
                       stale: quota.freshness == "stale" || status != nil,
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
        let l = (window.id + " " + window.label).lowercased()
        return l.contains("mcp") || l.contains("time_limit") || l.contains("monthly-tool")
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

    // MARK: - One window

    private func singleWindow(_ row: Row, _ window: QuotaWindow) -> some View {
        VStack(spacing: 0) {
            HStack(spacing: 7) {
                providerLabel(row, large: true)
                Spacer(minLength: 4)
                let percent = usageText(window)
                Text(window.isUnlimited == true ? "∞" : chinese ? "已用 \(percent)" : "\(percent) used")
                    .font(.system(size: 12.5, weight: .semibold))
                    .monospacedDigit()
                    .fixedSize()
            }
            .frame(height: 24)
            meter(window).frame(height: 7).padding(.vertical, 7)
            HStack {
                Text(period(window, long: true))
                Spacer()
                if let iso = window.resetsAt, let reset = formatResetCountdown(iso, language: L10n.language) {
                    if reset == resetSoonSentinel {
                        Text(chinese ? L10n.t(.resetsSoon) : "Resets soon")
                    } else {
                        Text(chinese ? "\(reset)重置" : "Resets \(reset)")
                    }
                }
            }
            .font(.system(size: 11.5, weight: .medium))
            .foregroundStyle(Color.planSecondary)
            .frame(height: 18)
        }
        .accessibilityElement(children: .combine)
        .help(cellTooltip(row, window))
    }

    // MARK: - Multiple periods

    private var fiveHourTitle: String { chinese ? "5 小时" : "5 hours" }
    private var weeklyTitle: String { chinese ? "周额度" : "Weekly" }

    private func header(paired: Bool) -> some View {
        HStack(spacing: 0) {
            HStack(spacing: 4) {
                Text(chinese ? L10n.t(.codingPlans) : "Coding plans")
                    .font(.system(size: 15, weight: .bold))
                    .foregroundStyle(Color.planInk)
                if overflows {
                    Button { showAll.toggle() } label: {
                        Image(systemName: showAll ? "chevron.up" : "chevron.down")
                            .font(.system(size: 10, weight: .semibold))
                            .frame(width: 17, height: 24).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain).foregroundStyle(Color.planTint)
                    .help(showAll ? (chinese ? "收起" : "Collapse") : (chinese ? "显示全部额度" : "Show all limits"))
                }
            }
            .frame(width: Self.labelWidth, alignment: .leading)
            if paired {
                HStack(spacing: Self.columnGap) {
                    Text(fiveHourTitle).frame(maxWidth: .infinity, alignment: .leading)
                    Text(weeklyTitle).frame(maxWidth: .infinity, alignment: .leading)
                }
            } else {
                Text(chinese ? "已用" : "Used")
                Spacer()
                Text(chinese ? "重置" : "Reset")
            }
        }
        .lineLimit(1).minimumScaleFactor(0.9)
        .font(.system(size: 11, weight: .medium))
        .foregroundStyle(Color.planSecondary)
        .frame(height: 32)
    }

    private func windowList(_ items: [Row], height: CGFloat) -> some View {
        VStack(spacing: 0) {
            ForEach(items) { row in
                Group {
                    if row.windows.isEmpty, let status = row.status {
                        Label("\(row.title) · \(statusMessage(status))", systemImage: "exclamationmark.triangle")
                            .font(.system(size: 11))
                            .foregroundStyle(Color.planSecondary)
                            .lineLimit(1)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .frame(height: height)
                            .help(statusMessage(status))
                    } else {
                        VStack(spacing: 0) {
                            ForEach(Array(row.lines.enumerated()), id: \.offset) { index, line in
                                HStack(spacing: 0) {
                                    HStack(spacing: 0) {
                                        if index == 0 { providerLabel(row) }
                                    }
                                    .frame(width: Self.labelWidth, alignment: .leading)
                                    switch line {
                                    case .paired(let fiveHours, let weekly):
                                        HStack(spacing: Self.columnGap) {
                                            limitCell(row, fiveHours)
                                            limitCell(row, weekly)
                                        }
                                    case .fullWidth(let window):
                                        limitCell(row, window, showPeriod: true)
                                    }
                                }
                                .frame(height: height)
                            }
                        }
                    }
                }
                .overlay(alignment: .top) {
                    if !row.isSecondary && row.id != items.first?.id {
                        Color.planRule.opacity(0.75).frame(height: 0.5)
                    }
                }
            }
        }
    }

    private func providerLabel(_ row: Row, large: Bool = false) -> some View {
        HStack(spacing: large ? 7 : 5) {
            if row.isSecondary {
                Image(systemName: "arrow.turn.down.right")
                    .font(.system(size: 9))
                    .frame(width: 15)
                    .foregroundStyle(Color.planSecondary)
            } else if let icon = PlanArtwork.provider(row.provider, dark: colorScheme == .dark) {
                icon.resizable().scaledToFit().frame(width: large ? 18 : 15, height: large ? 18 : 15)
            } else {
                Image(systemName: "chevron.left.forwardslash.chevron.right")
                    .font(.system(size: large ? 13 : 11, weight: .semibold))
                    .frame(width: large ? 18 : 15)
                    .foregroundStyle(Color.planSecondary)
            }
            Text(row.title)
                .font(.system(size: large ? 14 : row.isSecondary ? 10.5 : 11.5,
                              weight: large ? .bold : row.isSecondary ? .medium : .semibold))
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
                        .font(.system(size: 9, weight: .semibold))
                        .padding(.horizontal, 5).padding(.vertical, 1)
                        .foregroundStyle(Color.planTint)
                        .background(Color.planTint.opacity(0.12), in: Capsule())
                        .fixedSize()
                    Color.clear.frame(width: 0, height: 0)
                }
            }
        }
        .lineLimit(1)
    }

    private func limitCell(_ row: Row, _ window: QuotaWindow, showPeriod: Bool = false) -> some View {
        let reset = window.resetsAt.flatMap { compactResetCountdown($0, language: L10n.language) }
        let tag = period(window)
        return VStack(spacing: 4) {
            HStack(spacing: 4) {
                if showPeriod {
                    Text(window.durationMins == 10080 || tag == "7d" ? weeklyTitle : tag)
                        .font(.system(size: 10.5, weight: .medium))
                        .foregroundStyle(Color.planSecondary)
                        .padding(.trailing, 2)
                }
                Text(usageText(window))
                    .font(.system(size: 11.5, weight: .semibold))
                    .fixedSize()
                Spacer(minLength: 0)
                if let reset {
                    HStack(spacing: 2) {
                        Image(systemName: "arrow.counterclockwise").font(.system(size: 8.5, weight: .medium))
                        Text(reset).font(.system(size: 10.5, weight: .medium)).minimumScaleFactor(0.82)
                    }
                    .foregroundStyle(Color.planSecondary)
                }
            }
            meter(window).frame(height: 4.5)
        }
        .frame(maxWidth: .infinity)
        .monospacedDigit()
        .lineLimit(1)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
        .accessibilityLabel("\(row.title), \(tag), \(usageText(window)), \(reset ?? "—")")
        .help(cellTooltip(row, window))
    }

    private func meter(_ window: QuotaWindow) -> some View {
        GeometryReader { geo in
            let percentage = min(max(window.usedPercent, 0), 100)
            ZStack(alignment: .leading) {
                Capsule().fill(Color.planTrack)
                if window.isUnlimited != true, percentage > 0 {
                    Capsule().fill(usageColor(percentage))
                        .frame(width: max(1, geo.size.width * CGFloat(percentage / 100)))
                        .animation(.easeOut(duration: 0.4), value: percentage)
                }
            }
        }
    }

    private func usageText(_ window: QuotaWindow) -> String {
        if window.isUnlimited == true { return "∞" }
        if window.usedPercent > 0 && window.usedPercent < 1 { return "<1%" }
        return "\(Int(window.usedPercent.rounded()))%"
    }

    private func usageColor(_ usedPercent: Double) -> Color {
        if usedPercent >= 80 { return .red }
        if usedPercent >= 50 { return .orange }
        return Color.planFill
    }

    private func cellTooltip(_ row: Row, _ window: QuotaWindow) -> String {
        var parts = [row.title, row.plan, period(window, long: true)].compactMap { $0 }
        if overflows && !showAll { parts.append(window.label) }
        if window.durationMins == nil { parts.append(window.label) }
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
    let l = (window.label + " " + window.id).lowercased()
    if l.contains("5-hour") || l.contains("5h") { return "5h" }
    if l.contains("weekly") || l.contains("7d") || l.contains("7-day") { return "7d" }
    if l.contains("monthly") || l.contains("30-day") || l.contains("30d") { return "30d" }
    if l.contains("opus") { return "Opus" }
    if l.contains("primary") { return "Now" }
    // Fallback: first token of the label.
    return window.label.split(separator: " ").first.map(String.init) ?? window.label
}

// MARK: - Countdown

/// Short form for the table cell: `42m` / `2h 13m` / `5d` / `Dec 8` / `12月8日`.
/// Units stay compact in every language (fixed column width).
func compactResetCountdown(_ iso: String, language: AppLanguage = .english) -> String? {
    guard let date = parseISO(iso) else { return nil }
    let mins = Int(date.timeIntervalSinceNow / 60)
    if mins < 1 { return language == .zhHans ? "即将" : "now" }
    if mins < 60 { return "\(mins)m" }
    let hours = mins / 60
    if hours < 24 { return mins % 60 > 0 ? "\(hours)h \(mins % 60)m" : "\(hours)h" }
    let days = hours / 24
    if days < 7 { return "\(days)d" }
    return uiDateFormatter(locale: Locale(identifier: language.localeIdentifier), pattern: "MMM d", template: "MMMd")
        .string(from: date)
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
