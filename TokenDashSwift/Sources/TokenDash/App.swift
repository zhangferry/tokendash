import SwiftUI
import ServiceManagement
import AppKit
@preconcurrency import UserNotifications

/// Pure AppKit entry point.
///
/// TokenDash is a menu-bar-only app (LSUIElement): every piece of UI is owned by
/// `AppDelegate` (NSStatusItem + NSPanel hosting SwiftUI views), so there is
/// nothing for a SwiftUI `Scene` to show. The previous `Settings { EmptyView() }`
/// placeholder scene was not inert — macOS (Sonoma+) treats a Settings-only app
/// as "the Settings window is the main window" and opened a blank untitled
/// window on every launch and on every `open -a TokenDash` reopen. Going through
/// `NSApplication` directly means no scene graph, hence no stray window.
@main
enum TokenDashMain {
    static func main() {
        let app = NSApplication.shared
        let delegate = AppDelegate()
        app.delegate = delegate
        withExtendedLifetime(delegate) {
            app.run()
        }
    }
}

// MARK: - Arrowless popover panel

final class PopoverPanel: NSPanel {
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }
}

// MARK: - AppDelegate: full menu bar lifecycle

class AppDelegate: NSObject, NSApplicationDelegate {
    var statusItem: NSStatusItem!
    var panel: PopoverPanel!
    var hosting: NSHostingController<AnyView>!
    let state = AppState.shared
    var daemonManager: DaemonManager?
    var badgeUpdater: BadgeUpdater?
    private var badgePollTimer: Timer?
    private var daemonHealthTimer: Timer?
    private var outsideClickMonitor: Any?
    private var languageObserver: NSObjectProtocol?

    func applicationDidFinishLaunching(_ notification: Notification) {
        // Hide from Dock — menu bar only
        NSApp.setActivationPolicy(.accessory)
        installMainMenu()

        // ── Status Item ──
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        let initialBadge = BadgeUpdater.renderBadgeImage(title: "0K")
        state.badgeImage = initialBadge
        lastBadgeImage = initialBadge
        statusItem.button?.image = initialBadge
        statusItem.button?.imagePosition = .imageOnly
        statusItem.button?.title = ""
        statusItem.button?.toolTip = L10n.t(.loadingUsageTooltip)
        statusItem.button?.target = self
        statusItem.button?.action = #selector(togglePopover)
        statusItem.button?.sendAction(on: [.leftMouseUp, .rightMouseUp])

        // ── Popover Window (arrowless, native shadow) ──
        state.isLaunchAtLoginEnabled = SMAppService.mainApp.status == .enabled
        let rootView = AnyView(PopoverView { [weak self] height in
            self?.resizeVisiblePanel(to: height)
        }.environment(state))
        hosting = NSHostingController(rootView: rootView)
        // AppKit owns the frame, including the screen-height cap.
        hosting.sizingOptions = []

        panel = PopoverPanel(
            contentRect: NSRect(origin: .zero, size: PopoverView.panelSize),
            styleMask: [.borderless],
            backing: .buffered,
            defer: false
        )
        panel.animationBehavior = .default
        panel.backgroundColor = .clear
        panel.hasShadow = true
        panel.hidesOnDeactivate = false
        panel.isReleasedWhenClosed = false
        panel.level = .floating
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        panel.contentViewController = hosting
        if NotificationService.shared.isBundled {
            UNUserNotificationCenter.current().delegate = self
        }

        // ── Daemon + Badge ──
        let manager = DaemonManager()
        self.daemonManager = manager

        let updater = BadgeUpdater(state: state)
        self.badgeUpdater = updater
        state.badgeUpdater = updater

        badgePollTimer = Timer.scheduledTimer(withTimeInterval: 1.0, repeats: true) { [weak self] _ in
            DispatchQueue.main.async {
                self?.syncBadgeFromState()
            }
        }

        // Health monitor: if the daemon dies (crash, OOM kill, macOS sleep
        // reclaim), restart it automatically so the popover never gets stuck
        // on "Unable to fetch data". Cheap liveness check — no spawn if alive.
        daemonHealthTimer = Timer.scheduledTimer(withTimeInterval: 30.0, repeats: true) { [weak self] _ in
            self?.checkDaemonHealth()
        }

        // Power awareness: suspend the refresh state machine on sleep / low power
        // so the menu bar stops polling entirely while the system is idle.
        let ws = NSWorkspace.shared.notificationCenter
        ws.addObserver(self, selector: #selector(systemWillSleep),
                       name: NSWorkspace.willSleepNotification, object: nil)
        ws.addObserver(self, selector: #selector(systemDidWake),
                       name: NSWorkspace.didWakeNotification, object: nil)
        NotificationCenter.default.addObserver(
            self, selector: #selector(powerStateChanged),
            name: Notification.Name.NSProcessInfoPowerStateDidChange, object: nil)

        // AppKit builds the main menu once; re-install it when the UI language
        // changes so the Edit menu titles follow.
        languageObserver = NotificationCenter.default.addObserver(
            forName: SettingsStore.languageDidChangeNotification, object: nil, queue: .main
        ) { [weak self] _ in
            self?.installMainMenu()
        }
        // Let AppKit finish installing the status item and panel before any
        // startup service work begins, so the very first click is responsive.
        DispatchQueue.main.async {
            if SettingsStore.shared.lowQuotaNotificationsEnabled || SettingsStore.shared.codexResetAlertsEnabled {
                NotificationService.shared.requestAuthorization()
            }
            UpdaterController.shared.start()

            Task { @MainActor in
                await self.startDaemonWithRetry()
                // Explicit local preview. Login, Finder and normal launches stay menu-only.
                if CommandLine.arguments.contains("--show-popover"), !self.panel.isVisible {
                    self.togglePopover()
                }
            }
        }
    }

