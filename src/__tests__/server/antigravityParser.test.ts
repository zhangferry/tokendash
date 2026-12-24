import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appendFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getBlocksResponse, getDailyResponse, getProjectsResponse, isAntigravityAccessible, parseAntigravityUsage, resetAntigravityCache } from '../../server/antigravityParser.js';

const databases = vi.hoisted(() => new Map<string, Record<string, unknown>[] | Error>());
vi.mock('../../server/sqliteReader.js', () => ({ openSqliteReader: (path: string) => ({
  all: (sql: string) => {
    const rows = databases.get(path);
    if (rows instanceof Error) throw rows;
    if (sql.includes('sqlite_master')) return path.endsWith('conversation_summaries.db') ? [{ name: 'conversation_summaries' }] : [{ name: 'gen_metadata' }, { name: 'steps' }];
    return rows ?? [];
  }, close: () => {},
}) }));

let root: string;
const timestamp = '2026-11-29T01:50:58Z';
function vint(value: number): Buffer {
  const bytes: number[] = []; let current = BigInt(value);
  do { let byte = Number(current & 127n); current >>= 7n; if (current) byte |= 128; bytes.push(byte); } while (current);
  return Buffer.from(bytes);
}
function field(number: number, value: number | string | Buffer): Buffer {
  if (typeof value === 'number') return Buffer.concat([vint(number * 8), vint(value)]);
  const bytes = typeof value === 'string' ? Buffer.from(value) : value;
  return Buffer.concat([vint(number * 8 + 2), vint(bytes.length), bytes]);
}
function proto(...fields: Buffer[]): Buffer { return Buffer.concat(fields); }
function usage(input = 100, output = 36, id = 'response-1'): Buffer {
  return proto(field(1, 1525), field(2, input), field(3, output), field(4, 10), field(5, 200), field(9, 23), field(10, 13), ...(id ? [field(11, id)] : []));
}
function time(value = timestamp): Buffer { return field(1, Date.parse(value) / 1000); }
function generation(idx: number, used = usage(), options: { retries?: Buffer[]; step?: number; timestamp?: string | null; model?: string; generationId?: string } = {}): Record<string, unknown> {
  const chat = proto(field(4, used), field(19, options.model ?? 'gemini-test'), ...(options.timestamp === null ? [] : [field(9, field(4, time(options.timestamp)))]), ...(options.retries ?? []).map(retry => field(17, field(2, retry))));
  return { kind: 'generation', idx, data: proto(field(1, chat), field(2, vint(options.step ?? idx)), field(4, options.generationId ?? `generation-${idx}`)).toString('hex') };
}
function step(idx: number, used = usage(), value = timestamp): Record<string, unknown> {
  return { kind: 'step', idx, data: proto(field(9, used), field(1, time(value))).toString('hex') };
}
function db(id: string, rows: Record<string, unknown>[], directory = root): string {
  mkdirSync(join(directory, 'conversations'), { recursive: true });
  const path = join(directory, 'conversations', `${id}.db`); writeFileSync(path, 'fixture'); databases.set(path, rows); return path;
}
function transcript(id: string, rows: unknown[], filename = 'transcript_full.jsonl', directory = root): string {
  const dir = join(directory, 'brain', id, '.system_generated', 'logs'); mkdirSync(dir, { recursive: true });
  const path = join(dir, filename); writeFileSync(path, rows.map(row => JSON.stringify(row)).join('\n') + '\n'); return path;
}
function jsonUsage(stepIndex = 1, input = 100, value = timestamp) {
  return { step_index: stepIndex, type: 'PLANNER_RESPONSE', source: 'MODEL', status: 'DONE', created_at: value, model: 'gemini-test', input_tokens: input, output_tokens: 36, cache_read_tokens: 200, cache_write_tokens: 10 };
}
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'tokendash-antigravity-'))); vi.stubEnv('TOKENDASH_ANTIGRAVITY_DIRS', JSON.stringify([root]));
  databases.clear(); resetAntigravityCache();
});
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); databases.clear(); resetAntigravityCache(); rmSync(root, { recursive: true, force: true }); });

