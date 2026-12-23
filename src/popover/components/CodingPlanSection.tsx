import { useI18n } from '../../client/i18n/I18nProvider.js';
import type { QuotaProviderStatus, QuotaWindow } from '../../server/quota/types.js';
import type { TranslationKey } from '../../client/i18n/en.js';
import type { PopoverData } from '../usePopoverData.js';
import { formatResetCountdown } from '../format.js';
import { WarningIcon } from './icons.js';

type CodingPlanSectionProps = Pick<PopoverData, 'quotas' | 'quotaLoadState'>;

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

function WindowChip({ window }: { window: QuotaWindow }) {
  const { language, locale, t } = useI18n();
  const unlimited = window.isUnlimited === true;
  const reset = window.resetsAt ? formatResetCountdown(window.resetsAt, new Date(), locale) : null;
  const color = usageColor(window.usedPercent);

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
      </div>
      <div className="chip-reset">{reset ?? ' '}</div>
    </div>
  );
}

export function CodingPlanSection({ quotas, quotaLoadState }: CodingPlanSectionProps) {
  const { t, locale } = useI18n();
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
            const error = quotaLoadState === 'failed' ? t('popover.plan.loadFailed') : statusMessage(quota.status, t);
            const groups = quota.provider === 'antigravity'
              ? [...windows.reduce((groups, window) => {
                const name = window.modelName ?? 'Models';
                groups.set(name, [...(groups.get(name) ?? []), window]);
                return groups;
              }, new Map<string, QuotaWindow[]>())]
              : [['', windows] as const];
            return (
              <div className="quota-card" key={quota.provider}>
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
                        {group.map(window => <WindowChip key={window.id} window={window} />)}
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
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
