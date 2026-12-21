import { useEffect, useMemo, useState } from 'react';
import { fetchSettings, updateCodexDataPaths, updateBillingExchangeRate } from '../api/client.js';
import { useCurrency } from '../hooks/useCurrency.js';
import { useI18n } from '../i18n/I18nProvider.js';
import type { I18n } from '../i18n/index.js';
import type { AppSettingsResponse, CodexDataPathStatus } from '../../shared/types.js';
import { SshDevicesSettings } from './SshDevicesSettings.js';

interface CodexDataSourcesSettingsProps {
  open: boolean;
  onClose: () => void;
  onSaved: () => void;
}

function splitPathDraft(value: string): string[] {
  return value
    .split(/[\n,]/)
    .map(part => part.trim())
    .filter(Boolean);
}

function sourceLabel(t: I18n['t'], kind: CodexDataPathStatus['kind']): string {
  if (kind === 'official') return t('codexSources.official');
  if (kind === 'environment') return t('codexSources.environment');
  return t('codexSources.custom');
}

/** Shared dashboard settings for billing, local paths and remote usage. */
export function CodexDataSourcesSettings({ open, onClose, onSaved }: CodexDataSourcesSettingsProps) {
  const { currency, setCurrency, exchangeRate, setExchangeRate } = useCurrency();
  const { t } = useI18n();
  const [rateDraft, setRateDraft] = useState(String(exchangeRate));
  const [settings, setSettings] = useState<AppSettingsResponse | null>(null);
  const [draft, setDraft] = useState('');
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [section, setSection] = useState<'general' | 'ssh'>('general');

  useEffect(() => {
    if (open) setSection(window.location.hash === '#ssh-devices' ? 'ssh' : 'general');
  }, [open]);

  useEffect(() => {
    if (!open) return;
    setLoading(true);
    setSaving(false);
    setError(null);
    setSaved(false);
    fetchSettings()
      .then(next => {
        setSettings(next);
        setRateDraft(String(next.billing?.exchangeRate ?? exchangeRate));
        setDraft(next.codex.customDataPaths.join('\n'));
      })
      .catch(err => setError(err instanceof Error ? err.message : t('codexSources.loadFailed')))
      .finally(() => setLoading(false));
  }, [open, t]);

  const draftPaths = useMemo(() => splitPathDraft(draft), [draft]);

  const handleSave = async () => {
    setSaving(true);
    setError(null);
    setSaved(false);
    try {
      const next = await updateCodexDataPaths(draftPaths);
      setSettings(next);
      setDraft(next.codex.customDataPaths.join('\n'));
      setSaved(true);
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('codexSources.saveFailed'));
    } finally {
      setSaving(false);
    }
  };

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-stone-950/30 px-4 backdrop-blur-sm" role="dialog" aria-modal="true" aria-label={t('nav.settings')}>
      <div className="flex max-h-[calc(100dvh-2rem)] w-full max-w-2xl flex-col rounded-2xl bg-white shadow-[0_24px_80px_rgba(28,25,23,0.22)] border border-stone-200/70">
        <div className="flex items-center justify-between gap-4 px-5 pt-4 sm:px-6">
          <h2 className="text-lg font-extrabold tracking-tight text-stone-900">{t('nav.settings')}</h2>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-stone-400 transition-colors hover:bg-stone-100 hover:text-stone-700"
            aria-label={t('codexSources.closeLabel')}
          >
            <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18 18 6M6 6l12 12" /></svg>
          </button>
        </div>
        <div className="flex gap-6 border-b border-stone-200 px-5 sm:px-6">
          {(['general', 'ssh'] as const).map(key => (
            <button
              key={key}
              type="button"
              aria-pressed={section === key}
              onClick={() => setSection(key)}
              className="-mb-px border-b-2 border-transparent py-3 text-[13px] font-semibold text-stone-500 hover:text-stone-800 aria-pressed:border-indigo-600 aria-pressed:text-indigo-600"
            >
              {t(key === 'general' ? 'codexSources.general' : 'ssh.devices')}
            </button>
          ))}
        </div>
        <div key={section} className="min-h-0 overflow-y-auto px-5 py-5 sm:px-6">
          {section === 'ssh' ? (
            <SshDevicesSettings onSaved={onSaved} />
          ) : loading ? (
            <div className="flex h-48 items-center justify-center text-[13px] font-medium text-stone-400">{t('codexSources.loading')}</div>
          ) : (
            <div className="space-y-5">
              <p className="text-[13px] font-medium leading-relaxed text-stone-500">{t('codexSources.intro')}</p>
              <div className="rounded-xl border border-stone-200 p-3 space-y-2">
                <label className="flex justify-between text-sm">{t('codexSources.displayCurrency')}
                  <select aria-label={t('codexSources.displayCurrency')} value={currency} onChange={event => setCurrency(event.target.value as 'USD' | 'CNY')}>
                    <option value="USD">{t('codexSources.usdOption')}</option><option value="CNY">{t('codexSources.cnyOption')}</option>
                  </select>
                </label>
                <label className="flex justify-between text-sm">{t('codexSources.cnyPerUsd')}
                  <input aria-label={t('codexSources.exchangeRateLabel')} type="number" min="0.0001" step="0.01" value={rateDraft} onChange={event => { setRateDraft(event.target.value); setSaved(false); }} className="w-24 border rounded px-2" />
                </label>
                <button type="button" disabled={saving || !Number.isFinite(Number(rateDraft)) || Number(rateDraft) <= 0} onClick={async () => {
                  setSaving(true); setError(null); setSaved(false);
                  try { const next = await updateBillingExchangeRate(Number(rateDraft)); setExchangeRate(next.billing!.exchangeRate); setSaved(true); onSaved(); }
                  catch (failure) { setError(failure instanceof Error ? failure.message : t('codexSources.saveRateFailed')); }
                  finally { setSaving(false); }
                }} className="text-sm text-indigo-600 disabled:opacity-40">{t('codexSources.saveRate')}</button>
                <p className="text-xs text-stone-500">{t('codexSources.currencyNote')}</p>
              </div>
              <div>
                <label className="text-[12px] font-bold uppercase tracking-wider text-stone-400">{t('codexSources.customPaths')}</label>
                <textarea
                  value={draft}
                  onChange={e => { setDraft(e.target.value); setSaved(false); }}
                  placeholder={'/Users/me/.trae/cli\n/Users/me/.custom-codex-home'}
                  spellCheck={false}
                  className="mt-2 h-32 w-full resize-none rounded-xl border border-stone-200 bg-stone-50/60 px-3 py-2.5 font-mono text-[12px] text-stone-800 outline-none transition focus:border-indigo-400 focus:bg-white focus:ring-4 focus:ring-indigo-500/10"
                />
                <p className="mt-2 text-[12px] leading-relaxed text-stone-500">
                  {t('codexSources.pathsHintBefore')}<span className="font-mono">sessions/</span>{t('codexSources.pathsHintMiddle')}<span className="font-mono">archived_sessions/</span>{t('codexSources.pathsHintAfter')}
                </p>
              </div>

              <div className="rounded-xl border border-stone-200/70 bg-stone-50/60 p-3">
                <div className="mb-2 flex items-center justify-between">
                  <span className="text-[12px] font-bold uppercase tracking-wider text-stone-500">{t('codexSources.resolvedSources')}</span>
                  <span className="text-[11px] font-semibold text-stone-400">{t((settings?.codex.resolvedDataPaths.length ?? 0) === 1 ? 'codexSources.pathsCountOne' : 'codexSources.pathsCount', { count: settings?.codex.resolvedDataPaths.length ?? 0 })}</span>
                </div>
                <div className="max-h-52 space-y-2 overflow-y-auto pr-1">
                  {(settings?.codex.resolvedDataPaths ?? []).map(source => (
                    <div key={`${source.kind}:${source.path}`} className="rounded-lg bg-white px-3 py-2 shadow-sm ring-1 ring-stone-200/60">
                      <div className="flex items-center gap-2">
                        <span className={`rounded-md px-1.5 py-0.5 text-[10px] font-bold ${source.readable ? 'bg-emerald-50 text-emerald-600' : 'bg-stone-100 text-stone-500'}`}>
                          {source.readable ? t('codexSources.readable') : t('codexSources.missing')}
                        </span>
                        <span className="rounded-md bg-indigo-50 px-1.5 py-0.5 text-[10px] font-bold text-indigo-600">{sourceLabel(t, source.kind)}</span>
                      </div>
                      <div className="mt-1 truncate font-mono text-[11px] text-stone-700" title={source.path}>{source.path}</div>
                    </div>
                  ))}
                </div>
              </div>

              {error && <div className="rounded-lg bg-red-50 px-3 py-2 text-[12px] font-medium text-red-600">{error}</div>}
              {saved && <div className="rounded-lg bg-emerald-50 px-3 py-2 text-[12px] font-medium text-emerald-700">{t('codexSources.saved')}</div>}
            </div>
          )}
        </div>

        {section === 'general' && <div className="flex items-center justify-between gap-3 border-t border-stone-100 px-5 py-4 sm:px-6">
          <div className="text-[11px] font-medium text-stone-400">
            {draftPaths.length === 0 ? t('codexSources.noCustomPaths') : t(draftPaths.length === 1 ? 'codexSources.customPathsDraftOne' : 'codexSources.customPathsDraft', { count: draftPaths.length })}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button type="button" onClick={onClose} className="rounded-lg px-3 py-2 text-[12px] font-bold text-stone-500 hover:bg-stone-100">{t('common.cancel')}</button>
            <button
              type="button"
              onClick={() => { void handleSave(); }}
              disabled={loading || saving}
              className="rounded-lg bg-stone-900 px-4 py-2 text-[12px] font-bold text-white shadow-sm transition hover:bg-stone-800 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {saving ? t('common.saving') : t('codexSources.savePaths')}
            </button>
          </div>
        </div>}
      </div>
    </div>
  );
}
