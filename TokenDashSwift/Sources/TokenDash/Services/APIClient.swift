import Foundation

/// Bucket granularity for the daemon blocks API.
enum BlocksGranularity: String {
    case hour, fifteenMin = "15m", fiveMin = "5m", oneMin = "1m"
}

/// Test seam — BadgeUpdater depends on this protocol so unit tests can inject
/// a counting mock instead of the real HTTP client.
protocol APIClientProtocol {
    func getAgents() async throws -> AgentsResponse
    func getDaily(agent: String, refresh: Bool) async throws -> DailyResponse
    func getBlocks(agent: String, refresh: Bool, granularity: BlocksGranularity) async throws -> BlocksResponse
    func getProjects(agent: String, refresh: Bool) async throws -> ProjectsResponse
    func getQuota(refresh: Bool) async throws -> QuotaResponse
    func getSettings() async throws -> AppSettingsResponse
    /// Persist the shared language so the web dashboard / other desktop builds agree.
    func updateLanguage(_ tag: String) async throws
}

extension APIClientProtocol {
    func updateLanguage(_ tag: String) async throws {}
    /// Test doubles don't care about billing settings; the real client overrides.
    func getSettings() async throws -> AppSettingsResponse {
        AppSettingsResponse(codex: CodexSettingsResponse(officialDataPaths: [], environmentDataPaths: [],
                                                        customDataPaths: [], resolvedDataPaths: []),
                            billing: nil)
    }
}

/// Lightweight HTTP client for the local TokenDash API.
actor APIClient: APIClientProtocol {
    static let expectedPackageName = "@zhangferry-dev/tokendash"
    private let baseURL: String

    init(port: Int) {
        self.baseURL = "http://127.0.0.1:\(port)/api"
    }

    func getAgents() async throws -> AgentsResponse {
        try await fetch("/agents")
    }

    func getAppInfo() async throws -> AppInfoResponse {
        try await fetch("/app-info")
    }

    func getAppInfo(timeout: TimeInterval) async throws -> AppInfoResponse {
        try await fetch("/app-info", timeout: timeout)
    }

    func getDaily(agent: String, refresh: Bool = false) async throws -> DailyResponse {
        try await fetch("/daily?agent=\(agent)\(refreshQuery(refresh))")
    }

    func getBlocks(agent: String, refresh: Bool = false, granularity: BlocksGranularity = .hour) async throws -> BlocksResponse {
        try await fetch("/blocks?agent=\(agent)&granularity=\(granularity.rawValue)\(refreshQuery(refresh))")
    }

    func getProjects(agent: String, refresh: Bool = false) async throws -> ProjectsResponse {
        try await fetch("/projects?agent=\(agent)\(refreshQuery(refresh))")
    }

    func getQuota(refresh: Bool = false) async throws -> QuotaResponse {
        try await fetch("/quota\(refresh ? "?refresh=1" : "")")
    }

    func getSettings() async throws -> AppSettingsResponse {
        try await fetch("/settings")
    }

    func sshAliases() async throws -> [String] {
        struct Response: Decodable { let aliases: [String] }
        let response: Response = try await fetch("/settings/ssh-devices/aliases", timeout: 5)
        return response.aliases
    }

    func sshDevices(_ action: SSHDeviceAction) async throws -> [SSHDevice] {
        let request = try action.request(baseURL: baseURL)
        let (data, response) = try await URLSession.shared.data(for: request)
        return try SSHDevice.decode(data, status: (response as? HTTPURLResponse)?.statusCode)
    }

    func updateCodexDataPaths(_ paths: [String]) async throws -> AppSettingsResponse {
        guard let url = URL(string: baseURL + "/settings/codex-data-paths") else {
            throw APIClientError.invalidURL
        }

        var request = URLRequest(url: url)
        request.httpMethod = "PUT"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(CodexDataPathsRequest(paths: paths))

        let (data, response) = try await URLSession.shared.data(for: request)
        let statusCode = (response as? HTTPURLResponse)?.statusCode ?? -1
        guard statusCode == 200 else {
            throw APIClientError.httpError(statusCode)
        }
        return try JSONDecoder().decode(AppSettingsResponse.self, from: data)
    }

    func updateLanguage(_ tag: String) async throws {
        guard let url = URL(string: baseURL + "/settings/language") else {
            throw APIClientError.invalidURL
        }
        var request = URLRequest(url: url)
        request.httpMethod = "PUT"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(["language": tag])
        let (_, response) = try await URLSession.shared.data(for: request)
        let statusCode = (response as? HTTPURLResponse)?.statusCode ?? -1
        guard statusCode == 200 else { throw APIClientError.httpError(statusCode) }
    }

    func validateCredential(provider: String, apiKey: String) async throws -> QuotaCredentialValidationResponse {
        guard let url = URL(string: baseURL + "/quota/validate") else {
            throw APIClientError.invalidURL
        }

        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(
            CredentialValidationRequest(provider: provider, apiKey: apiKey)
        )

        let (data, response) = try await URLSession.shared.data(for: request)
        let statusCode = (response as? HTTPURLResponse)?.statusCode ?? -1
        guard statusCode == 200 || statusCode == 422 else {
            throw APIClientError.httpError(statusCode)
        }
        return try JSONDecoder().decode(QuotaCredentialValidationResponse.self, from: data)
    }

    /// Health check — returns true if the API is responding.
    func healthCheck() async -> Bool {
        do {
            _ = try await getAgents()
            return true
        } catch {
            return false
        }
    }

    // MARK: - Private

    private func fetch<T: Decodable>(_ path: String, timeout: TimeInterval? = nil) async throws -> T {
        guard let url = URL(string: baseURL + path) else {
            throw APIClientError.invalidURL
        }
        let request: URLRequest
        if let timeout {
            request = URLRequest(url: url, timeoutInterval: timeout)
        } else {
            request = URLRequest(url: url)
        }
        let t0 = CFAbsoluteTimeGetCurrent()
        let (data, response) = try await URLSession.shared.data(for: request)
        let t1 = CFAbsoluteTimeGetCurrent()
        let http = response as? HTTPURLResponse
        guard http?.statusCode == 200 else {
            throw APIClientError.httpError(http?.statusCode ?? -1)
        }
        let result = try JSONDecoder().decode(T.self, from: data)
        let t2 = CFAbsoluteTimeGetCurrent()
        NSLog("[TokenDash] fetch \(path): network=\(String(format: "%.0f", (t1-t0)*1000))ms decode=\(String(format: "%.0f", (t2-t1)*1000))ms size=\(data.count)B")
        return result
    }

    private func refreshQuery(_ refresh: Bool) -> String {
        refresh ? "&refresh=1" : ""
    }
}

private struct CredentialValidationRequest: Encodable {
    let provider: String
    let apiKey: String
}

enum APIClientError: LocalizedError {
    case invalidURL
    case httpError(Int)

    var errorDescription: String? {
        switch self {
        case .invalidURL: return L10n.t(.invalidApiUrl)
        case .httpError(let code): return L10n.t(.httpError, code)
        }
    }
}
