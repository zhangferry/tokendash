import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const ssh = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', async importOriginal => ({
  ...await importOriginal<typeof import('node:child_process')>(), execFile: ssh,
}));

let root: string;
let server: Server;
let url: string;
let output: string;
let stderr: string;
const host = 'dev@work-box';
const timestamp = new Date(2026, 9, 1, 20, 13, 25).toISOString();

function codexFile(id: string, tokens: number) {
  return {
    agent: 'codex', project: 'demo', lines: [
      { type: 'session_meta', payload: { id, cwd: 'demo', instructions: 'private text' } },
      { type: 'turn_context', payload: { model: 'gpt-5' } },
      { type: 'event_msg', timestamp, payload: { type: 'token_count', info: {
        total_token_usage: { input_tokens: tokens - 5, cached_input_tokens: 10, output_tokens: 5, total_tokens: tokens },
      } } },
    ],
  };
}

const claude = {
  agent: 'claude', project: 'demo', lines: [1, 5, 2].map(output_tokens => ({
    type: 'assistant', sessionId: 'session', timestamp, message: {
      id: 'm', model: 'claude-sonnet-4-6', content: 'private text',
      usage: { input_tokens: 10, output_tokens, cache_creation_input_tokens: 1, cache_read_input_tokens: 4 },
    },
  })),
};

function request(method: string, body: unknown, suffix = '', headers: Record<string, string> = {}) {
  return fetch(url + '/settings/ssh-devices' + suffix, {
    method, headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
  });
}

async function get(path: string) {
  const response = await fetch(url + path);
  expect(response.status).toBe(200);
  return response.json();
}

beforeEach(async () => {
  vi.resetModules();
  root = mkdtempSync(join(tmpdir(), 'tokendash-devices-'));
  for (const key of ['HOME', 'USERPROFILE', 'TMPDIR']) vi.stubEnv(key, root);
  vi.stubEnv('TOKENDASH_SETTINGS_FILE', join(root, 'settings.json'));
  vi.stubEnv('TOKENDASH_USAGE_INDEX_DIR', join(root, 'indexes'));
  vi.stubEnv('CODEX_HOME', join(root, '.codex'));
  vi.stubEnv('TOKENDASH_CODEX_HOME', '');
  vi.stubEnv('TOKENDASH_CODEX_HOMES', '');
  output = JSON.stringify({ files: [codexFile('remote', 100), codexFile('remote', 100), claude] });
  stderr = '';
  ssh.mockReset().mockImplementation((_cmd, _args, _options, cb) => ({
    stdin: { on: () => ({ end: () => queueMicrotask(() => cb(stderr ? { code: 255 } : null, output, stderr)) }) },
  }));
  const { createApp } = await import('../../server/index.js');
  server = createApp(0).listen(0, '127.0.0.1');
  await once(server, 'listening');
  url = 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/api';
});

