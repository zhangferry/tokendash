import { existsSync, readdirSync, accessSync, constants, statSync } from 'node:fs';
import { delimiter, dirname, isAbsolute, join } from 'node:path';
import { homedir } from 'node:os';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { CodexResets, QuotaWindow } from '../types.js';
import { getCodexAnnouncement } from '../codexAnnouncements.js';
import type { QuotaAdapter } from '../adapter.js';
import { QuotaError, baseSnapshot } from '../adapter.js';
import { unixToIso, windowFromPercent } from '../helpers.js';
import { readAppSettings } from '../../appSettings.js';
import { getOfficialCodexDataPaths } from '../../codexDataSources.js';

/**
 * OpenAI Codex adapter.
 *
 * Source: official `codex app-server` JSON-RPC 2.0 method
 * `account/rateLimits/read`. We do NOT read the OAuth token or call the
 * backend usage endpoint directly — the app-server holds the auth and
 * returns authoritative rate limits.
 *
 * Credentials live at `$CODEX_HOME/auth.json` (default ~/.codex/auth.json)
 * or the OS keyring; presence of auth.json is our cheap configured check.
 */

export interface CodexRateLimit {
  planType?: string | null;
  limitId?: string | null;
  limitName?: string | null;
  primary?: { usedPercent?: number; windowDurationMins?: number; resetsAt?: number } | null;
  secondary?: { usedPercent?: number; windowDurationMins?: number; resetsAt?: number } | null;
}

export interface CodexRateLimitsResult {
  accountId?: string | null;
  ordinaryUsageAllowed?: boolean | null;
  rateLimitResetCredits?: unknown;
  rateLimits?: CodexRateLimit;
  rateLimitsByLimitId?: Record<string, CodexRateLimit> | null;
  planType?: string;
}

type CodexRateLimitTier = NonNullable<CodexRateLimit['primary']>;

// Read the account and CLI together at daemon startup. The quota cache lives
// for the same lifetime and must never carry one account's limits to another.
const localQuota = readAppSettings().codex.quota;
const pinned = localQuota === undefined ? undefined
  : z.object({ home: z.string(), binary: z.string() }).safeParse(localQuota);

function resolveCodexProfile(): { home: string; binary: string } | QuotaError {
  if (pinned && !pinned.success) {
    return new QuotaError({ state: 'upstream_unavailable', message: 'Set both Codex quota home and binary' });
  }
  // Extra transcript roots may belong to other clients with incompatible DBs.
  const homes = pinned ? [pinned.data.home] : getOfficialCodexDataPaths();
  const home = homes.find(path => isAbsolute(path) && existsSync(join(path, 'auth.json')));
  if (!home) {
    return new QuotaError({ state: 'auth_failed', message: 'Codex login not found in the selected home' });
  }
  const binary = pinned ? pinned.data.binary : resolveCodexBinary();
  if (!binary || (pinned && (!isAbsolute(binary) || !defaultIsExecutable(binary)))) {
    return new QuotaError({ state: 'upstream_unavailable', message: 'Codex CLI unavailable' });
  }
  return { home, binary };
}

export const codexAdapter: QuotaAdapter = {
  provider: 'codex',
  displayName: 'OpenAI Codex',
  // Codex quota comes through the local `codex app-server`. On cold launch it
  // can take 15-25s to initialize and read account state, especially from a
  // packaged macOS app with a minimal environment. Keep hosted providers on the
  // global fast timeout, but give Codex enough time to return real windows
  // instead of flashing an empty/timed-out Coding Plan card after app updates.
  fetchTimeoutMs: 30_000,

  async isConfigured(): Promise<boolean> {
    // Show configuration errors for an explicit pair even if a path disappears.
    return !!pinned || !(resolveCodexProfile() instanceof QuotaError);
  },

  async fetch() {
    const [result, news] = await Promise.all([queryRateLimits(), getCodexAnnouncement()]);
    const snapshot = codexSnapshot(result);
    if (news) {
      const scheduled = 'scheduledAt' in news;
      if (Date.parse(scheduled ? news.scheduledAt : news.expiresAt) > Date.parse(snapshot.fetchedAt)) {
        const update = scheduled ? { announcement: news } : { watch: news };
        snapshot.codexResets = { ...snapshot.codexResets, ...update };
      }
    }
    return snapshot;
  },
};

