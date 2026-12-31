import { describe, expect, it } from 'vitest';
import { activeResets, creditTime, resetCountdown } from '../../popover/components/CodexResetRows.js';

const now = Date.parse('2026-12-28T09:00:00Z');
const day = 86_400_000;
const iso = (offset: number) => new Date(now + offset).toISOString();
const announcement = { id: 'msg', scheduledAt: iso(day), sourceUrl: 'https://x.com/thsottiaux/status/123' };
const recovery = { id: 'event', detectedAt: iso(-day + 1), previousUsedPercent: 80, usedPercent: 1, resetsAt: iso(5 * day) };

describe('Codex reset messages in the tray', () => {
  it('shows only the nearest known credit within 24 hours of expiry', () => {
    const data = {
      availableCount: 5,
      credits: [
        { id: 'one', expiresAt: iso(day) }, { id: 'two' },
        { id: 'three', expiresAt: iso(0) }, { id: 'four', expiresAt: iso(60_000) },
      ],
    };
    expect(activeResets(data, now).expiry).toBe(now + 60_000);
    expect(activeResets(data, now + 60_000).expiry).toBe(now + day);
    const later = { availableCount: 1, credits: [{ id: 'later', expiresAt: iso(day + 60_000) }] };
    expect(activeResets(later, now)).toMatchObject({ expiry: undefined, creditChange: now + 60_000 });
    expect(activeResets(later, now + 60_000).expiry).toBe(now + day + 60_000);
    expect(activeResets({ announcement: { ...announcement, scheduledAt: iso(2 * day) } }, now).announcement).toBeDefined();
    expect(activeResets(data, now + day).expiry).toBeUndefined();
    expect(activeResets({ ...data, availableCount: 0 }, now).expiry).toBeUndefined();
    expect(activeResets({ availableCount: 3 }, now).expiry).toBeUndefined();
    expect(activeResets({ availableCount: 1, credits: [{ id: 'one' }] }, now).expiry).toBeUndefined();
  });

  it('uses local calendar days for expiry times', () => {
    const clock = new Date(2026, 11, 28, 10).getTime();
    const at = (date: number, hour: number) => new Date(2026, 11, date, hour).getTime();
    expect(creditTime(at(28, 14), clock, 'zh-CN')).toBe('今天 14:00');
    expect(creditTime(at(29, 0), clock, 'zh-CN')).toBe('明天 00:00');
    expect(creditTime(at(30, 4), clock, 'en-US')).toBe('Dec 30 04:00');
  });

  it('never presents a hint expiry or recovery time as a countdown', () => {
    const alerts = { watch: { id: 'hint', observedAt: iso(-1), expiresAt: iso(day) }, recovery };
    expect(activeResets(alerts, now)).toEqual({ announcement: undefined, expiry: undefined, creditChange: Infinity });
    expect(activeResets({ ...alerts, announcement }, now).announcement).toEqual(announcement);
    expect(activeResets({ ...alerts, announcement }, now + day).announcement).toBeUndefined();
  });

  it('keeps the announcement relative, including the last minute and remote dates', () => {
    expect(resetCountdown(59_999)).toBe('<1m');
    expect(resetCountdown(60_000)).toBe('1m');
    expect(resetCountdown(5 * 60_000 + 900)).toBe('5m');
    expect(resetCountdown(60 * 60_000)).toBe('1h');
    expect(resetCountdown(135 * 60_000)).toBe('2h 15m');
    expect(resetCountdown(day)).toBe('1d');
    expect(resetCountdown(9 * day + 9_000_000)).toBe('9d 2h');
  });

  it('does not open untrusted announcement hosts', () => {
    for (const sourceUrl of ['https://x.com.invalid/site', 'file:///tmp/news', 'http://x.com/openai/status/123']) {
      expect(activeResets({ announcement: { ...announcement, sourceUrl } }, now).announcement).toBeUndefined();
    }
  });
});
