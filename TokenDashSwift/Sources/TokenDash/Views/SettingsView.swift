import SwiftUI
import ServiceManagement

struct SettingsView: View {
    @Environment(AppState.self) private var state
    @Bindable var settings = SettingsStore.shared
    @Bindable var updater = UpdaterController.shared
    @State private var showCredentialSheet = false
    @State private var showCodexDataSourcesSheet = false
    @State private var notificationsDenied = false

    var body: some View {
        VStack(spacing: 0) {
            // Sticky header — stays fixed while the list scrolls below it.
            header

            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    generalCard
                    dataSourcesCard
                    codingPlansCard
                    notificationsCard
                    aboutCard
                }
                .padding(.horizontal, 16)
                .padding(.bottom, 16)
            }
        }
        .frame(width: 380)
        .background(Color.popoverBackground)
        .sheet(isPresented: $showCredentialSheet) {
            CredentialSheet()
        }
        .sheet(isPresented: $showCodexDataSourcesSheet) {
            CodexDataSourcesSheet()
        }
        .task {
            syncLaunchAtLoginStatus()
            notificationsDenied = await NotificationService.shared.authorizationDenied()
        }
    }

    // MARK: - Sticky header

    private var header: some View {
        HStack(spacing: 8) {
            Button {
                state.showSettings = false
            } label: {
                Image(systemName: "chevron.left")
                    .font(.system(size: 13, weight: .medium))
                    .foregroundStyle(.secondary)
                    .frame(width: 22, height: 22)
                    .background(Color.primary.opacity(0.05))
                    .clipShape(RoundedRectangle(cornerRadius: 6))
            }
            .buttonStyle(.plain)
            Text(L10n.t(.settings))
                .font(.system(size: 15, weight: .bold))
            Spacer()
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
        .background(Color.popoverBackground)
        .overlay(alignment: .bottom) {
            Rectangle().fill(Color.dividerColor).frame(height: 0.5)
        }
    }

    // MARK: - General (merged with Appearance)

    private var generalCard: some View {
        VStack(alignment: .leading, spacing: 0) {
            SettingsSectionHeader(title: L10n.t(.general))
            SettingsCard {
                SettingsRow(icon: "power", title: L10n.t(.launchAtLogin), showDivider: true) {
                    ThemeSwitch(isOn: Binding(
                        get: { state.isLaunchAtLoginEnabled },
                        set: { setLaunchAtLogin($0) }
                    ))
                }
                SettingsRow(icon: "arrow.clockwise", title: L10n.t(.backgroundRefresh), showDivider: true) {
                    settingsPicker(.backgroundRefresh, selection: $settings.refreshInterval, label: \.label)
                        .onChange(of: settings.refreshInterval) { _, _ in
                            state.badgeUpdater?.applyRefreshIntervalChange()
                        }
                }
                SettingsRow(icon: "circle.lefthalf.filled", title: L10n.t(.appearance), showDivider: true) {
                    settingsPicker(.appearance, selection: $settings.appearance, label: \.label)
                }
                SettingsRow(icon: "globe", title: L10n.t(.language), showDivider: false) {
                    settingsPicker(.language, selection: $settings.language, label: \.label)
                        .onChange(of: settings.language) { _, _ in
                            state.badgeUpdater?.persistLanguage()
                        }
                }
            }
        }
    }

    // MARK: - Data Sources

    private var dataSourcesCard: some View {
        VStack(alignment: .leading, spacing: 0) {
            SettingsSectionHeader(title: L10n.t(.dataSources))
            SettingsCard {
                SettingsRow(icon: "folder.badge.gearshape", title: L10n.t(.codexDataPaths)) {
                    settingsButton(.configure) { showCodexDataSourcesSheet = true }
                }
                SettingsRow(icon: "network", title: L10n.t(.sshDevices), showDivider: false) {
                    settingsButton(.configure) {
                        guard let url = dashboardURL(port: state.daemonPort, fragment: "ssh-devices") else { return }
                        NSWorkspace.shared.open(url)
                    }
                    .disabled(!state.isDaemonReady)
                    .help(state.isDaemonReady ? L10n.t(.openWebDashboard) : L10n.t(.startingService))
                }
            }
        }
    }

    // MARK: - Coding Plans (single Manage row; status lives in the main popover)

    private var codingPlansCard: some View {
        VStack(alignment: .leading, spacing: 0) {
            SettingsSectionHeader(title: L10n.t(.codingPlans))
            SettingsCard {
                SettingsRow(icon: "key.fill", title: codingPlansTitle, showDivider: false) {
                    settingsButton(.manage) { showCredentialSheet = true }
                }
            }
        }
    }

    private var codingPlansTitle: String {
        let count = state.quotas.filter { $0.status.state == "ok" }.count
        guard count > 0 else { return L10n.t(.apiCredentials) }
        return L10n.t(.apiCredentialsConnected, count)
    }

    // MARK: - Notifications

    private var notificationsCard: some View {
        let zh = L10n.language == .zhHans
        return VStack(alignment: .leading, spacing: 0) {
            SettingsSectionHeader(title: L10n.t(.notifications))
            SettingsCard {
                SettingsRow(icon: "bell.badge", title: L10n.t(.lowQuotaAlerts), showDivider: true) {
                    alertToggle($settings.lowQuotaNotificationsEnabled, title: L10n.t(.lowQuotaAlerts))
                }
                SettingsRow(icon: "percent", title: L10n.t(.alertThreshold)) {
                    Stepper("\(settings.lowQuotaThreshold)%", value: $settings.lowQuotaThreshold, in: 50...95, step: 5)
                        .font(.system(size: 11, weight: .medium))
                        .monospacedDigit()
                }
                let resets = zh ? "Codex 重置提醒" : "Codex reset alerts"
                SettingsRow(icon: "arrow.clockwise.circle", title: resets, showDivider: false) {
                    alertToggle($settings.codexResetAlertsEnabled, title: resets, requiresPermission: false)
                }
            }
            Text(zh ? "额外重置有预告时提醒，重置券到期前 24 小时提醒。"
                    : "Get notified when an extra reset is announced and 24 hours before a reset credit expires.")
                .font(.system(size: 11))
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.top, 7)
            if notificationsDenied && (settings.lowQuotaNotificationsEnabled || settings.codexResetAlertsEnabled) {
                Text(zh ? "系统通知已关闭。可在「系统设置 → 通知 → TokenDash」中允许通知。"
                        : "Allow TokenDash notifications in System Settings → Notifications.")
                    .font(.system(size: 11))
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.top, 5)
            }
        }
    }

    private func alertToggle(_ isOn: Binding<Bool>, title: String, requiresPermission: Bool = true) -> some View {
        ThemeSwitch(isOn: isOn)
            .accessibilityLabel(title)
            .onChange(of: isOn.wrappedValue) { _, enabled in
                guard enabled else { return }
                NotificationService.shared.requestAuthorization { granted in
                    notificationsDenied = !granted
                    // The Codex switch also controls the in-panel messages.
                    if !granted && requiresPermission { isOn.wrappedValue = false }
                }
            }
    }

    // MARK: - About & Updates (merged)

    private var aboutCard: some View {
        VStack(alignment: .leading, spacing: 0) {
            SettingsSectionHeader(title: L10n.t(.aboutUpdates))
            SettingsCard {
                SettingsRow(icon: "tag", title: L10n.t(.version, state.appVersion), showDivider: true) {
                    settingsButton(.checkForUpdates) { updater.checkForUpdates() }
                        .disabled(!updater.canCheckForUpdates)
                }
                SettingsRow(icon: "checkmark.circle", title: L10n.t(.autoUpdateChecks), showDivider: true) {
                    ThemeSwitch(isOn: $settings.autoCheckUpdates)
                        .onChange(of: settings.autoCheckUpdates) { _, _ in
                            UpdaterController.shared.applyAutoCheck()
                        }
                }
                linkRow(icon: "globe", title: L10n.t(.githubRepository), url: "https://github.com/zhangferry/tokendash", divider: true)
                SettingsRow(icon: "xmark.circle", title: L10n.t(.quitTokenDash), showDivider: false) {
                    settingsButton(.quit) { NSApp.terminate(nil) }
                        .foregroundStyle(.red)
                }
            }
        }
    }

    private func linkRow(icon: String, title: String, url: String, divider: Bool) -> some View {
        Button {
            if let u = URL(string: url) { NSWorkspace.shared.open(u) }
        } label: {
            HStack(spacing: 10) {
                Image(systemName: icon)
                    .font(.system(size: 12, weight: .medium))
                    .foregroundStyle(Color.accentGreen)
                    .frame(width: 18)
                Text(title)
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(.primary)
                Spacer()
                Image(systemName: "arrow.up.right")
                    .font(.system(size: 10))
                    .foregroundStyle(Color.tertiaryLabel)
            }
            .padding(.vertical, 10)
            .overlay(alignment: .bottom) {
                if divider {
                    Rectangle().fill(Color.dividerColor).frame(height: 0.5).padding(.leading, 28)
                }
            }
        }
        .buttonStyle(.plain)
    }

    // MARK: - Helpers

    @ViewBuilder
    private func settingsPicker<Value: CaseIterable & Hashable>(
        _ title: L10n.Key, selection: Binding<Value>, label: KeyPath<Value, String>
    ) -> some View {
        let picker = Picker(L10n.t(title), selection: selection) {
            ForEach(Array(Value.allCases), id: \.self) { value in
                Text(value[keyPath: label]).tag(value)
            }
        }
        .pickerStyle(.menu)
        .labelsHidden()
        .controlSize(.small)
        .frame(width: L10n.language == .zhHans ? 88 : 116, alignment: .trailing)

        if #available(macOS 26, *) {
            picker.buttonSizing(.flexible)
        } else {
            picker
        }
    }

    private func settingsButton(_ title: L10n.Key, action: @escaping () -> Void) -> some View {
        Button(L10n.t(title), action: action)
            .font(.system(size: 11, weight: .medium))
            .controlSize(.small)
    }

    private func setLaunchAtLogin(_ enabled: Bool) {
        do {
            if enabled {
                try SMAppService.mainApp.register()
            } else {
                try SMAppService.mainApp.unregister()
            }
            syncLaunchAtLoginStatus()
        } catch {
            syncLaunchAtLoginStatus()
            NSLog("[TokenDash] Failed to update launch at login: \(error.localizedDescription)")
        }
    }

    private func syncLaunchAtLoginStatus() {
        state.isLaunchAtLoginEnabled = SMAppService.mainApp.status == .enabled
    }
}