    /// Spawn (or reattach to) the daemon with a few retries. If every attempt
    /// fails, the 30s health monitor keeps trying in the background.
    @MainActor private func startDaemonWithRetry(maxAttempts: Int = 3) async {
        guard let manager = daemonManager else { return }
        for attempt in 1...maxAttempts {
            do {
                NSLog("[TokenDash] Starting daemon (attempt \(attempt)/\(maxAttempts))...")
                let port = try await manager.startDaemon()
                NSLog("[TokenDash] Daemon ready on port \(port)")
                badgeUpdater?.start(port: port)
                NSLog("[TokenDash] BadgeUpdater started")
                return
            } catch {
                NSLog("[TokenDash] Daemon start attempt \(attempt) failed: \(error.localizedDescription)")
                state.isDaemonReady = false
                if attempt < maxAttempts {
                    try? await Task.sleep(nanoseconds: 2_000_000_000)
                } else {
                    state.errorMessage = error.localizedDescription
                }
            }
        }
    }

    /// Periodic liveness check. Restarts the daemon if it has died and
    /// hot-switches the BadgeUpdater to the new port so the popover recovers
    /// without an app restart.
    func checkDaemonHealth() {
        guard daemonManager != nil else { return }
        Task { @MainActor in
            guard let manager = daemonManager else { return }
            // Trust a live process handle / pid-file FIRST. A port-probe timeout
            // during daemon warm-up (JSONL parsing blocks the Node event loop) is
            // NOT a death signal — probing in that window spawned duplicate
            // daemons on the health-check cadence (8 ghosts across 3456-3463),
            // each one switching the app onto a still-warming daemon with empty
            // caches (the empty-popover bug). Only probe + restart when the
            // process is actually gone.
            if manager.isAlive() { return }
            if await manager.isAliveViaProbe() { return }
            NSLog("[TokenDash] Health check: daemon not responding — restarting")
            state.isDaemonReady = false
            do {
                let port = try await manager.startDaemon()
                badgeUpdater?.updatePort(port)
                NSLog("[TokenDash] Daemon restarted on port \(port)")
            } catch {
                NSLog("[TokenDash] Daemon restart failed: \(error.localizedDescription)")
                state.errorMessage = error.localizedDescription
            }
        }
    }

    // MARK: - Power state → refresh mode

    @objc private func systemWillSleep() {
        setBadgeMode(.suspended)
    }

    @objc private func systemDidWake() {
        // Wake up with popover hidden → dormant. (If the popover was open when
        // sleeping, the user will click again and togglePopover flips to active.)
        setBadgeMode(.dormant)
    }

    @objc private func powerStateChanged() {
        if ProcessInfo.processInfo.isLowPowerModeEnabled {
            setBadgeMode(.suspended)
        }
        // Exiting low-power mode does not auto-resume; the next popover toggle
        // or sleep/wake cycle restarts the appropriate mode.
    }

    func applicationWillTerminate(_ notification: Notification) {
        if let languageObserver {
            NotificationCenter.default.removeObserver(languageObserver)
        }
        stopOutsideClickMonitor()
        badgePollTimer?.invalidate()
        daemonHealthTimer?.invalidate()
        badgeUpdater?.stop()
        daemonManager?.stopDaemon()
    }

