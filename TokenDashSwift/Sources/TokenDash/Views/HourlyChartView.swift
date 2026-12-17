import SwiftUI
import Charts

/// Trailing window for the pulse chart's smoothed rate curve (seconds). Each
/// point on the curve = Σ token deltas in the past `pulseSmoothWindow` ÷ window.
private let pulseSmoothWindow: TimeInterval = 30

/// Feature flag: the Pulse tab + its 10s rate-sampling are hidden for the
/// energy-optimization release (sampling was a top CPU draw). Flip to true to
/// re-enable both the UI tab and the sampler.
private let pulseEnabled = false

struct HourlyChartView: View {
    let data: [TimeBucket]
    let pulseSamples: [TokenPulseSample]
    @Environment(AppState.self) private var state
    @Bindable private var settings = SettingsStore.shared
    @State private var hoveredBucketID: Date?

    /// Effective range for rendering: the shared 5-minute base serves every
    /// range, but a legacy daemon (pre-1.9.0) leaves 60-minute buckets in the
    /// store — those only support Today, so fine-grained tabs fall back to it.
    private func effectiveRange(at now: Date) -> SettingsStore.HourlyRange {
        let range = settings.hourlyRange
        if range == .fifteenMinutes {
            // The realtime tab needs live 1-minute buckets; without them
            // (legacy daemon, fetch failure) it falls back to the 1D view.
            guard let last = state.realtimeBuckets.last, last.minutes == 1,
                  last.start >= UsageBucketAggregator.realtimeWindow(now: now).start else {
                return .oneDay
            }
            return .fifteenMinutes
        }
        if range != .oneDay, data.first?.minutes == 60 {
            return .oneDay
        }
        return range
    }

    // MARK: - Data view model

    /// Buckets for the effective range, derived locally from the shared
    /// 5-minute base for 1D and 3H, with dedicated minute samples for 15M.
    private func displayBuckets(for range: SettingsStore.HourlyRange, at now: Date) -> [TimeBucket] {
        if range == .fifteenMinutes {
            let window = UsageBucketAggregator.realtimeWindow(now: now)
            return state.realtimeBuckets.filter { $0.start >= window.start && $0.start < window.end }
        }
        return UsageBucketAggregator.reaggregate(data, to: range, now: now)
    }

    // MARK: - Layout

    var body: some View {
        let now = Date()
        let range = effectiveRange(at: now)
        let buckets = displayBuckets(for: range, at: now)
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text(L10n.t(.activity).capitalized)
                    .font(.system(size: 15, weight: .bold))
                Spacer()
                modeTabs(selected: range)
            }
            .frame(height: 41)