afterEach(async () => {
  server.close();
  await once(server, 'close');
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

describe('SSH devices', () => {
  it('only suggests literal Host aliases from the local config without connecting or following Include', async () => {
    const dir = join(root, '.ssh');
    mkdirSync(dir);
    writeFileSync(join(dir, 'other'), 'Host ignored-include');
    writeFileSync(join(dir, 'config'), [
      '# Host commented',
      'Include other',
      '  hOsT   Studio work-box   # local comment',
      '    HostName hidden.example.com',
      '    User secret-name',
      '    IdentityFile ~/.ssh/private-key',
      'Match exec "echo hidden-command"',
      'Host=studio "Build_1" work-box',
      'Host = lab.local \t Work-Box',
      'Host * !blocked test? *.prod [abc] user@server :bad -V $(cmd) foo/bar',
      'Host "not an alias" ' + 'x'.repeat(256),
    ].join('\r\n'));
    const response = await fetch(url + '/settings/ssh-devices/aliases');
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({ aliases: ['Studio', 'work-box', 'Build_1', 'lab.local'] });
    expect(await get('/settings/ssh-devices')).toEqual({ devices: [] });
    expect(ssh).not.toHaveBeenCalled();
  });

  it('keeps manual entry available for missing or oversized configs and bounds suggestions', async () => {
    const path = '/settings/ssh-devices/aliases';
    expect(await get(path)).toEqual({ aliases: [] });
    const dir = join(root, '.ssh');
    mkdirSync(dir);
    const config = join(dir, 'config');
    writeFileSync(config, 'Host huge\n#' + 'x'.repeat(1024 * 1024));
    expect(await get(path)).toEqual({ aliases: [] });
    writeFileSync(config, Array.from({ length: 1000 }, (_, i) => 'Host dev-' + i).join('\n'));
    expect((await get(path)).aliases).toEqual(Array.from({ length: 256 }, (_, i) => 'dev-' + i));
    expect(ssh).not.toHaveBeenCalled();
  });

  it.runIf(process.platform !== 'win32')('does not follow an SSH config symlink to another file', async () => {
    const dir = join(root, '.ssh');
    mkdirSync(dir);
    writeFileSync(join(dir, 'other'), 'Host private-name');
    symlinkSync('other', join(dir, 'config'));
    expect(await get('/settings/ssh-devices/aliases')).toEqual({ aliases: [] });
    expect(ssh).not.toHaveBeenCalled();
  });

  it('protects aliases with the same origin checks as saved SSH devices', async () => {
    const path = url + '/settings/ssh-devices/aliases';
    const denied = await fetch(path, { headers: { Origin: 'https://other.test' } });
    expect(denied.status).toBe(403);
    expect(await denied.json()).toEqual({ error: 'forbidden' });
    expect((await fetch(path, { headers: { Origin: new URL(url).origin } })).status).toBe(200);
    expect(ssh).not.toHaveBeenCalled();
  });

  it('replaces the settings file privately when saving a device', async () => {
    const file = join(root, 'settings.json');
    writeFileSync(file, '{}', { mode: 0o644 });
    const original = statSync(file);
    expect((await request('POST', { host })).status).toBe(200);
    if (process.platform !== 'win32') {
      expect(statSync(file).mode & 0o777).toBe(0o600);
      expect(statSync(file).ino).not.toBe(original.ino);
    }
  });

  it('adds only validated usage, detects remote-only agents and preserves settings, totals and project filters', async () => {
    expect((await get('/agents')).available).not.toContain('codex');
    const added = await request('POST', { host });
    expect(await added.json()).toEqual({ devices: [{ host, enabled: true, agents: ['codex', 'claude'], tokens: 120, lastSync: expect.any(String) }] });
    const [cmd, args, opts] = ssh.mock.calls[0];
    expect(cmd).toBe('ssh');
    expect(args).toEqual(expect.arrayContaining(['-oBatchMode=yes', '-oStrictHostKeyChecking=yes', '-oClearAllForwardings=yes', '-oForwardAgent=no']));
    expect(args.slice(-3)).toEqual(['--', host, 'python3 -I -B -']);
    expect(opts.shell).toBeFalsy();
    expect((await request('POST', { host })).status).toBe(409);
    expect((await get('/agents')).available).toEqual(expect.arrayContaining(['codex', 'claude']));
    const { readSnapshot } = await import('../../server/sshStore.js');
    expect(JSON.stringify(readSnapshot(host))).not.toContain('private text');
    const { updateCodexCustomDataPaths } = await import('../../server/appSettings.js');
    updateCodexCustomDataPaths([join(root, 'extra')]);
    const { parseAllSessions } = await import('../../server/codexParser.js');
    expect(parseAllSessions()).toEqual([]);
    for (const [agent, tokens] of [['codex', 100], ['claude', 20]] as const) {
      const daily = await get('/daily?agent=' + agent);
      expect(daily.totals.totalTokens).toBe(tokens);
      expect(daily.totals.totalCost).toBeGreaterThan(0);
      const project = host + ' · demo';
      const { projects, sshHosts } = await get('/projects?agent=' + agent);
      expect(sshHosts).toEqual([host]);
      expect(projects[project][0].totalTokens).toBe(tokens);
      const { blocks } = await get('/blocks?agent=' + agent + '&granularity=5m&project=' + encodeURIComponent(project));
      expect(blocks).toMatchObject([{ totalTokens: tokens, startTime: '2026-10-01T20:10:00' }]);
    }
    expect(ssh).toHaveBeenCalledTimes(1);
    expect((await request('POST', { host }, '/sync')).status).toBe(200);
    expect((await get('/daily?agent=claude')).totals.totalTokens).toBe(20);
    expect((await request('PUT', { host, enabled: false })).status).toBe(200);
    expect((await get('/daily?agent=codex')).totals.totalTokens).toBe(0);
    expect((await get('/agents')).available).not.toContain('claude');
    expect((await request('PUT', { host, enabled: true })).status).toBe(200);
    expect((await get('/daily?agent=codex')).totals.totalTokens).toBe(100);
    expect((await request('DELETE', { host })).status).toBe(200);
    expect((await get('/daily?agent=codex')).totals.totalTokens).toBe(0);
    expect(readdirSync(join(root, 'ssh-usage-v1'))).toEqual([]);
    expect((await get('/settings')).codex.customDataPaths).toEqual([join(root, 'extra')]);
  });

  it('combines local and multiple devices without replaying the same Codex snapshots', async () => {
    const dir = join(root, '.codex', 'sessions');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'local.jsonl'), codexFile('mirrored', 50).lines.map(row => JSON.stringify(row)).join('\n'));
    expect((await get('/daily?agent=codex')).totals.totalTokens).toBe(50);
    output = JSON.stringify({ files: [codexFile('mirrored', 50), codexFile('remote', 120)] });
    await request('POST', { host });
    output = JSON.stringify({ files: [codexFile('remote', 120), codexFile('third', 300)] });
    await request('POST', { host: 'backup' });
    expect((await get('/daily?agent=codex')).totals.totalTokens).toBe(470);
    output = JSON.stringify({ files: [codexFile('third', 320)] });
    await request('POST', { host: 'backup' }, '/sync');
    expect((await get('/daily?agent=codex')).totals.totalTokens).toBe(490);
    expect((await get('/projects?agent=codex')).projects.demo[0].totalTokens).toBe(50);
  });

  it('attributes new turns in a mirrored Codex session to the device where they occurred', async () => {
    const local = codexFile('continued', 100);
    const remote = codexFile('continued', 240);
    remote.lines.splice(2, 0, local.lines[2]);
    const dir = join(root, '.codex', 'sessions');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'local.jsonl'), local.lines.map(row => JSON.stringify(row)).join('\n'));
    output = JSON.stringify({ files: [remote] });
    await request('POST', { host });
    const { projects } = await get('/projects?agent=codex');
    expect(projects.demo[0].totalTokens).toBe(100);
    expect(projects[host + ' · demo'][0].totalTokens).toBe(140);
  });

  it('keeps per-turn usage across Codex cumulative counter resets', async () => {
    const file = codexFile('reset', 100);
    for (const total of [290, 40, 95]) file.lines.push(codexFile('reset', total).lines[2]);
    for (const row of file.lines) {
      const info = row.payload.info;
      if (info) Object.assign(info, { last_token_usage: info.total_token_usage });
    }
    output = JSON.stringify({ files: [file] });
    expect((await (await request('POST', { host })).json()).devices[0].tokens).toBe(385);
  });

  it('preserves the previous snapshot across auth, malformed data and empty-history failures', async () => {
    const before = (await (await request('POST', { host })).json()).devices[0];
    stderr = 'Permission denied (publickey). Sensitive server details';
    expect(await (await request('POST', { host }, '/sync')).json()).toEqual({ error: 'auth' });
    stderr = '';
    for (const broken of ['not json', '{"files":[]}', JSON.stringify({ files: [codexFile('bad', -20)] })]) {
      output = broken;
      expect((await request('POST', { host }, '/sync')).status).toBe(422);
    }
    expect(await get('/settings/ssh-devices')).toEqual({ devices: [{ ...before, error: 'invalid_data' }] });
    expect((await get('/daily?agent=codex&refresh=1')).totals.totalTokens).toBe(100);
  });

  it('counts mirrored Claude messages once and retains independent requests', async () => {
    const dir = join(root, '.claude', 'projects', 'local');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'local.jsonl'), claude.lines.map(row => JSON.stringify(row)).join('\n'));
    const other = { ...claude, lines: claude.lines.map(line => ({ ...line, requestId: 'other' })) };
    output = JSON.stringify({ files: [claude, other] });
    await request('POST', { host });
    await request('POST', { host: 'other' });
    expect((await get('/daily?agent=claude')).totals.totalTokens).toBe(40);
    const { projects } = await get('/projects?agent=claude');
    expect(projects.local[0].totalTokens).toBe(20);
    expect(projects[host + ' · demo'][0].totalTokens).toBe(20);
    expect(projects['other · demo']).toBeUndefined();
  });

  it('prefers the most complete Claude usage when a request grows on another device', async () => {
    const dir = join(root, '.claude', 'projects', 'local');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'local.jsonl'), JSON.stringify(claude.lines[0]));
    output = JSON.stringify({ files: [claude] });
    await request('POST', { host });
    expect((await get('/daily?agent=claude')).totals.totalTokens).toBe(20);
    expect((await get('/projects?agent=claude')).projects[host + ' · demo'][0].totalTokens).toBe(20);
  });

  it('does not recreate a snapshot after another server removes the host during a sync', async () => {
    await request('POST', { host });
    const { readAppSettings, writeAppSettings } = await import('../../server/appSettings.js');
    const { deleteSnapshot, readSnapshot } = await import('../../server/sshStore.js');
    const { updateSshDevice } = await import('../../server/sshSync.js');
    const pending = updateSshDevice('sync', host);
    writeAppSettings({ ...readAppSettings(), sshDevices: [] });
    deleteSnapshot(host);
    await expect(pending).rejects.toThrow('missing');
    expect(readSnapshot(host)).toBeUndefined();
  });

  it('refreshes in the background, reuses unchanged usage and skips paused devices', async () => {
    const source = 'a'.repeat(64);
    output = JSON.stringify({ files: [codexFile('unchanged', 500)], source });
    const before = (await (await request('POST', { host })).json()).devices[0];
    const { startSshSync, listSshDevices, updateSshDevice } = await import('../../server/sshSync.js');
    output = JSON.stringify({ unchanged: true, source });
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    const stop = startSshSync();
    try {
      expect(ssh).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(300_000);
      expect(ssh).toHaveBeenCalledTimes(2);
      const device = listSshDevices()[0];
      expect(device.tokens).toBe(500);
      expect(device.lastSync).not.toBe(before.lastSync);
      expect(device.error).toBeUndefined();
      await updateSshDevice('toggle', host, false);
      await vi.advanceTimersByTimeAsync(300_000);
      expect(ssh).toHaveBeenCalledTimes(2);
    } finally {
      stop();
      vi.useRealTimers();
    }
  });

  it('rejects invalid destinations and cross-site requests before spawning SSH', async () => {
    for (const value of ['', '-V', 'host -p 22', 'host:2222', 'a@-x', 'host\ncmd', 'a@b@c', '$(pwd)', 'ssh://host', 1]) {
      expect((await request('POST', { host: value })).status).toBe(400);
    }
    expect((await request('POST', { host }, '', { Origin: 'https://other.test' })).status).toBe(403);
    expect((await request('POST', { host }, '', { 'Content-Type': 'text/plain' })).status).toBe(400);
    expect((await request('POST', { host }, '/sync')).status).toBe(404);
    expect(ssh).not.toHaveBeenCalled();
  });
});
