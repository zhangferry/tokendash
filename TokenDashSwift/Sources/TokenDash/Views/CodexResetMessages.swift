import SwiftUI

struct CodexResetMessages: View {
    static let lineHeight: CGFloat = 35
    @Environment(AppState.self) private var state
    @Environment(\.openURL) private var openURL
    let data: CodexResets
    let now: Date

    private var zh: Bool { L10n.language == .zhHans }

    var body: some View {
        VStack(spacing: 0) {
            if let date = data.creditDeadline {
                row(.resetExpiry, until: date) {
                    HStack(spacing: 7) {
                        Image(systemName: "ticket").frame(width: 14)
                        Text(zh ? "重置券\(stamp(date)) 到期" : "Reset credit expires \(stamp(date))")
                            .monospacedDigit().lineLimit(1).minimumScaleFactor(0.85)
                        Spacer(minLength: 0)
                    }
                }
                .id(CodexResetKind.expiry)
            }
            if let event = data.announcement, let date = event.deadline, date > now {
                row(.resetPreview, until: date) { announcement(event, date: date) }
                    .id(CodexResetKind.advance)
            }
        }
        .padding(.leading, 19)
        .fixedSize(horizontal: false, vertical: true)
    }

    private func row<Content: View>(_ color: Color, until date: Date, @ViewBuilder content: () -> Content) -> some View {
        content()
            .font(.system(size: 12, weight: .medium))
            .foregroundStyle(color)
            .padding(.horizontal, 8)
            .frame(height: Self.lineHeight - 6)
            .background(color.opacity(0.08), in: RoundedRectangle(cornerRadius: 8))
            .padding(.bottom, 6)
            // Re-evaluate at the deadline even if the next account refresh is delayed.
            .task(id: date) {
                do {
                    try await Task.sleep(for: .seconds(max(0, date.timeIntervalSinceNow)))
                    state.quotaDisplayTime = Date()
                } catch { /* Row dismissed or deadline changed. */ }
            }
    }

    private func stamp(_ date: Date) -> String {
        let calendar = Calendar.current
        let day = calendar.dateComponents([.day], from: calendar.startOfDay(for: now),
                                          to: calendar.startOfDay(for: date)).day
        let time = uiDateFormatter(pattern: "HH:mm", template: "Hm").string(from: date)
        if day == 0 { return (zh ? "今天 " : "today ") + time }
        if day == 1 { return (zh ? "明天 " : "tomorrow ") + time }
        return uiDateFormatter(pattern: "MMM d, HH:mm", template: "MMMdHm").string(from: date)
    }

    private func announcement(_ event: CodexResetAnnouncement, date: Date) -> some View {
        let minutes = Int(date.timeIntervalSince(now) / 60)
        let left = compactDuration(minutes: minutes, includeHoursAfterDays: true)
        let label = zh ? "预计 \(left) 后额外重置" : "Extra reset in \(left)"
        return HStack(spacing: 6) {
            Button {
                if let url = URL(string: event.sourceUrl), url.scheme == "https", url.host == "x.com" {
                    openURL(url)
                }
            } label: {
                HStack(spacing: 7) {
                    Image(systemName: "clock").frame(width: 14)
                    Text(label).monospacedDigit().lineLimit(1).minimumScaleFactor(0.85)
                }
            }
            .help(zh ? "查看原帖" : "Original post")
            Spacer(minLength: 0)
            Button {
                openURL(URL(string: "https://gpt-resets.com/")!)
            } label: {
                HStack(spacing: 3) {
                    Text("GPT Resets")
                    Image(systemName: "arrow.up.right").font(.system(size: 9))
                }
                .font(.system(size: 11, weight: .medium))
                .fixedSize()
            }
        }
        .buttonStyle(.plain)
    }
}
