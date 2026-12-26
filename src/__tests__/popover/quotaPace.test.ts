import { describe, expect, it } from 'vitest';
import { quotaPaceHeadroom } from '../../popover/components/CodingPlanSection.js';
import type { QuotaWindow } from '../../server/quota/types.js';

const now = Date.parse('2026-12-22T14:00:00Z');
const quota: QuotaWindow = {
  id: 'primary', label: '5-Hour', durationMins: 300, usedPercent: 40, remainingPercent: 60,
  resetsAt: '2026-12-22T16:00:00Z',
};

describe('quota pace headroom', () => {
  it('measures the gap from actual usage to the elapsed fraction of each window', () => {
    const lowUsage = { ...quota, usedPercent: 1, remainingPercent: 99, resetsAt: '2026-12-22T15:00:00Z' };
    expect(quotaPaceHeadroom(lowUsage, now)).toBeCloseTo(79);
    expect(quotaPaceHeadroom({ ...lowUsage, durationMins: 10080 }, now)).toBeCloseTo(98.40476, 5);
    expect(quotaPaceHeadroom(quota, now)).toBeCloseTo(20);
    expect(quotaPaceHeadroom(quota, now + 30 * 60_000)).toBeCloseTo(30);
    expect(quotaPaceHeadroom(quota, now + 90 * 60_000)).toBeCloseTo(50);
  });

  it('stays inside the available balance and hides at or above the even pace', () => {
    expect(quotaPaceHeadroom({ ...quota, remainingPercent: 2 }, now)).toBe(2);
    expect(quotaPaceHeadroom({ ...quota, usedPercent: 0, remainingPercent: 100 }, now)).toBeCloseTo(60);
    expect(quotaPaceHeadroom({ ...quota, usedPercent: 60 }, now)).toBe(0);
    expect(quotaPaceHeadroom({ ...quota, usedPercent: 70 }, now)).toBe(0);
    expect(quotaPaceHeadroom({ ...quota, resetsAt: '2026-12-22T20:00:00Z' }, now)).toBe(0);
  });

  it('uses legacy labels only if no duration was supplied', () => {
    const noDuration = { ...quota, durationMins: undefined };
    expect(quotaPaceHeadroom(noDuration, now)).toBeCloseTo(20);
    expect(quotaPaceHeadroom({ ...noDuration, label: 'Weekly · Opus' }, now)).toBeCloseTo(58.80952, 5);
    expect(quotaPaceHeadroom({ ...noDuration, label: 'Monthly' }, now)).toBe(0);
    expect(quotaPaceHeadroom({ ...quota, durationMins: 1440 }, now)).toBe(0);
  });

  it('omits exhausted, unlimited, expired, or unknown windows', () => {
    for (const patch of [
      { usedPercent: 100 }, { remainingPercent: 0 }, { isUnlimited: true },
      { resetsAt: undefined }, { resetsAt: 'invalid' }, { resetsAt: new Date(now).toISOString() },
      { resetsAt: new Date(now - 1).toISOString() },
    ]) {
      expect(quotaPaceHeadroom({ ...quota, ...patch }, now)).toBe(0);
    }
  });
});

