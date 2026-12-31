import { useEffect, useState } from 'react';

import { useI18n } from '../../client/i18n/I18nProvider.js';
import { SshDevicesSheet } from './SshDevicesSheet.js';
import type { QuotaProviderStatus, QuotaSnapshot } from '../../server/quota/types.js';
import type { TranslationKey } from '../../client/i18n/en.js';
import { EDITABLE_PROVIDERS, validateCredential } from '../api.js';
import { configuredProviders, deleteCredential, openDashboard, openExternal, saveCredential } from '../host.js';
import {
  APPEARANCE_CHOICES,
  LANGUAGE_CHOICES,
  REFRESH_CHOICES,
  type Appearance,
  type DesktopLanguage,
  type DesktopSettings,
} from '../types.js';

interface SettingsViewProps {
  settings: DesktopSettings;
  quotas: QuotaSnapshot[];
  version: string;
  onPatch: (patch: Partial<DesktopSettings>) => void;
  /** Applies the language to the panel now and persists it with the desktop settings. */
  onLanguageChange: (language: DesktopLanguage) => void;
  onSshSaved: () => void;
  onClose: () => void;
}

const VALIDATION_KEYS: Partial<Record<QuotaProviderStatus['state'], TranslationKey>> = {
  auth_failed: 'popover.credentials.validation.rejected',
  rate_limited: 'popover.credentials.validation.rateLimited',
  timed_out: 'popover.credentials.validation.timedOut',
  upstream_unavailable: 'popover.credentials.validation.upUnavailable',
  malformed_response: 'popover.credentials.validation.malformed',
};

function validationMessage(status: QuotaProviderStatus, t: (key: TranslationKey) => string): string {
  if (status.message && status.message.length > 0) return status.message;
  return t(VALIDATION_KEYS[status.state] ?? 'popover.credentials.validation.failed');
}

function Toggle({ checked, onChange }: { checked: boolean; onChange: (value: boolean) => void }) {
  return (
    <span className="toggle">
      <input type="checkbox" checked={checked} onChange={(event) => onChange(event.target.checked)} />
      <span />
    </span>
  );
}