const creditSummary = z.object({
  availableCount: z.number().int().nonnegative(),
  credits: z.array(z.unknown()).nullish(),
});
const creditDetail = z.object({
  id: z.string().min(1),
  status: z.literal('available'),
  expiresAt: z.number().int().positive().max(8.64e12).nullish(),
});

function codexKey(...parts: string[]): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

/** Never forward a redeemable ID or assume a truncated detail list is complete. */
function resetCredits(raw: unknown, now: number): CodexResets | undefined {
  const summary = creditSummary.safeParse(raw);
  if (!summary.success) return;
  const { availableCount, credits } = summary.data;
  if (!credits || availableCount === 0) return { availableCount };
  const seen = new Set<string>();
  const active = [];
  let expired = 0;
  for (const row of credits) {
    const parsed = creditDetail.safeParse(row);
    if (!parsed.success || seen.has(parsed.data.id)) continue;
    seen.add(parsed.data.id);
    const expiresAt = unixToIso(parsed.data.expiresAt);
    if (expiresAt && Date.parse(expiresAt) <= now) { expired++; continue; }
    active.push({ id: codexKey('credit', parsed.data.id), expiresAt });
  }
  const current = active.slice(0, availableCount);
  return { availableCount: Math.max(current.length, availableCount - expired), credits: current };
}

export function codexSnapshot(result: CodexRateLimitsResult) {
  const main = result.rateLimitsByLimitId?.codex ?? result.rateLimits;
  const plan = main?.planType ?? result.planType;
  const snap = baseSnapshot('codex', 'OpenAI Codex', {
    planName: plan ? capitalize(plan) : undefined,
    windows: normalizeCodexWindows(result),
  });
  const weekly = [main?.primary, main?.secondary].find(w => w?.windowDurationMins === 10080);
  // Some CLI versions omit usedPercent. Its display fallback of zero is not a reading.
  const codexWeekKey = typeof result.accountId === 'string' && result.accountId.trim()
    && (!main?.limitId || main.limitId === 'codex') && typeof weekly?.usedPercent === 'number'
    && weekly.usedPercent >= 0 && weekly.usedPercent <= 100
    // Exhaustion is a useful baseline. A new window can only confirm recovery
    // when the backend explicitly allows included usage for this account.
    && (result.ordinaryUsageAllowed === true || weekly.usedPercent === 100)
    ? codexKey('codex', result.accountId, plan ?? '') : undefined;
  return {
    ...snap,
    codexWeekKey,
    codexResets: resetCredits(result.rateLimitResetCredits, Date.parse(snap.fetchedAt)),
    status: { state: 'ok' as const },
  };
}

export function normalizeCodexWindows(result: CodexRateLimitsResult): QuotaWindow[] {
  const buckets = result.rateLimitsByLimitId ?? (result.rateLimits ? { primary: result.rateLimits } : {});
  const candidates = [];

  for (const [key, bucket] of Object.entries(buckets)) {
    if (bucket.primary) {
      candidates.push(windowCandidate(key, 'primary', bucket, bucket.primary));
    }
    if (bucket.secondary) {
      candidates.push(windowCandidate(key, 'secondary', bucket, bucket.secondary));
    }
  }

  // Keep every reported period. Some app-server versions include an empty
  // placeholder tier alongside the real windows.
  return candidates
    .filter((candidate) => !isPlaceholderTier(candidate.tier))
    .map((candidate) => candidate.window);
}

