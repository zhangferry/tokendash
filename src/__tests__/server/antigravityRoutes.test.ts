import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Server } from 'node:http';

const state = vi.hoisted(() => ({ home: '' }));
vi.mock('node:os', async original => ({ ...await original<typeof import('node:os')>(), homedir: () => state.home }));

describe('Antigravity HTTP integration', () => {
  let server: Server;
  let base: string;
  let root: string;
  let transcript: string;
  let clearParser: () => void;
  let clearHttp: () => void;
  const now = new Date().toISOString();
  const row = (input = 100) => ({
    step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: now,
    model: 'antigravity-unpriced-model', input_tokens: input, output_tokens: 36,
    cache_read_tokens: 20, cache_write_tokens: 4, content: 'Synthetic fixture only.',
  });

  beforeAll(async () => {
    state.home = mkdtempSync(join(tmpdir(), 'tokendash-antigravity-routes-'));
    root = join(state.home, '.gemini', 'antigravity');
    vi.stubEnv('TOKENDASH_ANTIGRAVITY_DIRS', JSON.stringify([root]));
    vi.stubEnv('TOKENDASH_USAGE_INDEX_DIR', join(state.home, 'index'));
    vi.stubEnv('TOKENDASH_SETTINGS_FILE', join(state.home, 'settings.json'));
    // DSH_HOME leaks in when the suite runs inside DeepSeek Harness; keep /agents isolated.
    vi.stubEnv('DSH_HOME', join(state.home, '.dsh'));
    const parser = await import('../../server/antigravityParser.js');
    clearParser = parser.clearAntigravityCache;
    const { cache } = await import('../../server/cache.js');
    clearHttp = () => cache.clear();
    const express = (await import('express')).default;
    const { registerApiRoutes } = await import('../../server/routes/api.js');
    const app = express();
    const router = express.Router();
    registerApiRoutes(router, { packageName: 'test', version: 'test' });
    app.use('/api', router);
    server = await new Promise<Server>(resolve => {
      const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
    });
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('No HTTP test port');
    base = `http://127.0.0.1:${address.port}/api`;
  });

  beforeEach(() => {
    rmSync(root, { recursive: true, force: true });
    const logs = join(root, 'brain', 'test-conversation', '.system_generated', 'logs');
    mkdirSync(logs, { recursive: true });
    transcript = join(logs, 'transcript_full.jsonl');
    writeFileSync(transcript, JSON.stringify(row()) + '\n');
    writeFileSync(join(logs, 'transcript.jsonl'), JSON.stringify(row()) + '\n');
    clearParser();
    clearHttp();
  });

  afterAll(async () => {
    if (server) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    vi.unstubAllEnvs();
    rmSync(state.home, { recursive: true, force: true });
  });

  async function get(path: string) {
    const response = await fetch(base + path);
    expect(response.status).toBe(200);
    return response.json();
  }

  it('discovers a transcript-only source and explicitly dispatches all usage endpoints', async () => {
    expect(await get('/agents')).toEqual({ available: ['antigravity'], default: 'antigravity' });
    for (const endpoint of ['daily', 'monthly', 'session']) {
      const response = await get(`/${endpoint}?agent=antigravity&refresh=1`);
      expect(response.totals).toMatchObject({
        inputTokens: 100, outputTokens: 36, cacheReadTokens: 20, cacheCreationTokens: 4,
        totalTokens: 160, estimatedTokens: 0, costAvailable: true,
      });
    }
    const { projects } = await get('/projects?agent=antigravity&refresh=1');
    const entries = Object.values(projects).flat() as { totalTokens: number }[];
    expect(entries.reduce((total, entry) => total + entry.totalTokens, 0)).toBe(160);
    for (const granularity of ['hour', '15m', '5m', '1m']) {
      const { blocks } = await get(`/blocks?agent=antigravity&granularity=${granularity}&refresh=1`);
      expect(blocks.reduce((total: number, block: { totalTokens: number }) => total + block.totalTokens, 0)).toBe(160);
    }
    const filtered = await get('/blocks?agent=antigravity&project=absent-project&refresh=1');
    expect(filtered.blocks).toEqual([]);
  });

  it('keeps unsupported analytics empty rather than falling back to Claude', async () => {
    const analytics = await get('/analytics?agent=antigravity&refresh=1');
    expect(analytics.toolUsageDistribution).toEqual([]);
    expect(analytics.productivityKPIs.totalEdits).toBe(0);
    const sessions = await get('/session-analytics?agent=antigravity&range=all&refresh=1');
    expect(sessions.sessions).toEqual([]);
    const detail = await fetch(base + '/sessions/test-conversation?agent=antigravity');
    expect(detail.status).toBe(404);
  });

  it('reports legacy coverage gaps as notes on every usage response without marking the source failed', async () => {
    mkdirSync(join(root, 'conversations'), { recursive: true });
    writeFileSync(join(root, 'conversations', 'legacy-conversation.pb'), Buffer.from([0xff, 0x01]));
    for (const endpoint of ['daily', 'monthly', 'session', 'projects', 'blocks']) {
      const response = await get(`/${endpoint}?agent=antigravity&refresh=1`);
      expect(response.coverageNotes).toEqual(expect.arrayContaining([expect.stringMatching(/legacy|\.pb|older/i)]));
      expect(response.sourceErrors).toBeUndefined();
      if (response.totals) expect(response.totals.totalTokens).toBe(160);
    }
  });

  it('force refresh reparses changes even when file size and modification time match', async () => {
    expect((await get('/daily?agent=antigravity')).totals.totalTokens).toBe(160);
    const original = statSync(transcript);
    writeFileSync(transcript, JSON.stringify(row(102)) + '\n');
    utimesSync(transcript, original.atime, original.mtime);
    expect(statSync(transcript).size).toBe(original.size);
    expect((await get('/daily?agent=antigravity')).totals.totalTokens).toBe(160);
    expect((await get('/daily?agent=antigravity&refresh=1')).totals.totalTokens).toBe(162);
  });

  it('automatically includes T3 Code usage and places its UTC event in the 17:00 local bucket', async () => {
    const logs = join(state.home, '.t3', 'userdata', 'providers', 'antigravity', 'account-test', 'antigravity-acp', 'brain', 't3-session', '.system_generated', 'logs');
    mkdirSync(logs, { recursive: true });
    writeFileSync(join(logs, 'transcript_full.jsonl'), JSON.stringify({
      ...row(1000), model: 'gemini-t3-model', created_at: new Date(2026, 10, 29, 17, 15).toISOString(),
    }) + '\n');
    vi.stubEnv('TOKENDASH_ANTIGRAVITY_DIRS', undefined);
    clearParser();
    clearHttp();
    expect((await get('/daily?agent=antigravity&refresh=1')).totals.totalTokens).toBe(1220);
    const { blocks } = await get('/blocks?agent=antigravity&refresh=1');
    expect(blocks).toEqual(expect.arrayContaining([
      expect.objectContaining({ startTime: '2026-11-29T17:00:00', models: expect.arrayContaining(['gemini-t3-model']) }),
    ]));
  });
});
