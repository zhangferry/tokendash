import { describe, expect, it, vi } from 'vitest';

import type { BlocksResponse } from '../../shared/types.js';
import type { QuotaProviderState, QuotaSnapshot } from '../../server/quota/types.js';
import { aggregate, computeBuckets, reaggregate, realtimeWindow } from '../../popover/aggregate.js';
import {
  currencyOf,
  formatCost,
  formatResetCountdown,
  formatTokens,
  shortDate,
  shortModelName,
  todayLabel,
  weekdayShort,
} from '../../popover/format.js';
import { evaluateLowQuota } from '../../popover/usePopoverData.js';
import type { DesktopSettings } from '../../popover/types.js';

function blocks(entries: Array<{ startTime: string; totalTokens: number }>): BlocksResponse {
  return {
    blocks: entries.map((entry, index) => ({
      id: `b${index}`,
      startTime: entry.startTime,
      endTime: entry.startTime,
      actualEndTime: null,
      isActive: false,
      isGap: false,
      entries: 1,
      tokenCounts: {
        inputTokens: 0,
        outputTokens: 0,
        cacheCreationInputTokens: 0,
        cacheReadInputTokens: 0,
      },
      totalTokens: entry.totalTokens,
    })),
  } as BlocksResponse;
}

const SETTINGS: DesktopSettings = {
  backgroundRefreshSecs: 3600,
  appearance: 'system',
  hourlyRange: '1d',
  launchAtLogin: false,
  lowQuotaNotifications: true,
  lowQuotaThresholdPercent: 80,
  codexResetAlertsEnabled: true,
};

