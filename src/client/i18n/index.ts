import { en, type TranslationKey } from './en.js';
import { zhCN } from './zh-CN.js';

export type Language = 'en' | 'zh-CN';

export const LANGUAGES: ReadonlyArray<{ code: Language; label: string }> = [
  { code: 'en', label: 'English' },
  { code: 'zh-CN', label: '简体中文' },
];

export const LANGUAGE_STORAGE_KEY = 'dashboard_language';

const dictionaries: Record<Language, Record<TranslationKey, string>> = { en, 'zh-CN': zhCN };

/** BCP 47 locale used for dates and numbers in the given language. */
export function localeOf(language: Language): string {
  return language === 'zh-CN' ? 'zh-CN' : 'en-US';
}

export function isLanguage(value: unknown): value is Language {
  return value === 'en' || value === 'zh-CN';
}

/**
 * Resolve the UI language. Priority:
 *   1. an explicit choice the user made in the dashboard (localStorage)
 *   2. `?lang=` on the URL — the desktop app passes its own setting when it opens the dashboard
 *   3. the browser language (zh* → 简体中文)
 *   4. English
 * Pure and injectable so the rule is unit-tested without a DOM.
 */
export function detectLanguage(input: {
  stored: unknown;
  queryLanguage: unknown;
  browserLanguages: readonly string[];
}): Language {
  if (isLanguage(input.stored)) return input.stored;
  if (isLanguage(input.queryLanguage)) return input.queryLanguage;
  if (input.browserLanguages.some(tag => tag.toLowerCase().startsWith('zh'))) return 'zh-CN';
  return 'en';
}

/** Look a key up in the active dictionary; falls back to English. */
export function translate(language: Language, key: TranslationKey, vars?: Record<string, string | number>): string {
  const template = dictionaries[language][key] ?? en[key];
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (match, name: string) => (name in vars ? String(vars[name]) : match));
}

export interface I18n {
  language: Language;
  locale: string;
  t: (key: TranslationKey, vars?: Record<string, string | number>) => string;
  setLanguage: (language: Language) => void;
}
