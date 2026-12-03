import { translate, type Language } from '../client/i18n/index.js';

export type Currency = 'USD' | 'CNY';

/** Fallback when `GET /api/settings` has no `billing.exchangeRate` yet. */
export const DEFAULT_EXCHANGE_RATE = 6;

/** Costs arrive in USD; the Chinese UI shows them in yuan like the web dashboard. */
export function currencyOf(language: string): Currency {
  return language.toLowerCase().startsWith('zh') ? 'CNY' : 'USD';
}

export interface MoneyOptions {
  currency?: Currency;
  /** Yuan per USD, from `billing.exchangeRate`. Only read for `CNY`. */
  exchangeRate?: number;
}

function trimTrailingZero(value: string): string {
  if (!value.includes('.')) return value;
  const [whole, fraction] = value.split('.');
  const trimmed = fraction.replace(/0+$/, '');
  return trimmed.length > 0 ? `${whole}.${trimmed}` : whole;
}

export function formatTokens(tokens: number): string {
  if (tokens >= 999_950_000) return trimTrailingZero((tokens / 1_000_000_000).toFixed(1)) + 'B';
  if (tokens >= 1_000_000) return (tokens / 1_000_000).toFixed(1) + 'M';
  if (tokens >= 1_000) return (tokens / 1_000).toFixed(1) + 'K';
  if (tokens > 0) return String(tokens);
  return '0';
}

export function formatCost(cost: number, options: MoneyOptions = {}): string {
  const currency = options.currency ?? 'USD';
  const rate = currency === 'CNY' ? options.exchangeRate ?? DEFAULT_EXCHANGE_RATE : 1;
  const symbol = currency === 'CNY' ? '¥' : '$';
  const amount = cost * rate;
  const value = Math.abs(amount);
  if (value < 0.05) return `${symbol}0`;
  if (value < 10) return symbol + amount.toFixed(2);
  if (value < 100) return symbol + amount.toFixed(1);
  return symbol + amount.toFixed(0);
}

export function formatPercent(value: number): string {
  return value.toFixed(1) + '%';
}

/** Mirrors the macOS shortModelName: claude-sonnet-4-6 → "Sonnet 4", GLM-5.1 unchanged. */
export function shortModelName(id: string): string {
  const lower = id.toLowerCase();
  let type: string;
  if (lower.includes('opus')) type = 'Opus';
  else if (lower.includes('sonnet')) type = 'Sonnet';
  else if (lower.includes('haiku')) type = 'Haiku';
  else return id;
  const match = id.match(/\d+(\.\d+)?/);
  return match ? `${type} ${match[0]}` : type;
}

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

/** Local calendar date key, matching the web dashboard and the macOS build. */
export function todayString(now = new Date()): string {
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** Locale-aware date text. `locale` is a BCP 47 tag from `useI18n().locale`. */
function dateFormatter(locale: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  return new Intl.DateTimeFormat(locale, options);
}

function languageOf(locale: string): Language {
  return locale.toLowerCase().startsWith('zh') ? 'zh-CN' : 'en';
}

export function todayLabel(now = new Date(), locale = 'en-US'): string {
  return dateFormatter(locale, { month: 'short', day: 'numeric', hourCycle: 'h23', hour: '2-digit', minute: '2-digit' }).format(now);
}

function parseDateKey(key: string): Date | null {
  const parts = key.split('-').map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) return null;
  return new Date(parts[0], parts[1] - 1, parts[2]);
}

export function weekdayShort(dateKey: string, locale = 'en-US'): string {
  const date = parseDateKey(dateKey);
  return date ? dateFormatter(locale, { weekday: 'short' }).format(date) : '';
}

export function shortDate(dateKey: string, locale = 'en-US'): string {
  const date = parseDateKey(dateKey);
  return date ? dateFormatter(locale, { month: 'short', day: 'numeric' }).format(date) : dateKey;
}

export function dayOfMonth(dateKey: string): string {
  const date = parseDateKey(dateKey);
  return date ? String(date.getDate()) : '';
}

/** Countdown text for a quota window reset, e.g. "in 3h 20m" / "3 小时 20 分钟后", or "on Nov 3" for far dates. */
export function formatResetCountdown(iso: string, now = new Date(), locale = 'en-US'): string | null {
  const resetsAt = new Date(iso);
  if (Number.isNaN(resetsAt.getTime())) return null;
  const language = languageOf(locale);
  const secs = (resetsAt.getTime() - now.getTime()) / 1000;
  if (secs <= 0) return translate(language, 'popover.plan.reset.soon');
  const mins = Math.floor(secs / 60);
  if (mins < 60) return translate(language, 'popover.plan.reset.minutes', { minutes: mins });
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  if (hours < 24) {
    return remMins > 0
      ? translate(language, 'popover.plan.reset.hours', { hours, minutes: remMins })
      : translate(language, 'popover.plan.reset.hoursOnly', { hours });
  }
  const days = Math.floor(hours / 24);
  if (days < 7) return translate(language, 'popover.plan.reset.days', { days });
  return translate(language, 'popover.plan.reset.onDate', { date: shortDate(todayString(resetsAt), locale) });
}