function CredentialSheet({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const [keys, setKeys] = useState<Record<string, string>>({});
  const [stored, setStored] = useState<string[]>([]);
  const [states, setStates] = useState<Record<string, 'validating' | 'valid' | { invalid: string }>>({});
  const { t } = useI18n();
  const [feedback, setFeedback] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let active = true;
    void configuredProviders()
      .then((providers) => {
        if (active) setStored(providers);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  async function save() {
    if (saving) return;
    const proposed = EDITABLE_PROVIDERS.map((provider) => ({
      id: provider.id,
      token: (keys[provider.id] ?? '').trim(),
    })).filter((entry) => entry.token.length > 0);

    setSaving(true);
    setFeedback(null);
    setStates({});

    let allValid = true;
    const next: Record<string, 'validating' | 'valid' | { invalid: string }> = {};
    for (const entry of proposed) {
      next[entry.id] = 'validating';
      setStates({ ...next });
      try {
        const result = await validateCredential(entry.id, entry.token);
        if (result.valid) {
          next[entry.id] = 'valid';
        } else {
          next[entry.id] = { invalid: validationMessage(result.status, t) };
          allValid = false;
        }
      } catch (error) {
        next[entry.id] = { invalid: error instanceof Error ? error.message : String(error) };
        allValid = false;
      }
      setStates({ ...next });
    }

    if (!allValid) {
      setSaving(false);
      return;
    }
    if (proposed.length === 0) {
      onClose();
      return;
    }

    try {
      for (const entry of proposed) await saveCredential(entry.id, entry.token);
      setFeedback(t('popover.credentials.saved'));
      setStored((previous) => [...new Set([...previous, ...proposed.map((entry) => entry.id)])]);
      onSaved();
      window.setTimeout(onClose, 700);
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  }

  async function remove(provider: string) {
    try {
      await deleteCredential(provider);
      setStored((previous) => previous.filter((id) => id !== provider));
      setKeys((previous) => {
        const next = { ...previous };
        delete next[provider];
        return next;
      });
      setFeedback(t('popover.credentials.removed'));
      onSaved();
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : String(error));
    }
  }

  return (
    <div className="sheet">
      <div style={{ padding: '18px 18px 4px', fontSize: 14, fontWeight: 700 }}>{t('popover.credentials.title')}</div>
      <div style={{ padding: '0 18px 12px', fontSize: 10, color: 'var(--secondary)' }}>
        {t('popover.credentials.note')}
      </div>

      <div className="sheet-body">
        {EDITABLE_PROVIDERS.map((provider) => {
          const state = states[provider.id];
          return (
            <div key={provider.id} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <div className="provider-row">
                <span style={{ fontSize: 12, fontWeight: 600 }}>{provider.name}</span>
                {state === 'valid' ? <span className="badge">{t('popover.credentials.verified')}</span> : null}
                {state === 'validating' ? <span className="spinner" /> : null}
                <span style={{ flex: 1 }} />
                {stored.includes(provider.id) ? (
                  <button type="button" className="text-btn" style={{ color: 'var(--danger)' }} onClick={() => remove(provider.id)} disabled={saving}>
                    {t('popover.credentials.remove')}
                  </button>
                ) : null}
              </div>
              {state && typeof state === 'object' ? (
                <span style={{ fontSize: 10, fontWeight: 500, color: 'var(--danger)' }}>{state.invalid}</span>
              ) : null}
              <input
                type="password"
                placeholder={provider.hint}
                value={keys[provider.id] ?? ''}
                disabled={saving}
                onChange={(event) => {
                  setKeys((previous) => ({ ...previous, [provider.id]: event.target.value }));
                  setStates((previous) => {
                    const next = { ...previous };
                    delete next[provider.id];
                    return next;
                  });
                }}
              />
            </div>
          );
        })}

        {feedback ? <div className="status-line ok">{feedback}</div> : null}

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button type="button" className="text-btn" style={{ color: 'var(--secondary)' }} onClick={onClose} disabled={saving}>
            {t('popover.credentials.cancel')}
          </button>
          <button type="button" className="text-btn" onClick={() => void save()} disabled={saving}>
            {saving ? t('popover.credentials.validating') : t('popover.credentials.save')}
          </button>
        </div>
      </div>
    </div>
  );
}

export function SettingsView({ settings, quotas, version, onPatch, onLanguageChange, onSshSaved, onClose }: SettingsViewProps) {
  const { t } = useI18n();
  const [sheet, setSheet] = useState<'credentials' | 'ssh' | null>(null);
  const connected = quotas.filter((quota) => quota.status.state === 'ok').length;

  return (
    <div style={{ position: 'relative', display: 'flex', flexDirection: 'column' }}>
      <div className="settings-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <button type="button" className="text-btn" style={{ fontSize: 13, color: 'var(--secondary)' }} onClick={onClose}>
            ‹
          </button>
          <h2>{t('popover.settings.title')}</h2>
        </div>
      </div>

      <div className="settings-body">
        <div className="card">
          <div className="card-title">{t('popover.settings.general')}</div>
          <div className="row">
            <span className="row-label">{t('popover.settings.language')}</span>
            <select
              value={settings.language ?? 'system'}
              onChange={(event) => onLanguageChange(event.target.value as DesktopLanguage)}
            >
              {LANGUAGE_CHOICES.map((choice) => (
                <option key={choice.value} value={choice.value}>
                  {t(choice.labelKey)}
                </option>
              ))}
            </select>
          </div>
          <div className="row">
            <span className="row-label">{t('popover.settings.launchAtLogin')}</span>
            <Toggle
              checked={settings.launchAtLogin}
              onChange={(value) => onPatch({ launchAtLogin: value })}
            />
          </div>
          <div className="row">
            <span className="row-label">{t('popover.settings.backgroundRefresh')}</span>
            <select
              value={settings.backgroundRefreshSecs}
              onChange={(event) => onPatch({ backgroundRefreshSecs: Number(event.target.value) })}
            >
              {REFRESH_CHOICES.map((choice) => (
                <option key={choice.secs} value={choice.secs}>
                  {t(choice.labelKey)}
                </option>
              ))}
            </select>
          </div>
          <div className="row">
            <span className="row-label">{t('popover.settings.appearance')}</span>
            <select
              value={settings.appearance}
              onChange={(event) => onPatch({ appearance: event.target.value as Appearance })}
            >
              {APPEARANCE_CHOICES.map((choice) => (
                <option key={choice.value} value={choice.value}>
                  {t(choice.labelKey)}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="card">
          <div className="card-title">{t('popover.settings.dataSources')}</div>
          <div className="row">
            <span className="row-label">
              {t('popover.settings.codexPaths')}
              <span className="row-hint">{t('popover.settings.codexPathsHint')}</span>
            </span>
            <button type="button" className="text-btn" onClick={() => void openDashboard()}>
              {t('popover.settings.configure')}
            </button>
          </div>
          <div className="row">
            <span className="row-label">
              {t('ssh.devices')}
              <span className="row-hint">{t('ssh.trayHint')}</span>
            </span>
            <button
              type="button"
              className="text-btn"
              aria-label={`${t('popover.settings.configure')} ${t('ssh.devices')}`}
              onClick={() => setSheet('ssh')}
            >
              {t('popover.settings.configure')}
            </button>
          </div>
        </div>

        <div className="card">
          <div className="card-title">{t('popover.settings.codingPlans')}</div>
          <div className="row">
            <span className="row-label">
              {connected > 0
                ? t('popover.settings.apiCredentialsConnected', { count: connected })
                : t('popover.settings.apiCredentials')}
            </span>
            <button type="button" className="text-btn" onClick={() => setSheet('credentials')}>
              {t('popover.settings.manage')}
            </button>
          </div>
        </div>

        <div className="card">
          <div className="card-title">{t('popover.settings.notifications')}</div>
          <div className="row">
            <span className="row-label">{t('popover.settings.lowQuotaAlerts')}</span>
            <Toggle
              checked={settings.lowQuotaNotifications}
              onChange={(value) => onPatch({ lowQuotaNotifications: value })}
            />
          </div>
          <div className="row">
            <span className="row-label">{t('popover.settings.alertThreshold')}</span>
            <input
              type="number"
              min={50}
              max={95}
              step={5}
              value={settings.lowQuotaThresholdPercent}
              onChange={(event) => onPatch({ lowQuotaThresholdPercent: Number(event.target.value) })}
            />
          </div>
          <label className="row">
            <span className="row-label">{t('popover.reset.setting')}</span>
            <Toggle checked={settings.codexResetAlertsEnabled}
              onChange={value => onPatch({ codexResetAlertsEnabled: value })} />
          </label>
          <span className="reset-hint">{t('popover.reset.settingsHint')}</span>
        </div>

        <div className="card">
          <div className="card-title">{t('popover.settings.about')}</div>
          <div className="row">
            <span className="row-label">{t('popover.settings.version', { version })}</span>
          </div>
          <div className="row">
            <button
              type="button"
              className="text-btn"
              onClick={() => void openExternal('https://github.com/zhangferry/tokendash')}
            >
              GitHub {t('popover.settings.repository')} ↗
            </button>
          </div>
        </div>
      </div>

      {sheet === 'ssh' && <SshDevicesSheet onClose={() => setSheet(null)} onSaved={onSshSaved} />}
      {sheet === 'credentials' ? (
        <CredentialSheet onClose={() => setSheet(null)} onSaved={() => undefined} />
      ) : null}
    </div>
  );
}
