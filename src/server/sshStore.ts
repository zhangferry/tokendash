import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { ClaudeUsage } from './claudeJsonlParser.js';
import type { ParsedSession } from './codexParser.js';
import { readAppSettings, settingsFilePath } from './appSettings.js';
import { pricingVersion } from './pricingVersion.js';

export interface SshUsage {
  source?: string;
  codex: ParsedSession[];
  claude: ClaudeUsage[];
  tokens: number;
}

export interface SshSnapshot extends SshUsage {
  lastSync: string;
  revision: string;
}

const snapshots = new Map<string, { stamp: string; data: SshSnapshot }>();

function digest(text: string): string {
  return createHash('sha256').update(text).digest('hex').slice(0, 24);
}

function snapshotPath(host: string): string {
  return join(dirname(settingsFilePath()), 'ssh-usage-v1', digest(host) + '.json');
}

// A worker and the desktop/CLI servers can all be reading while a sync
// completes. Only replace the last good snapshot after a full validation.
export function writeSnapshot(host: string, usage: SshUsage): string {
  const file = snapshotPath(host);
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const tmp = file + '.' + randomUUID();
  const revision = digest(JSON.stringify([usage.codex, usage.claude]));
  try {
    writeFileSync(tmp, JSON.stringify({ ...usage, revision }), { mode: 0o600, flag: 'wx' });
    renameSync(tmp, file);
    return revision;
  } finally {
    rmSync(tmp, { force: true });
  }
}

// mtime is the last successful check, even if no counters changed.
export function touchSnapshot(host: string): void {
  const now = new Date();
  utimesSync(snapshotPath(host), now, now);
}

export function deleteSnapshot(host: string): void {
  const file = snapshotPath(host);
  snapshots.delete(file);
  rmSync(file, { force: true });
}

export function readSnapshot(host: string): SshSnapshot | undefined {
  const file = snapshotPath(host);
  try {
    const stat = statSync(file);
    const stamp = [stat.ino, stat.birthtimeMs, stat.size].join(':');
    const cached = snapshots.get(file);
    const data: SshSnapshot = cached?.stamp === stamp ? cached.data : JSON.parse(readFileSync(file, 'utf8'));
    if (!Array.isArray(data.codex) || !Array.isArray(data.claude) || !data.revision) return;
    data.lastSync = stat.mtime.toISOString();
    snapshots.set(file, { stamp, data });
    return data;
  } catch {
    // Missing or damaged cache files should not block local usage.
    return;
  }
}

export function activeSnapshots(): SshSnapshot[] {
  const devices = readAppSettings().sshDevices ?? [];
  return devices.flatMap(device => device.enabled ? readSnapshot(device.host) ?? [] : []);
}

// Keep the HTTP cache, worker cache, and parser bundle keyed to the same
// sources, including when an old request finishes after a device was removed.
export function usageVersion(agent: string): string {
  const prices = pricingVersion();
  if (agent !== 'claude' && agent !== 'codex') return prices;
  const versions = activeSnapshots().filter(snapshot => snapshot[agent].length).map(snapshot => snapshot.revision);
  return versions.length ? prices + '-ssh-' + digest(versions.join(':')) : prices;
}