describe('Antigravity usage accounting', () => {
  it('counts disjoint input/cache/output buckets and never adds thinking twice', () => {
    db('one', [generation(1), step(1)]);
    expect(getDailyResponse().totals).toMatchObject({ inputTokens: 100, outputTokens: 36, cacheCreationTokens: 10, cacheReadTokens: 200, totalTokens: 346, estimatedTokens: 0, costAvailable: true });
  });
  it('removes one primary retry mirror and preserves distinct retries and equal-valued calls', () => {
    db('one', [generation(1, usage(), { retries: [usage(), usage(100, 36, 'retry')] }), generation(2, usage(100, 36, 'response-2'))]);
    expect(parseAntigravityUsage().events).toHaveLength(3); expect(getDailyResponse().totals.totalTokens).toBe(1038);
  });
  it('preserves a second indistinguishable retry after dropping only one no-ID primary mirror', () => {
    db('one', [generation(1, usage(100, 36, ''), { retries: [usage(100, 36, ''), usage(100, 36, '')] })]);
    expect(parseAntigravityUsage().events).toHaveLength(2);
  });
  it('does not merge separate paid responses sharing a logical message ID', () => {
    const primary = proto(usage(), field(7, 'logical-message'));
    const retry = proto(usage(100, 36, 'retry-response'), field(7, 'logical-message'));
    db('one', [generation(1, primary, { retries: [primary, retry] })]);
    expect(parseAntigravityUsage().events).toHaveLength(2);
  });
  it('recognizes a retry mirror that only repeats the primary message identity', () => {
    const primary = proto(usage(), field(7, 'logical-message'));
    const mirror = proto(usage(100, 36, ''), field(7, 'logical-message'));
    db('one', [generation(1, primary, { retries: [mirror] })]);
    expect(parseAntigravityUsage().events).toHaveLength(1);
  });
  it('borrows transcript event time without replacing database usage or losing retries', () => {
    db('one', [generation(1, usage(), { timestamp: null, retries: [usage(), usage(100, 36, 'retry-response')] })]);
    transcript('one', [{ step_index: 1, type: 'PLANNER_RESPONSE', created_at: timestamp }]);
    const parsed = parseAntigravityUsage();
    expect(parsed.events).toHaveLength(2); expect(getDailyResponse().totals.totalTokens).toBe(692);
    expect(parsed.events.every(event => event.timestamp === new Date(timestamp).toISOString())).toBe(true);
  });
  it('preserves an independent step response despite matching generation step and counters', () => {
    db('one', [generation(0, usage(), { step: 1 }), step(1, usage(100, 36, 'independent-step'))]);
    expect(parseAntigravityUsage().events).toHaveLength(2); expect(getDailyResponse().totals.totalTokens).toBe(692);
  });
  it('preserves distinct generation rows that share the root generation UUID', () => {
    db('one', [generation(0, usage(), { generationId: 'shared-batch' }), generation(1, usage(200, 36, 'response-2'), { generationId: 'shared-batch' })]);
    expect(parseAntigravityUsage().events).toHaveLength(2); expect(getDailyResponse().totals.totalTokens).toBe(792);
  });
  it('does not merge replica row slots when explicit response identities differ', () => {
    const copy = join(root, 'copy'); db('one', [generation(0, usage(), { generationId: 'batch' })]);
    db('one', [generation(0, usage(200, 36, 'response-2'), { generationId: 'batch' })], copy);
    vi.stubEnv('TOKENDASH_ANTIGRAVITY_DIRS', JSON.stringify([root, copy]));
    expect(parseAntigravityUsage().events).toHaveLength(2);
  });
  it('merges generation, step and both transcript representations without losing later steps', () => {
    db('one', [generation(1), step(1)]);
    transcript('one', [jsonUsage(), jsonUsage(2, 50)]); transcript('one', [jsonUsage()], 'transcript.jsonl');
    expect(getDailyResponse().totals.totalTokens).toBe(642); expect(parseAntigravityUsage().events).toHaveLength(2);
  });
  it('registers every duplicated response step before considering transcript fallbacks', () => {
    db('one', [generation(1), step(2, usage(10, 36))]);
    transcript('one', [jsonUsage(), jsonUsage(2, 10)]);
    expect(getDailyResponse().totals.totalTokens).toBe(346);
  });
  it('does not discard cancelled or failed calls with recorded usage', () => {
    transcript('one', [{ ...jsonUsage(), status: 'CANCELLED' }, { ...jsonUsage(2), status: 'ERROR' }]);
    expect(getDailyResponse().totals.totalTokens).toBe(692);
  });
  it('keeps tokenless model enum rows out of consumption and reports missing usage as a coverage note', () => {
    db('one', [generation(1, field(1, 1525))]);
    const response = getDailyResponse();
    expect(response.totals.totalTokens).toBe(0); expect(response.coverageNotes?.join(' ')).toContain('usage');
    expect(response.sourceErrors).toBeUndefined();
  });
  it('reports only-old-format histories as a coverage note instead of a failed source or complete zero usage', () => {
    mkdirSync(join(root, 'conversations')); writeFileSync(join(root, 'conversations', 'old.pb'), 'opaque');
    expect(isAntigravityAccessible()).toBe(true);
    const response = getDailyResponse();
    expect(response.coverageNotes?.join(' ')).toContain('legacy'); expect(response.sourceErrors).toBeUndefined();
  });
  it('deduplicates migration copies by session and request identities', () => {
    const copied = join(root, 'copy'); db('one', [generation(1)]); db('one', [generation(1)], copied);
    vi.stubEnv('TOKENDASH_ANTIGRAVITY_DIRS', JSON.stringify([root, copied]));
    expect(getDailyResponse().totals.totalTokens).toBe(346);
  });
  it('replaces repeated JSONL step snapshots and isolates malformed lines', () => {
    const path = transcript('one', [jsonUsage(1, 10), jsonUsage(1, 100)]); appendFileSync(path, '{truncated');
    expect(getDailyResponse().totals.totalTokens).toBe(346); expect(getDailyResponse().sourceErrors).toHaveLength(1);
  });
  it('does not accept negative or unsafe counters or impossible timestamps', () => {
    transcript('one', [{ ...jsonUsage(), input_tokens: -1 }, { ...jsonUsage(2), output_tokens: Number.MAX_SAFE_INTEGER + 1 }, { ...jsonUsage(3), created_at: 'invalid' }]);
    expect(getDailyResponse().totals.totalTokens).toBe(0); expect(getDailyResponse().sourceErrors?.length).toBeGreaterThan(0);
  });
  it('invalidates database cache when only WAL changes and retains last-good usage on read failure', () => {
    const path = db('one', [generation(1)]); expect(getDailyResponse().totals.totalTokens).toBe(346);
    databases.set(path, [generation(1), generation(2, usage(100, 36, 'response-2'))]); writeFileSync(`${path}-wal`, 'changed');
    expect(getDailyResponse().totals.totalTokens).toBe(692);
    databases.set(path, new Error('SQLITE_BUSY')); appendFileSync(`${path}-wal`, 'again');
    expect(getDailyResponse().totals.totalTokens).toBe(692); expect(getDailyResponse().sourceErrors?.[0].message).toContain('last successful');
  });
  it('isolates corrupted databases while preserving healthy sessions', () => {
    db('healthy', [generation(1)]); const bad = db('bad', []); databases.set(bad, new Error('corrupt'));
    expect(getDailyResponse().totals.totalTokens).toBe(346); expect(getDailyResponse().sourceErrors).toHaveLength(1);
  });
  it('retains previously decoded slots during a partial database read until a complete replacement succeeds', () => {
    const path = db('one', [generation(1), generation(2, usage(100, 36, 'response-2'))]);
    expect(getDailyResponse().totals.totalTokens).toBe(692);
    databases.set(path, [generation(1), { kind: 'generation', idx: 2, data: '0a80' }]);
    expect(getDailyResponse({ force: true }).totals.totalTokens).toBe(692);
    databases.set(path, [generation(1)]);
    expect(getDailyResponse({ force: true }).totals.totalTokens).toBe(346);
  });
  it('assigns projects from summary file URIs and invalidates when project metadata changes', () => {
    db('one', [generation(1)]); const path = join(root, 'conversation_summaries.db'); writeFileSync(path, 'summary');
    databases.set(path, [{ conversation_id: 'one', workspace_uris: '["file:///work/My%20Project"]' }]);
    expect(Object.keys(getProjectsResponse().projects)).toEqual(['/work/My Project']);
    databases.set(path, [{ conversation_id: 'one', workspace_uris: '["file:///work/second"]' }]); appendFileSync(path, 'changed');
    expect(Object.keys(getProjectsResponse().projects)).toEqual(['/work/second']);
  });
  it('does not assign file mtime or current working directory to missing source metadata', () => {
    transcript('one', [jsonUsage()]);
    expect(Object.keys(getProjectsResponse().projects)).toEqual(['unknown']);
    expect(getDailyResponse({ timezone: 'UTC' }).daily[0].date).toBe('2026-11-29');
  });
  it('defaults all summaries to the dashboard host calendar', () => {
    const localMidnight = new Date(2026, 6, 1, 0, 3, 20).toISOString();
    transcript('one', [jsonUsage(1, 100, localMidnight)]);
    expect(getDailyResponse().daily[0].date).toBe('2026-07-01');
    expect(getProjectsResponse().projects.unknown[0].date).toBe('2026-07-01');
    expect(getBlocksResponse({ granularity: '5m' }).blocks[0].startTime).toBe('2026-07-01T00:00:00');
  });
  it('keeps daily/projects/blocks equal and uses event-local DST and realtime buckets', () => {
    const now = Date.parse('2026-11-29T01:51:00Z'); vi.spyOn(Date, 'now').mockReturnValue(now);
    transcript('one', [jsonUsage()]);
    const total = getDailyResponse().totals.totalTokens;
    expect(Object.values(getProjectsResponse().projects).flat().reduce((sum, row) => sum + row.totalTokens, 0)).toBe(total);
    for (const granularity of ['hour', '15m', '5m', '1m'] as const) expect(getBlocksResponse({ granularity }).blocks.reduce((sum, block) => sum + block.totalTokens, 0)).toBe(total);
    expect(getDailyResponse({ timezone: 'America/Los_Angeles' }).daily[0].date).toBe('2026-11-28');
    expect(getBlocksResponse({ project: '/not-this-project' }).blocks).toEqual([]);
  });
  it('honors an explicit empty root list and detects transcript-only histories', () => {
    expect(isAntigravityAccessible()).toBe(false); transcript('one', [jsonUsage()]); expect(isAntigravityAccessible()).toBe(true);
    vi.stubEnv('TOKENDASH_ANTIGRAVITY_DIRS', '[]'); expect(getDailyResponse().totals.totalTokens).toBe(0);
  });
});
