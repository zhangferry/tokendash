import { createRoot } from 'react-dom/client';

import { I18nProvider } from '../client/i18n/I18nProvider.js';
import { App } from './App.js';
import './popover.css';

createRoot(document.getElementById('root')!).render(
  <I18nProvider>
    <App />
  </I18nProvider>,
);
