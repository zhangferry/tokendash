import { useEffect, useState } from 'react';
import type { SshDeviceStatus } from '../../shared/types.js';
import { requestSshDevices, type SshDeviceAction } from '../api/client.js';
import { en, type TranslationKey } from '../i18n/en.js';
import { useI18n } from '../i18n/I18nProvider.js';
import { formatDateTime } from '../utils/formatters.js';

// Only show localized, known errors. Never display SSH output from the server.
function errorKey(code: string): TranslationKey {
  const key = `ssh.error.${code}` as TranslationKey;
  return Object.hasOwn(en, key) ? key : 'ssh.error.unavailable';
}

export function SshDevicesSettings({ onSaved }: { onSaved: () => void }) {
  const { t, locale } = useI18n();
  const [devices, setDevices] = useState<SshDeviceStatus[] | null>(null);
  const [host, setHost] = useState('');
  const [pending, setPending] = useState<SshDeviceAction | null>(null);
  const [error, setError] = useState<{ code: string; host?: string } | null>(null);
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setError(null);
    requestSshDevices()
      .then(list => { if (!cancelled) setDevices(list); })
      .catch(() => { if (!cancelled) setError({ code: 'load' }); });
    return () => { cancelled = true; };
  }, [reload]);

  async function apply(action: SshDeviceAction) {
    if (pending) return;
    setPending(action);
    setError(null);
    setConfirmRemove(null);
    try {
      setDevices(await requestSshDevices(action));
      if (action.type === 'add') setHost('');
      onSaved();
    } catch (failure) {
      const code = failure instanceof Error ? failure.message : 'unavailable';
      if (action.type === 'sync') {
        // Keep showing the last successful total when the device is offline.
        setDevices(list => list?.map(device => device.host === action.host ? { ...device, error: code } : device) ?? null);
      } else {
        setError({ code, host: action.type === 'add' ? undefined : action.host });
      }
    } finally {
      setPending(null);
    }
  }

  if (!devices) {
    return error ? (
      <div className="flex items-center justify-between gap-3 text-[13px]" role="alert">
        {t(errorKey(error.code))}
        <button type="button" onClick={() => setReload(value => value + 1)} className="font-semibold text-indigo-600">{t('common.retry')}</button>
      </div>
    ) : <p role="status" className="py-10 text-center text-[13px] text-stone-500">{t('common.loading')}</p>;
  }

  return (
    <div className="space-y-5 text-[13px]">
      <p className="leading-relaxed text-stone-600">{t('ssh.intro')}</p>
      <form onSubmit={event => {
        event.preventDefault();
        if (host.trim()) void apply({ type: 'add', host: host.trim() });
      }}>
        <label className="font-semibold text-stone-800" htmlFor="ssh-host">{t('ssh.host')}</label>
        <div className="mt-2 flex flex-col gap-2 sm:flex-row">
          <input
            id="ssh-host"
            value={host}
            onChange={event => { setHost(event.target.value); setError(null); }}
            disabled={pending !== null}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            placeholder={t('ssh.placeholder')}
            aria-describedby="ssh-requirements"
            className="min-w-0 flex-1 rounded-lg border border-stone-200 bg-stone-50/60 px-3 py-2.5 font-mono text-[12px] outline-none transition focus:border-indigo-400 focus:bg-white focus:ring-4 focus:ring-indigo-500/10"
          />
          <button type="submit" disabled={pending !== null || !host.trim()} className="rounded-lg bg-stone-900 px-4 py-2 text-[12px] font-bold text-white shadow-sm transition hover:bg-stone-800 disabled:cursor-not-allowed disabled:opacity-50">
            {pending?.type === 'add' ? t('ssh.connecting') : t('ssh.add')}
          </button>
        </div>
        <p id="ssh-requirements" className="mt-2 text-[12px] leading-relaxed text-stone-500">{t('ssh.requirements')}</p>
        {error && !error.host && <p role="alert" className="mt-2 text-[12px] font-medium text-red-700">{t(errorKey(error.code))}</p>}
      </form>
      <section className="border-t border-stone-100 pt-4">
        <h3 className="font-semibold text-stone-800">{t('ssh.list', { count: devices.length })}</h3>
        {devices.length === 0 ? (
          <p className="mt-2 text-[12px] text-stone-500">{t('ssh.empty')}</p>
        ) : (
          <ul className="mt-2 divide-y divide-stone-200 rounded-xl border border-stone-200">
            {devices.map(device => {
              const syncing = pending?.type === 'sync' && pending.host === device.host;
              const removing = confirmRemove === device.host;
              return (
                <li key={device.host} className="space-y-2 px-4 py-3">
                  <div className="flex items-center justify-between gap-3">
                    <h4 className="break-all font-mono font-semibold text-stone-900">{device.host}</h4>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={device.enabled}
                      aria-label={t('ssh.include', { host: device.host })}
                      disabled={pending !== null}
                      onClick={() => void apply({ type: 'toggle', host: device.host, enabled: !device.enabled })}
                      className="flex shrink-0 items-center gap-2 py-1 text-[12px] font-medium text-stone-600 disabled:opacity-50"
                    >
                      {device.enabled ? t('ssh.included') : t('ssh.paused')}
                      <span className={`flex h-5 w-9 rounded-full p-0.5 transition-colors ${device.enabled ? 'bg-indigo-600' : 'bg-stone-300'}`}>
                        <span className={`size-4 rounded-full bg-white shadow-sm transition-transform ${device.enabled ? 'translate-x-4' : ''}`} />
                      </span>
                    </button>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-stone-500">
                    <span className="font-semibold tabular-nums text-stone-800">{t('ssh.tokens', { count: device.tokens.toLocaleString(locale) })}</span>
                    {device.agents.map(agent => <span key={agent}>{agent === 'claude' ? 'Claude Code' : 'Codex'}</span>)}
                  </div>
                  {device.error && (
                    <p role="alert" className="text-[12px] text-amber-800">
                      {t(errorKey(device.error))} {device.lastSync && t('ssh.cached')}
                    </p>
                  )}
                  {error?.host === device.host && <p role="alert" className="text-[12px] text-red-700">{t(errorKey(error.code))}</p>}
                  <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-[12px] text-stone-500">
                    <span>{removing ? t('ssh.confirm') : device.lastSync ? t('ssh.synced', { time: formatDateTime(device.lastSync, locale) }) : t('ssh.never')}</span>
                    <div className="flex items-center gap-4 font-semibold">
                      {removing ? (
                        <button type="button" className="py-1 hover:text-stone-800" onClick={() => setConfirmRemove(null)}>{t('common.cancel')}</button>
                      ) : (
                        <button type="button" disabled={pending !== null || !device.enabled} onClick={() => void apply({ type: 'sync', host: device.host })} className="py-1 text-indigo-600 hover:text-indigo-800 disabled:opacity-50">
                          {syncing ? t('ssh.syncing') : t('ssh.sync')}
                        </button>
                      )}
                      <button type="button" disabled={pending !== null} onClick={() => removing ? void apply({ type: 'remove', host: device.host }) : setConfirmRemove(device.host)} className={`py-1 hover:text-red-700 disabled:opacity-50 ${removing ? 'text-red-700' : ''}`}>
                        {removing ? t('ssh.removeDevice') : t('ssh.remove')}
                      </button>
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>
      <p className="text-[12px] leading-relaxed text-stone-500">{t('ssh.privacy')}</p>
    </div>
  );
}
