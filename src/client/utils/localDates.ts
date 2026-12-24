export const TIME_RANGES = [
  { key: 'today', days: 1 },
  { key: '7d', days: 7 },
  { key: '30d', days: 30 },
  { key: '60d', days: 60 },
  { key: 'all', days: 0 },
] as const;

export type TimeRangeKey = typeof TIME_RANGES[number]['key'];
type DatedEntry = { date?: string; startTime?: string };

/** Daily totals use local calendar dates. Keep offsets on event timestamps intact. */
export function parseLocalDate(value: string): Date {
  return new Date(/^\d{4}-\d{2}-\d{2}$/.test(value) ? value + 'T00:00:00' : value);
}

export function inTimeRange(range: TimeRangeKey, now = new Date()) {
  if (range === 'all') return (_entry: DatedEntry) => true;
  const days = TIME_RANGES.find(item => item.key === range)?.days ?? 30;
  // From the first local midnight through today, even on 23- or 25-hour days.
  const first = new Date(now.getFullYear(), now.getMonth(), now.getDate() - days + 1);
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  return (entry: DatedEntry) => {
    const date = parseLocalDate(entry.date || entry.startTime || '');
    return date >= first && date < tomorrow;
  };
}

export function filterByTime<T extends DatedEntry>(data: T[], range: TimeRangeKey, now = new Date()): T[] {
  return range === 'all' ? data : data.filter(inTimeRange(range, now));
}
