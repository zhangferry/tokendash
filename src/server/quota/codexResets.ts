import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { z } from 'zod';
import { CodexResetRecoverySchema } from './schemas.js';
import type { QuotaSnapshot } from './types.js';

const DAY = 86_400_000;
const TOLERANCE = 60_000;
// Feed entries often disappear before rollout reaches the account. Correlate
// by the start of the new weekly window, even if the app woke up much later.
const ROLLOUT_GRACE = 60 * 60_000;
const baseline = z.object({
  key: z.string().regex(/^[a-f0-9]{64}$/),
  at: z.number(),
  end: z.number(),
  used: z.number().min(0).max(100),
  recovery: CodexResetRecoverySchema.optional(),
  announcementId: z.string().optional(),
  scheduledAt: z.number().optional(),
  watchId: z.string().optional(),
  watchUntil: z.number().optional(),
  retiredId: z.string().optional(),
  creditCount: z.number().int().nonnegative().optional(),
});

/** Keep only the current account's most recent weekly reading and short-lived notice. */
export class CodexResetTracker {
  private previous?: z.infer<typeof baseline>;

  constructor(private readonly file?: string) {
    if (file) {
      try { this.previous = baseline.parse(JSON.parse(readFileSync(file, 'utf8'))); }
      catch { /* First launch or an invalid baseline. */ }
    }
  }

  observe(snapshot: QuotaSnapshot, key?: string): QuotaSnapshot {
    if (!key || snapshot.provider !== 'codex' || snapshot.status.state !== 'ok'
        || snapshot.freshness !== 'live') return snapshot;
    const weeks = snapshot.windows.filter(w => /^codex_(codex|primary)_(primary|secondary)$/.test(w.id)
      && w.durationMins === 10080 && !w.isUnlimited);
    if (weeks.length !== 1 || !weeks[0].resetsAt) return snapshot;
    const { usedPercent: used, resetsAt } = weeks[0];
    const at = Date.parse(snapshot.fetchedAt);
    const end = Date.parse(resetsAt);
    const start = end - 7 * DAY;
    if (!(end > at && start <= at + TOLERANCE)) return snapshot;
    const prev = this.previous?.key === key ? this.previous : undefined;
    if (prev && at < prev.at) return snapshot;

    // A clock correction or a counter change alone is insufficient. The previous
    // week must still be live and the new week must have started between reads.
    const sameWeek = prev && Math.abs(end - prev.end) <= TOLERANCE;
    const { announcement, watch, availableCount: creditCount } = snapshot.codexResets ?? {};
    const reference = sameWeek ? at : start;
    // Older baselines only stored the post ID and the timestamp of the read.
    const scheduled = prev?.scheduledAt ?? prev?.at;
    let announcementId = scheduled != null && reference <= scheduled + ROLLOUT_GRACE
      && prev?.announcementId !== prev?.retiredId ? prev?.announcementId : undefined;
    let watchId = prev?.watchUntil != null && reference <= prev.watchUntil + ROLLOUT_GRACE ? prev.watchId : undefined;
    let retiredId = prev?.retiredId;
    let recovery = sameWeek ? prev.recovery : undefined;
    if (recovery && at - Date.parse(recovery.detectedAt) >= DAY) recovery = undefined;
    // A redeemed credit can move this account's week independently of a global
    // reset. Keep any outstanding public notices intact in that case.
    const spentCredit = prev?.creditCount != null && creditCount != null && creditCount < prev.creditCount;
    if (prev && !spentCredit && prev.end > at + TOLERANCE && end > prev.end + TOLERANCE
        && start >= prev.at - TOLERANCE && at - start < DAY && prev.used - used >= 1) {
      recovery = {
        id: createHash('sha256').update(key + ':' + end).digest('hex'),
        detectedAt: snapshot.fetchedAt, previousUsedPercent: prev.used, usedPercent: used, resetsAt,
        announcementId, watchId,
      };
      if (recovery.announcementId) retiredId = recovery.announcementId;
    }

    // Consume the old association only once. The feed can already contain the
    // next announcement when this account's reset reaches us.
    if (!sameWeek && !spentCredit) {
      announcementId = undefined;
      watchId = undefined;
    }
    const hideAnnouncement = announcement && announcement.id === retiredId;
    const hideWatch = watch && recovery && (watch.id === recovery.watchId || Date.parse(watch.observedAt) <= start);
    let scheduledAt = announcementId ? scheduled : undefined;
    let watchUntil = watchId ? prev?.watchUntil : undefined;
    if (announcement && !hideAnnouncement) {
      announcementId = announcement.id;
      scheduledAt = Date.parse(announcement.scheduledAt);
    }
    if (watch && !hideWatch) {
      watchId = watch.id;
      watchUntil = Date.parse(watch.expiresAt);
    }
    if (!sameWeek || prev.used !== used || prev.recovery !== recovery
        || prev.announcementId !== announcementId || prev.scheduledAt !== scheduledAt
        || prev.watchId !== watchId || prev.watchUntil !== watchUntil || prev.creditCount !== creditCount) {
      this.previous = { key, at, end: sameWeek ? prev.end : end, used, recovery, announcementId, scheduledAt,
        watchId, watchUntil, retiredId, creditCount };
      if (this.file) this.save(this.file);
    }
    if (!recovery && !hideAnnouncement && !hideWatch) return snapshot;
    const codexResets = { ...snapshot.codexResets, recovery };
    if (hideAnnouncement) delete codexResets.announcement;
    if (hideWatch) delete codexResets.watch;
    return { ...snapshot, codexResets };
  }

  private save(file: string): void {
    const tmp = file + '.' + randomUUID() + '.tmp';
    try {
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      writeFileSync(tmp, JSON.stringify(this.previous), { mode: 0o600, flag: 'wx' });
      renameSync(tmp, file);
    } catch {
      try { rmSync(tmp, { force: true }); } catch { /* Best effort on a read-only disk. */ }
    }
  }
}
