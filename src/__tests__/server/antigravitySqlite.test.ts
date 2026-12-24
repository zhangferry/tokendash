import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const state = vi.hoisted(() => ({ cli: false }));
// Exercise the Node 20 fallback on a newer runtime against the same real DB.
vi.mock('node:module', async original => {
  const actual = await original<typeof import('node:module')>();
  return {
    ...actual,
    createRequire: (filename: string | URL) => {
      const require = actual.createRequire(filename);
      return Object.assign((name: string) => {
        if (state.cli && name === 'node:sqlite') {
          throw Object.assign(new Error('Built-in SQLite unavailable'), { code: 'ERR_UNKNOWN_BUILTIN_MODULE' });
        }
        return require(name);
      }, require);
    },
  };
});

function integer(value: number): Buffer {
  const result: number[] = [];
  do { const next = value % 128; value = Math.floor(value / 128); result.push(next + (value ? 128 : 0)); } while (value);
  return Buffer.from(result);
}
function field(number: number, value: number | string | Buffer): Buffer {
  if (typeof value === 'number') return Buffer.concat([integer(number * 8), integer(value)]);
  const bytes = typeof value === 'string' ? Buffer.from(value) : value;
  return Buffer.concat([integer(number * 8 + 2), integer(bytes.length), bytes]);
}

describe('Antigravity real SQLite compatibility', () => {
  let home: string;
  let root: string;
  let nativeAvailable: boolean;
  let cliAvailable: boolean;
  let parser: typeof import('../../server/antigravityParser.js');
  let dbPath: string;
  let updateUsage: string;
  const runSql = (sql: string, path = dbPath) => {
    if (cliAvailable) execFileSync('sqlite3', [path, sql]);
    else {
      const { DatabaseSync } = nativeSqlite!;
      const db = new DatabaseSync(path);
      try { db.exec(sql); } finally { db.close(); }
    }
  };
  let nativeSqlite: { DatabaseSync: new (path: string) => { exec(sql: string): void; close(): void } } | undefined;

  beforeAll(async () => {
    home = mkdtempSync(join(tmpdir(), 'tokendash-antigravity-sqlite-'));
    root = join(home, 'antigravity');
    mkdirSync(join(root, 'conversations'), { recursive: true });
    dbPath = join(root, 'conversations', 'real-conversation.db');
    vi.stubEnv('TOKENDASH_ANTIGRAVITY_DIRS', JSON.stringify([root]));
    vi.stubEnv('TOKENDASH_SETTINGS_FILE', join(home, 'settings.json'));
    const { createRequire } = await vi.importActual<typeof import('node:module')>('node:module');
    try { nativeSqlite = createRequire(import.meta.url)('node:sqlite'); } catch { /* Node 20 uses the CLI. */ }
    nativeAvailable = !!nativeSqlite;
    try { execFileSync('sqlite3', ['--version'], { stdio: 'ignore' }); cliAvailable = true; } catch { cliAvailable = false; }
    if (!nativeAvailable && !cliAvailable) throw new Error('SQLite test requires node:sqlite or sqlite3, as does database support');
    const time = field(1, new Date(2026, 10, 29, 12).getTime() / 1000);
    const metadata = (input: number) => {
      const usage = Buffer.concat([field(1, 1525), field(2, input), field(3, 36), field(4, 4), field(5, 200), field(9, 23), field(10, 13), field(11, 'synthetic-response')]);
      const chat = Buffer.concat([field(4, usage), field(19, 'synthetic-model'), field(17, field(2, usage))]);
      return {
        generation: Buffer.concat([field(1, chat), field(2, integer(7)), field(4, 'synthetic-generation')]).toString('hex'),
        step: Buffer.concat([field(1, time), field(9, usage)]).toString('hex'),
      };
    };
    const original = metadata(120);
    const updated = metadata(140);
    updateUsage = `UPDATE gen_metadata SET data=X'${updated.generation}'; UPDATE steps SET metadata=X'${updated.step}';`;
    runSql(`
      CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);
      CREATE TABLE steps (idx INTEGER PRIMARY KEY, metadata BLOB);
      INSERT INTO gen_metadata VALUES (0, X'${original.generation}');
      INSERT INTO steps VALUES (7, X'${original.step}');
    `);
    runSql(`
      CREATE TABLE conversation_summaries (conversation_id TEXT, workspace_uris TEXT);
      INSERT INTO conversation_summaries VALUES ('real-conversation', '["file:///workspace/project%20one"]');
    `, join(root, 'conversation_summaries.db'));
    parser = await import('../../server/antigravityParser.js');
  });

  afterAll(() => { state.cli = false; vi.unstubAllEnvs(); rmSync(home, { recursive: true, force: true }); });

  for (const backend of ['native', 'cli'] as const) {
    it(`reads binary metadata through ${backend} SQLite without duplicate usage`, context => {
      if (backend === 'native' ? !nativeAvailable : !cliAvailable) { context.skip(); return; }
      state.cli = backend === 'cli';
      parser.clearAntigravityCache();
      const daily = parser.getDailyResponse({ force: true });
      expect(daily.sourceErrors).toBeUndefined();
      expect(daily.totals).toMatchObject({ inputTokens: 120, outputTokens: 36, cacheCreationTokens: 4, cacheReadTokens: 200, totalTokens: 360 });
      expect(daily.daily[0].date).toBe('2026-11-29');
      expect(parser.getProjectsResponse().projects['/workspace/project one'][0].totalTokens).toBe(360);
      expect(parser.getBlocksResponse({ project: '/workspace/project one' }).blocks[0].totalTokens).toBe(360);
    });
  }

  it('reads committed WAL updates while a writer holds an uncommitted transaction', context => {
    if (!nativeSqlite) { context.skip(); return; }
    state.cli = false;
    const writer = new nativeSqlite.DatabaseSync(dbPath);
    try {
      writer.exec('PRAGMA journal_mode=WAL;');
      parser.clearAntigravityCache();
      expect(parser.getDailyResponse().totals.totalTokens).toBe(360);
      writer.exec('BEGIN IMMEDIATE; ' + updateUsage);
      // WAL readers see the previous committed snapshot, without a write lock.
      expect(parser.getDailyResponse({ force: true }).totals.totalTokens).toBe(360);
      writer.exec('COMMIT;');
      expect(parser.getDailyResponse().totals.totalTokens).toBe(380);
      writer.exec('PRAGMA wal_checkpoint(TRUNCATE);');
      expect(parser.getDailyResponse().totals.totalTokens).toBe(380);
    } finally { writer.close(); }
  });
});
