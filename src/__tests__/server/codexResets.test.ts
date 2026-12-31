import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { codexSnapshot } from '../../server/quota/adapters/codex.js';
import { CodexResetTracker } from '../../server/quota/codexResets.js';
import { QuotaAdapterRegistry } from '../../server/quota/adapter.js';
import { QuotaService } from '../../server/quota/quotaService.js';
import { validateQuotaSnapshot } from '../../server/quota/schemas.js';
import type { QuotaSnapshot } from '../../server/quota/types.js';

const now = Date.parse('2026-12-27T01:20:00Z');
const min = 60_000;
const week = 10080;
const iso = (m: number) => new Date(now + m * min).toISOString();
function reading(at: number, usedPercent: number, end: number, accountId = 'my-account', planType = 'pro') {
  const primary = { usedPercent, windowDurationMins: week, resetsAt: (now + end * min) / 1000 };
  return { ...codexSnapshot({ accountId, ordinaryUsageAllowed: true,
    rateLimitsByLimitId: { codex: { primary, planType } } }), fetchedAt: iso(at) };
}

function observe(tracker: CodexResetTracker, snapshot: QuotaSnapshot & { codexWeekKey?: string }) {
  return tracker.observe(validateQuotaSnapshot(snapshot), snapshot.codexWeekKey).codexResets?.recovery;
}

afterEach(() => { vi.useRealTimers(); });

describe('Codex reset credits', () => {
  it('keeps the authoritative total, filters stale details, never transmits redemption or account IDs', () => {
    vi.useFakeTimers({ toFake: ['Date'] }).setSystemTime(now);
    const credit = { id: 'opaque-secret', expiresAt: now / 1000 + 3600, status: 'available' };
    const snapshot = codexSnapshot({ accountId: 'private-account', rateLimitResetCredits: {
      availableCount: 6, credits: [credit, credit, { ...credit, id: 'none', expiresAt: null },
        { ...credit, id: 'expired', expiresAt: now / 1000 }, { ...credit, id: 'bad', expiresAt: 1e25 },
        { ...credit, id: 'used', status: 'redeemed' }, null],
    } });
    const out = validateQuotaSnapshot(snapshot);
    expect(out.codexResets?.availableCount).toBe(5);
    expect(out.codexResets?.credits).toEqual([{ id: expect.stringMatching(/^[a-f0-9]{64}$/), expiresAt: iso(60) },
      { id: expect.any(String) }]);
    expect(JSON.stringify(out)).not.toMatch(/opaque-secret|private-account|codexWeekKey/);
  });

  it('distinguishes missing, zero and count-only without fabricating deadlines', () => {
    const parse = (raw: unknown) => codexSnapshot({ rateLimitResetCredits: raw }).codexResets;
    expect(parse(null)).toBeUndefined();
    expect(parse({ availableCount: -1 })).toBeUndefined();
    expect(parse({ availableCount: 0 })).toEqual({ availableCount: 0 });
    expect(parse({ availableCount: 2, credits: null })).toEqual({ availableCount: 2 });
    expect(parse({ availableCount: 2, credits: [] })).toEqual({ availableCount: 2, credits: [] });
  });
});

