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
        // Allow an hour for rollout, a day for detection and a day for delivery.
        // Keep the original deadlines readable across upgrades.
        return sent.filter { key, deadline in
            let preview = key.hasPrefix("advance.") || key.hasPrefix("watch.")
            return deadline.addingTimeInterval(preview ? 49 * 3600 : 0) > now
        }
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
        if let watch = data.watch, sent["watch.\(watch.id)"] == nil, let deadline = watch.deadline {
            deadlines["watch.\(watch.id)"] = deadline
            messages.append((.plan, zh ? "Codex 额外重置提醒" : "Possible Codex reset",
                             zh ? "近期可能会重置额度，具体时间尚未确定。"
                                : "An extra reset may be coming. No time has been confirmed."))
        }
        if let recovery = data.recovery, sent["recovery.\(recovery.id)"] == nil,
           recovery.announcementId.flatMap({ sent["advance.\($0)"] }) == nil,
           recovery.watchId.flatMap({ sent["watch.\($0)"] }) == nil {
            deadlines["recovery.\(recovery.id)"] = now.addingTimeInterval(86_400)
            let before = Int(recovery.previousUsedPercent.rounded())
            let after = Int(recovery.usedPercent.rounded())
            messages.append((.plan, zh ? "Codex 周额度已重置" : "Codex weekly limit reset",
                             zh ? "本周已用额度从 \(before)% 降至 \(after)%。"
                                : "Weekly usage dropped from \(before)% to \(after)%."))
        }
        guard let first = messages.first else { return nil }
        let title = messages.count == 1 ? first.title : (zh ? "Codex 重置提醒" : "Codex reset updates")
        let body = messages.map(\.body).joined(separator: "\n")
        return Notice(focus: first.kind, title: title, body: body, deadlines: deadlines)
    }
}
