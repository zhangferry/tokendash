import { appendFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getSessionAnalytics, getSessionDetail, invalidateSessionAnalyticsSource } from '../../server/sessionAnalyticsParser.js';
import { clearUsageFileIndexMemory } from '../../server/usageFileIndex.js';

vi.mock('node:fs', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs')>();
  return { ...fs, readdirSync: vi.fn(fs.readdirSync), readFileSync: vi.fn(fs.readFileSync) };
});

let root: string;
let directory: string;
const timestamp = '2026-12-23T10:00:00Z';

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'tokendash-codex-analytics-'));
  directory = join(root, 'sessions');
  mkdirSync(directory);
  vi.stubEnv('CODEX_HOME', root);
  vi.stubEnv('TOKENDASH_CODEX_HOME', '');
  vi.stubEnv('TOKENDASH_CODEX_HOMES', '');
  vi.stubEnv('TOKENDASH_SETTINGS_FILE', join(root, 'settings.json'));
  vi.stubEnv('TOKENDASH_USAGE_INDEX_DIR', join(root, 'index'));
});

afterEach(() => {
  invalidateSessionAnalyticsSource();
  clearUsageFileIndexMemory();
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

function writeSession(name: string, id: string, message: string): string {
  const file = join(directory, name + '.jsonl');
  const records = [
    { timestamp, type: 'session_meta', payload: { id, timestamp, cwd: '/fixture' } },
    { timestamp, type: 'event_msg', payload: { type: 'user_message', message } },
    { timestamp, type: 'event_msg', payload: { type: 'token_count', info: {
      total_token_usage: { input_tokens: 12, output_tokens: 3, total_tokens: 15 },
    } } },
  ];
  writeFileSync(file, records.map(row => JSON.stringify(row)).join('\n') + '\n');
  return file;
}

describe('Codex session analytics index', () => {
  it('bounds directory scans per rebuild and only reopens modified transcripts', () => {
    const files = Array.from({ length: 16 }, (_, i) => writeSession('rollout-' + i, 'rollout-' + i, 'Task ' + i));
    expect(getSessionAnalytics('codex').pagination.totalCount).toBe(files.length);
    // Discovery and the usage index may each inspect the folder, never once per session.
    expect(vi.mocked(readdirSync).mock.calls.filter(([dir]) => dir === directory).length).toBeLessThan(6);
    vi.clearAllMocks();
    appendFileSync(files[0], JSON.stringify({ timestamp, type: 'event_msg', payload: { type: 'user_message', message: 'Continue' } }));
    expect(getSessionDetail('codex', 'rollout-0')?.session.userTurnCount).toBe(2);
    const reopened = vi.mocked(readFileSync).mock.calls.map(([path]) => path).filter(path => files.includes(String(path)));
    expect(new Set(reopened)).toEqual(new Set([files[0]]));
  });

  it('uses exact metadata IDs even for renamed files, duplicates and persisted index hits', () => {
    writeSession('a-session-123', 'session-123', 'Another task');
    const original = writeSession('b-renamed', 'session-1', 'Correct task');
    writeSession('c-copy', 'session-1', 'Correct task');
    const analytics = getSessionAnalytics('codex');
    expect(analytics.pagination.totalCount).toBe(2);
    const detail = getSessionDetail('codex', 'session-1');
    expect(detail?.session).toMatchObject({
      title: 'Correct task', totalTokens: 15, userTurnCount: 1,
    });
    expect(detail?.events.find(event => event.type === 'user_message')?.content).toBeUndefined();
    expect(JSON.stringify(analytics)).not.toContain(original);
    expect(readFileSync(join(root, 'index', 'codex-sessions.json'), 'utf8')).not.toContain('Correct task');
    invalidateSessionAnalyticsSource();
    clearUsageFileIndexMemory();
    rmSync(original);
    expect(getSessionDetail('codex', 'session-1')?.session.title).toBe('Correct task');
  });
});