            if let first = buckets.first, let last = buckets.last,
               range != .oneDay || buckets.contains(where: { $0.tokens > 0 }) {
                chartArea(buckets, first: first, last: last, range: range, now: now)
            } else {
                emptyChart
            }
        }
        .frame(height: 133, alignment: .top)
        .overlay(alignment: .bottom) { Color.planRule.frame(height: 0.5) }
    }

    private func modeTabs(selected range: SettingsStore.HourlyRange) -> some View {
        let ranges = SettingsStore.HourlyRange.allCases
        return PlanPicker(titles: ranges.map(\.shortLabel), selected: ranges.firstIndex(of: range) ?? 0) { index in
            hoveredBucketID = nil
            settings.hourlyRange = ranges[index]
            state.badgeUpdater?.realtimeRangeDidChange()
            Task { @MainActor in
                _ = await state.badgeUpdater?.refreshOnPopoverOpenIfNeeded()
            }
        }
    }

    // MARK: - Area chart

    private func chartArea(_ buckets: [TimeBucket], first: TimeBucket, last: TimeBucket,
                           range: SettingsStore.HourlyRange, now: Date) -> some View {
        let selected = buckets.first { $0.start == hoveredBucketID }
        let peak = buckets.map(\.tokens).max() ?? 0
        let axis = ActivityTimeAxis(range: range, first: first.start, last: last.start, now: now)
        return Chart {
            ForEach(buckets) { bucket in
                AreaMark(
                    x: .value("Time", bucket.start),
                    y: .value("Tokens", bucket.tokens)
                )
                .foregroundStyle(
                    .linearGradient(
                        colors: [Color.planFill.opacity(0.40), Color.planFill.opacity(0.015)],
                        startPoint: .top,
                        endPoint: .bottom
                    )
                )
                .interpolationMethod(.monotone)

                LineMark(
                    x: .value("Time", bucket.start),
                    y: .value("Tokens", bucket.tokens)
                )
                .foregroundStyle(Color.planTint)
                .lineStyle(StrokeStyle(lineWidth: 1.65, lineCap: .round, lineJoin: .round))
                .interpolationMethod(.monotone)
            }

            PointMark(x: .value("Time", last.start), y: .value("Tokens", last.tokens))
                .foregroundStyle(Color.planTint)
                .symbolSize(48)

            if let selected {
                RuleMark(x: .value("Selected time", selected.start))
                    .foregroundStyle(Color.planSecondary.opacity(0.35))
                    .lineStyle(StrokeStyle(lineWidth: 1, dash: [2, 3]))

                PointMark(
                    x: .value("Selected time", selected.start),
                    y: .value("Selected tokens", selected.tokens)
                )
                .foregroundStyle(Color.planTint)
                .symbolSize(34)
                .annotation(position: .top, spacing: 5,
                            overflowResolution: .init(x: .fit(to: .chart), y: .disabled)) {
                    hoverLabel(for: selected).fixedSize().allowsHitTesting(false)
                }
            }
        }
        .chartXScale(domain: axis.start...axis.end)
        .chartYScale(domain: 0...max(1, Int(ceil(Double(peak) * 1.10))))
        .chartYAxis(.hidden)
        .chartXAxis {
            AxisMarks(values: axis.ticks) { _ in
                AxisGridLine(stroke: StrokeStyle(lineWidth: 0.6, dash: [2, 2]))
                    .foregroundStyle(Color.planSecondary.opacity(0.28))
            }
        }
        .chartOverlay { proxy in
            GeometryReader { geometry in
                Rectangle()
                    .fill(.clear)
                    .contentShape(Rectangle())
                    .onContinuousHover { phase in
                        guard case let .active(location) = phase, let plot = proxy.plotFrame,
                              let date: Date = proxy.value(atX: location.x - geometry[plot].minX) else {
                            hoveredBucketID = nil
                            return
                        }
                        let nearest = buckets.min {
                            abs($0.start.timeIntervalSince(date)) < abs($1.start.timeIntervalSince(date))
                        }
                        hoveredBucketID = nearest?.start
                    }
            }
        }
        .frame(height: 65)
        .padding(.bottom, 19)
        .overlay(alignment: .bottom) {
            GeometryReader { geo in
                ForEach(axis.ticks, id: \.self) { tick in
                    let x = geo.size.width * tick.timeIntervalSince(axis.start) / axis.end.timeIntervalSince(axis.start)
                    Text(ActivityTimeAxis.label(for: tick))
                        .font(.system(size: 10.5, weight: .medium))
                        .monospacedDigit()
                        .foregroundStyle(Color.planSecondary)
                        .position(x: min(max(x, 9), geo.size.width - 9), y: 12)
                }
            }
            .frame(height: 19)
        }
        .padding(.horizontal, 7)
    }

    private func hoverLabel(for bucket: TimeBucket) -> some View {
        VStack(spacing: 1) {
            Text(ActivityTimeAxis.label(for: bucket.start))
                .font(.system(size: 9, weight: .medium))
                .foregroundStyle(.secondary)
            Text(L10n.t(.tokensCount, formatTokens(bucket.tokens)))
                .font(.system(size: 10, weight: .semibold))
                .foregroundStyle(.primary)
        }
        .padding(.horizontal, 7)
        .padding(.vertical, 5)
        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 6))
        .overlay {
            RoundedRectangle(cornerRadius: 6)
                .stroke(.primary.opacity(0.08), lineWidth: 0.5)
        }
    }

    // MARK: - Empty state

    private var emptyChart: some View {
        VStack(spacing: 6) {
            Text(L10n.t(.noUsageYet))
                .font(.system(size: 12, weight: .semibold))
                .foregroundStyle(.primary.opacity(0.5))
            Text(L10n.t(.startSessionHint))
                .font(.system(size: 10))
                .foregroundStyle(.secondary)
        }
        .frame(maxWidth: .infinity)
        .frame(height: 84)
    }
}

