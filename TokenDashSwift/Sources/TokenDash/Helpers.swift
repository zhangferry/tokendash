import Foundation
import SwiftUI
import AppKit

// MARK: - Adaptive Colors (Light / Dark)

extension Color {
    // Accent green
    static let accentGreen = Color(red: 0.176, green: 0.541, blue: 0.431)
    static let accentGreenLight = Color(red: 0.176, green: 0.541, blue: 0.431).opacity(0.5)
    // Breakdown colors
    static let inputColor = Color(red: 0.176, green: 0.541, blue: 0.431)
    static let outputColor = Color(red: 0.357, green: 0.494, blue: 0.898)
    static let cachedColor = Color(red: 0.831, green: 0.573, blue: 0.165)
    // Agent dot colors
    static let claudeAgentColor = Color(red: 0.176, green: 0.541, blue: 0.431)
    static let codexAgentColor = Color(red: 0.357, green: 0.494, blue: 0.898)
    static let openclawAgentColor = Color(red: 0.608, green: 0.427, blue: 0.843)
    static let opencodeAgentColor = Color(red: 0.608, green: 0.427, blue: 0.843)
    // Semantic adaptive colors
    static let sectionTitleColor: Color = .primary.opacity(0.4)
    static let dividerColor: Color = .primary.opacity(0.06)
    static let futureLabelColor: Color = .primary.opacity(0.15)
    static let barTrackColor: Color = .primary.opacity(0.04)
    static let secondaryLabel: Color = .primary.opacity(0.45)
    static let tertiaryLabel: Color = .primary.opacity(0.3)
    // Settings, its sticky header and both configuration sheets share the home surface.
    static let popoverBackground = Color.planSurface
}

// MARK: - Number formatting

func formatTokens(_ tokens: Int) -> String {
    if tokens >= 999_950_000 { return trimTrailingZero(String(format: "%.1f", Double(tokens) / 1_000_000_000)) + "B" }
    if tokens >= 1_000_000 { return String(format: "%.1fM", Double(tokens) / 1_000_000) }
    if tokens >= 1_000 { return String(format: "%.1fK", Double(tokens) / 1_000) }
    if tokens > 0 { return String(tokens) }
    return "0"
}

/// Cost in USD as reported by the daemon, shown in the display currency
/// (CNY when the UI language is Chinese) with the same precision steps as before.
func formatCost(_ cost: Double) -> String {
    formatCost(cost, currency: SettingsStore.shared.effectiveCurrency, rate: SettingsStore.shared.exchangeRate)
}

func formatCost(_ cost: Double, currency: SettingsStore.Currency, rate: Double) -> String {
    let amount = currency == .cny ? cost * rate : cost
    let symbol = currency.symbol
    // The "zero" cut-off is decided on the reported USD cost (not the
    // converted amount) so it does not shift with the exchange rate.
    let value = abs(amount)
    if abs(cost) < 0.05 { return "\(symbol)0" }
    if value < 10 { return String(format: "\(symbol)%.2f", amount) }
    if value < 100 { return String(format: "\(symbol)%.1f", amount) }
    return String(format: "\(symbol)%.0f", amount)
}

/// The model table needs cent precision, including for very small requests.
func formatPanelCost(_ cost: Double) -> String {
    let currency = SettingsStore.shared.effectiveCurrency
    let amount = currency == .cny ? cost * SettingsStore.shared.exchangeRate : cost
    if amount > 0 && amount < 0.01 { return "<\(currency.symbol)0.01" }
    if amount >= 100_000 { return currency.symbol + formatTokens(Int(amount)) }
    return currency.symbol + String(format: "%.2f", amount)
}

func formatPercent(_ value: Double) -> String {
    String(format: "%.1f%%", value)
}

func formatProjectName(_ path: String) -> String {
    let parts = path.split(separator: "/").map(String.init)
    return parts.last ?? path
}

/// Shorten a model id for display: claude-sonnet-4-6 → "Sonnet 4.6", GLM-5.1 → "GLM-5.1".
func shortModelName(_ id: String) -> String {
    let lower = id.lowercased()
    let type: String
    if lower.contains("opus") { type = "Opus" }
    else if lower.contains("sonnet") { type = "Sonnet" }
    else if lower.contains("haiku") { type = "Haiku" }
    else { return id }  // non-Claude (GLM, gpt, …): show as-is
    // First version number (4, 4.6, 3.5, …)
    if let m = id.range(of: #"\d+(?:[.-]\d{1,2}(?!\d))?"#, options: .regularExpression) {
        return type + " " + id[m].replacingOccurrences(of: "-", with: ".")
    }
    return type
}

func todayString(_ date: Date = Date()) -> String {
    let f = DateFormatter()
    f.locale = Locale(identifier: "en_US_POSIX")
    f.dateFormat = "yyyy-MM-dd"
    return f.string(from: date)
}

/// Locale for formatters that produce UI text (weekday / month names).
func uiLocale() -> Locale { L10n.locale }

/// `DateFormatter` for UI text. `pattern` is the fixed English layout; Chinese
/// uses the Unicode template instead because "MMMd" renders as 12月3日, which no
/// pattern spells portably. Pass `en_US_POSIX` as `locale` to force English.
func uiDateFormatter(locale: Locale = uiLocale(), pattern: String, template: String) -> DateFormatter {
    let f = DateFormatter()
    f.locale = locale
    if locale.identifier.hasPrefix("zh"), !template.isEmpty {
        f.setLocalizedDateFormatFromTemplate(template)
    } else {
        f.dateFormat = pattern
    }
    return f
}

func todayLabel(locale: Locale = uiLocale()) -> String {
    uiDateFormatter(locale: locale, pattern: "MMM d, HH:mm", template: "MMMdHm").string(from: Date())
}

func trimTrailingZero(_ value: String) -> String {
    var s = value
    if s.hasSuffix(".0") { s = String(s.dropLast(2)) }
    if let dot = s.lastIndex(of: ".") {
        let after = s.index(after: dot)
        let fraction = s[after...]
        let trimmed = fraction.replacingOccurrences(of: "0+$", with: "", options: .regularExpression)
        if trimmed.isEmpty {
            s = String(s[..<dot])
        }
    }
    return s
}