function windowCandidate(
  key: string,
  tierName: 'primary' | 'secondary',
  bucket: CodexRateLimit,
  tier: CodexRateLimitTier,
) {
  return {
    key,
    bucket,
    tier,
    window: windowFromPercent(`codex_${key}_${tierName}`, labelForBucket(key, tierName, bucket), tier.usedPercent ?? 0, {
      durationMins: tier.windowDurationMins,
      resetsAt: unixToIso(tier.resetsAt),
    }),
  };
}

function isPlaceholderTier(tier: CodexRateLimitTier): boolean {
  return (tier.usedPercent ?? 0) === 0
    && !tier.windowDurationMins
    && !tier.resetsAt;
}

function labelForBucket(key: string, tier: 'primary' | 'secondary', bucket: CodexRateLimit): string {
  const dur = tier === 'primary' ? bucket.primary?.windowDurationMins : bucket.secondary?.windowDurationMins;
  const durLabel = dur ? durationLabel(dur) : capitalize(tier);
  // Prefer an explicit limit name; fall back to the bucket key, then the tier.
  const who = bucket.limitName || (key && key !== 'primary' ? key : '');
  return who ? `${capitalize(who)} · ${durLabel}` : durLabel;
}

function durationLabel(mins: number): string {
  if (mins === 10080) return 'Weekly';
  if (mins >= 1440) return `${Math.round(mins / 1440)}-Day`;
  if (mins >= 60) return `${Math.round(mins / 60)}-Hour`;
  return `${mins}m`;
}

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

// --- JSON-RPC over the codex app-server ---

async function queryRateLimits(): Promise<CodexRateLimitsResult> {
  const profile = resolveCodexProfile();
  if (profile instanceof QuotaError) throw profile;
  const { home, binary: codexBinary } = profile;
  const binaryDir = dirname(codexBinary);
  const childPath = [binaryDir, process.env.PATH].filter(Boolean).join(delimiter);
  const proc = spawn(codexBinary, codexAppServerArgs(), {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, CODEX_HOME: home, PATH: childPath },
  });
  const client = new JsonRpcClient(proc);
  try {
    await client.request('initialize', {
      protocolVersion: '2025-03-26',
      clientInfo: { name: 'tokendash', version: '1.0.0' },
    });
    client.notify('initialized', {});
    const res = await client.request<CodexRateLimitsResult>('account/rateLimits/read', {});
    return res;
  } catch (err) {
    throw toQuotaError(err);
  } finally {
    client.dispose();
    try { proc.kill('SIGKILL'); } catch { /* already gone */ }
  }
}

export function codexAppServerArgs(): string[] {
  // TokenDash only needs account/rateLimits from the app-server. Loading the
  // full Codex plugin system can trigger remote plugin warmups; on machines
  // where direct chatgpt.com access is blocked and only curl/system traffic is
  // proxied, that unrelated warmup can add ~20s before quota is returned.
  return ['--disable', 'plugins', 'app-server'];
}

function toQuotaError(err: unknown): QuotaError {
  const msg = err instanceof Error ? err.message : String(err);
  if (/not found|ENOENT|spawn/i.test(msg)) {
    // Discovery already selected a profile. A failed launch must keep its
    // plan visible, even when an executable wrapper has a missing interpreter.
    return new QuotaError({ state: 'upstream_unavailable', message: 'codex app-server unavailable' });
  }
  if (/401|403|unauthor|auth/i.test(msg)) {
    return new QuotaError({ state: 'auth_failed', message: 'codex session not authenticated' });
  }
  return new QuotaError({ state: 'upstream_unavailable', message: 'Codex quota query failed' });
}

/** Minimal line-delimited JSON-RPC 2.0 client over a child process stdio. */
class JsonRpcClient {
  private id = 0;
  private buffer = '';
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  private disposed = false;

