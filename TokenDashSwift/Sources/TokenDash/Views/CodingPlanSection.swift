import SwiftUI

/// Coding Plan quota section rendered as a matrix: one row per provider (or
/// per model family for providers that report several), one column per quota
/// window dimension (5h, Wk, …). Every provider shares the same windows, so the
/// window labels appear once in the header and each cell is just a percentage
/// over a thin bar. The same dimension lines up vertically, which makes "which
/// plan's 5h window is nearly gone" answerable at a glance.
///
/// Reset countdowns are not shown inline (they differ per provider and would
/// re-clutter every cell); they live in the hover tooltip of each cell.
struct CodingPlanSection: View {
    let quotas: [QuotaSnapshot]

    /// Spacing tokens for the table. Everything is on a 1pt grid so the rows
    /// share one optical rhythm: percent → 4 → bar → 5 → hairline → 4 → percent.
    private enum Metrics {
        static let labelWidth: CGFloat = 104
        static let columnGap: CGFloat = 12
        static let headerToRows: CGFloat = 7
        static let rowPaddingV: CGFloat = 5
        static let groupRulePaddingV: CGFloat = 4
        static let hairline: CGFloat = 0.5
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(L10n.t(.codingPlan))
                .font(.system(size: 11, weight: .semibold))
                .tracking(0.5)
                .foregroundStyle(Color.sectionTitleColor)
                .padding(.bottom, 9)