    /// Re-launching an already running app (`open -a TokenDash`, Finder
    /// double-click) must not surface any window — the menu bar icon is the
    /// only entry point. Returning false stops AppKit from re-showing windows.
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        false
    }

    /// Minimal main menu. Without the SwiftUI App lifecycle there is no default
    /// menu, and the text fields (API key sheet, settings card) depend on these
    /// key equivalents for cut/copy/paste/select-all. Deliberately no
    /// "Settings…" item: settings live inside the popover. Re-runnable: called
    /// again whenever the UI language changes.
    func installMainMenu() {
        let mainMenu = NSMenu()

        let appMenuItem = NSMenuItem()
        let appMenu = NSMenu()
        appMenu.addItem(withTitle: L10n.t(.quitTokenDash),
                        action: #selector(NSApplication.terminate(_:)),
                        keyEquivalent: "q")
        appMenuItem.submenu = appMenu
        mainMenu.addItem(appMenuItem)

        let editMenuItem = NSMenuItem()
        let editMenu = NSMenu(title: L10n.t(.editMenu))
        editMenu.addItem(withTitle: L10n.t(.cut), action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        editMenu.addItem(withTitle: L10n.t(.copyAction), action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        editMenu.addItem(withTitle: L10n.t(.paste), action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        editMenu.addItem(withTitle: L10n.t(.selectAll), action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        editMenuItem.submenu = editMenu
        mainMenu.addItem(editMenuItem)

        NSApp.mainMenu = mainMenu
    }

    // MARK: - Panel toggle

    /// Bridges a nonisolated AppKit/selector context to the @MainActor
    /// BadgeUpdater.setMode. AppKit invokes togglePopover/hidePopover and the
    /// power-state @objc callbacks off the actor, so hop onto MainActor here.
    private func setBadgeMode(_ mode: BadgeUpdater.RefreshMode) {
        Task { @MainActor in badgeUpdater?.setMode(mode) }
    }

    private func menuFrame(height: CGFloat) -> NSRect? {
        guard let button = statusItem.button, let window = button.window,
              let screen = window.screen ?? NSScreen.main else { return nil }
        let anchor = window.convertToScreen(button.convert(button.bounds, to: nil))
        return PanelLayout.frame(height: height, anchor: anchor, visible: screen.visibleFrame)
    }

    private func resizeVisiblePanel(to preferredHeight: CGFloat) {
        guard let panel, panel.isVisible, let frame = menuFrame(height: preferredHeight),
              panel.frame != frame else { return }
        if NSWorkspace.shared.accessibilityDisplayShouldReduceMotion {
            panel.setFrame(frame, display: true)
        } else {
            NSAnimationContext.runAnimationGroup { context in
                context.duration = 0.18
                panel.animator().setFrame(frame, display: true)
            }
        }
    }

    func applicationDidChangeScreenParameters(_ notification: Notification) {
        resizeVisiblePanel(to: PanelLayout(state: state).height)
    }

    @objc private func togglePopover() {
        if panel.isVisible {
            hidePopover()
        } else {
            guard let frame = menuFrame(height: PanelLayout(state: state).height) else { return }
            panel.setFrame(frame, display: true)
            panel.orderFrontRegardless()
            panel.makeKey()
            startOutsideClickMonitor()
            setBadgeMode(.active)
        }
    }

    private func hidePopover() {
        panel.orderOut(nil)
        stopOutsideClickMonitor()
        setBadgeMode(.dormant)
    }

    private func startOutsideClickMonitor() {
        stopOutsideClickMonitor()
        DispatchQueue.main.async { [weak self] in
            guard let self, self.panel.isVisible else { return }
            self.outsideClickMonitor = NSEvent.addGlobalMonitorForEvents(
                matching: [.leftMouseDown, .rightMouseDown]
            ) { [weak self] _ in
                DispatchQueue.main.async {
                    self?.hidePopover()
                }
            }
        }
    }

    private func stopOutsideClickMonitor() {
        guard let outsideClickMonitor else { return }
        NSEvent.removeMonitor(outsideClickMonitor)
        self.outsideClickMonitor = nil
    }

    // MARK: - Badge sync (timer-based, always reliable)

    private var lastBadgeImage: NSImage?

    private func syncBadgeFromState() {
        let newImage = state.badgeImage
        if newImage !== lastBadgeImage {
            lastBadgeImage = newImage
            if let image = newImage {
                statusItem.button?.image = image
                statusItem.button?.imagePosition = .imageOnly
                statusItem.button?.title = ""
            }
        }
        statusItem.button?.toolTip = state.tooltipText
    }
}

extension AppDelegate: UNUserNotificationCenterDelegate {
    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter,
                                             willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
        guard notification.request.content.userInfo["codexReset"] != nil,
              await MainActor.run(body: { SettingsStore.shared.codexResetAlertsEnabled }) else { return [] }
        return [.banner, .list, .sound]
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter,
                                             didReceive response: UNNotificationResponse) async {
        guard response.actionIdentifier == UNNotificationDefaultActionIdentifier,
              let raw = response.notification.request.content.userInfo["codexReset"] as? String,
              let kind = CodexResetKind(rawValue: raw) else { return }
        await MainActor.run {
            guard SettingsStore.shared.codexResetAlertsEnabled else { return }
            state.showSettings = false
            state.codexResetFocus = kind
            if panel.isVisible {
                panel.orderFrontRegardless()
                panel.makeKey()
            } else {
                togglePopover()
            }
        }
    }
}
