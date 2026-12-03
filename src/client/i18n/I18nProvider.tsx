import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { fetchSettings, updateLanguage } from '../api/client.js';
import {
  detectLanguage,
  isLanguage,
  LANGUAGE_STORAGE_KEY,
  localeOf,
  translate,
  type I18n,
  type Language,
} from './index.js';

const I18nContext = createContext<I18n | null>(null);

function readBrowserContext(): { stored: unknown; queryLanguage: unknown; browserLanguages: readonly string[] } {
  let stored: unknown = null;
  try {
    stored = JSON.parse(window.localStorage.getItem(LANGUAGE_STORAGE_KEY) ?? 'null');
  } catch {
    stored = null;
  }
  const queryLanguage = new URLSearchParams(window.location.search).get('lang');
  const browserLanguages = typeof navigator !== 'undefined' ? navigator.languages ?? [navigator.language] : [];
  return { stored, queryLanguage, browserLanguages };
}

export function I18nProvider({ children }: { children: ReactNode }) {
  const browser = useMemo(readBrowserContext, []);
  const [language, setLanguageState] = useState<Language>(() => detectLanguage(browser));

  // Only an explicit choice is persisted; an inferred language keeps following
  // `?lang=` / the desktop setting / the browser the next time the dashboard opens.
  const setLanguage = (next: Language) => {
    try {
      window.localStorage.setItem(LANGUAGE_STORAGE_KEY, JSON.stringify(next));
    } catch (error) {
      console.warn('Error persisting dashboard language', error);
    }
    setLanguageState(next);
    // Mirror into the daemon's shared settings so the desktop apps agree (best effort).
    void updateLanguage(next).catch(error => console.warn('Failed to share the dashboard language', error));
  };

  // Without a stored choice or `?lang=`, the desktop app's language setting
  // decides before the browser language does.
  useEffect(() => {
    if (isLanguage(browser.stored) || isLanguage(browser.queryLanguage)) return;
    let cancelled = false;
    void fetchSettings()
      .then(settings => {
        if (!cancelled && isLanguage(settings.language)) setLanguageState(settings.language);
      })
      .catch(() => { /* no daemon or no shared setting: keep the browser-derived language */ });
    return () => { cancelled = true; };
  }, [browser]);

  useEffect(() => {
    document.documentElement.lang = language;
  }, [language]);

  const value = useMemo<I18n>(
    () => ({
      language,
      locale: localeOf(language),
      t: (key, vars) => translate(language, key, vars),
      setLanguage,
    }),
    [language],
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18n {
  const ctx = useContext(I18nContext);
  if (!ctx) throw new Error('useI18n must be used within I18nProvider');
  return ctx;
}