            if quotas.isEmpty {
                Text(L10n.t(.noCodingPlan))
                    .font(.system(size: 12))
                    .foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, alignment: .center)
                    .padding(.vertical, 10)
            } else {
                let table = buildTable(quotas)
                if table.columns.isEmpty {
                    VStack(spacing: 2) {
                        ForEach(table.rows) { row in
                            messageRow(row)
                        }
                    }
                } else {
                    headerRow(table.columns)
                    VStack(spacing: 0) {
                        ForEach(Array(table.rows.enumerated()), id: \.element.id) { index, row in
                            // Rules only between providers: a provider's model-family
                            // rows stay together as one group.
                            if index > 0, table.rows[index - 1].provider != row.provider {
                                hairline(Color.dividerColor)
                                    .padding(.vertical, Metrics.groupRulePaddingV)
                            }
                            if row.status != nil || row.cells.isEmpty {
                                // Provider not reporting: keep its place in the table as a full-width line.
                                messageRow(row)
                            } else {
                                rowView(row, columns: table.columns)
                            }
                        }
                    }
                }
            }
        }
        .padding(.horizontal, 20)
        .padding(.top, 12)
        .padding(.bottom, 10)
    }

    // MARK: - Table model

    struct Column: Identifiable {
        let id: String
        let title: String
        let order: Int
    }

    struct Row: Identifiable {
        let id: String
        let provider: String
        let title: String
        let plan: String?
        let isSecondary: Bool
        let stale: Bool
        /// Column id → window.
        let cells: [String: QuotaWindow]
        /// Non-nil when the provider is not reporting ok; rendered as a message row.
        let status: QuotaProviderStatus?
    }

    /// Columns are derived from `durationMins` (300 → 5h, 10080 → Wk) so the
    /// layout is not hard-coded to today's providers; a provider reporting an
    /// extra window shape simply gets its own column. MCP / tool-call limits
    /// are dropped (not a general capability, low value).
    func buildTable(_ quotas: [QuotaSnapshot]) -> (columns: [Column], rows: [Row]) {
        var columns: [Column] = []
        var rows: [Row] = []

        for quota in quotas {
            let shown = quota.windows.filter { !isMCPWindow($0) }
            let stale = quota.freshness == "stale"

            guard quota.status.state == "ok", !shown.isEmpty else {
                let status: QuotaProviderStatus? = quota.status.state == "ok" ? nil : quota.status
                rows.append(Row(id: quota.provider, provider: quota.provider, title: quota.displayName, plan: quota.planName,
                                isSecondary: false, stale: stale, cells: [:], status: status))
                continue
            }

            // Antigravity reports one group per model family; each becomes a row.
            let groups: [(name: String?, windows: [QuotaWindow])]
            if quota.provider == "antigravity" {
                var order: [String] = []
                var byName: [String: [QuotaWindow]] = [:]
                for window in shown {
                    let name = window.modelName ?? "Models"
                    if byName[name] == nil { order.append(name) }
                    byName[name, default: []].append(window)
                }
                groups = order.map { (name: $0, windows: byName[$0] ?? []) }
            } else {
                groups = [(name: nil, windows: shown)]
            }

            // "GLM Coding Plan" → "GLM": the section title already says Coding Plan.
            let defaultTitle = quota.displayName.replacingOccurrences(
                of: #"(?i)\s*coding plan$"#, with: "", options: .regularExpression)
            let hasDefaultRow = groups.contains { $0.name == nil || $0.name == "Gemini Models" }
            for (groupIndex, group) in groups.enumerated() {
                var cells: [String: QuotaWindow] = [:]
                for window in group.windows {
                    let column = column(for: window)
                    if !columns.contains(where: { $0.id == column.id }) { columns.append(column) }
                    // Keep the first window if a provider repeats a dimension.
                    if cells[column.id] == nil { cells[column.id] = window }
                }
                // The Gemini group is Antigravity's own default family and keeps
                // the provider name; alternative families are indented under it.
                let title = group.name.flatMap { $0 == "Gemini Models" ? nil : $0 }?
                    .replacingOccurrences(of: #"(?i)\s+models$"#, with: "", options: .regularExpression) ?? defaultTitle
                // Plan chip and stale marker belong to the provider's own row.
                let isLead = title == defaultTitle || (groupIndex == 0 && !hasDefaultRow)
                rows.append(Row(id: "\(quota.provider)#\(group.name ?? "")", provider: quota.provider, title: title,
                                plan: isLead ? quota.planName : nil,
                                isSecondary: title != defaultTitle, stale: stale && isLead,
                                cells: cells, status: nil))
            }
        }

        columns.sort { $0.order < $1.order }
        return (columns, rows)
    }

    private func column(for window: QuotaWindow) -> Column {
        if let mins = window.durationMins {
            return Column(id: "dur:\(mins)", title: Self.dimensionTitle(mins, language: L10n.language), order: mins)
        }
        let tag = shortWindowTag(window)
        return Column(id: "label:\(tag)", title: tag, order: 1_000_000)
    }

    /// 60 → 1h / 1小时, 300 → 5h / 5小时, 10080 → Wk / 周.
    static func dimensionTitle(_ mins: Int, language: AppLanguage = .english) -> String {
        let table = L10n.table(for: language)
        if language == .zhHans {
            switch mins {
            case 60: return table[.quotaHour]!
            case 300: return table[.quota5h]!
            case 10080: return table[.quotaWeekly]!
            default:
                if mins % 1440 == 0 { return "\(mins / 1440)天" }
                if mins % 60 == 0 { return "\(mins / 60)小时" }
                return "\(mins)分钟"
            }
        }
        switch mins {
        case 60: return table[.quotaHour]!
        case 300: return table[.quota5h]!
        case 10080: return table[.quotaWeekly]!
        default:
            if mins % 1440 == 0 { return mins / 1440 == 7 ? "Wk" : "\(mins / 1440)d" }
            if mins % 60 == 0 { return "\(mins / 60)h" }
            return "\(mins)m"
        }
    }

    // MARK: - Rows

    private func headerRow(_ columns: [Column]) -> some View {
        VStack(alignment: .leading, spacing: Metrics.headerToRows) {
            HStack(alignment: .firstTextBaseline, spacing: Metrics.columnGap) {
                Color.clear.frame(width: Metrics.labelWidth, height: 1)
                ForEach(columns) { column in
                    Text(column.title)
                        .font(.system(size: 9, weight: .semibold))
                        .tracking(0.3)
                        .foregroundStyle(Color.secondaryLabel)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
            hairline(Color.primary.opacity(0.10))
        }
    }

    /// A true hairline (1 device pixel on Retina) with an explicit colour —
    /// `Divider()` carries its own styling that doubles up when overlaid.
    private func hairline(_ color: Color) -> some View {
        Rectangle().fill(color).frame(height: Metrics.hairline)
    }

    private func rowView(_ row: Row, columns: [Column]) -> some View {
        HStack(alignment: .center, spacing: Metrics.columnGap) {
            labelCell(row)
            ForEach(columns) { column in
                if let window = row.cells[column.id] {
                    usageCell(window)
                } else {
                    Color.clear.frame(maxWidth: .infinity, minHeight: Self.cellHeight)
                }
            }
        }
        .padding(.vertical, Metrics.rowPaddingV)
    }

    private static let cellHeight: CGFloat = 19

    private func labelCell(_ row: Row) -> some View {
        HStack(spacing: 5) {
            Text(row.title)
                .font(.system(size: row.isSecondary ? 11 : 12, weight: row.isSecondary ? .regular : .semibold))
                .foregroundStyle(row.isSecondary ? Color.secondaryLabel : .primary)
                .lineLimit(1)
                .truncationMode(.tail)
            if let plan = row.plan {
                Text(plan)
                    .font(.system(size: 9, weight: .medium))
                    .foregroundStyle(Color.tertiaryLabel)
                    .padding(.horizontal, 4).padding(.vertical, 1)
                    .background(Color.accentGreen.opacity(0.12))
                    .clipShape(Capsule())
                    .lineLimit(1)
                    .fixedSize()
            }
            if row.stale {
                Text(L10n.t(.stale))
                    .font(.system(size: 9, weight: .medium))
                    .foregroundStyle(Color.cachedColor)
                    .fixedSize()
            }
        }
        .frame(width: Metrics.labelWidth, alignment: .leading)
    }

    /// Percent (left) and reset countdown (right) on one line, thin bar under
    /// them. Reset times differ per provider, so the countdown belongs in the
    /// cell — it answers "how long will this window last", not the bar alone.
    private func usageCell(_ window: QuotaWindow) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .firstTextBaseline, spacing: 4) {
                if window.isUnlimited == true {
                    Text("∞").font(.system(size: 10, weight: .bold)).foregroundStyle(Color.accentGreen)
                } else {
                    Text("\(Int(window.usedPercent.rounded()))%")
                        .font(.system(size: 10, weight: .semibold))
                        .foregroundStyle(usageColor(window.usedPercent))
                        .monospacedDigit()
                }
                Spacer(minLength: 2)
                if let iso = window.resetsAt, let countdown = compactResetCountdown(iso, language: L10n.language) {
                    HStack(alignment: .firstTextBaseline, spacing: 2) {
                        Image(systemName: "arrow.counterclockwise")
                            .font(.system(size: 7, weight: .semibold))
                            .foregroundStyle(Color.secondaryLabel)
                        Text(countdown)
                            .font(.system(size: 9, weight: .medium))
                            .foregroundStyle(Color.secondaryLabel)
                            .monospacedDigit()
                            .lineLimit(1)
                    }
                    .help(cellTooltip(window))
                }
            }
            GeometryReader { geo in
                ZStack(alignment: .leading) {
                    Capsule().fill(Color.barTrackColor.opacity(2.5))
                    if window.isUnlimited != true {
                        Capsule().fill(usageColor(window.usedPercent))
                            .frame(width: max(1.5, geo.size.width * CGFloat(min(max(window.usedPercent, 0), 100) / 100)))
                            .animation(.easeOut(duration: 0.4), value: window.usedPercent)
                    }
                }
            }
            .frame(height: 3)
        }
        .frame(maxWidth: .infinity, minHeight: Self.cellHeight, alignment: .topLeading)
    }

    private func cellTooltip(_ window: QuotaWindow) -> String {
        var parts = [window.label]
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

    private func parseISO(_ iso: String) -> Date? {
        let fractional = ISO8601DateFormatter()
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return fractional.date(from: iso) ?? ISO8601DateFormatter().date(from: iso)
    }

    /// Provider that is not reporting ok (or reports no limits): one line, icon + message.
    private func messageRow(_ row: Row) -> some View {
        HStack(spacing: 5) {
            if let status = row.status {
                Image(systemName: "exclamationmark.triangle.fill")
                    .font(.system(size: 9))
                    .foregroundStyle(Color.cachedColor)
                Text("\(row.title): \(statusMessage(status))")
                    .font(.system(size: 11))
                    .foregroundStyle(.secondary)
                    .lineLimit(2)
            } else {
                Text("\(row.title): \(L10n.t(.noActiveLimits))")
                    .font(.system(size: 11))
                    .foregroundStyle(.secondary)
            }
            Spacer()
        }
        .padding(.vertical, Metrics.rowPaddingV + 2)
    }

    /// MCP / tool-call limits aren't a general coding capability — hide them.
    private func isMCPWindow(_ w: QuotaWindow) -> Bool {
        let l = (w.id + " " + w.label).lowercased()
        return l.contains("mcp") || l.contains("time_limit") || l.contains("monthly-tool")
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

    private func usageColor(_ usedPercent: Double) -> Color {
        if usedPercent >= 80 { return Color(red: 0.831, green: 0.247, blue: 0.247) }
        if usedPercent >= 50 { return Color.cachedColor }
        return Color.accentGreen
    }
}

/// Derive a short tag from a window: 5h / Wk / MCP / Opus. Only used for windows
/// without a `durationMins`.
func shortWindowTag(_ window: QuotaWindow) -> String {
    let l = (window.label + " " + window.id).lowercased()
    if l.contains("5-hour") || l.contains("5h") { return "5h" }
    if l.contains("weekly") || l.contains("7d") || l.contains("7-day") { return "Wk" }
    if l.contains("mcp") { return "MCP" }
    if l.contains("opus") { return "Opus" }
    if l.contains("primary") { return "Now" }
    // Fallback: first token of the label.
    return window.label.split(separator: " ").first.map(String.init) ?? window.label
}

// MARK: - Countdown

/// Short form for the table cell: `42m` / `2h 13m` / `5d` / `Dec 8` / `12月8日`.
/// Units stay compact in every language (fixed column width).
func compactResetCountdown(_ iso: String, language: AppLanguage = .english) -> String? {
    let fractional = ISO8601DateFormatter()
    fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    guard let date = fractional.date(from: iso) ?? ISO8601DateFormatter().date(from: iso) else { return nil }
    let mins = Int(date.timeIntervalSinceNow / 60)
    if mins < 1 { return "now" }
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
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    var date = formatter.date(from: iso)
    if date == nil { date = ISO8601DateFormatter().date(from: iso) }
    guard let resetsAt = date else { return nil }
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
