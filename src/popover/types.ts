import type { QuotaSnapshot } from '../server/quota/types.js';
import type { TranslationKey } from '../client/i18n/en.js';

/** `system` | `light` | `dark`. */
export type Appearance = 'system' | 'light' | 'dark';

/** `system` | `en` | `zh-CN`. `system` follows the desktop locale the Rust shell resolved. */
export type DesktopLanguage = 'system' | 'en' | 'zh-CN';

export const LANGUAGE_CHOICES: Array<{ value: DesktopLanguage; labelKey: TranslationKey }> = [
  { value: 'system', labelKey: 'popover.settings.languageSystem' },
  { value: 'en', labelKey: 'popover.language.en' },
  { value: 'zh-CN', labelKey: 'popover.language.zhCN' },
];

/** Desktop-only preferences, owned by the Rust shell (`~/.tokendash/desktop-settings.json`). */
export interface DesktopSettings {
  backgroundRefreshSecs: number;
  appearance: Appearance;
  /** `1d` | `3h` | `15m` */
  hourlyRange: string;
  launchAtLogin: boolean;
  lowQuotaNotifications: boolean;
  lowQuotaThresholdPercent: number;
  codexResetAlertsEnabled: boolean;
  /** Missing on older settings files; `system` when absent. */
  language?: DesktopLanguage;
}

export const REFRESH_CHOICES: Array<{ secs: number; labelKey: TranslationKey }> = [
  { secs: 600, labelKey: 'popover.settings.refresh.10m' },
  { secs: 1_800, labelKey: 'popover.settings.refresh.30m' },
  { secs: 3_600, labelKey: 'popover.settings.refresh.1h' },
];

export const APPEARANCE_CHOICES: Array<{ value: Appearance; labelKey: TranslationKey }> = [
  { value: 'system', labelKey: 'popover.settings.appearance.system' },
  { value: 'light', labelKey: 'popover.settings.appearance.light' },
  { value: 'dark', labelKey: 'popover.settings.appearance.dark' },
];

export interface TodaySummary {
  tokens: number;
  cost: number;
  costAvailable?: boolean;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens?: number;
  cacheRate: number;
}

export interface ModelRow {
  name: string;
  tokens: number;
  cost: number;
  costAvailable?: boolean;
}

export interface TrendPoint {
  date: string;
  tokens: number;
  cost: number;
  costAvailable?: boolean;
}

export type { QuotaSnapshot };
