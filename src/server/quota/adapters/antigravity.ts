import { accessSync, constants } from 'node:fs';
import { execFile } from 'node:child_process';
import { devNull, homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import type { QuotaSnapshot, QuotaWindow } from '../types.js';
import type { QuotaAdapter } from '../adapter.js';
import { baseSnapshot, QuotaError } from '../adapter.js';
import { windowFromPercent } from '../helpers.js';
import { isAntigravityAccessible } from '../../antigravityDataSources.js';

const CLI_TIMEOUT_MS = 20_000;
const DISPLAY_NAME = 'Antigravity';

/** Vendor /usage is a read-only slash command: num_turns=0, no conversation. */
export const antigravityAdapter: QuotaAdapter = {
  provider: 'antigravity',
  displayName: DISPLAY_NAME,
  // A cold CLI launch can exceed the hosted-provider timeout of eight seconds.
  fetchTimeoutMs: 25_000,
  async isConfigured() {
    return resolveAntigravityBinary() !== null || isAntigravityAccessible();
  },
  async fetch(): Promise<QuotaSnapshot> {
    const binary = resolveAntigravityBinary();
    if (!binary) throw new QuotaError({ state: 'not_configured', message: 'Install Antigravity CLI to read its coding-plan limits.' });
    const raw = await queryUsage(binary);
    let payload: unknown;
    try { payload = JSON.parse(raw); }
    catch { throw malformed(); }
    const windows = normalizeAntigravityWindows(payload);
    return { ...baseSnapshot('antigravity', DISPLAY_NAME, { windows }), status: { state: 'ok' } };
  },
};

/** Finder-launched apps may not have ~/.gemini/bin on PATH. */
export function resolveAntigravityBinary(): string | null {
  const executable = process.platform === 'win32' ? 'agy.exe' : 'agy';
  const override = process.env.ANTIGRAVITY_CLI_PATH;
  const candidates = override ? [override] : [
    join(homedir(), '.gemini', 'bin', executable),
    ...(process.env.PATH ?? '').split(delimiter).filter(Boolean).map(path => join(path, executable)),
  ];
  for (const candidate of candidates) {
    try { accessSync(candidate, constants.X_OK); return candidate; }
    catch { /* Continue through the known vendor installation and PATH. */ }
  }
  return null;
}

function queryUsage(binary: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(binary, ['-p', '/usage', '--output-format', 'json', '--log-file', devNull], {
      cwd: homedir(), encoding: 'utf8', timeout: CLI_TIMEOUT_MS, maxBuffer: 1024 * 1024, windowsHide: true,
    }, (error, stdout) => {
      if (error) {
        // exec errors may contain stdout, account information, and credentials.
        // Never forward their message or raw CLI output into API diagnostics.
        reject(new QuotaError({
          state: error.killed || error.code === 'ETIMEDOUT' ? 'timed_out' : 'upstream_unavailable',
          message: error.killed || error.code === 'ETIMEDOUT'
            ? 'Antigravity quota lookup timed out.'
            : 'Antigravity quota lookup failed. Check that the CLI is signed in.',
        }));
      } else resolve(stdout);
    });
  });
}

function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}
function malformed(): QuotaError {
  return new QuotaError({ state: 'malformed_response', message: 'Antigravity returned unrecognized quota data.' });
}
function label(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim().replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 100) : undefined;
}

/** Parse only the command's structured quota data, never response text or token usage. */
export function normalizeAntigravityWindows(payload: unknown): QuotaWindow[] {
  const root = object(payload);
  const command = object(root?.command);
  const data = object(command?.data);
  if (root?.status !== 'SUCCESS' || root.num_turns !== 0 || command?.name !== 'usage' || !Array.isArray(data?.groups)) throw malformed();
  const windows: QuotaWindow[] = [];
  const seen = new Set<string>();
  for (const rawGroup of data.groups) {
    const group = object(rawGroup); const groupName = label(group?.name);
    if (!group || !groupName || !Array.isArray(group.buckets)) throw malformed();
    const groupWindows: QuotaWindow[] = [];
    for (const rawBucket of group.buckets) {
      const bucket = object(rawBucket);
      const id = label(bucket?.id); const window = label(bucket?.window);
      const remaining = bucket?.remaining_fraction;
      if (!bucket || !id || !window || typeof remaining !== 'number' || !Number.isFinite(remaining) || remaining < 0 || remaining > 1) throw malformed();
      if (seen.has(id)) throw malformed();
      seen.add(id);
      const durationMins = window === 'weekly' ? 10080 : window === '5h' ? 300 : undefined;
      const windowLabel = window === 'weekly' ? 'Weekly' : window === '5h' ? '5-Hour' : label(bucket.name) ?? window;
      const resetMs = typeof bucket.reset_time === 'string' ? Date.parse(bucket.reset_time) : NaN;
      const resetsAt = Number.isFinite(resetMs) && resetMs > 0 ? new Date(resetMs).toISOString() : undefined;
      groupWindows.push(windowFromPercent(`antigravity_${id}`, `${groupName} · ${windowLabel}`, (1 - remaining) * 100, {
        durationMins, resetsAt, modelName: groupName,
      }));
    }
    // The CLI lists weekly first; show the shorter 5-hour window first so chips read 5h → Wk.
    groupWindows.sort((a, b) => (a.durationMins ?? Number.MAX_SAFE_INTEGER) - (b.durationMins ?? Number.MAX_SAFE_INTEGER));
    windows.push(...groupWindows);
  }
  return windows;
}
