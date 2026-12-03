import Foundation

/// Tracks source health separately from valid empty usage responses.
struct UsageFetchStatus {
    private(set) var successes = 0
    private(set) var failedSources: Set<String> = []

    mutating func succeeded() { successes += 1 }
    mutating func failed(_ source: String) { failedSources.insert(source) }

    var warning: String? {
        guard !failedSources.isEmpty else { return nil }
        return L10n.t(.partialUsage, failedSources.sorted().joined(separator: ", "))
    }

    func requireSuccess(sourceCount: Int) throws {
        if sourceCount > 0 && successes == 0 {
            throw NSError(domain: "TokenDash", code: 1,
                          userInfo: [NSLocalizedDescriptionKey: L10n.t(.unableToFetchUsage)])
        }
    }
}
