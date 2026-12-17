import { createContext, useContext, useMemo, useEffect, useState, type ReactNode } from 'react';
import { fetchSettings } from '../api/client.js';
import { setPriceCatalog, setPricingExchangeRate, type PriceTable } from '../../shared/modelPricing.js';
import { useI18n } from '../i18n/I18nProvider.js';
import { useLocalStorageState } from './useLocalStorageState.js';

export type Currency = 'USD' | 'CNY';

interface CurrencyContextValue {
  currency: Currency;
  setCurrency: (c: Currency) => void;
  /** 币种是否由用户显式选择（否则随语言推断）。 */
  explicit: boolean;
  /** 每美元对应的人民币金额。 */
  exchangeRate: number;
  pricingRevision: number;
  setExchangeRate: (r: number) => void;
  /** 把以 USD 计的金额按当前设置格式化 */
  formatCost: (usd: number) => string;
  symbol: string;
}

const CurrencyContext = createContext<CurrencyContextValue | null>(null);

/** 未显式选择币种时的推断规则：中文 ⇒ 人民币，英文 ⇒ 美元。 */
export function defaultCurrencyFor(language: string): Currency {
  return language.toLowerCase().startsWith('zh') ? 'CNY' : 'USD';
}

function readStoredCurrency(): Currency | null {
  try {
    const raw = window.localStorage.getItem(CURRENCY_STORAGE_KEY);
    return raw === '"USD"' || raw === '"CNY"' ? (JSON.parse(raw) as Currency) : null;
  } catch {
    return null;
  }
}

const CURRENCY_STORAGE_KEY = 'dashboard_currency';

export function CurrencyProvider({ children }: { children: ReactNode }) {
  const { language, locale } = useI18n();
  const [explicitCurrency, setExplicitCurrency] = useState<Currency | null>(() => readStoredCurrency());
  const [exchangeRate, setExchangeRate] = useLocalStorageState<number>('dashboard_exchange_rate', 6);
  const [pricingRevision, setPricingRevision] = useState(0);
  useEffect(() => {
    let active = true;
    const sync = async () => {
      try {
        const response = await fetch('/api/pricing');
        if (!response.ok) return;
        const { prices } = await response.json() as { prices?: PriceTable };
        if (active && prices?.['gpt-6.1-sol']) {
          setPriceCatalog(prices);
          setPricingRevision(value => value + 1);
        }
      } catch { /* An older or offline daemon can still use the bundled catalog. */ }
    };
    void sync();
    const timer = window.setInterval(sync, 5 * 60 * 1000);
    return () => { active = false; window.clearInterval(timer); };
  }, []);
  const currency: Currency = explicitCurrency ?? defaultCurrencyFor(language);

  const setCurrency = (next: Currency) => {
    try {
      window.localStorage.setItem(CURRENCY_STORAGE_KEY, JSON.stringify(next));
    } catch (error) {
      console.warn('Error persisting dashboard currency', error);
    }
    setExplicitCurrency(next);
  };

  const formatCNY = (cny: number) =>
    '¥' + cny.toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const formatUSDValue = (usd: number) =>
    '$' + usd.toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  useEffect(() => {
    void fetchSettings().then(settings => { if (settings.billing) setExchangeRate(settings.billing.exchangeRate); }).catch(error => console.error('Failed to load the billing exchange rate', error));
  }, []);
  setPricingExchangeRate(exchangeRate);
  const value = useMemo<CurrencyContextValue>(() => ({
    currency,
    setCurrency,
    explicit: explicitCurrency !== null,
    exchangeRate,
    pricingRevision,
    setExchangeRate,
    symbol: currency === 'USD' ? '$' : '¥',
    formatCost: (usd: number) =>
      currency === 'USD' ? formatUSDValue(usd) : formatCNY(usd * exchangeRate),
  }), [currency, explicitCurrency, exchangeRate, pricingRevision, locale, setExchangeRate]);

  return <CurrencyContext.Provider value={value}>{children}</CurrencyContext.Provider>;
}

export function useCurrency(): CurrencyContextValue {
  const ctx = useContext(CurrencyContext);
  if (!ctx) throw new Error('useCurrency must be used within CurrencyProvider');
  return ctx;
}