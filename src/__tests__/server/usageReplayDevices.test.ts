import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DailyEntry, UsageReplayDevice } from '../../shared/types.js';

let home: string;
const host = 'work-box';
const remoteProject = host + ' · demo';
const date = '2026-11-01';

beforeEach(async () => {
  vi.resetModules();
  home = mkdtempSync(join(tmpdir(), 'tokendash-device-replay-'));
  for (const key of ['HOME', 'USERPROFILE']) vi.stubEnv(key, home);
  vi.stubEnv('TZ', 'America/Los_Angeles');
  vi.stubEnv('TOKENDASH_SETTINGS_FILE', join(home, 'settings.json'));
  vi.stubEnv('TOKENDASH_USAGE_INDEX_DIR', join(home, 'index'));
  vi.stubEnv('CODEX_HOME', join(home, '.codex'));
  vi.stubEnv('TOKENDASH_CODEX_HOME', '');
  vi.stubEnv('TOKENDASH_CODEX_HOMES', '');
  const { writeAppSettings } = await import('../../server/appSettings.js');
  writeAppSettings({
    codex: { customDataPaths: [] },
    sshDevices: [{ host, enabled: true }, { host: 'paused', enabled: false }],
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(home, { recursive: true, force: true });
});

function compareTotals(devices: UsageReplayDevice[], daily: DailyEntry[]) {
  const expected = daily.find(entry => entry.date === date)!;
  const hours = devices.flatMap(device => device.hours);
  expect(hours.reduce((sum, hour) => sum + hour.tokens, 0)).toBe(expected.totalTokens);
  const cost = hours.reduce((sum, hour) => sum + hour.cost, 0);
  // Claude rounds the daily total to four decimals. The per-model costs retain request precision.
  expect(cost).toBeCloseTo(expected.modelBreakdowns.reduce((sum, model) => sum + model.cost, 0), 10);
  expect(cost).toBeCloseTo(expected.totalCost, 4);
  expect(expected.totalCost).toBeGreaterThan(0);
}

describe('usage replay by device', () => {
  it('counts a copied Codex history once, attributing only new requests to SSH across the repeated hour', async () => {
    const codex = await import('../../server/codexParser.js');
    const { writeSnapshot } = await import('../../server/sshStore.js');
    const { getUsageReplayDevices } = await import('../../server/usageReplayDevices.js');
    const usage = (timestamp: string, tokens: number) => ({
      type: 'event_msg', timestamp, payload: { type: 'token_count', info: {
        total_token_usage: { input_tokens: tokens - 5, cached_input_tokens: 3, output_tokens: 5, total_tokens: tokens },
      } },
    });
    const local = [
      { type: 'session_meta', payload: { id: 'copied', cwd: '/work/demo', instructions: 'private text' } },
      { type: 'turn_context', payload: { model: 'gpt-5' } },
      usage('2026-11-01T06:59:00Z', 10),
      usage('2026-11-01T07:00:00Z', 110),
    ];
    const dir = join(home, '.codex', 'sessions');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'local.jsonl'), local.map(row => JSON.stringify(row)).join('\n'));
    const remote = codex.parseCodexContent([...local,
      usage('2026-11-01T08:30:00Z', 155),
      usage('2026-11-01T09:30:00Z', 250),
      usage('2026-11-02T07:59:00Z', 300),
      usage('2026-11-02T08:00:00Z', 500),
    ].map(row => JSON.stringify(row)).join('\n'), 'SSH')!;
    writeSnapshot(host, { codex: [{ ...remote, cwd: remoteProject }], claude: [], tokens: 500 });
    writeSnapshot('paused', { codex: [{ ...remote, id: 'ignored', cwd: 'paused · demo' }], claude: [], tokens: 500 });
    const devices = getUsageReplayDevices('codex', date);
    expect(devices).toMatchObject([
      { host: '', hours: [{ hour: 0, tokens: 100 }] },
      { host, lastSync: expect.any(String), hours: [{ hour: 1, tokens: 140 }, { hour: 23, tokens: 50 }] },
    ]);
    compareTotals(devices, codex.getDailyResponse().daily);
    expect(getUsageReplayDevices('codex', date, remoteProject)).toEqual([devices[1]]);
    expect(getUsageReplayDevices('codex', date, 'demo')).toEqual([devices[0]]);
    expect(JSON.stringify(devices)).not.toMatch(/private text|copied|\/work\/demo/);
  });

  it('uses the largest Claude request snapshot and preserves cached usage after a failed sync', async () => {
    const claude = await import('../../server/claudeJsonlParser.js');
    const { writeSnapshot } = await import('../../server/sshStore.js');
    const ssh = await import('../../server/sshSync.js');
    const { getUsageReplayDevices } = await import('../../server/usageReplayDevices.js');
    const usage = (id: string, output_tokens: number) => JSON.stringify({
      type: 'assistant', timestamp: '2026-11-01T18:40:00Z', sessionId: 'private-session',
      message: { id, model: 'claude-sonnet-4-6', content: 'private text', usage: {
        input_tokens: 20, output_tokens, cache_read_input_tokens: 3, cache_creation_input_tokens: 5,
        cache_creation: { ephemeral_1h_input_tokens: 2 },
      } },
    });
    const dir = join(home, '.claude', 'projects', 'demo');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'local.jsonl'), [usage('shared', 10), usage('local', 2)].join('\n'));
    const records = claude.parseClaudeUsageLines(remoteProject, [usage('shared', 20), usage('remote', 5)]);
    writeSnapshot(host, { claude: records, codex: [], tokens: 81 });
    const statuses = ssh.listSshDevices();
    vi.spyOn(ssh, 'listSshDevices').mockReturnValue(statuses.map(device => ({ ...device, error: 'private error' })));
    const devices = getUsageReplayDevices('claude', date);
    expect(devices).toMatchObject([
      { host: '', hours: [{ hour: 10, tokens: 30 }] },
      { host, lastSync: expect.any(String), error: 'sync_failed', hours: [{ hour: 10, tokens: 81 }] },
    ]);
    compareTotals(devices, claude.getDailyResponse().daily);
    expect(getUsageReplayDevices('claude', date, remoteProject)).toEqual([devices[1]]);
    expect(getUsageReplayDevices('claude', '2026-10-31').every(device => !device.hours.length)).toBe(true);
    expect(JSON.stringify(devices)).not.toContain('private');
  });
});
