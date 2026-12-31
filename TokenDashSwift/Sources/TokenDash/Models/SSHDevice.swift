import Foundation

struct SSHDevice: Decodable, Identifiable {
    let host: String
    let enabled: Bool
    let lastSync: String?
    let tokens: Int
    let error: String?
    var id: String { host }

    static func decode(_ data: Data, status: Int?) throws -> [SSHDevice] {
        struct Response: Decodable { let devices: [SSHDevice] }
        struct Failure: Decodable { let error: String }
        guard status == 200 else {
            let code = try? JSONDecoder().decode(Failure.self, from: data).error
            throw SSHDeviceError(code)
        }
        return try JSONDecoder().decode(Response.self, from: data).devices
    }
}

/// Only render known error codes, never raw output from SSH or the local service.
struct SSHDeviceError: Error {
    let message: L10n.Key

    init(_ code: String?) {
        switch code {
        case "invalid_host": message = .sshInvalidHost
        case "duplicate": message = .sshDuplicate
        case "limit": message = .sshLimit
        case "connection": message = .sshConnection
        case "python": message = .sshPython
        case "untrusted": message = .sshUntrusted
        case "auth": message = .sshAuth
        case "timeout": message = .sshTimeout
        case "too_large": message = .sshTooLarge
        case "invalid_data": message = .sshInvalidData
        case "no_usage": message = .sshNoUsage
        case "busy": message = .sshBusy
        case "missing": message = .sshMissing
        case "storage": message = .sshStorage
        default: message = .sshUpdateError
        }
    }
}

enum SSHDeviceAction: Equatable {
    case list, add(String), sync(String), toggle(String, Bool), remove(String)

    var host: String? {
        switch self {
        case .list: return nil
        case .add(let host), .sync(let host), .toggle(let host, _), .remove(let host): return host
        }
    }

    func request(baseURL: String) throws -> URLRequest {
        struct Payload: Encodable { let host: String; let enabled: Bool? }
        let method: String
        var enabled: Bool?
        var path = "/settings/ssh-devices"
        switch self {
        case .list: method = "GET"
        case .add: method = "POST"
        case .sync: method = "POST"; path += "/sync"
        case .toggle(_, let value): method = "PUT"; enabled = value
        case .remove: method = "DELETE"
        }
        guard let url = URL(string: baseURL + path) else { throw APIClientError.invalidURL }
        // A connection and first sync can run for a full minute on the daemon.
        var request = URLRequest(url: url, timeoutInterval: method == "POST" ? 75 : 10)
        request.httpMethod = method
        if let host {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONEncoder().encode(Payload(host: host, enabled: enabled))
        }
        return request
    }
}
