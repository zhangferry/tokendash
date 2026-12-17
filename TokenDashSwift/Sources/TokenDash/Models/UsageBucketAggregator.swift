import Foundation

/// Aggregates daemon blocks into a single 5-minute bucket base and derives
/// today's hourly chart and the rolling 3H chart locally. The live 15M chart uses one-minute samples.
/// Pure functions so they are directly unit-testable without the network layer.
enum UsageBucketAggregator {

    /// How far back the 5-minute base keeps buckets. The widest view needs
    /// today plus a 3-hour rolling window that can reach into yesterday
    /// (~27h); 48h leaves comfortable headroom at trivial memory cost.
    private static let baseWindowHours: TimeInterval = 48 * 3600

    struct Aggregation {
        /// 5-minute buckets over the trailing base window (or 60-minute
        /// buckets from `legacyHourBuckets` when the daemon is pre-1.9.0).
        let buckets: [TimeBucket]
        /// false when the response came back hour-aligned only (legacy
        /// daemon ignored the granularity parameter) — callers store the
        /// legacy buckets instead and the chart renders the Today view.
        let granularityMatched: Bool
    }

    /// Parses daemon blocks into the base at `bucketMinutes` granularity
    /// (5-minute history base, or 1-minute realtime buckets). The request
    /// always asks for that granularity; a legacy daemon silently returns
    /// hour blocks, which `granularityMatched` detects.
    static func aggregate(
        _ responses: [BlocksResponse],
        now: Date,
        bucketMinutes: Int = 5,
        window: (start: Date, end: Date)? = nil
    ) -> Aggregation {
        let calendar = Calendar.current
        let alignedNow = align(now, to: bucketMinutes, calendar: calendar)
        let windowStart = window?.start
            ?? align(alignedNow.addingTimeInterval(-baseWindowHours), to: bucketMinutes, calendar: calendar)
        let windowEnd = window?.end ?? alignedNow.addingTimeInterval(TimeInterval(bucketMinutes) * 60)

        var totals: [Date: Int] = [:]
        var sawSubHourBucket = false

        for response in responses {
            for block in response.blocks {
                guard let start = ISO8601LocalFormatter.date(from: block.startTime) else { continue }
                guard start >= windowStart, start <= alignedNow else { continue }
                let bucketStart = align(start, to: bucketMinutes, calendar: calendar)
                totals[bucketStart, default: 0] += block.totalTokens
                // A start minute that is not hour-aligned proves the daemon
                // honored the fine-grained request (legacy data is :00 only).
                if calendar.component(.minute, from: start) % 60 != 0 {
                    sawSubHourBucket = true
                }
            }
        }

        let buckets = skeletonBuckets(
            from: windowStart, to: windowEnd,
            minutes: bucketMinutes, totals: totals, calendar: calendar)

        // An empty window cannot disprove granularity — treat it as matched
        // so the chart renders zero lines instead of falling back.
        let matched = sawSubHourBucket || buckets.allSatisfy { $0.tokens == 0 }
        return Aggregation(buckets: buckets, granularityMatched: matched)
    }

    /// Window for the realtime tab: the trailing 15 minutes at 1-minute
    /// granularity, ending on the in-progress minute.
    static func realtimeWindow(now: Date) -> (start: Date, end: Date) {
        let calendar = Calendar.current
        let end = align(now, to: 1, calendar: calendar).addingTimeInterval(60)
        return (start: end.addingTimeInterval(-16 * 60), end: end)
    }

    /// Today buckets built from hour-aligned legacy blocks (pre-1.9.0 daemon).
    /// The chart detects the 60-minute buckets and renders the Today view.
    static func legacyHourBuckets(_ responses: [BlocksResponse], now: Date) -> [TimeBucket] {
        let calendar = Calendar.current
        guard let day = calendar.dateInterval(of: .day, for: now) else { return [] }

        var totals: [Date: Int] = [:]
        for response in responses {
            for block in response.blocks {
                guard let start = ISO8601LocalFormatter.date(from: block.startTime) else { continue }
                guard start >= day.start, start < day.end else { continue }
                totals[align(start, to: 60, calendar: calendar), default: 0] += block.totalTokens
            }
        }
        return skeletonBuckets(
            from: day.start, to: day.end, minutes: 60, totals: totals, calendar: calendar)
    }