/// Use the same local clock for grid lines, tick labels and hover details.
struct ActivityTimeAxis {
    let start: Date
    let end: Date
    let ticks: [Date]

    init(range: SettingsStore.HourlyRange, first: Date, last: Date, now: Date) {
        // Keep the 15-minute scale stable if the latest fetch is a minute behind.
        let latest = range == .fifteenMinutes
            ? UsageBucketAggregator.align(now, to: 1, calendar: .current) : last
        start = range == .fifteenMinutes ? latest.addingTimeInterval(-15 * 60) : first
        // The first hour of today has only one point. Keep its domain inside today.
        end = latest == start ? max(now, start.addingTimeInterval(1)) : latest
        let span = latest.timeIntervalSince(start)
        let step: TimeInterval
        switch range {
        case .oneDay:
            let hours = span / 3600
            step = (hours <= 5 ? 1 : hours <= 10 ? 2 : hours <= 15 ? 3 : 6) * 3600
        case .threeHours: step = 3600
        case .fifteenMinutes: step = 300
        }
        var dates: [Date] = []
        var cursor = start
        // Leave enough room for the right-aligned clock at the last point.
        while latest.timeIntervalSince(cursor) > span * 0.15 {
            dates.append(cursor)
            cursor = cursor.addingTimeInterval(step)
        }
        ticks = dates + [latest]
    }

    static func label(for date: Date) -> String {
        let parts = Calendar.current.dateComponents([.hour, .minute], from: date)
        return String(format: "%02d:%02d", parts.hour ?? 0, parts.minute ?? 0)
    }
}

private struct TokenPulseChartView: View {
    let samples: [TokenPulseSample]
    @State private var hoverLocation: CGPoint?

    var body: some View {
        TimelineView(.animation(minimumInterval: 1 / 30)) { timeline in
            let phase = timeline.date.timeIntervalSinceReferenceDate
            Canvas { context, size in
                drawPulse(layout: PulseLayout(samples: samples, size: size), context: &context, phase: phase)
            }
        }
        .frame(height: 110)
        .overlay(alignment: .topTrailing) {
            HStack(spacing: 8) {
                seriesLabel(L10n.t(.input), color: .accentGreen)
                seriesLabel(L10n.t(.output), color: .blue)
            }
            .padding(.top, 1)
            .padding(.trailing, 2)
        }
        .overlay(alignment: .bottomLeading) {
            Text(L10n.t(.ago30m))
                .font(.system(size: 9, weight: .medium))
                .foregroundStyle(Color.tertiaryLabel)
                .padding(.bottom, 1)
                .padding(.leading, 2)
        }
        .overlay(alignment: .bottomTrailing) {
            Text(L10n.t(.now))
                .font(.system(size: 9, weight: .medium))
                .foregroundStyle(Color.tertiaryLabel)
                .padding(.bottom, 1)
                .padding(.trailing, 2)
        }
        // Hover hit-testing covers the whole plot so the tooltip can follow the
        // cursor anywhere along the 30-minute window.
        .overlay {
            Color.clear
                .contentShape(Rectangle())
                .onContinuousHover { phase in
                    switch phase {
                    case .active(let location):
                        hoverLocation = location
                    case .ended:
                        hoverLocation = nil
                    }
                }
        }
        // The tooltip floats above the cursor and must never steal hover events
        // from the clear overlay below, otherwise it flickers on/off.
        .overlay {
            GeometryReader { geo in
                if let hoverLocation {
                    let layout = PulseLayout(samples: samples, size: geo.size)
                    if let sample = layout.sample(atX: hoverLocation.x) {
                        let rate = layout.smoothedRate(for: sample)
                            ?? (input: sample.inputTokensPerSecond, output: sample.outputTokensPerSecond)
                        pulseTooltip(timestamp: sample.timestamp, input: rate.input, output: rate.output)
                            .position(
                                x: min(max(hoverLocation.x, 64), max(64, geo.size.width - 64)),
                                y: 16
                            )
                    }
                }
            }
            .allowsHitTesting(false)
        }
    }

    private func seriesLabel(_ label: String, color: Color) -> some View {
        HStack(spacing: 3) {
            Circle()
                .fill(color)
                .frame(width: 5, height: 5)
            Text(label)
                .foregroundStyle(Color.secondaryLabel)
        }
        .font(.system(size: 9, weight: .medium))
    }

