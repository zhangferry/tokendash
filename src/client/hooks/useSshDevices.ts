import { useEffect, useState } from 'react';
import type { SshDeviceStatus } from '../../shared/types.js';
import { requestSshDevices, type SshDeviceAction } from '../api/client.js';
import { en, type TranslationKey } from '../i18n/en.js';

// Only show localized, known errors. Never display SSH output from the server.
export function sshErrorKey(code: string): TranslationKey {
  const key = `ssh.error.${code}` as TranslationKey;
  return Object.hasOwn(en, key) ? key : 'ssh.error.unavailable';
}

export function useSshDevices(onSaved: () => void) {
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

  function editHost(value: string) {
    setHost(value);
    setError(null);
    setConfirmRemove(null);
  }

  return {
    devices, host, pending, error, confirmRemove, setConfirmRemove, editHost, apply,
    retryLoad: () => setReload(value => value + 1),
  };
}
