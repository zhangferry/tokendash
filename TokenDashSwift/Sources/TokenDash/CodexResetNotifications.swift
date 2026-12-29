import Foundation

/// Group new events from one successful account read into a single banner.
/// Only opaque event IDs and their relevance deadlines are kept across launches.
struct CodexResetNotifications {
    struct Notice {
        let focus: CodexResetKind
        let title: String
        let body: String
        let deadlines: [String: Date]
    }

    let defaults: UserDefaults
    private let historyKey = "notifications.codexResets.v1"

    private func history(at now: Date) -> [String: Date] {
        let sent = defaults.dictionary(forKey: historyKey) as? [String: Date] ?? [:]
        return sent.filter { $0.value > now }
    }

    func delivered(_ notice: Notice, at now: Date) {
        let sent = history(at: now).merging(notice.deadlines, uniquingKeysWith: max)
        defaults.set(sent, forKey: historyKey)
    }

    func pending(_ snapshot: QuotaSnapshot, enabled: Bool,
                 at now: Date, language: AppLanguage) -> Notice? {
        guard enabled, snapshot.provider == "codex", snapshot.status.state == "ok",
              snapshot.freshness == "live" || snapshot.freshness == "cached",
              let fetched = codexResetDate(snapshot.fetchedAt), abs(now.timeIntervalSince(fetched)) < 120,
              let data = snapshot.codexResets?.active(at: now) else { return nil }
        let sent = history(at: now)
        let zh = language == .zhHans
        var deadlines = [String: Date]()
        var messages = [(kind: CodexResetKind, title: String, body: String)]()

        // Prioritize a time-limited credit when the user clicks a combined alert.
        for credit in data.credits ?? [] {
            let key = "expiry.\(credit.id)"
            if sent[key] == nil, let date = credit.deadline {
                deadlines[key] = date
            }
        }
        if let first = deadlines.values.min() {
            let formatter = uiDateFormatter(locale: Locale(identifier: language.localeIdentifier),
                                            pattern: "MMM d, HH:mm", template: "MMMdHm")
            let date = formatter.string(from: first)
            let text = zh ? "重置券将于 \(date) 到期。" : "Reset credit expires on \(date)."
            messages.append((.expiry, zh ? "Codex 重置券即将到期" : "Codex reset credit expiring", text))
        }
        if let announcement = data.announcement,
           sent["advance.\(announcement.id)"] == nil, let date = announcement.deadline {
            deadlines["advance.\(announcement.id)"] = date
            let time = compactDuration(minutes: Int(date.timeIntervalSince(now) / 60), includeHoursAfterDays: true)
            messages.append((.advance, zh ? "Codex 额外重置预告" : "Upcoming Codex reset",
                             zh ? "预计 \(time) 后额外重置。"
                                : "Extra reset in \(time)."))
        }
        guard let first = messages.first else { return nil }
        let title = messages.count == 1 ? first.title : (zh ? "Codex 重置提醒" : "Codex reset updates")
        let body = messages.map(\.body).joined(separator: "\n")
        return Notice(focus: first.kind, title: title, body: body, deadlines: deadlines)
    }
}
