import SwiftUI
import XCTest
@testable import TokenDash

final class SSHDeviceTests: XCTestCase {
    private let base = "http://127.0.0.1:3456/api"
    private let studio = SSHDevice(host: "Mac-Studio", enabled: true, lastSync: "2026-12-31T01:00:00.000Z",
                                   tokens: 128_600_000, error: nil)
    private let dev = SSHDevice(host: "dev-server", enabled: true, lastSync: "2026-12-31T00:58:00Z",
                                tokens: 56_200_000, error: nil)

    func testActionsUseLocalJSONAndAllowEnoughTimeForSync() throws {
        let list = try SSHDeviceAction.list.request(baseURL: base)
        XCTAssertEqual(list.httpMethod, "GET")
        XCTAssertEqual(list.url?.absoluteString, base + "/settings/ssh-devices")
        XCTAssertNil(list.httpBody)
        let host = "dev@work-box"
        let cases: [(SSHDeviceAction, String, String, Bool?)] = [
            (.add(host), "POST", "", nil), (.sync(host), "POST", "/sync", nil),
            (.toggle(host, false), "PUT", "", false), (.toggle(host, true), "PUT", "", true),
            (.remove(host), "DELETE", "", nil),
        ]
        for (action, method, suffix, enabled) in cases {
            let request = try action.request(baseURL: base)
            XCTAssertEqual(request.url?.absoluteString, base + "/settings/ssh-devices" + suffix)
            XCTAssertEqual(request.httpMethod, method)
            XCTAssertEqual(request.value(forHTTPHeaderField: "Content-Type"), "application/json")
            let payload = try XCTUnwrap(try JSONSerialization.jsonObject(with: XCTUnwrap(request.httpBody)) as? [String: Any])
            XCTAssertEqual(payload["host"] as? String, host)
            XCTAssertEqual(payload["enabled"] as? Bool, enabled)
            XCTAssertEqual(payload.count, enabled == nil ? 1 : 2)
            if method == "POST" { XCTAssertGreaterThan(request.timeoutInterval, 60) }
        }
    }

