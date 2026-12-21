import { execFile } from 'node:child_process';
import { z } from 'zod';
import type { SshDeviceStatus } from '../shared/types.js';
import { sshProjectPrefix } from '../shared/projectNames.js';
import { MAX_SSH_DEVICES, readAppSettings, sshHost, writeAppSettings } from './appSettings.js';
import { cache } from './cache.js';
import { mergeClaudeUsage, parseClaudeUsageLines } from './claudeJsonlParser.js';
import { deduplicateParsedSessions, parseCodexContent, type ParsedSession } from './codexParser.js';
import { normalizeCodexModelName } from './codexPricing.js';
import { SSH_COLLECTOR } from './sshCollector.js';
import { deleteSnapshot, readSnapshot, touchSnapshot, writeSnapshot, type SshUsage } from './sshStore.js';

export class SshError extends Error {
  constructor(code: string, readonly status = 422) { super(code); }
}

const SYNC_INTERVAL = 5 * 60_000;
const MAX_BYTES = 32 * 1024 * 1024;
const busy = new Set<string>();
const failures = new Map<string, string>();

// The remote side is untrusted. Validate the wire format and strip all extra
// fields before passing data to the same parsers used for local transcripts.
const count = z.number().int().safe().nonnegative().optional();
const label = z.string().min(1).max(512).regex(/^[^\x00-\x1f\x7f]+$/);
const model = label.refine(name => !(name in Object.prototype) && !(normalizeCodexModelName(name) in Object.prototype));
const fingerprint = z.string().regex(/^[a-f0-9]{64}$/);
const project = label.refine(name => !/[\\/]/.test(name));
const timestamp = z.string().datetime({ offset: true });
const codexUsage = z.object({
  input_tokens: count, cached_input_tokens: count, output_tokens: count,
  reasoning_output_tokens: count, total_tokens: count,
});
const codexLine = z.discriminatedUnion('type', [
  z.object({ type: z.literal('session_meta'), payload: z.object({
    id: label, cwd: project, timestamp: z.string().max(64).optional(), forked_from_id: z.literal('fork').optional(),
  }) }),
  z.object({ type: z.literal('turn_context'), payload: z.object({ model }) }),
  z.object({ type: z.literal('event_msg'), timestamp, payload: z.object({
    type: z.literal('token_count'), info: z.object({
      total_token_usage: codexUsage.optional(), last_token_usage: codexUsage.optional(),
    }),
  }) }),
]);
const claudeLine = z.object({
  type: z.literal('assistant'), timestamp, sessionId: label.optional(), requestId: label.optional(),
  message: z.object({
    id: label.optional(), model: model.optional(), usage: z.object({
      input_tokens: count, output_tokens: count, cache_creation_input_tokens: count, cache_read_input_tokens: count,
      cache_creation: z.object({ ephemeral_1h_input_tokens: count }).optional(),
    }),
  }),
});
const wireFile = z.discriminatedUnion('agent', [
  z.object({ agent: z.literal('codex'), project, lines: z.array(codexLine) }),
  z.object({ agent: z.literal('claude'), project, lines: z.array(claudeLine) }),
]);

function parseSshUsage(host: string, output: string, previous?: string): SshUsage | null {
  const sessions: ParsedSession[] = [];
  const claudeFiles: SshUsage['claude'][] = [];
  let tokens = 0;
  let source: string | undefined;
  try {
    const data = JSON.parse(output);
    source = fingerprint.optional().parse(data.source);
    if (data.unchanged === true && source && source === previous) return null;
    const files = data.files;
    if (!Array.isArray(files)) throw new SshError('invalid_data');
    for (const raw of files) {
      const file = wireFile.parse(raw);
      const projectName = sshProjectPrefix(host) + file.project;
      const lines = file.lines.map(line => JSON.stringify(line));
      if (file.agent === 'codex') {
        const session = parseCodexContent(lines.join('\n'), 'SSH');
        if (session?.tokenEvents.length) sessions.push({ ...session, cwd: projectName });
      } else {
        claudeFiles.push(parseClaudeUsageLines(projectName, lines));
      }
    }
  } catch {
    throw new SshError('invalid_data');
  }
  const claude = mergeClaudeUsage([], claudeFiles);
  for (const row of claude) tokens += row.inputTokens + row.outputTokens + row.cacheCreationTokens + row.cacheReadTokens;
  const codex = deduplicateParsedSessions(sessions);
  for (const session of codex) for (const event of session.tokenEvents) tokens += event.totalTokens;
  if (!Number.isSafeInteger(tokens)) throw new SshError('invalid_data');
  if (!tokens) throw new SshError('no_usage');
  return { codex, claude, tokens, source };
}

