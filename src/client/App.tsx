import { Dashboard } from './components/Dashboard.js';
import { CurrencyProvider } from './hooks/useCurrency.js';
import { I18nProvider } from './i18n/I18nProvider.js';

export function App() {
  return (
    <I18nProvider>
    <CurrencyProvider>
      <div className="min-h-dvh bg-[radial-gradient(ellipse_at_top,#eef2ff_0%,#faf9f7_35%,#faf9f7_100%)] text-stone-900">
        <Dashboard />
      </div>
    </CurrencyProvider>
    </I18nProvider>
  );
}
