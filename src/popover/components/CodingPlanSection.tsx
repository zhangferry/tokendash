import { useEffect, useRef } from 'react';
import { useI18n } from '../../client/i18n/I18nProvider.js';
import type { QuotaProviderStatus, QuotaWindow } from '../../server/quota/types.js';
import type { TranslationKey } from '../../client/i18n/en.js';
import { windowFamily } from '../../shared/quotaWindow.js';
import type { PopoverData } from '../usePopoverData.js';
import { formatResetCountdown } from '../format.js';
import { WarningIcon } from './icons.js';
import { CodexResetRows, type ResetTarget } from './CodexResetRows.js';

type CodingPlanSectionProps = Pick<PopoverData, 'quotas' | 'quotaLoadState'> & {
  resetAlertsEnabled: boolean;
  resetTarget: ResetTarget;
};

const EMPTY_MESSAGES = {
  loading: 'common.loading',
  loaded: 'popover.plan.empty',
  failed: 'popover.plan.loadFailed',
} as const;

type Tag = string | TranslationKey;

/** Short window tag mirroring the macOS helper: 5h / Wk / MCP / Opus / Now. Translated keys stay untranslated in English-sized form. */
function shortWindowTag(window: QuotaWindow): Tag {
  const lower = `${window.label} ${window.id}`.toLowerCase();
  if (lower.includes('5-hour') || lower.includes('5h')) return 'quota.5h';
  if (lower.includes('weekly') || lower.includes('7d') || lower.includes('7-day')) return 'quota.weekly';
  if (lower.includes('mcp')) return 'MCP';
  if (lower.includes('opus')) return 'Opus';
  if (lower.includes('primary')) return 'popover.plan.window.now';
  return window.label.split(' ')[0] ?? window.label;
}

/** Shared chip tags: the English dictionary keeps "5h"/"Wk" short; Chinese uses 5 小时 / 周. */
const EN_TAG_TEXT: Record<string, string> = { 'quota.5h': '5h', 'quota.weekly': 'Wk' };

function tagText(tag: Tag, language: string, t: (key: TranslationKey) => string): string {
  return language === 'en' && tag in EN_TAG_TEXT ? EN_TAG_TEXT[tag] : t(tag as TranslationKey);
}

/** MCP / tool-call limits are not a general coding capability. */
function isMcpWindow(window: QuotaWindow): boolean {
  const lower = `${window.id} ${window.label}`.toLowerCase();
  return lower.includes('mcp') || lower.includes('time_limit') || lower.includes('monthly-tool');
}

function usageColor(usedPercent: number): string {
  if (usedPercent >= 80) return 'var(--danger)';
  if (usedPercent >= 50) return 'var(--cached-color)';
  return 'var(--accent)';
}

const STATUS_KEYS: Partial<Record<QuotaProviderStatus['state'], TranslationKey>> = {
  auth_failed: 'popover.plan.status.authFailed',
  upstream_unavailable: 'popover.plan.status.upstreamUnavailable',
  rate_limited: 'popover.plan.status.rateLimited',
  timed_out: 'popover.plan.status.timedOut',
  malformed_response: 'popover.plan.status.malformed',
};

function statusMessage(status: QuotaProviderStatus, t: (key: TranslationKey) => string): string {
  const key = STATUS_KEYS[status.state];
  return key ? t(key) : (status.message ?? t('popover.plan.status.unavailable'));
}

function windowMinutes(window: QuotaWindow): number | undefined {
  if (window.durationMins != null) return window.durationMins;
  const tag = shortWindowTag(window);
  if (tag === 'quota.5h') return 300;
  if (tag === 'quota.weekly') return 10080;
}

/** An unavailable clock is different from a valid window with no headroom. */
function independentHeadroom(window: QuotaWindow, duration: number, now: number): number | undefined {
  if (window.isUnlimited || !window.resetsAt) return;
  const period = duration * 60_000;
  const left = Date.parse(window.resetsAt) - now;
  if (!Number.isFinite(left) || left <= 0 || left > period) return;
  const elapsedPercent = 100 * (period - left) / period;
  return Math.max(0, Math.min(window.remainingPercent, elapsedPercent - Math.max(0, window.usedPercent)));
}

function isPositive(value: number | undefined): value is number {
  return value != null && Number.isFinite(value) && value > 0;
}

export function quotaPaceHeadroom(window: QuotaWindow, now: number, group: readonly QuotaWindow[] = []): number {
  const duration = windowMinutes(window);
  if (window.isUnlimited || (duration !== 300 && duration !== 10080)) return 0;
  const own = independentHeadroom(window, duration, now);
  if (duration !== 300) return own ?? 0;
  if (window.resetsAt != null && own == null) return 0;

  // Only convert a unique pair from one provider and model, in their shared units.
  const family = windowFamily(window);
  const peers = group.filter(other => windowFamily(other) === family);
  const weeks = peers.filter(other => windowMinutes(other) === 10080);
  if (weeks.length !== 1 || peers.filter(other => windowMinutes(other) === 300).length !== 1) return own ?? 0;
  const week = weeks[0];
  const weekly = independentHeadroom(week, 10080, now);
  if (weekly == null) return own ?? 0;
  if (weekly === 0) return 0;

  const ratio = isPositive(week.limit) && isPositive(window.limit)
    ? week.limit / window.limit
    : window.estimatedWeeklyToFiveHourRatio;
  if (!isPositive(ratio)) return own ?? 0;
  return Math.max(0, Math.min(100 - Math.max(0, window.usedPercent), window.remainingPercent, weekly * ratio));
}

