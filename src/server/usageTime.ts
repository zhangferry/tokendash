/** All usage sources, including SSH snapshots, share the dashboard host's calendar. */
export const DEFAULT_TZ = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

type Instant = string | number | Date;
const formatters = new Map<string, Intl.DateTimeFormat>();
const pad = (value: number) => String(value).padStart(2, '0');

/** Wall-clock bucket key. Keep the existing wire format and use the offset at the event. */
export function getMinuteKey(instant: Instant, tz = DEFAULT_TZ): string {
  const date = instant instanceof Date ? instant : new Date(instant);
  // The local path is hot during index rebuilds. Date applies historical DST rules.
  if (tz === DEFAULT_TZ) {
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
  }
  let formatter = formatters.get(tz);
  if (!formatter) {
    try {
      formatter = new Intl.DateTimeFormat('sv-SE', {
        timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
      });
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      return getMinuteKey(date);
    }
    formatters.set(tz, formatter);
  }
  const parts = Object.fromEntries(formatter.formatToParts(date).map(p => [p.type, p.value]));
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`;
}

export function getDateKey(instant: Instant, tz = DEFAULT_TZ): string {
  return getMinuteKey(instant, tz).slice(0, 10);
}

export function getBucketKey(instant: Instant, tz: string, minutes: number): string {
  const key = getMinuteKey(instant, tz);
  return key.slice(0, 14) + pad(Math.floor(Number(key.slice(14)) / minutes) * minutes);
}