    /// Derives the buckets for any chart range from the shared 5-minute base.
    /// Fill gaps with zeros up to and including the current bucket.
    /// 60-minute input (legacy fallback) only supports `.oneDay`.
    static func reaggregate(
        _ base: [TimeBucket],
        to range: SettingsStore.HourlyRange,
        now: Date
    ) -> [TimeBucket] {
        let calendar = Calendar.current
        let bucketMinutes = range.bucketMinutes

        let cutoff: Date
        switch range {
        case .oneDay:
            cutoff = calendar.startOfDay(for: now)
        case .threeHours, .fifteenMinutes:
            // The rolling windows can include yesterday. Exclude earlier
            // samples from the partial first bucket.
            let seconds: TimeInterval = range == .threeHours ? 3 * 3600 : 15 * 60
            cutoff = align(now.addingTimeInterval(-seconds), to: base.first?.minutes ?? 5, calendar: calendar)
        }
        let windowStart = align(cutoff, to: bucketMinutes, calendar: calendar)
        let windowEnd = align(now, to: bucketMinutes, calendar: calendar)
            .addingTimeInterval(TimeInterval(bucketMinutes) * 60)

        var totals: [Date: Int] = [:]
        for bucket in base {
            guard bucket.start >= cutoff, bucket.start <= now else { continue }
            totals[align(bucket.start, to: bucketMinutes, calendar: calendar), default: 0] += bucket.tokens
        }
        return skeletonBuckets(
            from: windowStart, to: windowEnd, minutes: bucketMinutes,
            totals: totals, calendar: calendar)
    }

    /// Floors a date onto the local wall-clock minute grid (11:37 -> 11:30
    /// for 15-minute buckets). Subtract the offset within the hour, since
    /// elapsed time from midnight may differ from wall time on DST days.
    static func align(_ date: Date, to minutes: Int, calendar: Calendar) -> Date {
        let minuteStart = calendar.dateInterval(of: .minute, for: date)?.start ?? date
        let offset = calendar.component(.minute, from: date) % minutes
        return minuteStart.addingTimeInterval(-TimeInterval(offset * 60))
    }

    private static func skeletonBuckets(
        from windowStart: Date,
        to windowEnd: Date,
        minutes: Int,
        totals: [Date: Int],
        calendar: Calendar
    ) -> [TimeBucket] {
        let maxTokens = totals.values.max() ?? 0
        var buckets: [TimeBucket] = []
        var cursor = windowStart
        while cursor < windowEnd {
            let tokens = totals[cursor] ?? 0
            buckets.append(TimeBucket(
                start: cursor,
                minutes: minutes,
                tokens: tokens,
                isPeak: tokens > 0 && tokens == maxTokens
            ))
            cursor = cursor.addingTimeInterval(TimeInterval(minutes) * 60)
        }
        return buckets
    }
}

/// daemon blocks startTime is "yyyy-MM-dd'T'HH:mm[:ss]" with no zone — parsed
/// in the local timezone, matching how the daemon aggregates at Asia/Shanghai.
enum ISO8601LocalFormatter {
    private static let withSeconds: DateFormatter = {
        let f = DateFormatter()
        f.dateFormat = "yyyy-MM-dd'T'HH:mm:ss"
        f.timeZone = TimeZone.current
        f.locale = Locale(identifier: "en_US_POSIX")
        return f
    }()

    private static let dateOnly: DateFormatter = {
        let f = DateFormatter()
        f.dateFormat = "yyyy-MM-dd"
        f.timeZone = TimeZone.current
        f.locale = Locale(identifier: "en_US_POSIX")
        return f
    }()

    static func date(from string: String) -> Date? {
        withSeconds.date(from: string) ?? dateOnly.date(from: string)
    }
}