  constructor(private proc: ChildProcessWithoutNullStreams) {
    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (chunk: string) => this.onData(chunk));
    proc.on('error', (err) => this.failAll(err));
    proc.on('close', () => this.failAll(new Error('codex app-server closed unexpectedly')));
  }

  request<T = unknown>(method: string, params: unknown): Promise<T> {
    if (this.disposed) return Promise.reject(new Error('client disposed'));
    const id = ++this.id;
    const msg = JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n';
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      this.proc.stdin.write(msg, (err) => {
        if (err) reject(err instanceof Error ? err : new Error(String(err)));
      });
    });
  }

  notify(method: string, params: unknown): void {
    if (this.disposed) return;
    const msg = JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n';
    this.proc.stdin.write(msg, () => {});
  }

  dispose(): void {
    this.disposed = true;
    this.failAll(new Error('disposed'));
  }

  private onData(chunk: string): void {
    this.buffer += chunk;
    let idx: number;
    while ((idx = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, idx).trim();
      this.buffer = this.buffer.slice(idx + 1);
      if (!line) continue;
      let msg: { id?: number; result?: unknown; error?: { message?: string } };
      try {
        msg = JSON.parse(line);
      } catch {
        continue; // skip non-JSON framing lines
      }
      if (msg.id === undefined) continue; // notifications
      const entry = this.pending.get(msg.id);
      if (!entry) continue;
      this.pending.delete(msg.id);
      if (msg.error) entry.reject(new Error(msg.error.message || 'codex JSON-RPC error'));
      else entry.resolve(msg.result);
    }
  }

  private failAll(err: Error): void {
    for (const [, entry] of this.pending) entry.reject(err);
    this.pending.clear();
  }
}

interface CodexBinaryResolutionOptions {
  home?: string;
  path?: string;
  explicitBinary?: string;
  isExecutable?: (candidate: string) => boolean;
  nvmVersions?: string[];
}

/**
 * Resolve Codex independently of the launch environment. Finder-launched apps
 * normally receive only /usr/bin:/bin:/usr/sbin:/sbin, while Codex is commonly
 * bundled with ChatGPT or Codex, or installed via Homebrew, Volta, or NVM.
 */
export function resolveCodexBinary(options: CodexBinaryResolutionOptions = {}): string | null {
  const home = options.home ?? homedir();
  const path = options.path ?? process.env.PATH ?? '';
  const explicitBinary = options.explicitBinary ?? process.env.CODEX_BIN;
  const isExecutable = options.isExecutable ?? defaultIsExecutable;
  const nvmRoot = join(home, '.nvm', 'versions', 'node');
  const nvmVersions = options.nvmVersions ?? readDirectoryNames(nvmRoot);

  // Prefer the desktop runtime over a separately installed CLI: the two
  // versions may have different migrations for the same account database.
  const appResources = ['/Applications', join(home, 'Applications')].flatMap(root =>
    ['Codex.app', 'ChatGPT.app'].map(app => join(root, app, 'Contents', 'Resources')),
  );
  const candidates = [
    explicitBinary,
    ...appResources.flatMap(resources => [
      join(resources, 'codex-cli', 'bin', 'codex'),
      join(resources, 'codex-cli', 'CodexCLI.app', 'Contents', 'MacOS', 'codex'),
      join(resources, 'codex'),
    ]),
    '/opt/homebrew/bin/codex',
    '/usr/local/bin/codex',
    join(home, '.local', 'bin', 'codex'),
    join(home, '.volta', 'bin', 'codex'),
    join(home, '.bun', 'bin', 'codex'),
    ...nvmVersions
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
      .map((version) => join(nvmRoot, version, 'bin', 'codex')),
    ...path.split(delimiter).filter(Boolean).map((directory) => join(directory, 'codex')),
  ];

  for (const candidate of candidates) {
    if (candidate && isExecutable(candidate)) return candidate;
  }
  return null;
}

function defaultIsExecutable(candidate: string): boolean {
  try {
    accessSync(candidate, constants.X_OK);
    return statSync(candidate).isFile();
  } catch {
    return false;
  }
}

function readDirectoryNames(directory: string): string[] {
  try {
    return readdirSync(directory, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
  } catch {
    return [];
  }
}