    private func formatRate(_ rate: Double) -> String {
        let value = max(0, Int(rate.rounded()))
        return value < 1_000 ? "\(value)" : formatTokens(value)
    }

    private func pulseTimeString(_ date: Date) -> String {
        uiDateFormatter(pattern: "HH:mm:ss", template: "HHmmss").string(from: date)
    }

    private func pulseTooltip(timestamp: Date, input: Double, output: Double) -> some View {
        VStack(spacing: 1) {
            Text(pulseTimeString(timestamp))
                .font(.system(size: 9, weight: .medium))
                .foregroundStyle(.secondary)
            HStack(spacing: 6) {
                Text("↑ \(formatRate(input))/s")
                    .foregroundStyle(Color.accentGreen)
                Text("↓ \(formatRate(output))/s")
                    .foregroundStyle(Color.blue)
            }
            .font(.system(size: 10, weight: .semibold))
        }
        .padding(.horizontal, 7)
        .padding(.vertical, 5)
        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 6))
        .overlay {
            RoundedRectangle(cornerRadius: 6)
                .stroke(.primary.opacity(0.08), lineWidth: 0.5)
        }
    }

    private func drawPulse(layout: PulseLayout, context: inout GraphicsContext, phase: TimeInterval) {
        let size = layout.size

        context.stroke(
            Path { path in
                path.move(to: CGPoint(x: 0, y: layout.baselineY))
                path.addLine(to: CGPoint(x: size.width, y: layout.baselineY))
            },
            with: .color(Color.primary.opacity(0.10)),
            lineWidth: 0.5
        )

        guard !layout.samples.isEmpty else { return }

        let inputLine = smoothPath(through: layout.inputPoints)
        let outputLine = smoothPath(through: layout.outputPoints)

        var inputFill = inputLine
        if let first = layout.inputPoints.first, let last = layout.inputPoints.last {
            inputFill.addLine(to: CGPoint(x: last.x, y: layout.baselineY))
            inputFill.addLine(to: CGPoint(x: first.x, y: layout.baselineY))
            inputFill.closeSubpath()
        }

        var outputFill = outputLine
        if let first = layout.outputPoints.first, let last = layout.outputPoints.last {
            outputFill.addLine(to: CGPoint(x: last.x, y: layout.baselineY))
            outputFill.addLine(to: CGPoint(x: first.x, y: layout.baselineY))
            outputFill.closeSubpath()
        }

        context.fill(inputFill, with: .color(Color.accentGreen.opacity(0.45)))
        context.fill(outputFill, with: .color(Color.blue.opacity(0.45)))

        context.stroke(
            inputLine,
            with: .color(Color.accentGreen),
            style: StrokeStyle(lineWidth: 1.5, lineCap: .round, lineJoin: .round)
        )
        context.stroke(
            outputLine,
            with: .color(Color.blue),
            style: StrokeStyle(lineWidth: 1.5, lineCap: .round, lineJoin: .round)
        )

        let pulse = 0.5 + 0.5 * sin(phase * 3.2)
        let latestInput = layout.samples.last?.inputTokensPerSecond ?? 0
        let latestOutput = layout.samples.last?.outputTokensPerSecond ?? 0
        let activeEndPoint: CGPoint
        let activeColor: Color
        if latestOutput > latestInput {
            activeEndPoint = layout.outputPoints.last ?? CGPoint(x: size.width, y: layout.baselineY)
            activeColor = .blue
        } else {
            activeEndPoint = layout.inputPoints.last ?? CGPoint(x: size.width, y: layout.baselineY)
            activeColor = .accentGreen
        }
        context.fill(
            Path(ellipseIn: CGRect(
                x: activeEndPoint.x - 11 - CGFloat(pulse) * 3,
                y: activeEndPoint.y - 11 - CGFloat(pulse) * 3,
                width: 22 + CGFloat(pulse) * 6,
                height: 22 + CGFloat(pulse) * 6
            )),
            with: .color(activeColor.opacity(0.10))
        )
        context.fill(
            Path(ellipseIn: CGRect(
                x: activeEndPoint.x - 4.5,
                y: activeEndPoint.y - 4.5,
                width: 9,
                height: 9
            )),
            with: .color(activeColor)
        )
    }

    /// Smooth Catmull-Rom spline through the given points, rendered as a path of
    /// cubic Bézier segments. Tension 0.5 produces the gentle, continuous curve
    /// that the previous straight `addLine` joins were missing.
    private func smoothPath(through points: [CGPoint], tension: CGFloat = 0.5) -> Path {
        var path = Path()
        guard let first = points.first else { return path }
        path.move(to: first)
        guard points.count > 1 else { return path }
        if points.count == 2 {
            path.addLine(to: points[1])
            return path
        }
        let k = tension / 3
        for index in 0..<(points.count - 1) {
            let p0 = index == 0 ? points[0] : points[index - 1]
            let p1 = points[index]
            let p2 = points[index + 1]
            let p3 = index + 2 < points.count ? points[index + 2] : points[index + 1]
            let control1 = CGPoint(x: p1.x + (p2.x - p0.x) * k, y: p1.y + (p2.y - p0.y) * k)
            let control2 = CGPoint(x: p2.x - (p3.x - p1.x) * k, y: p2.y - (p3.y - p1.y) * k)
            path.addCurve(to: p2, control1: control1, control2: control2)
        }
        return path
    }
}

