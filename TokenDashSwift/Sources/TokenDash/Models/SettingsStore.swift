import Foundation
import SwiftUI

/// User-configurable settings, persisted to UserDefaults and observable so the
/// popover + badge updater react to changes. Singleton (mirrors AppState).
@Observable final class SettingsStore {
    static let shared = SettingsStore(defaults: .standard)

    /// How often popover detail data refreshes in the background.
    enum RefreshInterval: Double, CaseIterable, Identifiable {
        case tenMinutes = 600
        case thirtyMinutes = 1_800
        case oneHour = 3_600
        var id: Double { rawValue }
        var label: String {
            switch self {
            case .tenMinutes: return L10n.t(.refresh10Min)
            case .thirtyMinutes: return L10n.t(.refresh30Min)
            case .oneHour: return L10n.t(.refresh1Hour)
            }
        }
    }

    /// Popover appearance.
    enum Appearance: String, CaseIterable, Identifiable {
        case system, light, dark
        var id: String { rawValue }
        var label: String {
            switch self {
            case .system: return L10n.t(.appearanceSystem)
            case .light: return L10n.t(.appearanceLight)
            case .dark: return L10n.t(.appearanceDark)
            }
        }
    }

    /// Popover activity-chart time range.
    enum HourlyRange: String, CaseIterable, Identifiable {
        case oneDay, threeHours, fifteenMinutes
        var id: String { rawValue }
        var label: String {
            switch self {
            case .oneDay: return L10n.t(.hourlyRangeToday)
            case .threeHours: return L10n.t(.hourlyRange3Hours)
            case .fifteenMinutes: return L10n.t(.hourlyRange15Min)
            }
        }
        /// Compact tab label for the chart header.
        var shortLabel: String {
            switch self {
            case .oneDay: return L10n.t(.hourlyRangeTodayShort)
            case .threeHours: return L10n.t(.hourlyRange3HoursShort)
            case .fifteenMinutes: return L10n.t(.hourlyRange15MinutesShort)
            }
        }
        var bucketMinutes: Int {
            switch self {
            case .oneDay: return 60
            case .threeHours: return 15
            case .fifteenMinutes: return 1
            }
        }

        /// Maps values persisted by pre-1.9.0 builds onto the new cases so
        /// upgraded users keep a sensible default (the old 1H tab became the
        /// realtime 15M tab).
        static func migrate(_ rawValue: String) -> HourlyRange? {
            switch rawValue {
            case "today": return .oneDay
            case "oneHour": return .fifteenMinutes
            default: return HourlyRange(rawValue: rawValue)
            }
        }
    }

    var refreshInterval: RefreshInterval {
        didSet { defaults.set(refreshInterval.rawValue, forKey: Keys.refreshInterval) }
    }
    var appearance: Appearance {
        didSet { defaults.set(appearance.rawValue, forKey: Keys.appearance) }
    }
    var hourlyRange: HourlyRange {
        didSet { defaults.set(hourlyRange.rawValue, forKey: Keys.hourlyRange) }
    }
    var lowQuotaNotificationsEnabled: Bool {
        didSet { defaults.set(lowQuotaNotificationsEnabled, forKey: Keys.lowQuotaNotif) }
    }
    var lowQuotaThreshold: Int {
        didSet { defaults.set(lowQuotaThreshold, forKey: Keys.lowQuotaThreshold) }
    }
    var codexResetAlertsEnabled: Bool {
        didSet { defaults.set(codexResetAlertsEnabled, forKey: Keys.codexResetAlerts) }
    }
    var autoCheckUpdates: Bool {
        didSet { defaults.set(autoCheckUpdates, forKey: Keys.autoCheckUpdates) }
    }
    /// UI language (system / English / 简体中文). Read through `L10n.t`.
    var language: AppLanguage {
        didSet {
            defaults.set(language.rawValue, forKey: Keys.language)
            guard oldValue != language else { return }
            NotificationCenter.default.post(name: Self.languageDidChangeNotification, object: self)
        }
    }
    /// USD → CNY rate from the daemon's `billing.exchangeRate`. Not persisted;
    /// falls back to 6 until the daemon reports one.
    var exchangeRate: Double = 6

    /// Language changes are rare; AppKit's main menu is built once, so it
    /// listens for this and rebuilds.
    static let languageDidChangeNotification = Notification.Name("TokenDash.languageDidChange")

    /// Chinese users see CNY by default; the display currency follows the
    /// language (the web dashboard applies the same rule).
    var effectiveCurrency: Currency {
        language.resolved == .zhHans ? .cny : .usd
    }

    enum Currency {
        case usd, cny
        var symbol: String { self == .cny ? "¥" : "$" }
    }

    private let defaults: UserDefaults

    private enum Keys {
        static let refreshInterval = "settings.refreshInterval"
        static let appearance = "settings.appearance"
        static let lowQuotaNotif = "settings.lowQuotaNotifications"
        static let lowQuotaThreshold = "settings.lowQuotaThreshold"
        static let codexResetAlerts = "settings.codexResetAlertsEnabled"
        static let autoCheckUpdates = "settings.autoCheckUpdates"
        static let hourlyRange = "settings.hourlyRange"
        static let language = "settings.language"
    }

    init(defaults d: UserDefaults) {
        self.defaults = d
        let storedRefreshRaw = d.object(forKey: Keys.refreshInterval) as? Double
        let refreshInterval = storedRefreshRaw
            .flatMap(RefreshInterval.init(rawValue:)) ?? .oneHour
        self.refreshInterval = refreshInterval
        if storedRefreshRaw != refreshInterval.rawValue {
            d.set(refreshInterval.rawValue, forKey: Keys.refreshInterval)
        }
        let appRaw = d.string(forKey: Keys.appearance) ?? Appearance.system.rawValue
        self.appearance = Appearance(rawValue: appRaw) ?? .system
        self.hourlyRange = HourlyRange.migrate(d.string(forKey: Keys.hourlyRange) ?? "") ?? .oneDay
        self.lowQuotaNotificationsEnabled = d.object(forKey: Keys.lowQuotaNotif) as? Bool ?? true
        self.lowQuotaThreshold = d.object(forKey: Keys.lowQuotaThreshold) as? Int ?? 80
        // Respect either previous opt-out until the unified switch is changed.
        self.codexResetAlertsEnabled = d.object(forKey: Keys.codexResetAlerts) as? Bool
            ?? ((d.object(forKey: "settings.codexAdvanceNotifications") as? Bool ?? true)
                && (d.object(forKey: "settings.codexExpiryNotifications") as? Bool ?? true))
        self.autoCheckUpdates = d.object(forKey: Keys.autoCheckUpdates) as? Bool ?? true
        self.language = AppLanguage(rawValue: d.string(forKey: Keys.language) ?? "") ?? .system
    }
}