describe('5h borrowing from the same plan’s weekly pace', () => {
  const short: QuotaWindow = { ...quota, id: 'glm_5h', label: '5-Hour Window', limit: 12_000, resetsAt: undefined };
  const weekly: QuotaWindow = {
    id: 'glm_weekly', label: 'Weekly', durationMins: 10080, limit: 60_000,
    usedPercent: 40, remainingPercent: 60, resetsAt: '2026-12-26T02:00:00Z', // 50% elapsed
  };

  it('converts the weekly gap through the limits and caps it at the 5h balance, even without a 5h reset', () => {
    expect(quotaPaceHeadroom(short, now, [short, weekly])).toBe(50);
    const roomy = { ...weekly, usedPercent: 20, remainingPercent: 80 };
    expect(quotaPaceHeadroom(short, now, [short, roomy])).toBe(60);
    expect(quotaPaceHeadroom(weekly, now, [short, weekly])).toBe(10);
    const withReset = { ...short, resetsAt: quota.resetsAt };
    expect(quotaPaceHeadroom(withReset, now, [withReset, weekly])).toBe(50);
    expect(quotaPaceHeadroom(withReset, now, [withReset, { ...weekly, usedPercent: 55 }])).toBe(0);
  });

  it('rejects expired or invalid short windows, and falls back when weekly data is unusable', () => {
    for (const patch of [{ resetsAt: 'bad' }, { resetsAt: new Date(now).toISOString() },
      { resetsAt: '2026-12-22T20:00:00Z' }, { isUnlimited: true }]) {
      const invalid = { ...short, ...patch };
      expect(quotaPaceHeadroom(invalid, now, [invalid, weekly])).toBe(0);
    }
    const own = { ...short, resetsAt: quota.resetsAt };
    for (const patch of [{ limit: 0 }, { limit: undefined }, { resetsAt: undefined }, { resetsAt: 'bad' },
      { resetsAt: new Date(now - 1).toISOString() }, { resetsAt: '2026-12-30T00:00:00Z' }, { isUnlimited: true }]) {
      expect(quotaPaceHeadroom(own, now, [own, { ...weekly, ...patch }])).toBe(20);
    }
    expect(quotaPaceHeadroom(quota, now, [quota, weekly])).toBe(20);
  });

  it('matches Kimi’s 5-Hour Window and Weekly labels using the actual allowance ratio', () => {
    const five = { ...short, id: 'kimi_limit_0', limit: 1000 };
    const week = { ...weekly, id: 'kimi_weekly', limit: 2000 };
    expect(quotaPaceHeadroom(five, now, [week, five])).toBe(20);
  });

  it('prefers explicit limits to an estimate and caps estimated headroom at the short balance', () => {
    const five = { ...short, estimatedWeeklyToFiveHourRatio: 8 };
    expect(quotaPaceHeadroom(five, now, [five, weekly])).toBe(50);
    expect(quotaPaceHeadroom(five, now, [five, { ...weekly, limit: undefined }])).toBe(60);
  });

  it('falls back to the 5h clock without a usable ratio, unless the week has no headroom', () => {
    const week = { ...weekly, limit: undefined };
    for (const estimatedWeeklyToFiveHourRatio of [undefined, 0, -1, NaN, Infinity]) {
      const five = { ...quota, estimatedWeeklyToFiveHourRatio };
      expect(quotaPaceHeadroom(five, now, [five, week])).toBe(20);
      expect(quotaPaceHeadroom(five, now, [five, { ...week, usedPercent: 50 }])).toBe(0);
    }
    const estimated = { ...quota, estimatedWeeklyToFiveHourRatio: 5 };
    expect(quotaPaceHeadroom(estimated, now, [estimated, { ...week, resetsAt: undefined }])).toBe(20);
    expect(quotaPaceHeadroom(estimated, now, [estimated, { ...week, usedPercent: 60 }])).toBe(0);
  });

  it('keeps the estimated ratios and weekly balances of Antigravity model groups separate', () => {
    const gemini = { ...quota, id: 'gemini_5h', modelName: 'Gemini Models', estimatedWeeklyToFiveHourRatio: 5 };
    const claude = { ...quota, id: 'claude_5h', modelName: 'Claude and GPT models', estimatedWeeklyToFiveHourRatio: 3 };
    const geminiWeek = { ...weekly, id: 'gemini_weekly', limit: undefined, modelName: gemini.modelName };
    const claudeWeek = { ...geminiWeek, id: 'claude_weekly', modelName: claude.modelName, usedPercent: 45, remainingPercent: 55 };
    const windows = [gemini, claude, claudeWeek, geminiWeek];
    expect(quotaPaceHeadroom(gemini, now, windows)).toBe(50);
    expect(quotaPaceHeadroom(claude, now, windows)).toBe(15);
    expect(quotaPaceHeadroom(gemini, now, [gemini, claudeWeek])).toBe(20);
    expect(quotaPaceHeadroom(claude, now, [...windows, { ...claudeWeek, id: 'extra' }])).toBe(20);
  });

  it('does not mix model families or guess between ambiguous windows', () => {
    const a = { ...short, modelName: 'A' };
    const b = { ...weekly, modelName: 'B' };
    expect(quotaPaceHeadroom(a, now, [a, b])).toBe(0);
    expect(quotaPaceHeadroom(a, now, [a, b, { ...weekly, modelName: 'A' }])).toBe(50);
    expect(quotaPaceHeadroom(short, now, [short, { ...weekly, label: 'Weekly · Opus' }])).toBe(0);
    expect(quotaPaceHeadroom(short, now, [short, weekly, { ...weekly, id: 'extra' }])).toBe(0);
    expect(quotaPaceHeadroom(short, now, [short, weekly, { ...short, id: 'extra' }])).toBe(0);
  });
});
