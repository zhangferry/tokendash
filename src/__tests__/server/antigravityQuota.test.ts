import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, chmodSync } from 'node:fs';
import { devNull, tmpdir } from 'node:os';
import { join } from 'node:path';
import { validateQuotaSnapshot } from '../../server/quota/schemas.js';
import { QuotaAdapterRegistry } from '../../server/quota/adapter.js';
import { QuotaService } from '../../server/quota/quotaService.js';
import { QuotaCache } from '../../server/quota/cache.js';

const mocks = vi.hoisted(() => ({ execFile: vi.fn() }));
vi.mock('node:child_process', () => ({ execFile: mocks.execFile }));
import { antigravityAdapter, normalizeAntigravityWindows, resolveAntigravityBinary } from '../../server/quota/adapters/antigravity.js';

const payload = () => ({
  status: 'SUCCESS', num_turns: 0, conversation_id: '',
  response: 'Ignored text, never parsed as quota.',
  command: { name: 'usage', data: { groups: [
    { name: 'Gemini Models', buckets: [
      { id: 'gemini-weekly', name: 'Weekly Limit Remaining', window: 'weekly', remaining_fraction: 0.9113549590110779, reset_time: '2026-12-06T03:02:14Z' },
      { id: 'gemini-5h', name: 'Five Hour Limit Remaining', window: '5h', remaining_fraction: 0.9173054695129395, reset_time: '2026-11-29T13:52:31Z' },
    ] },
    { name: 'Claude and GPT models', buckets: [
      { id: '3p-weekly', name: 'Weekly Limit Remaining', window: 'weekly', remaining_fraction: 0.5, reset_time: '2026-12-06T02:40:13Z' },
      { id: '3p-5h', name: 'Five Hour Limit Remaining', window: '5h', remaining_fraction: 1, reset_time: '1970-01-01T00:00:00Z' },
    ] },
  ] } },
});
let home: string;
let executable: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'tokendash-antigravity-quota-'));
  executable = join(home, process.platform === 'win32' ? 'agy.exe' : 'agy');
  writeFileSync(executable, 'synthetic executable'); chmodSync(executable, 0o755);
  vi.stubEnv('ANTIGRAVITY_CLI_PATH', executable);
  vi.stubEnv('TOKENDASH_ANTIGRAVITY_DIRS', JSON.stringify([join(home, 'data')]));
  mocks.execFile.mockReset();
  mocks.execFile.mockImplementation((_file, _args, _options, callback) => callback(null, JSON.stringify(payload()), ''));
});
afterEach(() => { vi.unstubAllEnvs(); rmSync(home, { recursive: true, force: true }); });

