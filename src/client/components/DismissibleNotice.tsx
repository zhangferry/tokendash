import { useState } from 'react';
import { useI18n } from '../i18n/I18nProvider.js';

/**
 * Inline notice that the user can dismiss. The dismissal is remembered for the
 * exact notice content, so the same warning stays hidden while nothing changes
 * but a new/different warning shows up again. Nothing explanatory lives on the
 * page permanently — only actionable warnings, and only until they are closed.
 */
export function DismissibleNotice({
  message,
  tone = 'warning',
  className = '',
}: {
  /** Identifies the notice: dismissing hides it until this text changes. */
  message: string;
  tone?: 'warning' | 'error';
  className?: string;
}) {
  const { t } = useI18n();
  const [dismissed, setDismissed] = useState<string | null>(null);
  if (dismissed === message) return null;
  const tones = {
    warning: 'border-amber-200/60 bg-amber-50 text-amber-800',
    error: 'border-rose-200/60 bg-rose-50 text-rose-800',
  };
  return (
    <div className={`mb-4 flex items-start gap-3 rounded-xl border px-4 py-2.5 text-xs ${tones[tone]} ${className}`}>
      <p role={tone === 'error' ? 'alert' : 'status'} className="min-w-0 flex-1">{message}</p>
      <button
        type="button"
        aria-label={t('common.dismiss')}
        onClick={() => setDismissed(message)}
        className="-my-1 shrink-0 rounded-md px-1.5 py-1 text-current/70 hover:bg-black/5 hover:text-current"
      >
        <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
          <path d="M3 3l6 6M9 3l-6 6" />
        </svg>
      </button>
    </div>
  );
}
