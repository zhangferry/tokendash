import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { setPricingExchangeRate } from '../shared/modelPricing.js';
import { z } from 'zod';

export type AppLanguage = 'system' | 'en' | 'zh-CN';

// OpenSSH handles usernames, keys and ports from ~/.ssh/config. Never accept
// options, shell syntax, URLs or arbitrary commands as part of a destination.
export const sshHost = z.string().trim().max(255)
  .regex(/^(?:[a-zA-Z0-9_][\w.-]*@)?[a-zA-Z0-9_][\w.-]*$/);
export const MAX_SSH_DEVICES = 8;
const sshDevices = z.array(z.object({ host: sshHost, enabled: z.boolean() })).max(MAX_SSH_DEVICES);

// Local file only. Never accept an executable path from a settings API request.
// Keep an invalid pin distinct from no pin so it cannot select another account.
const codexQuota = z.object({ home: z.string(), binary: z.string() })
  .catch({ home: '', binary: '' }).optional();

export interface AppSettings {
  sshDevices?: z.infer<typeof sshDevices>;
  billing?: { exchangeRate: number };
  /** Shared desktop language so the macOS app, web dashboard and Tauri build agree. */
  language?: AppLanguage;
  codex: {
    customDataPaths: string[];
    quota?: z.infer<typeof codexQuota>;
  };
}

export function normalizeAppLanguage(value: unknown): AppLanguage {
  return value === 'en' || value === 'zh-CN' ? value : 'system';
}

const DEFAULT_SETTINGS: AppSettings = {
  language: 'system',
  codex: {
    customDataPaths: [],
  },
};

export function settingsFilePath(): string {
  return process.env.TOKENDASH_SETTINGS_FILE || join(homedir(), '.tokendash', 'settings.json');
}

/** Expand and canonicalize a user-entered local data path. */
export function normalizeLocalDataPath(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const expanded = trimmed === '~'
    ? homedir()
    : trimmed.startsWith('~/')
      ? join(homedir(), trimmed.slice(2))
      : trimmed;
  return resolve(expanded);
}

/** Normalize and de-duplicate persisted path lists while preserving user order. */
export function normalizeDataPathList(paths: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const rawPath of paths) {
    const normalized = normalizeLocalDataPath(rawPath);
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    result.push(normalized);
  }
  return result;
}

/** Read TokenDash server settings from ~/.tokendash/settings.json. */
export function readAppSettings(): AppSettings {
  const path = settingsFilePath();
  try {
    if (!existsSync(path)) return DEFAULT_SETTINGS;
    const raw = JSON.parse(readFileSync(path, 'utf8')) as Partial<AppSettings>;
    const devices = sshDevices.safeParse(raw.sshDevices);
    return {
      sshDevices: devices.success ? devices.data : [],
      billing: { exchangeRate: raw.billing?.exchangeRate ?? 6 },
      language: normalizeAppLanguage(raw.language),
      codex: {
        customDataPaths: normalizeDataPathList(raw.codex?.customDataPaths ?? []),
        quota: codexQuota.parse(raw.codex?.quota),
      },
    };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

/** Readers in the daemon and parser worker should always see a complete settings file. */
export function writeAppSettings(settings: AppSettings): AppSettings {
  const normalized: AppSettings = {
    sshDevices: sshDevices.parse(settings.sshDevices ?? []),
    billing: { exchangeRate: settings.billing?.exchangeRate ?? 6 },
    language: normalizeAppLanguage(settings.language),
    codex: {
      customDataPaths: normalizeDataPathList(settings.codex.customDataPaths),
      quota: settings.codex.quota,
    },
  };
  const path = settingsFilePath();
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = path + '.' + randomUUID();
  try {
    writeFileSync(tmp, `${JSON.stringify(normalized, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
    renameSync(tmp, path);
  } finally {
    rmSync(tmp, { force: true });
  }
  setPricingExchangeRate(normalized.billing!.exchangeRate);
  return normalized;
}

setPricingExchangeRate(readAppSettings().billing?.exchangeRate ?? 6);

/** Replace the custom Codex-compatible data paths stored in TokenDash settings. */
export function updateCodexCustomDataPaths(paths: string[]): AppSettings {
  const settings = readAppSettings();
  return writeAppSettings({
    ...settings,
    codex: { ...settings.codex, customDataPaths: paths },
  });
}
