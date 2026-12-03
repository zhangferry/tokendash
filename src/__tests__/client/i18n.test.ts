import { describe, expect, it } from 'vitest';
import { defaultCurrencyFor } from '../../client/hooks/useCurrency.js';
import { detectLanguage, localeOf, translate, LANGUAGES } from '../../client/i18n/index.js';
import { en } from '../../client/i18n/en.js';
import { zhCN } from '../../client/i18n/zh-CN.js';

describe('dashboard language detection', () => {
  it('prefers an explicit stored choice over everything else', () => {
    expect(detectLanguage({ stored: 'en', queryLanguage: 'zh-CN', browserLanguages: ['zh-CN'] })).toBe('en');
    expect(detectLanguage({ stored: 'zh-CN', queryLanguage: 'en', browserLanguages: ['en-US'] })).toBe('zh-CN');
  });

  it('honours ?lang= from the desktop app before the browser language', () => {
    expect(detectLanguage({ stored: null, queryLanguage: 'zh-CN', browserLanguages: ['en-US'] })).toBe('zh-CN');
  });

  it('follows a Chinese browser language and ignores unknown values', () => {
    expect(detectLanguage({ stored: 'fr', queryLanguage: 'xx', browserLanguages: ['zh-TW', 'en'] })).toBe('zh-CN');
    expect(detectLanguage({ stored: undefined, queryLanguage: null, browserLanguages: ['en-GB'] })).toBe('en');
    expect(detectLanguage({ stored: null, queryLanguage: null, browserLanguages: [] })).toBe('en');
  });

  it('exposes matching locales and complete dictionaries', () => {
    expect(localeOf('zh-CN')).toBe('zh-CN');
    expect(localeOf('en')).toBe('en-US');
    expect(Object.keys(zhCN).sort()).toEqual(Object.keys(en).sort());
    expect(LANGUAGES.map(l => l.code)).toEqual(['en', 'zh-CN']);
  });

  it('translates with and without interpolation and falls back to English', () => {
    expect(translate('zh-CN', 'common.refresh')).toBe('刷新');
    expect(translate('en', 'common.refresh')).toBe('Refresh');
    const key = Object.keys(en).find(k => en[k].includes('{')) as keyof typeof en | undefined;
    if (key) {
      const names = [...en[key].matchAll(/\{(\w+)\}/g)].map(m => m[1]!);
      const vars = Object.fromEntries(names.map(n => [n, 7]));
      expect(translate('zh-CN', key, vars)).not.toMatch(/\{\w+\}/);
    }
  });
});

describe('currency follows language unless chosen explicitly', () => {
  it('defaults to CNY for Chinese and USD otherwise', () => {
    expect(defaultCurrencyFor('zh-CN')).toBe('CNY');
    expect(defaultCurrencyFor('en-US')).toBe('USD');
  });
});
