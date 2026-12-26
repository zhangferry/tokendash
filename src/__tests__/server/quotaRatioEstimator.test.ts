import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { QuotaAdapterRegistry } from '../../server/quota/adapter.js';
import { QuotaService } from '../../server/quota/quotaService.js';
import { QuotaRatioEstimator } from '../../server/quota/ratioEstimator.js';
import { validateQuotaResponse } from '../../server/quota/schemas.js';
import type { QuotaSnapshot, QuotaWindow } from '../../server/quota/types.js';

const start = Date.parse('2026-12-22T14:00:00Z');
const iso = (minutes: number) => new Date(start + minutes * 60_000).toISOString();
function pair(s: number, w: number, modelName = 'Gemini Models'): QuotaWindow[] {
  return [
    { id: modelName + '-5h', label: '5-Hour', modelName, durationMins: 300, usedPercent: s, remainingPercent: 100 - s, resetsAt: iso(180) },
    { id: modelName + '-weekly', label: 'Weekly', modelName, durationMins: 10080, usedPercent: w, remainingPercent: 100 - w, resetsAt: iso(5000) },
  ];
}
function reading(min: number, s: number, w: number): QuotaSnapshot {
  return { provider: 'antigravity', displayName: 'Antigravity', fetchedAt: iso(min),
    freshness: 'live', windows: pair(s, w), status: { state: 'ok' } };
}
function ratio(estimator: QuotaRatioEstimator, snapshot: QuotaSnapshot) {
  return estimator.observe(snapshot).windows[0].estimatedWeeklyToFiveHourRatio;
}
function calibrate(estimator: QuotaRatioEstimator) {
  for (let i = 0; i <= 3; i++) {
    expect(ratio(estimator, reading(i, i * 10, 10 + i * 2))).toBe(i === 3 ? 5 : undefined);
  }
}

let directory: string | undefined;
afterEach(() => {
  if (directory) rmSync(directory, { recursive: true, force: true });
  directory = undefined;
});

