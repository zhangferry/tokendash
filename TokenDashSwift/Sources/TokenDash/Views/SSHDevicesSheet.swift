import SwiftUI

/// The daemon owns the list. Only replace it after a successful operation so
/// an unavailable machine keeps its last good usage and sync time on screen.
struct SSHDeviceEditor {
    var devices: [SSHDevice]?
    var aliases: [String] = []
    var draft = ""
    var removing: String?
    var pending: SSHDeviceAction?
    var failure: (action: SSHDeviceAction, key: L10n.Key)?

    var host: String { draft.trimmingCharacters(in: .whitespacesAndNewlines) }
    var suggestions: [String] {
        let saved = Set(devices?.map { $0.host.lowercased() } ?? [])
        let query = host.lowercased()
        return aliases.filter { alias in
            let name = alias.lowercased()
            return !saved.contains(name) && (query.isEmpty || name.contains(query))
        }
    }

    func rowError(for host: String) -> L10n.Key? {
        guard let failure, failure.action.host == host else { return nil }
        if case .add = failure.action { return nil }
        return failure.key
    }

    mutating func begin(_ action: SSHDeviceAction) -> Bool {
        guard pending == nil else { return false }
        failure = nil
        removing = nil
        pending = action
        return true
    }

    mutating func received(_ list: [SSHDevice]) {
        if case .add = pending { draft = "" }
        devices = list
        pending = nil
    }

    mutating func failed(_ error: Error) {
        guard let action = pending else { return }
        let key = (error as? SSHDeviceError)?.message ?? .sshUpdateError
        failure = (action, action == .list ? .sshLoadError : key)
        pending = nil
    }
}

struct SSHDevicesSheet: View {
    @Environment(AppState.self) private var state
    @Environment(\.dismiss) private var dismiss
    let language: AppLanguage
    @State var editor = SSHDeviceEditor()

