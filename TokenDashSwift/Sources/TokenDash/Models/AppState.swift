import SwiftUI
import Combine

/// Central observable state shared across all views.
/// Use `.shared` singleton to ensure App, AppDelegate, and BadgeUpdater all
/// reference the same instance — SwiftUI @State holds a class reference, so
/// changes propagate correctly.
@Observable class AppState {
    static let shared = AppState()

    // Connection
    var daemonPort: Int = 3456
    var isDaemonReady = false
    var errorMessage: String?

    // Badge
    var badgeImage: NSImage?
    var badgeAccessibilityLabel = L10n.t(.badgeLoading)

    // Popover data
    var isLoading = true
    var isRefreshing = false
    var lastUpdatedAt: Date?
    /// Includes the warm-up render, which must not advance the automatic refresh throttle.
    var usageUpdatedAt: Date?
    var cacheRate: Double = 0
    var todaySummary: TodaySummary?
    var hourlyData: [TimeBucket] = []
    /// 1-minute buckets for the realtime 15M tab, refreshed once a minute
    /// while the popover is open. Separate from the 5-minute history base.
    var realtimeBuckets: [TimeBucket] = []
    var pulseSamples: [TokenPulseSample] = TokenPulseHistoryStore.shared.load()
    var projects: [ProjectRow] = []
    var models: [ModelRow] = []
    var trend: [TrendPoint] = []
    var quotas: [QuotaSnapshot] = []
    var quotaDisplayTime = Date()
    enum QuotaLoadState { case loading, loaded, failed }
    var quotaLoadState: QuotaLoadState = .loading

    // Settings
    var isLaunchAtLoginEnabled = false

    // Navigation
    var showSettings = false
    var codexResetFocus: CodexResetKind?

    /// Lets the credential sheet trigger an immediate quota refresh after saving.
    @ObservationIgnored weak var badgeUpdater: BadgeUpdater?

    // Version
    var appVersion: String = {
        Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "dev"
    }()
}