/// Pre-computed geometry for the pulse chart. The canvas renderer and the hover
/// hit-testing share one layout so a cursor position maps to exactly the sample
/// the eye sees on the curve.
private struct PulseLayout {
    let size: CGSize
    let topPadding: CGFloat = 8
    let bottomPadding: CGFloat = 22
    let baselineY: CGFloat
    let sharedPeakRate: Double
    let samples: [TokenPulseSample]
    let rates: [(input: Double, output: Double)]
    let inputPoints: [CGPoint]
    let outputPoints: [CGPoint]
    let windowStart: Date

    init(samples: [TokenPulseSample], size: CGSize) {
        let sorted = samples.sorted { $0.timestamp < $1.timestamp }
        self.samples = sorted
        self.size = size
        // Input rises above the baseline, output drops below it — two mirrored
        // translucent bands sharing one midline.
        let chartHeight = max(1, size.height - topPadding - bottomPadding)
        baselineY = topPadding + chartHeight * 0.52
        let upperHeight = chartHeight * 0.44
        let lowerHeight = chartHeight * 0.40
        let now = sorted.last?.timestamp ?? Date()
        windowStart = now.addingTimeInterval(-30 * 60)

        // Smoothed trailing-window rates — kills the 0↔spike jitter from batched
        // JSONL writes by spreading each response's tokens across the window.
        let rates = pulseSmoothedRates(for: sorted, window: pulseSmoothWindow)
        self.rates = rates
        sharedPeakRate = max(
            rates.map(\.input).max() ?? 0,
            rates.map(\.output).max() ?? 0,
            1
        )

        var inputs: [CGPoint] = []
        var outputs: [CGPoint] = []
        for (index, sample) in sorted.enumerated() {
            let elapsed = sample.timestamp.timeIntervalSince(windowStart)
            let x = size.width * CGFloat(max(0, min(1, elapsed / (30 * 60))))
            let rate = rates[index]
            let normalizedInput = log1p(rate.input) / log1p(sharedPeakRate)
            let normalizedOutput = log1p(rate.output) / log1p(sharedPeakRate)
            inputs.append(CGPoint(x: x, y: baselineY - upperHeight * CGFloat(normalizedInput)))
            outputs.append(CGPoint(x: x, y: baselineY + lowerHeight * CGFloat(normalizedOutput)))
        }
        inputPoints = inputs
        outputPoints = outputs
    }

    /// Smoothed (input, output) rate for a given sample, for the hover tooltip.
    func smoothedRate(for sample: TokenPulseSample) -> (input: Double, output: Double)? {
        guard let index = samples.firstIndex(where: { $0.timestamp == sample.timestamp }),
              index < rates.count else { return nil }
        return rates[index]
    }

    /// Map a horizontal position (0…width) to the nearest sample in time.
    func sample(atX x: CGFloat) -> TokenPulseSample? {
        guard !samples.isEmpty, size.width > 0 else { return nil }
        let fraction = max(0, min(1, x / size.width))
        let target = windowStart.addingTimeInterval(fraction * 30 * 60)
        return samples.min {
            abs($0.timestamp.timeIntervalSince(target)) < abs($1.timestamp.timeIntervalSince(target))
        }
    }
}
