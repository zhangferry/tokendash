import { useEffect, useReducer, useRef, type ReactNode } from 'react';
import { useI18n } from '../../client/i18n/I18nProvider.js';
import type { CodexResets } from '../../server/quota/types.js';
import { isHosted, openExternal } from '../host.js';
import { ClockIcon } from './icons.js';

export interface ResetTarget { kind: string | null }

/** An unknown expiry never creates a reminder. A cached reading can outlive its first credit. */
export function activeResets(data: CodexResets, now: number) {
  const { announcement } = data;
  let next = Infinity;
  if ((data.availableCount ?? 0) > 0) {
    for (const credit of data.credits ?? []) {
      if (!credit.expiresAt) continue;
      const at = Date.parse(credit.expiresAt);
      if (at > now && at < next) next = at;
    }
  }
  const start = next - 24 * 3_600_000;
  return {
    expiry: start <= now ? next : undefined,
    creditChange: start <= now ? next : start,
    announcement: announcement && Date.parse(announcement.scheduledAt) > now &&
      /^https:\/\/x\.com\/\w+\/status\/\d+$/.test(announcement.sourceUrl) ? announcement : undefined,
  };
}

export function creditTime(at: number, now: number, locale: string): string {
  const date = new Date(at);
  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  const days = date.toDateString() === new Date(now).toDateString() ? 0 :
    date.toDateString() === tomorrow.toDateString() ? 1 : undefined;
  const day = days === undefined ? date.toLocaleDateString(locale, { month: 'short', day: 'numeric' })
    : new Intl.RelativeTimeFormat(locale, { numeric: 'auto' }).format(days, 'day');
  const time = date.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  return `${day} ${time}`;
}

export function resetCountdown(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return '<1m';
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h` + (minutes % 60 ? ` ${minutes % 60}m` : '');
  return `${Math.floor(hours / 24)}d` + (hours % 24 ? ` ${hours % 24}h` : '');
}

function Source({ url, title, children }: { url: string; title?: string; children: ReactNode }) {
  return <a href={url} title={title} target="_blank" rel="noreferrer" onClick={event => {
    if (!isHosted()) return;
    event.preventDefault();
    void openExternal(url).catch(() => undefined);
  }}>{children}</a>;
}

export function CodexResetRows({ data, target }: {
  data: CodexResets; target: ResetTarget;
}) {
  const { t, locale } = useI18n();
  const now = Date.now();
  const { expiry, creditChange, announcement } = activeResets(data, now);
  const remaining = announcement ? Date.parse(announcement.scheduledAt) - now : 0;
  const [, tick] = useReducer(n => n + 1, 0);
  // Also update at the lead-time boundary, local midnight and each actual expiry.
  const midnight = expiry ? new Date(now).setHours(24, 0, 0, 0) : Infinity;
  const countdownTick = announcement ? now + Math.min(remaining, 60_000) : Infinity;
  const nextTick = Math.min(creditChange, midnight, countdownTick);
  useEffect(() => {
    if (!Number.isFinite(nextTick)) return;
    const timer = window.setTimeout(tick, Math.min(nextTick - Date.now(), 2_147_483_647));
    return () => window.clearTimeout(timer);
  }, [nextTick, now]);
  const credit = useRef<HTMLDivElement>(null);
  const preview = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (target.kind === 'credits') credit.current?.scrollIntoView({ block: 'nearest' });
  }, [target, expiry != null]);
  useEffect(() => {
    if (target.kind === 'announcement') preview.current?.scrollIntoView({ block: 'nearest' });
  }, [target, announcement?.id]);
  return <>
    {expiry != null && (
      <div className="reset-info urgent" ref={credit}>
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
          <path d="M3 5h18v4a3 3 0 0 0 0 6v4H3v-4a3 3 0 0 0 0-6zM14 5v3m0 3v2m0 3v3" />
        </svg>
        {t('popover.reset.expires', { time: creditTime(expiry, now, locale) })}
      </div>
    )}
    {announcement && (
      <div className="reset-info upcoming" ref={preview}>
        <ClockIcon size={13} />
        <Source url={announcement.sourceUrl} title={t('popover.reset.post')}>
          {t('popover.reset.announce', { time: resetCountdown(remaining) })}
        </Source>
        <Source url="https://gpt-resets.com/">GPT Resets ↗</Source>
      </div>
    )}
  </>;
}
