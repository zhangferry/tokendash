import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { z } from 'zod';
import { windowFamily } from '../../shared/quotaWindow.js';
import type { QuotaSnapshot, QuotaWindow } from './types.js';

const MAX_SAMPLES = 7;
const MAX_GROUPS = 64;
const percent = z.number().min(0).max(100);
const historySchema = z.object({
  at: z.number(), weekEnd: z.number(), shortEnd: z.number().nullable(),
  short: percent, week: percent, baseShort: percent, baseWeek: percent,
  ratios: z.array(z.number().positive().max(200)).max(MAX_SAMPLES),
});
type History = z.infer<typeof historySchema>;
const savedHistory = z.array(z.tuple([z.string().regex(/^[0-9a-f]{64}$/), historySchema])).max(MAX_GROUPS);

function consensus(ratios: number[]): number | undefined {
  if (ratios.length < 3) return;
  const sorted = [...ratios].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  const nearby = sorted.filter(r => Math.abs(r - median) <= median * 0.2);
  if (nearby.length < 3 || nearby.length * 3 < ratios.length * 2) return;
  return nearby[Math.floor((nearby.length - 1) / 2)];
}

function observePair(previous: History | undefined, at: number, short: QuotaWindow, week: QuotaWindow): History | undefined {
  const weekEnd = Date.parse(week.resetsAt ?? '');
  const shortEnd = short.resetsAt == null ? null : Date.parse(short.resetsAt);
  if (!(weekEnd > at && weekEnd - at <= 7 * 86400_000)) return;
  if (shortEnd !== null && !(shortEnd > at && shortEnd - at <= 5 * 3600_000)) return;
  if (previous && previous.at >= at) return;

  const s = short.usedPercent, w = week.usedPercent;
  const sameWeek = previous && previous.weekEnd === weekEnd && w >= previous.week;
  // Carry confirmed samples across 5h boundaries, never the difference spanning a reset.
  const ratios = sameWeek ? previous.ratios : [];
  const next = { at, weekEnd, shortEnd, short: s, week: w, baseShort: s, baseWeek: w, ratios };
  if (!sameWeek || shortEnd !== previous.shortEnd || s < previous.short) return next;
  if (s === previous.short && w === previous.week) return previous;
  if (shortEnd === null || s === 100 || w === 100) return next;

  // Normalized percentages have 0.1 point precision. Accumulate small changes
  // until rounding noise is a small part of both deltas. Never reuse a sample.
  const ds = Math.round((s - previous.baseShort) * 10);
  const dw = Math.round((w - previous.baseWeek) * 10);
  if (ds < 10 || dw < 5) {
    return { ...next, baseShort: previous.baseShort, baseWeek: previous.baseWeek };
  }
  return { ...next, ratios: [...ratios, ds / dw].slice(-MAX_SAMPLES) };
}

/** One week of bounded calibration per plan and model. No credentials or prompt data. */
export class QuotaRatioEstimator {
  private readonly history = new Map<string, History>();

  constructor(private readonly file?: string) {
    if (!file) return;
    try {
      for (const [key, value] of savedHistory.parse(JSON.parse(readFileSync(file, 'utf8')))) {
        this.history.set(key, value);
      }
    } catch { /* First launch or unreadable cache. Start with independent clocks. */ }
  }

  observe(snapshot: QuotaSnapshot): QuotaSnapshot {
    const at = Date.parse(snapshot.fetchedAt);
    if (!Number.isFinite(at) || snapshot.freshness !== 'live' || snapshot.status.state !== 'ok') return snapshot;
    let changed = false;
    for (const [key, value] of this.history) {
      if (value.weekEnd <= at) {
        this.history.delete(key);
        changed = true;
      }
    }
    const groups = new Map<string, QuotaWindow[]>();
    for (const window of snapshot.windows) {
      if (window.durationMins !== 300 && window.durationMins !== 10080) continue;
      const family = windowFamily(window);
      const group = groups.get(family) ?? [];
      group.push(window);
      groups.set(family, group);
    }
    const estimates = new Map<QuotaWindow, number>();
    for (const [family, group] of groups) {
      if (group.length !== 2) continue;
      const short = group.find(w => w.durationMins === 300);
      const week = group.find(w => w.durationMins === 10080);
      if (!short || !week || short.isUnlimited || week.isUnlimited) continue;
      if ((short.limit ?? 0) > 0 && (week.limit ?? 0) > 0) continue;
      const key = createHash('sha256').update(JSON.stringify([
        snapshot.provider, snapshot.planName, family, short.id, week.id,
      ])).digest('hex');
      const previous = this.history.get(key);
      const next = observePair(previous, at, short, week);
      if (!next) continue;
      if (next !== previous) {
        this.history.set(key, next);
        changed = true;
      }
      const ratio = consensus(next.ratios);
      if (ratio !== undefined) estimates.set(short, ratio);
    }
    while (this.history.size > MAX_GROUPS) this.history.delete(this.history.keys().next().value!);
    if (changed && this.file) this.save(this.file);
    if (!estimates.size) return snapshot;
    return { ...snapshot, windows: snapshot.windows.map(w => estimates.has(w)
      ? { ...w, estimatedWeeklyToFiveHourRatio: estimates.get(w) } : w) };
  }

  private save(file: string): void {
    const tmp = file + '.' + randomUUID() + '.tmp';
    try {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(tmp, JSON.stringify([...this.history]), { mode: 0o600, flag: 'wx' });
      renameSync(tmp, file);
    } catch {
      // A read-only home directory must not turn a good quota response into an error.
      try { rmSync(tmp, { force: true }); } catch { /* best effort */ }
    }
  }
}