function collect(host: string, previous?: string): Promise<string> {
  // Always use the system SSH client with separate arguments and a constant
  // remote command. Ignore forwards (including existing reverse tunnels).
  const args = [
    '-T', '-oBatchMode=yes', '-oStrictHostKeyChecking=yes', '-oUpdateHostKeys=no',
    '-oClearAllForwardings=yes', '-oForwardAgent=no', '-oForwardX11=no',
    '-oPermitLocalCommand=no', '-oControlPath=none', '-oConnectTimeout=8',
    '--', sshHost.parse(host), 'python3 -I -B -',
  ];
  return new Promise((resolve, reject) => {
    const child = execFile('ssh', args, {
      timeout: 60_000, maxBuffer: MAX_BYTES, windowsHide: true, encoding: 'utf8',
    }, (error, stdout, stderr) => {
      if (!error) return resolve(stdout);
      let code = 'connection';
      if (error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') code = 'too_large';
      else if (error.killed || /timed out/i.test(stderr)) code = 'timeout';
      else if (/host key verification failed|host identification has changed/i.test(stderr)) code = 'untrusted';
      else if (/permission denied/i.test(stderr)) code = 'auth';
      else if (error.code === 127 || /python3: .*not found/i.test(stderr)) code = 'python';
      reject(new SshError(code));
    });
    // A refused connection can close the pipe before the script is written.
    const header = previous ? 'PREVIOUS = "' + fingerprint.parse(previous) + '"\n' : '';
    child.stdin?.on('error', () => {}).end(header + SSH_COLLECTOR);
  });
}

export function listSshDevices(): SshDeviceStatus[] {
  return (readAppSettings().sshDevices ?? []).map(device => {
    const snapshot = readSnapshot(device.host);
    const agents = snapshot ? (['codex', 'claude'] as const).filter(agent => snapshot[agent].length) : [];
    return {
      ...device, agents, lastSync: snapshot?.lastSync ?? null, tokens: snapshot?.tokens ?? 0,
      error: failures.get(device.host) ?? (snapshot ? undefined : 'storage'),
    };
  });
}

export type SshAction = 'add' | 'sync' | 'toggle' | 'remove';

export async function updateSshDevice(action: SshAction, host: string, enabled?: boolean): Promise<void> {
  if (!sshHost.safeParse(host).success) throw new SshError('invalid_host', 400);
  if (busy.has(host)) throw new SshError('busy', 409);
  const settings = readAppSettings();
  const devices = settings.sshDevices ?? [];
  const existing = devices.find(device => device.host === host);
  if (action === 'add') {
    if (existing) throw new SshError('duplicate', 409);
    if (devices.length >= MAX_SSH_DEVICES) throw new SshError('limit', 409);
    if (busy.size >= MAX_SSH_DEVICES) throw new SshError('busy', 409);
  } else if (!existing || (action === 'sync' && !existing.enabled)) {
    throw new SshError('missing', 404);
  }

  busy.add(host);
  try {
    if (action === 'remove') {
      writeAppSettings({ ...settings, sshDevices: devices.filter(device => device.host !== host) });
      failures.delete(host);
      deleteSnapshot(host);
    } else if (action === 'toggle') {
      if (typeof enabled !== 'boolean') throw new SshError('invalid_data', 400);
      writeAppSettings({ ...settings, sshDevices: devices.map(device => device.host === host ? { host, enabled } : device) });
    } else {
      const previous = action === 'sync' ? readSnapshot(host) : undefined;
      const output = await collect(host, previous?.source);
      // Re-read after network I/O so a concurrent language, billing or device
      // change cannot get lost when this connection finishes.
      const current = readAppSettings();
      const saved = current.sshDevices ?? [];
      const now = saved.find(device => device.host === host);
      if (action === 'sync' && !now?.enabled) throw new SshError('missing', 404);
      if (action === 'add' && now) throw new SshError('duplicate', 409);
      if (action === 'add' && saved.length >= MAX_SSH_DEVICES) throw new SshError('limit', 409);
      const usage = parseSshUsage(host, output, previous?.source);
      if (!usage) {
        touchSnapshot(host);
        failures.delete(host);
        return;
      }
      const revision = writeSnapshot(host, usage);
      if (action === 'add') {
        try {
          writeAppSettings({ ...current, sshDevices: [...saved, { host, enabled: true }] });
        } catch (error) {
          deleteSnapshot(host);
          throw error;
        }
      }
      failures.delete(host);
      if (previous?.revision === revision) return;
    }
    cache.clear();
  } catch (error) {
    const failure = error instanceof SshError ? error : new SshError('storage', 500);
    if (action === 'sync') failures.set(host, failure.message);
    throw failure;
  } finally {
    busy.delete(host);
  }
}

export function startSshSync(): () => void {
  const refresh = (startup = false) => {
    for (const device of listSshDevices()) {
      if (!device.enabled || busy.has(device.host)) continue;
      if (startup && device.lastSync && Date.now() - Date.parse(device.lastSync) < SYNC_INTERVAL) continue;
      // Offline devices retain the last good snapshot and an actionable status.
      void updateSshDevice('sync', device.host).catch(() => {});
    }
  };
  refresh(true);
  const timer = setInterval(refresh, SYNC_INTERVAL);
  timer.unref();
  return () => clearInterval(timer);
}
