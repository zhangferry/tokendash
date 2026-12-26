import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { writeAppSettings } from '../../server/appSettings.js';
import { parseClaudeUsageLines } from '../../server/claudeJsonlParser.js';
import { getSessionAnalytics, getSessionDetail, getUsageReplaySessions, invalidateSessionAnalyticsSource } from '../../server/sessionAnalyticsParser.js';
import { writeSnapshot } from '../../server/sshStore.js';
import { clearUsageFileIndexMemory } from '../../server/usageFileIndex.js';

let root: string;
const date = '2026-06-26';
const stamp = (hour: number, minute = 0) => new Date(2026, 5, 26, hour, minute).toISOString();

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'tokendash-replay-'));
  vi.stubEnv('CLAUDE_HOME', join(root, 'claude'));
  vi.stubEnv('CODEX_HOME', join(root, 'codex'));
  vi.stubEnv('TOKENDASH_CODEX_HOME', '');
  vi.stubEnv('TOKENDASH_CODEX_HOMES', '');
  vi.stubEnv('TOKENDASH_SETTINGS_FILE', join(root, 'settings.json'));
  vi.stubEnv('TOKENDASH_USAGE_INDEX_DIR', join(root, 'index'));
});

afterEach(() => {
  invalidateSessionAnalyticsSource();
  clearUsageFileIndexMemory();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

function write(directory: string, file: string, rows: unknown[]) {
  const path = join(root, directory);
  mkdirSync(path, { recursive: true });
  writeFileSync(join(path, file + '.jsonl'), rows.map(row => JSON.stringify(row)).join('\n'));
}

function call(sessionId: string, hour: number, input: number, output = 0, minute = 0) {
  return {
    sessionId, timestamp: stamp(hour, minute), type: 'assistant',
    message: {
      model: 'claude-sonnet-4', usage: { input_tokens: input, output_tokens: output },
      content: [{ type: 'text', text: 'Private assistant response' }],
    },
  };
}

describe('usage replay session ranking', () => {
  it('keeps nested Claude subagents in the same project as the device totals', () => {
    write('claude/projects/-workspace-app/parent/subagents', 'agent-a', [call('child', 10, 50)]);
    write('claude/projects/-workspace-other/parent/subagents', 'agent-b', [call('other', 10, 100)]);
    expect(getUsageReplaySessions('claude', date, 10, 'app', 'tokens')).toMatchObject([
      { session: { id: 'child', project: 'app' }, tokens: 50 },
    ]);
    expect(getUsageReplaySessions('claude', date, 10, 'subagents', 'tokens')).toEqual([]);
  });

  it('attributes only local calls inside the selected hour and keeps the original summary for details', () => {
    write('claude/projects/-workspace-app', 'private-source', [
      { sessionId: 'midnight', timestamp: stamp(-1), type: 'user', message: { content: 'Fix the date labels' } },
      call('midnight', -1, 400),
      call('midnight', 0, 20, 1, 59),
      call('midnight', 0, 10),
      call('midnight', 1, 70),
      call('midnight', 24, 900),
    ]);
    write('claude/projects/-workspace-other', 'other', [call('other', 0, 500)]);
    const result = getUsageReplaySessions('claude', date, 0, 'app', 'tokens');
    expect(result).toMatchObject([{
      session: { id: 'midnight', title: 'Fix the date labels', project: 'app', totalTokens: 1401 },
      calls: 2, tokens: 31, firstCallAt: stamp(0), models: ['claude-sonnet-4'],
    }]);
    expect(result[0].cost).toBeCloseTo((30 * 3 + 15) / 1_000_000, 10);
    expect(result[0].session).toEqual(getSessionDetail('claude', 'midnight')?.session);
    expect(JSON.stringify(result)).not.toMatch(/private-source|Private assistant response|sourceFile|events|contentPreview/);
    expect(getUsageReplaySessions('claude', date, undefined, 'app', 'tokens')[0].tokens).toBe(101);
    expect(getUsageReplaySessions('claude', date, 2, 'app', 'tokens')).toEqual([]);
    expect(getUsageReplaySessions('claude', date, 0, 'remote · app', 'tokens')).toEqual([]);
  });

  it('ranks all sessions before pagination by the requested metric with stable ties', () => {
    write('claude/projects/demo', 'many', [
      call('old', 0, 1000), call('costly', 1, 0, 400), call('tied-b', 2, 500), call('tied-a', 2, 500),
      ...Array.from({ length: 24 }, (_, i) => call('new-' + i, 12, 5, 0, i)),
    ]);
    expect(getSessionAnalytics('claude').sessions.map(row => row.id)).not.toContain('old');
    const ids = (metric: 'tokens' | 'cost') =>
      getUsageReplaySessions('claude', date, undefined, undefined, metric).map(row => row.session.id);
    expect(ids('tokens')).toEqual(['old', 'tied-a', 'tied-b']);
    expect(ids('cost')).toEqual(['costly', 'old', 'tied-a']);
  });

  it('removes only Claude calls superseded by a larger SSH snapshot and restores them when paused', () => {
    const named = (id: string, output: number) => {
      const row = call('original', 15, 10, output);
      return { ...row, message: { ...row.message, id } };
    };
    write('claude/projects/demo', 'local', [named('shared', 2), named('tie', 3), call('original', 15, 8)]);
    const replay = () => getUsageReplaySessions('claude', date, 15, undefined, 'tokens');
    expect(replay()[0].tokens).toBe(33);
    const host = 'remote';
    const remote = [named('shared', 16), named('tie', 3), call('remote-only', 15, 400)];
    const claude = parseClaudeUsageLines('remote · demo', remote.map(row => JSON.stringify(row)));
    writeSnapshot(host, { claude, codex: [], tokens: 439 });
    const enable = (enabled: boolean) => writeAppSettings({ codex: { customDataPaths: [] }, sshDevices: [{ host, enabled }] });
    enable(true);
    expect(replay()).toMatchObject([{ session: { id: 'original', totalTokens: 33 }, calls: 2, tokens: 21 }]);
    enable(false);
    expect(replay()[0].tokens).toBe(33);
  });

  it('uses Codex usage deltas and per-call models, retaining both occurrences of a repeated local hour', () => {
    vi.stubEnv('TZ', 'America/Los_Angeles');
    const count = (timestamp: string, tokens: number) => ({
      timestamp, type: 'event_msg', payload: { type: 'token_count', info: {
        total_token_usage: { input_tokens: tokens, output_tokens: 0, total_tokens: tokens },
      } },
    });
    write('codex/sessions', 'rollout-local', [
      { type: 'session_meta', payload: { id: 'local', timestamp: '2026-11-01T06:00:00Z', cwd: '/projects/demo' } },
      { type: 'turn_context', payload: { model: 'before-midnight' } },
      count('2026-11-01T06:59:00Z', 700),
      { type: 'turn_context', payload: { model: 'gpt-5' } },
      count('2026-11-01T08:20:00Z', 800),
      { type: 'turn_context', payload: { model: 'gpt-5.4' } },
      count('2026-11-01T09:20:00Z', 950),
      count('2026-11-01T10:00:00Z', 1000),
    ]);
    expect(getUsageReplaySessions('codex', '2026-11-01', 1, 'demo', 'tokens')).toMatchObject([{
      session: { id: 'local', totalTokens: 1000 }, tokens: 250, calls: 2, models: ['gpt-5', 'gpt-5.4'],
      firstCallAt: '2026-11-01T08:20:00Z',
    }]);
  });
});