describe('Antigravity Coding Plan quota', () => {
  it('accepts Antigravity snapshots in the shared quota API contract', () => {
    expect(validateQuotaSnapshot({
      provider: 'antigravity', displayName: 'Antigravity', fetchedAt: '2026-11-29T01:00:00Z',
      freshness: 'live', windows: [], status: { state: 'ok' },
    }).provider).toBe('antigravity');
  });

  it('preserves independent model-group 5-hour and weekly quotas and converts remaining fractions', () => {
    const windows = normalizeAntigravityWindows(payload());
    expect(windows).toHaveLength(4);
    // CLI lists weekly first; the adapter surfaces the shorter 5-hour window first within each group.
    expect(windows[0]).toMatchObject({ usedPercent: 8.3, remainingPercent: 91.7, durationMins: 300, modelName: 'Gemini Models' });
    expect(windows[1]).toMatchObject({ id: 'antigravity_gemini-weekly', usedPercent: 8.9, remainingPercent: 91.1, durationMins: 10080, modelName: 'Gemini Models', resetsAt: '2026-12-06T03:02:14.000Z' });
    expect(windows[2]).toMatchObject({ usedPercent: 0, remainingPercent: 100, modelName: 'Claude and GPT models' });
    expect(windows[3]).toMatchObject({ usedPercent: 50, remainingPercent: 50, durationMins: 10080 });
    expect(windows[2].resetsAt).toBeUndefined();
  });

  it('preserves exhausted quota and does not equate missing quotas with full allowance', () => {
    const value = payload(); value.command.data.groups[0].buckets[0].remaining_fraction = 0;
    expect(normalizeAntigravityWindows(value).find(window => window.id === 'antigravity_gemini-weekly')?.usedPercent).toBe(100);
    delete (value.command.data.groups[0].buckets[0] as { remaining_fraction?: number }).remaining_fraction;
    expect(() => normalizeAntigravityWindows(value)).toThrow('malformed_response');
  });

  it.each([-0.1, 1.1, NaN, Infinity, '0.8', null])('rejects invalid remaining_fraction %s', remaining => {
    const value = payload(); (value.command.data.groups[0].buckets[0] as { remaining_fraction: unknown }).remaining_fraction = remaining;
    expect(() => normalizeAntigravityWindows(value)).toThrow('malformed_response');
  });

  it('requires structured utility output, rather than interpreting model token usage or prose', () => {
    expect(() => normalizeAntigravityWindows({ status: 'SUCCESS', response: '100% remaining', usage: { input_tokens: 0 } })).toThrow('malformed_response');
    expect(() => normalizeAntigravityWindows({ ...payload(), num_turns: 1 })).toThrow('malformed_response');
    const duplicate = payload(); duplicate.command.data.groups[1].buckets[0].id = 'gemini-weekly';
    expect(() => normalizeAntigravityWindows(duplicate)).toThrow('malformed_response');
  });

  it('uses a fixed utility command and prevents the CLI from writing a log file', async () => {
    const snapshot = await antigravityAdapter.fetch();
    expect(snapshot.provider).toBe('antigravity'); expect(snapshot.windows).toHaveLength(4);
    expect(mocks.execFile).toHaveBeenCalledWith(executable,
      ['-p', '/usage', '--output-format', 'json', '--log-file', expect.any(String)],
      expect.objectContaining({ timeout: 20_000, maxBuffer: 1024 * 1024, windowsHide: true }), expect.any(Function));
    expect(mocks.execFile.mock.calls[0][1].at(-1)).toBe(devNull);
  });

  it('discovers a CLI installation and remains configured with existing usage but a missing CLI', async () => {
    expect(resolveAntigravityBinary()).toBe(executable); expect(await antigravityAdapter.isConfigured()).toBe(true);
    rmSync(executable);
    expect(await antigravityAdapter.isConfigured()).toBe(false);
    const dir = join(home, 'data', 'conversations'); mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'legacy.pb'), 'opaque');
    expect(await antigravityAdapter.isConfigured()).toBe(true);
    await expect(antigravityAdapter.fetch()).rejects.toMatchObject({ status: { state: 'not_configured' } });
  });

  it('does not expose CLI stdout, stderr, or exception contents after a failure', async () => {
    mocks.execFile.mockImplementation((_file, _args, _options, callback) => callback(
      Object.assign(new Error('Bearer secret-token user@example.com raw-private-response'), { code: 1 }), 'private stdout', 'private stderr'));
    try { await antigravityAdapter.fetch(); throw new Error('Expected adapter failure'); }
    catch (error) {
      expect(error).toMatchObject({ status: { state: 'upstream_unavailable' } });
      expect(String(error)).not.toMatch(/secret-token|user@example|private/);
    }
  });

  it('classifies process timeouts and malformed successful output', async () => {
    mocks.execFile.mockImplementation((_file, _args, _options, callback) => callback(Object.assign(new Error('secret'), { killed: true }), '', ''));
    await expect(antigravityAdapter.fetch()).rejects.toMatchObject({ status: { state: 'timed_out' } });
    mocks.execFile.mockImplementation((_file, _args, _options, callback) => callback(null, 'not-json: secret', ''));
    await expect(antigravityAdapter.fetch()).rejects.toMatchObject({ status: { state: 'malformed_response' } });
  });

  it('appears in quota discovery and retains its last good limits after a CLI refresh failure', async () => {
    const registry = new QuotaAdapterRegistry(); registry.register(antigravityAdapter);
    const service = new QuotaService(registry, new QuotaCache());
    expect(await service.discover()).toEqual(['antigravity']);
    const first = await service.fetchAll(); expect(first.providers[0].windows).toHaveLength(4);
    mocks.execFile.mockImplementation((_file, _args, _options, callback) => callback(new Error('offline'), '', ''));
    const refreshed = await service.refreshAll();
    expect(refreshed.providers[0]).toMatchObject({ freshness: 'stale', status: { state: 'upstream_unavailable' } });
    expect(refreshed.providers[0].windows).toEqual(first.providers[0].windows);
  });
});
