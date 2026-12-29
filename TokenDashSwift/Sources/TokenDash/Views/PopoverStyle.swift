import SwiftUI

extension Color {
    private static func panelColor(_ light: Int, _ dark: Int) -> Color {
        Color(nsColor: NSColor(name: nil) { appearance in
            let rgb = appearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua ? dark : light
            return NSColor(srgbRed: CGFloat(rgb >> 16) / 255,
                           green: CGFloat((rgb >> 8) & 255) / 255,
                           blue: CGFloat(rgb & 255) / 255, alpha: 1)
        })
    }

    static let planTint = panelColor(0x07885d, 0x55e3b1)
    static let planFill = panelColor(0x089c70, 0x53dca9)
    static let planTrack = panelColor(0xdfe5e8, 0x3a4451)
    static let planSecondary = panelColor(0x586372, 0xafbdca)
    static let planRule = panelColor(0xdadddf, 0x353f49)
    static let planSurface = panelColor(0xfffdfa, 0x161d24)
    static let planSegment = panelColor(0xedeef0, 0x28323d)
    static let planInk = panelColor(0x151b22, 0xf0f4f7)
    static let resetPreview = panelColor(0x2466ad, 0x85bdff)
    static let resetExpiry = panelColor(0x985909, 0xffbf64)
}

enum PlanArtwork {
    // The packaged .app stages these under Resources. SwiftPM uses its own bundle for dev/test.
    private static func image(_ name: String) -> Image? {
        let bundle = Bundle.main.bundleURL.pathExtension == "app" ? Bundle.main : Bundle.module
        guard let url = bundle.url(forResource: name, withExtension: "png", subdirectory: "Artwork"),
              let image = NSImage(contentsOf: url) else { return nil }
        return Image(nsImage: image)
    }

    static let day = image("Day")
    static let night = image("Night")
    private static let codex = image("light-openai")
    private static let darkCodex = image("dark-openai")
    private static let glm = image("light-zhipu-color")
    private static let antigravity = image("light-antigravity-color")

    static func provider(_ id: String, dark: Bool) -> Image? {
        switch id {
        case "codex": return dark ? darkCodex : codex
        case "glm": return glm
        case "antigravity": return antigravity
        default: return nil
        }
    }
}

struct PlanPicker: View {
    let titles: [String]
    let selected: Int
    let onSelect: (Int) -> Void
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        HStack(spacing: 1) {
            ForEach(titles.indices, id: \.self) { index in
                let active = selected == index
                Button { onSelect(index) } label: {
                    Text(titles[index])
                        .font(.system(size: 11.5, weight: active ? .semibold : .medium))
                        .foregroundStyle(active ? (scheme == .dark ? Color.black : .white) : .planInk)
                        .padding(.horizontal, 10)
                        .frame(minWidth: 43, minHeight: 22)
                        .background(active ? Color.planTint : .clear, in: RoundedRectangle(cornerRadius: 6))
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(active ? .isSelected : [])
            }
        }
        .padding(2)
        .background(Color.planSegment, in: RoundedRectangle(cornerRadius: 8))
        .fixedSize()
    }
}
