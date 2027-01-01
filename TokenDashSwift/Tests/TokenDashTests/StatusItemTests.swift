import AppKit
import XCTest
@testable import TokenDash

@MainActor
final class StatusItemTests: XCTestCase {
    func testStatusItemHasNoHoverTooltipAtLaunchOrAfterPolling() throws {
        _ = NSApplication.shared
        let app = AppDelegate()
        let previousImage = app.state.badgeImage
        let previousLabel = app.state.badgeAccessibilityLabel
        app.installStatusItem()
        defer {
            NSStatusBar.system.removeStatusItem(app.statusItem)
            app.state.badgeImage = previousImage
            app.state.badgeAccessibilityLabel = previousLabel
        }
        let button = try XCTUnwrap(app.statusItem.button)
        XCTAssertTrue(button.target === app)
        XCTAssertNotNil(button.action)
        XCTAssertNil(button.toolTip)
        XCTAssertEqual(button.accessibilityLabel(), L10n.t(.badgeLoading))
        let initialImage = try XCTUnwrap(button.image)

        app.state.badgeImage = BadgeUpdater.renderBadgeImage(title: "1.2K")
        app.state.badgeAccessibilityLabel = L10n.t(.badgeToday, "1.2K", "$1")
        app.syncBadgeFromState()
        let updatedImage = try XCTUnwrap(button.image)
        XCTAssertTrue(updatedImage !== initialImage)
        XCTAssertEqual(button.imagePosition, .imageOnly)
        XCTAssertEqual(button.accessibilityLabel(), app.state.badgeAccessibilityLabel)
        XCTAssertNil(button.toolTip)
        app.syncBadgeFromState()
        XCTAssertNil(button.toolTip)
    }
}
