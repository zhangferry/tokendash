import Foundation

enum CodexResetKind: String, Hashable {
    case expiry, advance, plan
}

struct CodexResetAnnouncement: Codable {
    let id: String
    let scheduledAt: String
    let sourceUrl: String
    var deadline: Date? { codexResetDate(scheduledAt) }
}

struct CodexResetCredit: Codable {
    let id: String
    let expiresAt: String?
    var deadline: Date? { expiresAt.flatMap(codexResetDate) }
}

struct CodexResetWatch: Codable {
    let id: String
    let observedAt: String
    let expiresAt: String
    var deadline: Date? { codexResetDate(expiresAt) }
}

struct CodexResetRecovery: Codable {
    let id: String
    let detectedAt: String
    let previousUsedPercent: Double
    let usedPercent: Double
    let resetsAt: String
    let announcementId: String?
    let watchId: String?

    func isActive(at now: Date) -> Bool {
        guard !id.isEmpty, let detected = codexResetDate(detectedAt),
              let end = codexResetDate(resetsAt), end > now,
              (0..<86_400).contains(now.timeIntervalSince(detected)) else { return false }
        return previousUsedPercent <= 100 && usedPercent >= 0 && previousUsedPercent - usedPercent >= 1
    }
}

func codexResetDate(_ iso: String) -> Date? {
    try? Date(iso, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: iso.contains(".")))
}

struct CodexResets: Codable {
    var announcement: CodexResetAnnouncement?
    var availableCount: Int?
    var credits: [CodexResetCredit]?
    var watch: CodexResetWatch?
    var recovery: CodexResetRecovery?

    /// The panel and notifications share one deadline, including all credits expiring together.
    func active(at now: Date) -> Self {
        var current = self
        if recovery?.isActive(at: now) != true { current.recovery = nil }
        if let announcement, (announcement.deadline ?? .distantPast) <= now
            || current.recovery?.announcementId == announcement.id {
            current.announcement = nil
        }
        if let watch, watch.id.isEmpty || current.announcement != nil || current.recovery?.watchId == watch.id
            || (codexResetDate(watch.observedAt) ?? .distantFuture) > now || (watch.deadline ?? .distantPast) <= now {
            current.watch = nil
        }
        let end = now.addingTimeInterval(24 * 3600)
        if (availableCount ?? 0) > 0, let credits,
           let next = credits.compactMap(\.deadline).filter({ $0 > now && $0 <= end }).min() {
            current.credits = credits.filter { $0.deadline == next }
        } else {
            current.credits = nil
        }
        return current
    }

    var creditDeadline: Date? { credits?.first?.deadline }

    var panelRowCount: Int { (creditDeadline == nil ? 0 : 1) + (announcement == nil ? 0 : 1) }
}

extension CodexResets {
    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        announcement = try values.decodeIfPresent(CodexResetAnnouncement.self, forKey: .announcement)
        availableCount = try values.decodeIfPresent(Int.self, forKey: .availableCount)
        credits = try values.decodeIfPresent([CodexResetCredit].self, forKey: .credits)
        // Partial notification metadata from an older daemon must not discard the plan.
        watch = try? values.decode(CodexResetWatch.self, forKey: .watch)
        recovery = try? values.decode(CodexResetRecovery.self, forKey: .recovery)
    }
}
