import { useEffect, useRef, useState } from 'react';
import { fetchSshAliases } from '../../client/api/client.js';
import { sshErrorKey, useSshDevices } from '../../client/hooks/useSshDevices.js';
import { useI18n } from '../../client/i18n/I18nProvider.js';
import { formatTokens } from '../format.js';
import './SshDevicesSheet.css';

function HostInput({ aliases, host, onChange, disabled }: {
  aliases: string[]; host: string; onChange: (name: string) => void; disabled: boolean;
}) {
  const { t } = useI18n();
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const [open, setOpen] = useState(false);
  const [index, setIndex] = useState(-1);
  const query = host.trim().toLowerCase();
  const matches = aliases.filter(alias => alias.toLowerCase().includes(query));
  const expanded = open && !disabled && matches.length > 0;

  useEffect(() => {
    if (expanded && index >= 0) list.current?.children[index]?.scrollIntoView({ block: 'nearest' });
  }, [expanded, index]);

  function select(name: string) {
    onChange(name);
    input.current?.focus();
    setOpen(false);
    setIndex(-1);
  }

  return (
    <div className="ssh-host">
      <input ref={input} type="text" id="ssh-host" role="combobox" autoComplete="off" spellCheck={false}
        autoCapitalize="none" maxLength={255} placeholder={t('ssh.placeholder')} value={host} disabled={disabled}
        aria-autocomplete="list" aria-expanded={expanded} aria-controls={expanded ? 'ssh-aliases' : undefined}
        aria-activedescendant={expanded && index >= 0 ? 'ssh-alias-' + index : undefined}
        aria-describedby="ssh-requirements"
        onFocus={() => setOpen(true)} onClick={() => setOpen(true)}
        onBlur={() => { setOpen(false); setIndex(-1); }}
        onChange={event => { onChange(event.target.value); setOpen(true); setIndex(-1); }}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            if (!matches.length) return;
            event.preventDefault();
            setOpen(true);
            if (event.key === 'ArrowDown') setIndex((index + 1) % matches.length);
            else setIndex(index <= 0 ? matches.length - 1 : index - 1);
          } else if (expanded && event.key === 'Enter' && matches[index]) {
            event.preventDefault();
            select(matches[index]);
          } else if (expanded && event.key === 'Escape') {
            event.preventDefault();
            setOpen(false);
            setIndex(-1);
          }
        }} />
      {matches.length > 0 && (
        <button type="button" className="ssh-picker" aria-label={t('ssh.aliases')} tabIndex={-1}
          disabled={disabled} onMouseDown={e => e.preventDefault()}
          onClick={() => { input.current?.focus(); setOpen(!expanded); setIndex(-1); }}>
          <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
            <path d="m2 4 4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          </svg>
        </button>
      )}
      {expanded && (
        <ul ref={list} role="listbox" aria-label={t('ssh.aliases')} id="ssh-aliases">
          {matches.map((name, i) => (
            <li role="option" id={'ssh-alias-' + i} key={name} aria-selected={i === index}
              onMouseDown={e => e.preventDefault()} onClick={() => select(name)}>{name}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function SshDevicesSheet({ onSaved, onClose }: { onSaved: () => void; onClose: () => void }) {
  const { t, locale } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  const [aliases, setAliases] = useState<string[]>([]);
  const { devices, host, pending, error, confirmRemove, setConfirmRemove, editHost, apply, retryLoad } = useSshDevices(onSaved);
  useEffect(() => {
    const sheet = dialog.current!;
    sheet.showModal();
    void fetchSshAliases().then(names => { if (sheet.open) setAliases(names); }).catch(() => {});
    return () => sheet.close();
  }, []);

  const busy = pending !== null;
  const saved = new Set(devices?.map(d => d.host.toLowerCase()));
  const time = new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  return (
    <dialog className="ssh-sheet" ref={dialog} aria-labelledby="ssh-title" onClose={onClose}
      onCancel={event => { if (busy) event.preventDefault(); }}>
      <div className="settings-header">
        <h2 id="ssh-title">{t('ssh.devices')}</h2>
        <button className="text-btn" type="button" disabled={busy} onClick={() => dialog.current?.close()}>{t('ssh.done')}</button>
      </div>
      <div className="sheet-body">
        {!devices ? error ? (
          <div className="row" role="alert">{t(sshErrorKey(error.code))}
            <button type="button" className="text-btn" onClick={retryLoad}>{t('common.retry')}</button>
          </div>
        ) : <span role="status">{t('common.loading')}</span> : (
          <>
            <form onSubmit={event => {
              event.preventDefault();
              if (host.trim()) void apply({ type: 'add', host: host.trim() });
            }}>
              <label htmlFor="ssh-host">{t('ssh.host')}</label>
              <div className="row">
                <HostInput host={host} onChange={editHost} disabled={busy}
                  aliases={aliases.filter(name => !saved.has(name.toLowerCase()))} />
                <button className="ssh-add" type="submit" disabled={busy || !host.trim()}>
                  {pending?.type === 'add' ? t('ssh.connecting') : error && !error.host ? t('common.retry') : t('ssh.add')}
                </button>
              </div>
              {error && !error.host && <p role="alert">{t(sshErrorKey(error.code))}</p>}
              <p id="ssh-requirements">{t('ssh.trayRequirements')}</p>
            </form>
            <section>
              <h3>{t('ssh.list', { count: devices.length })}</h3>
              {!devices.length ? <p className="ssh-empty">{t('ssh.empty')}</p> : (
                <ul className="ssh-list">
                  {devices.map(device => {
                    const name = device.host;
                    const removing = confirmRemove === name;
                    const syncing = pending?.type === 'sync' && pending.host === name;
                    const failure = error?.host === name ? error.code : device.error;
                    return (
                      <li key={name}>
                        <div className="row">
                          <strong title={name}>
                            <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
                              <rect x="1.5" y="2.5" width="13" height="9" rx="1.5" />
                              <path d="M8 12v2m-3 0h6" />
                            </svg>
                            {name}
                          </strong>
                          <label>
                            {device.enabled ? t('ssh.included') : t('ssh.paused')}
                            <span className="toggle">
                              <input type="checkbox" role="switch" aria-label={t('ssh.include', { host: name })}
                                checked={device.enabled} disabled={busy}
                                onChange={event => void apply({ type: 'toggle', host: name, enabled: event.target.checked })} />
                              <span />
                            </span>
                          </label>
                        </div>
                        <div className="ssh-meta">
                          <span title={device.tokens.toLocaleString(locale)}>{t('popover.common.tokens', { count: formatTokens(device.tokens) })}</span>
                          <span>{device.lastSync ? t('ssh.synced', { time: time.format(new Date(device.lastSync)) }) : t('ssh.never')}</span>
                        </div>
                        {failure && <p role="alert">{t(sshErrorKey(failure))} {device.error && device.lastSync && t('ssh.cached')}</p>}
                        {removing && <p>{t('ssh.confirm')}</p>}
                        <div className="ssh-actions">
                          {removing ? <button type="button" className="text-btn" onClick={() => setConfirmRemove(null)}>{t('common.cancel')}</button>
                            : <button type="button" className="text-btn" disabled={busy || !device.enabled}
                                onClick={() => void apply({ type: 'sync', host: name })}>
                              {syncing ? t('ssh.syncing') : device.error ? t('common.retry') : t('ssh.sync')}
                            </button>}
                          <button type="button" className={removing ? 'text-btn confirm' : 'text-btn'} disabled={busy}
                            onClick={() => removing ? void apply({ type: 'remove', host: name }) : setConfirmRemove(name)}>
                            {removing ? t('ssh.removeDevice') : t('ssh.remove')}
                          </button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
            <p>{t('ssh.trayPrivacy')}</p>
          </>
        )}
      </div>
    </dialog>
  );
}
