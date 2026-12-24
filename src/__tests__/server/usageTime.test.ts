import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { getBucketKey, getDateKey, getMinuteKey } from '../../server/usageTime.js';

describe('usage calendar', () => {
  it('keeps midnight on the host calendar for local and ISO timestamps', () => {
    const midnight = new Date(2026, 2, 9);
    expect(getMinuteKey(midnight.toISOString())).toBe('2026-03-09 00:00');
    expect(getDateKey(midnight.getTime() - 1)).toBe('2026-03-08');
  });

  it('uses the event offset through both DST transitions and non-hour offsets', () => {
    const tz = 'America/Los_Angeles';
    expect(getMinuteKey('2026-03-08T09:59:00Z', tz)).toBe('2026-03-08 01:59');
    expect(getMinuteKey('2026-03-08T10:00:00Z', tz)).toBe('2026-03-08 03:00');
    expect(getMinuteKey('2026-11-01T08:59:00Z', tz)).toBe('2026-11-01 01:59');
    expect(getMinuteKey('2026-11-01T09:00:00Z', tz)).toBe('2026-11-01 01:00');
    expect(getBucketKey('2026-06-30T18:31:00Z', 'Asia/Kathmandu', 15)).toBe('2026-07-01 00:15');
  });

  it('filters realtime events by elapsed time during the repeated hour', async () => {
    const home = mkdtempSync(join(tmpdir(), 'tokendash-fallback-'));
    try {
      vi.resetModules();
      for (const key of ['HOME', 'USERPROFILE']) vi.stubEnv(key, home);
      vi.stubEnv('TOKENDASH_SETTINGS_FILE', join(home, 'settings.json'));
      vi.stubEnv('TOKENDASH_USAGE_INDEX_DIR', join(home, 'index'));
      vi.stubEnv('CODEX_HOME', join(home, '.codex'));
      vi.stubEnv('TOKENDASH_CODEX_HOME', '');
      vi.stubEnv('TOKENDASH_CODEX_HOMES', '');
      vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-11-01T09:05:00Z'));
      const stamps = ['2026-11-01T08:02:00Z', '2026-11-01T08:55:00Z', '2026-11-01T09:02:00Z'];
      function write(dir: string, rows: unknown[]) {
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, 'rollout-example.jsonl'), rows.map(row => JSON.stringify(row)).join('\n'));
      }
      write(join(home, '.claude', 'projects', 'demo'), stamps.map(timestamp => ({
        timestamp, type: 'assistant', message: { model: 'claude-sonnet-4-6', usage: { input_tokens: 12, output_tokens: 3 } },
      })));
      write(join(home, '.codex', 'sessions'), [
        { type: 'session_meta', payload: { id: 'demo', cwd: '/demo', timestamp: stamps[0] } },
        ...stamps.map((timestamp, i) => ({
          timestamp, type: 'event_msg', payload: { type: 'token_count', info: {
            total_token_usage: { input_tokens: 12 * (i + 1), output_tokens: 3 * (i + 1), total_tokens: 15 * (i + 1) },
          } },
        })),
      ]);
      write(join(home, '.pi', 'agent', 'sessions', 'demo'), [
        { type: 'session', id: 'demo', cwd: '/demo' },
        ...stamps.map(timestamp => ({
          timestamp, type: 'message', message: { role: 'assistant', model: 'gpt-5', usage: { input: 12, output: 3, totalTokens: 15 } },
        })),
      ]);
      const claude = await import('../../server/claudeJsonlParser.js');
      const codex = await import('../../server/codexParser.js');
      const pi = await import('../../server/piParser.js');
      const timezone = 'America/Los_Angeles';
      const options = { timezone, granularity: '1m' as const };
      for (const response of [claude.getBlocksResponse(undefined, timezone, '1m'), codex.getBlocksResponse(options), pi.getBlocksResponse(options)]) {
        expect(response.blocks).toMatchObject([
          { startTime: '2026-11-01T01:02:00', totalTokens: 15 },
          { startTime: '2026-11-01T01:55:00', totalTokens: 15 },
        ]);
      }
    } finally {
      vi.restoreAllMocks();
      vi.unstubAllEnvs();
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('rebuilds Claude daily, project and block aggregates when the requested timezone changes', async () => {
    const home = mkdtempSync(join(tmpdir(), 'tokendash-calendar-'));
    try {
      vi.resetModules();
      vi.stubEnv('HOME', home);
      vi.stubEnv('USERPROFILE', home);
      vi.stubEnv('TOKENDASH_SETTINGS_FILE', join(home, 'settings.json'));
      vi.stubEnv('TOKENDASH_USAGE_INDEX_DIR', join(home, 'index'));
      const project = join(home, '.claude', 'projects', 'demo');
      mkdirSync(project, { recursive: true });
      writeFileSync(join(project, 'usage.jsonl'), JSON.stringify({
        type: 'assistant', timestamp: '2026-07-01T06:57:00Z', sessionId: 'session',
        message: { id: 'm', model: 'claude-sonnet-4-6', usage: { input_tokens: 10, output_tokens: 5 } },
      }));
      const parser = await import('../../server/claudeJsonlParser.js');
      for (const [tz, day, hour] of [
        ['UTC', '2026-07-01', '06'],
        ['America/Los_Angeles', '2026-06-30', '23'],
        ['Asia/Shanghai', '2026-07-01', '14'],
      ]) {
        expect(parser.getDailyResponse(undefined, tz).daily).toMatchObject([{ date: day, totalTokens: 15 }]);
        expect(parser.getProjectsResponse(tz).projects.demo).toMatchObject([{ date: day, totalTokens: 15 }]);
        expect(parser.getBlocksResponse(undefined, tz, '5m').blocks).toMatchObject([
          { startTime: day + 'T' + hour + ':55:00', totalTokens: 15 },
        ]);
      }
    } finally {
      vi.unstubAllEnvs();
      rmSync(home, { recursive: true, force: true });
    }
  });
});
