import Foundation
@preconcurrency import UserNotifications

/// Fires a local macOS notification when a Coding Plan provider crosses the
/// configured usage threshold. Dedupes per (provider, window) so a sustained
/// high-usage state doesn't spam — it only notifies on the first crossing after
/// the app launches or after the window drops back below the threshold.
@MainActor final class NotificationService {
    static let shared = NotificationService()
    private var alertedKeys = Set<String>()
    private let resets = CodexResetNotifications(defaults: .standard)
    private var resetDelivery: Task<Void, Never>?

    /// XCTest can have a bundle identifier without an application proxy.
    /// UserNotifications requires an actual .app, even to query permission.
    var isBundled: Bool { Bundle.main.bundleURL.pathExtension == "app" && Bundle.main.bundleIdentifier != nil }

    func authorizationDenied() async -> Bool {
        guard isBundled else { return false }
        let settings = await UNUserNotificationCenter.current().notificationSettings()
        return settings.authorizationStatus == .denied
    }

    /// Request notification permission (idempotent). Called once at launch.
    func requestAuthorization(completion: ((Bool) -> Void)? = nil) {
        guard isBundled else {
            completion?(false)
            return
        }

        let center = UNUserNotificationCenter.current()
        center.getNotificationSettings { settings in
            switch settings.authorizationStatus {
            case .authorized, .provisional:
                DispatchQueue.main.async {
                    completion?(true)
                    self.evaluateResets(quotas: AppState.shared.quotas)
                }
            case .notDetermined:
                center.requestAuthorization(options: [.alert, .sound]) { granted, error in
                    if let error {
                        NSLog("[TokenDash] Notification authorization failed: \(error.localizedDescription)")
                    }
                    DispatchQueue.main.async {
                        completion?(granted)
                        // A cold-start account read may have beaten the permission dialog.
                        if granted {
                            self.evaluateResets(quotas: AppState.shared.quotas)
                        }
                    }
                }
            case .denied:
                DispatchQueue.main.async { completion?(false) }
            @unknown default:
                DispatchQueue.main.async { completion?(false) }
            }
        }
    }

    /// Inspect the latest quota snapshots; notify on threshold crossings.
    func evaluate(quotas: [QuotaSnapshot]) {
        guard isBundled else { return }
        evaluateResets(quotas: quotas)
        let settings = SettingsStore.shared
        guard settings.lowQuotaNotificationsEnabled else { return }
        let threshold = Double(settings.lowQuotaThreshold)

        for quota in quotas where quota.status.state == "ok" {
            for window in quota.windows where window.isUnlimited != true {
                let key = "\(quota.provider):\(window.id)"
                if window.usedPercent >= threshold {
                    if !alertedKeys.contains(key) {
                        alertedKeys.insert(key)
                        fire(title: L10n.t(.quotaNotificationTitle, quota.displayName, Int(window.usedPercent.rounded())),
                             body: L10n.t(.quotaNotificationBody, window.label, Int(threshold)),
                             identifier: "tokendash.quota.\(key)")
                    }
                } else {
                    // Dropped back below — clear so a future re-crossing notifies again.
                    alertedKeys.remove(key)
                }
            }
        }
    }

    private func evaluateResets(quotas: [QuotaSnapshot]) {
        guard let snapshot = quotas.first(where: { $0.provider == "codex" }),
              snapshot.codexResets != nil, SettingsStore.shared.codexResetAlertsEnabled else { return }
        // Manual and automatic refreshes can overlap. Serialize the histories so
        // each subsequent read sees only successfully submitted notifications.
        let previous = resetDelivery
        resetDelivery = Task {
            await previous?.value
            let center = UNUserNotificationCenter.current()
            let authorization = await center.notificationSettings().authorizationStatus
            guard authorization == .authorized || authorization == .provisional else { return }
            let settings = SettingsStore.shared
            let now = Date()
            guard let notice = resets.pending(snapshot, enabled: settings.codexResetAlertsEnabled,
                                              at: now, language: L10n.language) else { return }
            let content = UNMutableNotificationContent()
            content.title = notice.title
            content.body = notice.body
            content.sound = .default
            content.userInfo = ["codexReset": notice.focus.rawValue]
            let request = UNNotificationRequest(identifier: "tokendash.codex.\(UUID().uuidString)",
                                                content: content, trigger: nil)
            do {
                try await center.add(request)
                resets.delivered(notice, at: now)
            } catch {
                NSLog("[TokenDash] Codex reset notification failed: \(error.localizedDescription)")
            }
        }
    }

    private func fire(title: String, body: String, identifier: String) {
        let content = UNMutableNotificationContent()
        content.title = title
        content.body = body
        content.sound = .default
        let request = UNNotificationRequest(identifier: identifier, content: content, trigger: nil)
        UNUserNotificationCenter.current().add(request) { _ in }
    }
}
