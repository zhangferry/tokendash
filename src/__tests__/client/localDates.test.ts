import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { formatDate } from '../../client/utils/formatters.js';
import { filterByTime } from '../../client/utils/localDates.js';
import { align, legacyHourBuckets, reaggregate, startOfHour } from '../../popover/aggregate.js';
import { derivePopoverData } from '../../popover/usePopoverData.js';

describe('local calendar days in Los Angeles', () => {
  beforeAll(() => { vi.stubEnv('TZ', 'America/Los_Angeles'); });
  afterAll(() => { vi.unstubAllEnvs(); });

  it('keeps daily labels on their calendar date and converts absolute timestamps', () => {
    expect(formatDate('2026-03-09')).toBe('Mar 9');
    expect(formatDate('2026-03-09T00:00:00Z')).toBe('Mar 8');
  });

  it('matches daily keys, local hour buckets and offset timestamps across midnight', () => {
    const now = new Date('2026-03-09T07:30:00Z');
    const days = ['2026-03-08', '2026-03-09', '2026-03-10'].map(date => ({ date }));
    const blocks = [
      '2026-03-09T06:59:59Z',
      '2026-03-09T00:00:00',
      '2026-03-09T07:10:00Z',
      '2026-03-09T08:20:00+01:00',
      '2026-03-10T00:00:00',
      'invalid',
    ].map(startTime => ({ startTime }));
    expect(filterByTime(days, 'today', now)).toEqual([days[1]]);
    expect(filterByTime(blocks, 'today', now)).toEqual(blocks.slice(1, 4));
    expect(filterByTime(days, 'all', now)).toEqual(days);
  });

  it.each([
    ['7d', '2026-03-03', '2026-03-02'],
    ['30d', '2026-02-08', '2026-02-07'],
    ['60d', '2026-01-09', '2026-01-08'],
  ] as const)('includes exactly %s local dates through today across spring DST', (range, first, previous) => {
    const now = new Date('2026-03-09T00:30:00-07:00');
    const days = [previous, first, '2026-03-09', '2026-03-10'].map(date => ({ date }));
    const blocks = [previous + 'T23:59:59', first + 'T00:00:00'].map(startTime => ({ startTime }));
    expect(filterByTime(days, range, now)).toEqual(days.slice(1, 3));
    expect(filterByTime(blocks, range, now)).toEqual([blocks[1]]);
  });

  it.each([
    ['2026-03-08T23:35:14.987-07:00', 23],
    ['2026-11-01T23:35:14.987-08:00', 25],
  ] as const)('covers exactly the local day on %s', (time, hours) => {
    const now = new Date(time);
    const start = align(now, 5);
    expect(start.getHours()).toBe(23);
    expect(start.getMinutes()).toBe(35);
    const base = [{ start, minutes: 5, tokens: 123, isPeak: true }];
    const today = reaggregate(base, '1d', now);
    expect(today).toHaveLength(hours);
    expect(today.at(-1)?.tokens).toBe(123);
    expect(legacyHourBuckets([], now)).toHaveLength(hours);
  });

  it('keeps both occurrences of the repeated fall-back hour distinct for explicit offsets', () => {
    const first = new Date('2026-11-01T01:35:00-07:00');
    const second = new Date('2026-11-01T01:35:00-08:00');
    expect(startOfHour(second).getTime() - startOfHour(first).getTime()).toBe(3600_000);
  });

  it('keeps seven consecutive popover trend dates after spring DST', () => {
    const { trend } = derivePopoverData([], [], new Date('2026-03-09T00:30:00-07:00'));
    expect(trend.map(point => point.date)).toEqual([
      '2026-03-03', '2026-03-04', '2026-03-05', '2026-03-06',
      '2026-03-07', '2026-03-08', '2026-03-09',
    ]);
  });
});