    private func text(_ key: L10n.Key, _ arguments: CVarArg...) -> String {
        String(format: L10n.table(for: language)[key] ?? key.rawValue, arguments: arguments)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 15) {
            HStack {
                Text(text(.sshDevices)).font(.system(size: 15, weight: .bold))
                Spacer()
                Button(text(.done)) { dismiss() }
                    .keyboardShortcut(.cancelAction)
                    .controlSize(.small)
            }
            if let devices = editor.devices {
                VStack(alignment: .leading, spacing: 15) {
                    addDevice
                    savedDevices(devices)
                    Label(text(.sshPrivacy), systemImage: "lock")
                        .font(.system(size: 11))
                        .foregroundStyle(Color.planSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .disabled(editor.pending != nil)
            } else if editor.failure != nil {
                VStack(spacing: 10) {
                    Text(text(.sshLoadError))
                    Button(text(.retry)) { Task { await load() } }
                }
                .frame(maxWidth: .infinity, minHeight: 150)
            } else {
                ProgressView(text(.loadingSettings)).controlSize(.small)
                    .frame(maxWidth: .infinity, minHeight: 150)
            }
        }
        .padding(16)
        .frame(width: 380)
        // A sheet can propose its loading height again after the devices arrive.
        // Fit the content vertically, leaving scrolling to the capped device list.
        .fixedSize(horizontal: false, vertical: true)
        .background(Color.popoverBackground)
        .task {
            if editor.devices == nil { await load() }
        }
    }

    private var addDevice: some View {
        VStack(alignment: .leading, spacing: 7) {
            HStack(spacing: 8) {
                HStack(spacing: 0) {
                    TextField(text(.sshDestination), text: $editor.draft)
                        .textFieldStyle(.plain)
                        .font(.system(size: 12))
                        .onSubmit { add() }
                        .onChange(of: editor.draft) { _, _ in
                            if case .add = editor.failure?.action { editor.failure = nil }
                        }
                    if !editor.suggestions.isEmpty {
                        Menu {
                            ForEach(editor.suggestions, id: \.self) { alias in
                                Button(alias) { editor.draft = alias }
                            }
                        } label: {
                            Image(systemName: "chevron.down").font(.system(size: 10, weight: .semibold))
                                .frame(width: 23, height: 26)
                        }
                        .menuStyle(.borderlessButton)
                        .menuIndicator(.hidden)
                        .fixedSize()
                        .help(text(.sshChoose))
                        .accessibilityLabel(text(.sshChoose))
                    }
                }
                .padding(.leading, 9)
                .padding(.trailing, 5)
                .frame(height: 30)
                .background(Color.primary.opacity(0.04), in: RoundedRectangle(cornerRadius: 7))
                .overlay(RoundedRectangle(cornerRadius: 7).stroke(Color.planRule, lineWidth: 0.7))
                Button(action: add) {
                    Text(text(editor.pending == .add(editor.host) ? .sshConnecting : .sshAdd))
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(editor.host.isEmpty ? Color.planSecondary : .white)
                        .padding(.horizontal, 11)
                        .frame(height: 30)
                        .background(editor.host.isEmpty ? Color.primary.opacity(0.07) : .accentGreen,
                                    in: RoundedRectangle(cornerRadius: 7))
                }
                .buttonStyle(.plain)
                .disabled(editor.host.isEmpty)
                .fixedSize()
            }
            if let failure = editor.failure, case .add = failure.action {
                Text(text(failure.key)).foregroundStyle(.red)
            }
            Text(text(.sshRequirements)).foregroundStyle(Color.planSecondary)
        }
        .font(.system(size: 11))
        .fixedSize(horizontal: false, vertical: true)
    }

    private func savedDevices(_ devices: [SSHDevice]) -> some View {
        VStack(alignment: .leading, spacing: 7) {
            Text(text(.sshSaved, devices.count))
                .font(.system(size: 11, weight: .semibold))
                .foregroundStyle(Color.planSecondary)
            if devices.isEmpty {
                Text(text(.sshEmpty))
                    .font(.system(size: 12))
                    .foregroundStyle(Color.planSecondary)
                    .frame(maxWidth: .infinity, minHeight: 68)
                    .background(Color.primary.opacity(0.04), in: RoundedRectangle(cornerRadius: 10))
            } else {
                ScrollView {
                    VStack(spacing: 0) {
                        ForEach(devices) { device in
                            if device.id != devices.first?.id { Divider().padding(.horizontal, 12) }
                            deviceRow(device)
                        }
                    }
                }
                .frame(maxHeight: 300)
                .scrollBounceBehavior(.basedOnSize)
                .background(Color.primary.opacity(0.04), in: RoundedRectangle(cornerRadius: 10))
                .clipShape(RoundedRectangle(cornerRadius: 10))
            }
        }
    }

    private func deviceRow(_ device: SSHDevice) -> some View {
        let host = device.host
        let syncFailed = editor.failure?.action == .sync(host) || device.error != nil
        let syncing = editor.pending == .sync(host)
        return VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 7) {
                Image(systemName: "desktopcomputer")
                    .foregroundStyle(device.enabled ? Color.planTint : Color.planSecondary)
                Text(verbatim: host).font(.system(size: 13, weight: .semibold))
                    .lineLimit(1).truncationMode(.middle).help(host)
                Spacer(minLength: 0)
                if !device.enabled { Text(text(.sshPaused)).foregroundStyle(Color.planSecondary) }
                Toggle(text(.sshInclude, host), isOn: Binding(
                    get: { device.enabled }, set: { perform(.toggle(host, $0)) }))
                    .labelsHidden().toggleStyle(.switch).controlSize(.small).tint(.accentGreen)
            }
            HStack(spacing: 6) {
                Text(text(.tokensAmount, formatTokens(device.tokens))).fontWeight(.medium)
                Text("·")
                Text(lastSync(device.lastSync))
            }
            .monospacedDigit()
            .foregroundStyle(Color.planSecondary)
            if let key = editor.rowError(for: host) ?? device.error.map({ SSHDeviceError($0).message }) {
                Text(text(key) + (syncFailed && device.lastSync != nil ? " " + text(.sshCached) : ""))
                    .foregroundStyle(Color.resetExpiry)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if editor.removing == host {
                Text(text(.sshConfirm)).fixedSize(horizontal: false, vertical: true)
                HStack(spacing: 14) {
                    Spacer()
                    Button(text(.cancel)) { editor.removing = nil }
                    Button(text(.sshConfirmRemove)) { perform(.remove(host)) }.foregroundStyle(.red)
                }
            } else {
                HStack(spacing: 14) {
                    Spacer()
                    Button(text(syncing ? .sshSyncing : syncFailed ? .retry : .sshSync)) { perform(.sync(host)) }
                        .foregroundStyle(device.enabled ? Color.planTint : Color.secondaryLabel)
                        .disabled(!device.enabled)
                    Button(text(.remove)) { editor.removing = host }.foregroundStyle(Color.planSecondary)
                }
            }
        }
        .font(.system(size: 11))
        .buttonStyle(.plain)
        .padding(.horizontal, 12)
        .padding(.vertical, 10)
    }

    private func lastSync(_ timestamp: String?) -> String {
        guard let timestamp,
              let date = try? Date(timestamp, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: timestamp.contains(".")))
        else { return text(.sshNever) }
        let formatter = uiDateFormatter(locale: Locale(identifier: language.localeIdentifier), pattern: "MMM d, HH:mm", template: "MMMdHm")
        return text(.sshLastSync, formatter.string(from: date))
    }

    private func add() {
        if !editor.host.isEmpty { perform(.add(editor.host)) }
    }

    private func load() async {
        guard editor.begin(.list) else { return }
        let client = APIClient(port: state.daemonPort)
        async let aliases = try? client.sshAliases()
        do {
            editor.received(try await client.sshDevices(.list))
        } catch {
            guard !Task.isCancelled else { return }
            editor.failed(error)
        }
        editor.aliases = await aliases ?? []
    }

    private func perform(_ action: SSHDeviceAction) {
        guard editor.begin(action) else { return }
        let client = APIClient(port: state.daemonPort)
        Task { @MainActor in
            do {
                editor.received(try await client.sshDevices(action))
                state.badgeUpdater?.refreshNow()
            } catch {
                editor.failed(error)
            }
        }
    }
}
