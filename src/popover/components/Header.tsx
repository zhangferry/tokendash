import { useI18n } from '../../client/i18n/I18nProvider.js';
import { currencyOf, formatCost, formatPercent, formatTokens, todayLabel } from '../format.js';
import type { TodaySummary } from '../types.js';
import { ClockIcon, RefreshIcon } from './icons.js';

interface HeaderProps {
  locale: string;
  /** Yuan per USD, only read for the Chinese UI. */
  exchangeRate: number;
  summary: TodaySummary | null;
  cacheRate: number;
  refreshing: boolean;
  onRefresh: () => void;
}

export function Header({ summary, cacheRate, refreshing, onRefresh, locale, exchangeRate }: HeaderProps) {
  const { language, t } = useI18n();
  const cost = summary
    ? formatCost(summary.cost, { currency: currencyOf(language), exchangeRate }) + (summary.costAvailable === false ? ` · ${t('popover.header.partialEstimate')}` : '')
    : '—';
  return (
    // 无边框面板靠标题区拖动：deep 让整棵子树可拖，按钮等可交互元素自动排除
    <div className="header" data-tauri-drag-region="deep">
      <div className="header-left">
        <div className="tokens mono-num">
          {summary && summary.tokens > 0 ? formatTokens(summary.tokens) : '—'}
        </div>
        <div className="header-meta">
          <span>{t('popover.header.today')} · {todayLabel(new Date(), locale)}</span>
          <button
            type="button"
            className="refresh-btn"
            onClick={onRefresh}
            disabled={refreshing}
            title={refreshing ? t('popover.header.refreshing') : t('popover.header.refresh')}
          >
            {refreshing ? <span className="spinner" /> : <RefreshIcon />}
          </button>
        </div>
      </div>
      <div className="header-right">
        <div className="cost mono-num">{cost}</div>
        <div className="cache-badge mono-num">
          <ClockIcon />
          {t('popover.header.cache', { percent: formatPercent(cacheRate) })}
        </div>
      </div>
    </div>
  );
}