describe('popover aggregation', () => {
  it('skeletonises the trailing 48h window on the 5-minute grid', () => {
    const now = new Date(2026, 9, 17, 13, 7, 30);
    const result = aggregate([blocks([{ startTime: '2026-10-17T13:05:00', totalTokens: 120 }])], now);
    // 48h plus the in-progress bucket, inclusive of the closing edge.
    expect(result.buckets.length).toBe((48 * 60) / 5 + 1);
    expect(result.granularityMatched).toBe(true);
    const peak = result.buckets.filter((bucket) => bucket.tokens > 0);
    expect(peak).toHaveLength(1);
    expect(peak[0].tokens).toBe(120);
    expect(peak[0].start.getTime()).toBe(new Date(2026, 9, 17, 13, 5).getTime());
  });

  it('falls back to today hour buckets for a legacy hour-aligned daemon', () => {
    const now = new Date(2026, 9, 17, 13, 30);
    const result = computeBuckets([blocks([{ startTime: '2026-10-17T13:00:00', totalTokens: 900 }])], now);
    expect(result.granularityMatched).toBe(false);
    expect(result.buckets).toHaveLength(24);
    expect(result.buckets[13].tokens).toBe(900);
    expect(result.buckets[13].isPeak).toBe(true);
  });

  it('reaggregates the 5-minute base into every chart range', () => {
    const now = new Date(2026, 9, 17, 13, 30);
    const base = aggregate(
      [
        blocks([
          { startTime: '2026-10-17T13:00:00', totalTokens: 100 },
          { startTime: '2026-10-17T13:05:00', totalTokens: 50 },
        ]),
      ],
      now,
    ).buckets;

    const hourly = reaggregate(base, '1d', now);
    expect(hourly).toHaveLength(24);
    expect(hourly[13].tokens).toBe(150);

    const fifteen = reaggregate(base, '15m', now);
    expect(fifteen.every((bucket) => bucket.minutes === 1)).toBe(true);
    expect(fifteen.reduce((sum, bucket) => sum + bucket.tokens, 0)).toBe(0);
  });

  it('places a repeated wall-clock minute inside the realtime window without changing explicit offsets', () => {
    vi.stubEnv('TZ', 'America/Los_Angeles');
    try {
      const now = new Date('2026-11-01T01:05:00-08:00');
      const result = aggregate([blocks([
        { startTime: '2026-11-01T01:55:00', totalTokens: 3 },
        { startTime: '2026-11-01T01:02:00', totalTokens: 7 },
        { startTime: '2026-11-01T01:02:00-07:00', totalTokens: 100 },
      ])], now, 1, realtimeWindow(now));
      expect(result.buckets.filter(b => b.tokens).map(b => b.tokens)).toEqual([3, 7]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('covers 16 minutes of 1-minute buckets in the realtime window', () => {
    const now = new Date(2026, 9, 17, 13, 30, 40);
    const window = realtimeWindow(now);
    const result = aggregate([blocks([{ startTime: '2026-10-17T13:30:00', totalTokens: 7 }])], now, 1, window);
    expect(result.buckets).toHaveLength(16);
    expect(result.buckets[15].tokens).toBe(7);
  });
});

describe('popover formatting', () => {
  it('matches the macOS badge thresholds', () => {
    expect(formatTokens(0)).toBe('0');
    expect(formatTokens(999)).toBe('999');
    expect(formatTokens(1_234)).toBe('1.2K');
    expect(formatTokens(1_045_000)).toBe('1.0M');
    expect(formatTokens(999_999_999)).toBe('1B');
    expect(formatCost(0.049)).toBe('$0');
    expect(formatCost(4.5)).toBe('$4.50');
    expect(formatCost(45)).toBe('$45.0');
    expect(formatCost(1234)).toBe('$1234');
  });

  it('converts costs to yuan for the Chinese UI using the dashboard exchange rate', () => {
    expect(currencyOf('zh-CN')).toBe('CNY');
    expect(currencyOf('en')).toBe('USD');
    // en → $, unchanged by the exchange rate
    expect(formatCost(4.5, { currency: 'USD', exchangeRate: 7 })).toBe('$4.50');
    // zh → ¥ with the exchange rate applied (default 6)
    expect(formatCost(4.5, { currency: 'CNY' })).toBe('¥27.0');
    expect(formatCost(4.5, { currency: 'CNY', exchangeRate: 7 })).toBe('¥31.5');
    expect(formatCost(0.001, { currency: 'CNY' })).toBe('¥0');
    expect(formatCost(0.01, { currency: 'CNY' })).toBe('¥0.06');
    expect(formatCost(1234, { currency: 'CNY', exchangeRate: 7 })).toBe('¥8638');
  });

  it('formats dates and reset countdowns per locale', () => {
    const now = new Date(2026, 11, 3, 8, 47);
    expect(todayLabel(now, 'en-US')).toBe('Dec 3, 08:47');
    expect(todayLabel(now, 'zh-CN')).toBe('12月3日 08:47');
    expect(weekdayShort('2026-12-3', 'en-US')).toBe('Thu');
    expect(weekdayShort('2026-12-3', 'zh-CN')).toBe('周四');
    expect(shortDate('2026-11-3', 'en-US')).toBe('Nov 3');
    expect(shortDate('2026-11-3', 'zh-CN')).toBe('11月3日');
    const inThreeHours = new Date(now.getTime() + 3 * 3600_000 + 20 * 60_000).toISOString();
    expect(formatResetCountdown(inThreeHours, now, 'en-US')).toBe('in 3h 20m');
    expect(formatResetCountdown(inThreeHours, now, 'zh-CN')).toBe('3 小时 20 分钟后');
    expect(formatResetCountdown(now.toISOString(), now, 'en-US')).toBe('soon');
    expect(formatResetCountdown(now.toISOString(), now, 'zh-CN')).toBe('即将重置');
    const far = new Date(2026, 11, 20).toISOString();
    expect(formatResetCountdown(far, now, 'en-US')).toBe('on Dec 20');
    expect(formatResetCountdown(far, now, 'zh-CN')).toBe('12月20日');
    expect(formatResetCountdown('not a date', now, 'en-US')).toBeNull();
  });

  it('shortens Claude model names and leaves others alone', () => {
    expect(shortModelName('claude-sonnet-4-6')).toBe('Sonnet 4');
    expect(shortModelName('claude-opus-4-1')).toBe('Opus 4');
    expect(shortModelName('GLM-5.1')).toBe('GLM-5.1');
  });
});

describe('low quota notifications', () => {
  const snapshot = (usedPercent: number, state: QuotaProviderState = 'ok'): QuotaSnapshot => ({
    provider: 'glm',
    displayName: 'GLM Coding Plan',
    fetchedAt: '2026-10-17T13:00:00Z',
    freshness: state === 'ok' ? 'live' : 'stale',
    windows: [
      {
        id: 'five_hour',
        label: '5-Hour Window',
        usedPercent,
        remainingPercent: 100 - usedPercent,
        isUnlimited: false,
      },
    ],
    status: { state },
  });

  it('uses the percentage consumed, including the exact threshold, like macOS', () => {
    const alerted = new Set<string>();
    const counts = [20, 21, 79, 80, 81, 79, 80].map(used =>
      evaluateLowQuota([snapshot(used)], SETTINGS, alerted).length);
    expect(counts).toEqual([0, 0, 0, 1, 0, 0, 1]);
  });

  it('honors custom thresholds without rounding usage up', () => {
    const settings = { ...SETTINGS, lowQuotaThresholdPercent: 65 };
    const alerted = new Set<string>();
    expect(evaluateLowQuota([snapshot(64.9)], settings, alerted)).toHaveLength(0);
    expect(evaluateLowQuota([snapshot(65)], settings, alerted)).toHaveLength(1);
  });

  it('fires once per window and resets when usage recovers', () => {
    const alerted = new Set<string>();
    const first = evaluateLowQuota([snapshot(85)], SETTINGS, alerted);
    expect(first).toHaveLength(1);
    expect(first[0].title).toBe('GLM Coding Plan quota low');
    expect(evaluateLowQuota([snapshot(85)], SETTINGS, alerted)).toHaveLength(0);
    expect(evaluateLowQuota([snapshot(10, 'timed_out')], SETTINGS, alerted)).toHaveLength(0);
    expect(evaluateLowQuota([snapshot(90)], SETTINGS, alerted)).toHaveLength(0);
    expect(evaluateLowQuota([snapshot(10)], SETTINGS, alerted)).toHaveLength(0);
    expect(alerted.size).toBe(0);
    expect(evaluateLowQuota([snapshot(90)], SETTINGS, alerted)).toHaveLength(1);
  });

  it('localises low quota notifications', () => {
    const alerted = new Set<string>();
    const first = evaluateLowQuota([snapshot(85)], SETTINGS, alerted, 'zh-CN');
    expect(first[0].title).toBe('GLM Coding Plan 额度不足');
    expect(first[0].body).toBe('5-Hour Window：已用 85% — 剩余 15%');
  });

  it('ignores disabled notifications, failed refreshes and unlimited windows', () => {
    const alerted = new Set<string>();
    const unlimited = snapshot(100);
    unlimited.windows[0].isUnlimited = true;
    expect(evaluateLowQuota([snapshot(90)], { ...SETTINGS, lowQuotaNotifications: false }, alerted)).toHaveLength(0);
    expect(evaluateLowQuota([snapshot(90, 'error')], SETTINGS, alerted)).toHaveLength(0);
    expect(evaluateLowQuota([unlimited], SETTINGS, alerted)).toHaveLength(0);
    expect(alerted.size).toBe(0);
  });
});