    func testDecodesListAndMapsOnlyKnownErrors() throws {
        let data = Data(#"{"devices":[{"host":"dev","enabled":true,"lastSync":null,"tokens":123,"agents":["claude"],"error":"untrusted"}]}"#.utf8)
        let device = try XCTUnwrap(try SSHDevice.decode(data, status: 200).first)
        XCTAssertEqual(device.host, "dev")
        XCTAssertNil(device.lastSync)
        XCTAssertEqual(device.tokens, 123)
        XCTAssertEqual(SSHDeviceError(device.error).message, .sshUntrusted)
        for (code, expected) in [("auth", L10n.Key.sshAuth), ("private SSH output", .sshUpdateError)] {
            let json = try JSONEncoder().encode(["error": code])
            XCTAssertThrowsError(try SSHDevice.decode(json, status: 422)) {
                XCTAssertEqual(($0 as? SSHDeviceError)?.message, expected)
            }
        }
    }

    func testDraftAndCachedUsageSurviveFailedSyncAndRetry() {
        var editor = SSHDeviceEditor(devices: [studio], aliases: ["mac-studio", "dev-server"], draft: " dev-server ")
        XCTAssertEqual(editor.suggestions, ["dev-server"])
        XCTAssertEqual(editor.host, dev.host)
        XCTAssertTrue(editor.begin(.add(editor.host)))
        XCTAssertFalse(editor.begin(.add(editor.host)))
        editor.failed(SSHDeviceError("connection"))
        XCTAssertEqual(editor.host, dev.host)
        XCTAssertEqual(editor.failure?.key, .sshConnection)
        XCTAssertTrue(editor.begin(.add(editor.host)))
        editor.received([studio, dev])
        XCTAssertEqual(editor.draft, "")
        XCTAssertTrue(editor.suggestions.isEmpty)
        XCTAssertTrue(editor.begin(.sync(dev.host)))
        editor.failed(SSHDeviceError("auth"))
        XCTAssertEqual(editor.failure?.action, .sync(dev.host))
        XCTAssertEqual(editor.devices?.last?.tokens, dev.tokens)
        XCTAssertEqual(editor.devices?.last?.lastSync, dev.lastSync)
        XCTAssertTrue(editor.begin(.sync(dev.host)))
        editor.received([studio, dev])
        XCTAssertNil(editor.failure)
        editor.removing = dev.host
        XCTAssertTrue(editor.begin(.remove(dev.host)))
        editor.received([studio])
        XCTAssertNil(editor.removing)
        XCTAssertEqual(editor.suggestions, ["dev-server"])
    }

    func testAliasSuggestionsFilterAsYouTypeAndLeaveManualAddressesAlone() {
        var editor = SSHDeviceEditor(devices: [studio], aliases: ["mac-studio", "work-box", "dev-server"])
        XCTAssertEqual(editor.suggestions, ["work-box", "dev-server"])
        editor.draft = "  BOX"
        XCTAssertEqual(editor.suggestions, ["work-box"])
        editor.draft = editor.suggestions[0]
        XCTAssertNil(editor.pending)
        XCTAssertEqual(editor.host, "work-box")
        editor.draft = "dev@other-host"
        XCTAssertTrue(editor.suggestions.isEmpty)
        XCTAssertEqual(editor.host, "dev@other-host")
        XCTAssertTrue(editor.begin(.add(studio.host)))
        editor.failed(SSHDeviceError("duplicate"))
        XCTAssertNil(editor.rowError(for: studio.host))
    }

    @MainActor func testNativeSSHSheetFitsSettingsWidthAndExpandsAfterLoading() async throws {
        _ = NSApplication.shared
        func deviceList(in view: NSView) -> NSScrollView? {
            if let scroll = view as? NSScrollView { return scroll }
            return view.subviews.lazy.compactMap(deviceList).first
        }

        let paused = SSHDevice(host: dev.host, enabled: false, lastSync: dev.lastSync, tokens: dev.tokens, error: nil)
        let failed = SSHDevice(host: dev.host, enabled: true, lastSync: dev.lastSync, tokens: dev.tokens, error: "auth")
        let longList = (1...8).map { SSHDevice(host: "dev-server-\($0)", enabled: true, lastSync: nil, tokens: 0, error: "connection") }
        let cases: [(String, SSHDeviceEditor)] = [
            ("single", SSHDeviceEditor(devices: [studio], aliases: ["work-box"])),
            ("devices", SSHDeviceEditor(devices: [studio, dev], aliases: ["work-box"])),
            ("error", SSHDeviceEditor(devices: [studio, failed], aliases: ["work-box"], draft: "work-box")),
            ("add-error", SSHDeviceEditor(devices: [failed], draft: "work-box", failure: (.add("work-box"), .sshAuth))),
            ("empty", SSHDeviceEditor(devices: [])),
            ("remove", SSHDeviceEditor(devices: [studio, paused], removing: dev.host)),
            ("scroll", SSHDeviceEditor(devices: longList)),
        ]
        for language in [AppLanguage.zhHans, .english] {
            let state = AppState()
            let loading = NSHostingView(rootView: SSHDevicesSheet(language: language).environment(state)).fittingSize
            for (name, editor) in cases {
                let content = SSHDevicesSheet(language: language, editor: editor).environment(state)
                let controller = NSHostingController(rootView: content)
                // macOS may reuse the initial proposal when the request completes.
                // Measuring only fittingSize missed the collapsed, 6 pt device list.
                let size = controller.sizeThatFits(in: loading)
                let host = controller.view
                XCTAssertEqual(size.height, host.fittingSize.height, accuracy: 1, "\(name) / \(language.webTag)")
                XCTAssertGreaterThan(size.height, loading.height, "\(name) / \(language.webTag)")
                XCTAssertEqual(size.width, 380)
                XCTAssertLessThan(size.height, 590)
                let panel = PopoverPanel(contentRect: NSRect(origin: .zero, size: size),
                                         styleMask: .borderless, backing: .buffered, defer: false)
                controller.sizingOptions = []
                panel.contentViewController = controller
                panel.setContentSize(size)
                panel.alphaValue = 0
                panel.orderFront(nil)
                defer { panel.orderOut(nil) }
                panel.layoutIfNeeded()
                host.layoutSubtreeIfNeeded()
                if editor.devices?.isEmpty == false {
                    let list = try XCTUnwrap(deviceList(in: host))
                    let document = try XCTUnwrap(list.documentView)
                    for _ in 0..<20 where document.frame.height == 0 {
                        try await Task.sleep(for: .milliseconds(10))
                    }
                    XCTAssertGreaterThan(document.frame.height, 60)
                    XCTAssertGreaterThan(list.contentSize.height, 60)
                    if name == "scroll" {
                        XCTAssertGreaterThan(document.frame.height, list.contentSize.height)
                    } else {
                        XCTAssertLessThanOrEqual(document.frame.height, list.contentSize.height + 1)
                    }
                }
                if let dir = ProcessInfo.processInfo.environment["TOKENDASH_SSH_RENDER_DIR"] {
                    let rep = try XCTUnwrap(host.bitmapImageRepForCachingDisplay(in: host.bounds))
                    host.cacheDisplay(in: host.bounds, to: rep)
                    let png = try XCTUnwrap(rep.representation(using: .png, properties: [:]))
                    let file = name + "-" + language.webTag + ".png"
                    try png.write(to: URL(fileURLWithPath: dir).appendingPathComponent(file))
                }
            }
        }
    }
}