describe('early weekly recovery', () => {
  it('links the same reset to earlier alerts even if the feed cleared before the account caught up', () => {
    const dir = mkdtempSync(join(tmpdir(), 'td-reset-'));
    const file = join(dir, 'state.json');
    const watch = { id: '123', observedAt: iso(-5), expiresAt: iso(120) };
    const announcement = { id: '456', scheduledAt: iso(55), sourceUrl: 'https://x.com/OpenAI/status/456' };
    try {
      const tracker = new CodexResetTracker(file);
      const first = reading(0, 20, 4000);
      const initial = validateQuotaSnapshot({ ...first, codexResets: { watch } });
      expect(tracker.observe(initial, first.codexWeekKey).codexResets).toEqual({ watch });
      observe(tracker, { ...reading(15, 24, 4000), codexResets: { announcement } });
      observe(tracker, reading(56, 27, 4000));
      const after = new CodexResetTracker(file);
      const recovery = observe(after, reading(70, 0, week + 62));
      expect(recovery).toMatchObject({ previousUsedPercent: 27, usedPercent: 0, announcementId: '456', watchId: '123' });
      expect(observe(new CodexResetTracker(file), reading(90, 1, week + 62))).toEqual(recovery);
      observe(after, reading(100, 5, week + 62));
      const next = observe(after, reading(130, 0, week + 125));
      expect(next).toBeDefined();
      expect(next?.announcementId).toBeUndefined();
      expect(next?.watchId).toBeUndefined();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('retires a cached hint on recovery and keeps a new hint separate', () => {
    const tracker = new CodexResetTracker();
    const check = (sample: ReturnType<typeof reading>, id: string, at: number) => {
      const watch = { id, observedAt: iso(at), expiresAt: iso(160) };
      return tracker.observe(validateQuotaSnapshot({ ...sample, codexResets: { watch } }), sample.codexWeekKey).codexResets;
    };
    expect(check(reading(0, 27, 4000), '1', -1)?.watch?.id).toBe('1');
    const result = check(reading(60, 0, week + 55), '1', -1);
    expect(result?.watch).toBeUndefined();
    expect(result?.recovery?.watchId).toBe('1');
    expect(check(reading(65, 2, week + 55), '1', -1)?.watch).toBeUndefined();
    expect(check(reading(80, 3, week + 55), '2', 70)?.watch?.id).toBe('2');
  });

  it('does not associate an old expired watch with a later reset', () => {
    const tracker = new CodexResetTracker();
    const watch = { id: '123', observedAt: iso(-5), expiresAt: iso(10) };
    observe(tracker, { ...reading(0, 27, 4000), codexResets: { watch } });
    const recovery = observe(tracker, reading(1450, 0, week + 1445));
    expect(recovery).toBeDefined();
    expect(recovery?.watchId).toBeUndefined();
  });

  it('retires a previously shown countdown after recovery, without hiding credits or later announcements', () => {
    const tracker = new CodexResetTracker();
    const check = (sample: ReturnType<typeof reading>, id: string, availableCount: number) => {
      const announcement = { id, scheduledAt: iso(120), sourceUrl: 'https://x.com/OpenAI/status/' + id };
      const snapshot = validateQuotaSnapshot({ ...sample, codexResets: { announcement, availableCount } });
      return tracker.observe(snapshot, sample.codexWeekKey).codexResets;
    };
    expect(check(reading(0, 82, 4000), '1', 1)?.announcement).toBeDefined();
    const after = check(reading(60, 1, week + 55), '1', 1);
    expect(after?.announcement).toBeUndefined();
    expect(after).toMatchObject({ recovery: { previousUsedPercent: 82, usedPercent: 1 }, availableCount: 1 });
    expect(check(reading(70, 2, week + 55), '1', 1)?.announcement).toBeUndefined();
    expect(check(reading(80, 5, week + 55), '2', 1)?.announcement?.id).toBe('2');
    // A credit redemption can reset one account before the public event.
    const redeemed = check(reading(85, 0, week + 83), '2', 0);
    expect(redeemed?.announcement?.id).toBe('2');
    expect(redeemed?.recovery).toBeUndefined();
  });

  it('survives restarts and carries the original observed change for only one day', () => {
    const dir = mkdtempSync(join(tmpdir(), 'td-reset-'));
    const file = join(dir, 'cache.json');
    try {
      expect(observe(new CodexResetTracker(file), reading(0, 82, 4000))).toBeUndefined();
      const recovery = observe(new CodexResetTracker(file), reading(60, 1, week + 55));
      expect(recovery).toMatchObject({ detectedAt: iso(60), previousUsedPercent: 82, usedPercent: 1, resetsAt: iso(week + 55) });
      const reloaded = new CodexResetTracker(file);
      expect(observe(reloaded, reading(100, 7, week + 55))).toEqual(recovery);
      expect(observe(reloaded, reading(1500, 32, week + 55))).toBeUndefined();
      expect(readFileSync(file, 'utf8')).not.toContain('my-account');
      if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it.each([
    ['scheduled rollover', reading(4001, 1, week + 4000)],
    ['a changed account', reading(60, 1, week + 60, 'different')],
    ['a changed plan', reading(60, 1, week + 60, 'my-account', 'plus')],
    ['missing identity', reading(60, 1, week + 60, '')],
    ['unchanged window', reading(60, 1, 4000)],
    ['small clock drift', reading(60, 1, 4000.5)],
    ['no counter drop', reading(60, 83, week + 60)],
    ['impossible future start', reading(60, 1, week + 100)],
    ['old recovery after a long gap', reading(2000, 1, week + 10)],
    ['out of order read', reading(-1, 0, week - 1)],
  ] as const)('ignores %s', (_, next) => {
    const tracker = new CodexResetTracker();
    observe(tracker, reading(0, 82, 4000));
    expect(observe(tracker, next)).toBeUndefined();
  });

  it('handles secondary weekly windows after exhaustion, ignores placeholder zeros and blocked usage', () => {
    const tracker = new CodexResetTracker();
    const sample = (usedPercent?: number, ordinaryUsageAllowed: boolean | null = true) => codexSnapshot({
      accountId: 'one', ordinaryUsageAllowed, rateLimits: { primary: { usedPercent: 0, windowDurationMins: 300 },
        secondary: { usedPercent, windowDurationMins: week, resetsAt: (now + min * (usedPercent === 100 ? 300 : week)) / 1000 } },
    });
    vi.useFakeTimers({ toFake: ['Date'] }).setSystemTime(now - min);
    observe(tracker, sample(100, false));
    vi.setSystemTime(now);
    expect(observe(tracker, sample())).toBeUndefined();
    expect(observe(tracker, sample(0, false))).toBeUndefined();
    expect(observe(tracker, sample(0, null))).toBeUndefined();
    expect(codexSnapshot({ accountId: 'one', rateLimits: {
      primary: { usedPercent: 0, windowDurationMins: week },
    } }).codexWeekKey).toBeUndefined();
    expect(observe(tracker, sample(0))).toMatchObject({ previousUsedPercent: 100, usedPercent: 0 });
  });

  it('isolates the background reader, preserves announcements and never trusts superseded responses', async () => {
    const registry = new QuotaAdapterRegistry();
    const other = vi.fn(async () => true);
    registry.register({ provider: 'glm', displayName: 'GLM', isConfigured: other, fetch: async () => { throw Error(); } });
    let release!: (value: ReturnType<typeof reading>) => void;
    const slow = new Promise<ReturnType<typeof reading>>(resolve => { release = resolve; });
    let n = 0;
    const announcement = { id: '1', scheduledAt: iso(100), sourceUrl: 'https://x.com/OpenAI/status/1' };
    registry.register({ provider: 'codex', displayName: 'Codex', isConfigured: async () => true, fetch: async () => {
      if (++n === 1) return slow;
      if (n === 2) return reading(0, 82, 4000);
      return { ...reading(60, 1, week + 55), codexResets: { announcement } };
    } });
    const service = new QuotaService(registry);
    const initial = service.fetchAll('codex');
    await service.refreshAll('codex');
    release(reading(5, 4, 4000));
    await initial;
    const { providers } = await service.refreshAll('codex');
    expect(other).not.toHaveBeenCalled();
    expect(providers).toHaveLength(1);
    expect(providers[0]).not.toHaveProperty('codexWeekKey');
    expect(providers[0].codexResets).toMatchObject({ announcement, recovery: { previousUsedPercent: 82, usedPercent: 1 } });
    expect((await service.fetchAll('codex')).providers[0].codexResets).toEqual(providers[0].codexResets);
    expect((await new QuotaService(registry, undefined, []).fetchAll('codex')).providers).toEqual([]);
  });
});
