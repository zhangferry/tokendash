import Foundation

enum CodexResetKind: String, Hashable {
    case expiry, advance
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

func codexResetDate(_ iso: String) -> Date? {
    try? Date(iso, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: iso.contains(".")))
}

struct CodexResets: Codable {
    var announcement: CodexResetAnnouncement?
    var availableCount: Int?
    var credits: [CodexResetCredit]?

    /// The panel and notifications share one deadline, including all credits expiring together.
    func active(at now: Date) -> Self {
        var current = self
        if (announcement?.deadline ?? .distantPast) <= now {
            current.announcement = nil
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