describe('learning weekly to 5h capacity ratios', () => {
  it('requires three independent changes, ignores duplicates and resists one bad reading', () => {
    const estimator = new QuotaRatioEstimator();
    calibrate(estimator);
    expect(ratio(estimator, reading(4, 30, 16))).toBe(5);
    expect(ratio(estimator, reading(5, 50, 17))).toBe(5);
    expect(ratio(estimator, reading(6, 60, 19))).toBe(5);
  });

  it('accumulates rounded small steps without counting cache hits, errors, or old data', () => {
    const estimator = new QuotaRatioEstimator();
    ratio(estimator, reading(0, 0, 0));
    for (let i = 1; i <= 15; i++) {
      const invalid = reading(i, 80, 60);
      expect(ratio(estimator, { ...invalid, freshness: 'cached' })).toBeUndefined();
      expect(ratio(estimator, { ...invalid, freshness: 'stale' })).toBeUndefined();
      expect(ratio(estimator, { ...invalid, status: { state: 'timed_out' } })).toBeUndefined();
      expect(ratio(estimator, reading(i, i / 2, i / 10))).toBe(i === 15 ? 5 : undefined);
      expect(ratio(estimator, reading(i - 1, 70, 30))).toBeUndefined();
    }
  });

  it('never uses a difference spanning a reset and forgets history at the weekly boundary', () => {
    const estimator = new QuotaRatioEstimator();
    ratio(estimator, reading(0, 5, 1));
    ratio(estimator, reading(1, 10, 2));
    ratio(estimator, reading(2, 15, 3));
    const fresh = reading(181, 20, 4);
    fresh.windows[0].resetsAt = iso(460);
    expect(ratio(estimator, fresh)).toBeUndefined();
    const next = reading(182, 25, 5);
    next.windows[0].resetsAt = iso(460);
    expect(ratio(estimator, next)).toBe(5);
    const newWeek = reading(183, 30, 6);
    newWeek.windows[0].resetsAt = iso(460);
    newWeek.windows[1].resetsAt = iso(6000);
    expect(ratio(estimator, newWeek)).toBeUndefined();
  });

  it('does not trust conflicting changes, zero movement, missing timers or saturation', () => {
    const estimator = new QuotaRatioEstimator();
    const readings = [[0, 0], [10, 0], [10, 0], [20, 2], [25, 4], [30, 5], [100, 6]];
    readings.forEach(([s, w], i) => expect(ratio(estimator, reading(i, s, w))).toBeUndefined());
    for (let i = 0; i < 5; i++) {
      const sample = reading(10 + i, 10 * i, 18 + 2 * i);
      sample.windows[0].resetsAt = undefined;
      expect(ratio(estimator, sample)).toBeUndefined();
    }
  });

  it('separates providers, plans and model groups and preserves authoritative limits', () => {
    const estimator = new QuotaRatioEstimator();
    for (let i = 0; i <= 3; i++) {
      const snapshot = reading(i, 5 * i, i);
      snapshot.windows.push(...pair(3 * i, i, 'Claude and GPT models'));
      const result = estimator.observe(snapshot);
      if (i === 3) {
        expect(result.windows.map(w => w.estimatedWeeklyToFiveHourRatio)).toEqual([5, undefined, 3, undefined]);
        expect(snapshot.windows[0].estimatedWeeklyToFiveHourRatio).toBeUndefined();
      }
    }
    const next = reading(5, 20, 4);
    expect(ratio(estimator, { ...next, provider: 'claude' })).toBeUndefined();
    expect(ratio(estimator, { ...next, planName: 'Ultra' })).toBeUndefined();
    expect(ratio(estimator, { ...next, windows: [...next.windows, { ...next.windows[1], id: 'other' }] })).toBeUndefined();
    expect(ratio(estimator, { ...next, windows: next.windows.map(w => ({ ...w, isUnlimited: true })) })).toBeUndefined();
    expect(ratio(estimator, { ...next, windows: next.windows.map((w, i) => ({ ...w, limit: i ? 500 : 100 })) })).toBeUndefined();
  });

  it('keeps only bounded numeric history across restarts and tolerates corrupt or unwritable storage', () => {
    directory = mkdtempSync(join(tmpdir(), 'tokendash-ratio-'));
    const file = join(directory, 'ratios.json');
    writeFileSync(file, 'invalid');
    const estimator = new QuotaRatioEstimator(file);
    for (let i = 0; i < 12; i++) ratio(estimator, reading(i, 3 * i, 10 + i));
    const contents = readFileSync(file, 'utf8');
    expect(contents).not.toContain('Gemini');
    expect(JSON.parse(contents)[0][1].ratios).toHaveLength(7);
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(ratio(new QuotaRatioEstimator(file), reading(12, 33, 21))).toBe(3);
    calibrate(new QuotaRatioEstimator(join(file, 'unwritable.json')));
  });

  it('learns only from winning fetches and returns the estimate on cache hits through the API schema', async () => {
    const registry = new QuotaAdapterRegistry();
    let current = reading(0, 10, 5);
    let release!: (value: QuotaSnapshot) => void;
    const slow = new Promise<QuotaSnapshot>(resolve => { release = resolve; });
    let calls = 0;
    registry.register({ provider: 'antigravity', displayName: 'Antigravity', isConfigured: async () => true,
      fetch: async () => ++calls === 1 ? slow : current });
    const service = new QuotaService(registry, undefined, ['antigravity']);
    const first = service.fetchAll();
    await service.refreshAll();
    release(reading(1, 15, 6));
    await first;
    for (let i = 1; i <= 3; i++) {
      current = reading(i + 1, 10 + i * 10, 5 + i * 2);
      const response = validateQuotaResponse(await service.refreshAll());
      expect(response.providers[0].windows[0].estimatedWeeklyToFiveHourRatio).toBe(i === 3 ? 5 : undefined);
    }
    const result = await service.fetchAll();
    expect(result.providers[0].freshness).toBe('cached');
    expect(result.providers[0].windows[0].estimatedWeeklyToFiveHourRatio).toBe(5);
    expect(calls).toBe(5);
  });
});