function WindowChip({ window, group, showPace }: { window: QuotaWindow; group: QuotaWindow[]; showPace: boolean }) {
  const { language, locale, t } = useI18n();
  const unlimited = window.isUnlimited === true;
  const now = new Date();
  const reset = window.resetsAt ? formatResetCountdown(window.resetsAt, now, locale) : null;
  const color = usageColor(window.usedPercent);
  const pace = showPace ? quotaPaceHeadroom(window, now.getTime(), group) : 0;

  return (
    <div className="quota-chip">
      <div className="chip-head">
        <span className="chip-tag">{tagText(shortWindowTag(window), language, t)}</span>
        <span className="chip-pct mono-num" style={{ color: unlimited ? 'var(--accent)' : color }}>
          {unlimited ? '∞' : `${Math.round(window.usedPercent)}%`}
        </span>
      </div>
      <div className="chip-track">
        {unlimited ? null : (
          <div className="chip-fill" style={{ background: color, width: `${Math.max(1.5, window.usedPercent)}%` }} />
        )}
        {pace > 0 && (
          <div className="chip-pace" style={{ color, left: `${Math.max(0, window.usedPercent)}%`, width: `${pace}%` }} />
        )}
      </div>
      <div className="chip-reset">{reset ?? ' '}</div>
    </div>
  );
}

export function CodingPlanSection({ quotas, quotaLoadState, resetAlertsEnabled, resetTarget }: CodingPlanSectionProps) {
  const { t, locale } = useI18n();
  const codexCard = useRef<HTMLDivElement>(null);
  const hasCodex = quotas.some(quota => quota.provider === 'codex');
  useEffect(() => {
    if (resetTarget.kind === 'plan') codexCard.current?.scrollIntoView({ block: 'nearest' });
  }, [resetTarget, hasCodex]);
  return (
    <div className="section" style={{ paddingBottom: 10 }}>
      <div className="section-head">
        <span className="section-title">{t('popover.plan.title')}</span>
      </div>

      {quotas.length === 0 ? (
        <div className="empty" role="status">{t(EMPTY_MESSAGES[quotaLoadState])}</div>
      ) : (
        <div className="quota-list">
          {quotas.map((quota) => {
            const windows = quota.windows.filter((window) => !isMcpWindow(window));
            const retained = windows.length > 0 && quota.freshness === 'stale';
            const showPace = quotaLoadState === 'loaded' && quota.status.state === 'ok' && !retained;
            const error = quotaLoadState === 'failed' ? t('popover.plan.loadFailed') : statusMessage(quota.status, t);
            const groups = quota.provider === 'antigravity'
              ? [...windows.reduce((groups, window) => {
                const name = window.modelName ?? 'Models';
                groups.set(name, [...(groups.get(name) ?? []), window]);
                return groups;
              }, new Map<string, QuotaWindow[]>())]
              : [['', windows] as const];
            return (
              <div className="quota-card" key={quota.provider} ref={quota.provider === 'codex' ? codexCard : undefined}>
                <div className="quota-title">
                  <span className="quota-name">{quota.displayName}</span>
                  {quota.planName ? <span className="quota-plan">{quota.planName}</span> : null}
                </div>

                {retained && (
                  <div className="quota-status" title={error}>
                    <span className="warn"><WarningIcon size={9} /></span>
                    {t('popover.plan.refreshFailed', {
                      time: new Date(quota.fetchedAt).toLocaleString(locale, {
                        month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
                      }),
                    })}
                  </div>
                )}
                {windows.length > 0 && (quota.status.state === 'ok' || retained) ? (
                  <div>
                    {groups.map(([name, group]) => <div className="quota-window-group" key={name}>
                      {/* The Gemini group is Antigravity's own default; label only the alternative model family. */}
                      {name && name !== 'Gemini Models' && <div className="quota-model-name">{name}</div>}
                      <div className="quota-chips">
                        {group.map(window => <WindowChip key={window.id} window={window} group={group} showPace={showPace} />)}
                      </div>
                    </div>)}
                  </div>
                ) : quota.status.state !== 'ok' ? (
                  <div className="quota-status">
                    <span className="warn">
                      <WarningIcon size={9} />
                    </span>
                    <span>{error}</span>
                  </div>
                ) : (
                  <div className="quota-status">{t('popover.plan.noLimits')}</div>
                )}
                {resetAlertsEnabled && showPace && quota.freshness !== 'stale' && quota.provider === 'codex' && quota.codexResets && (
                  <CodexResetRows data={quota.codexResets} target={resetTarget} />
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
