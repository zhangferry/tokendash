import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { UsageReplayResponse } from '../../shared/types.js';

let home: string;
let server: Server;
let url: string;

beforeAll(async () => {
  vi.resetModules();
  home = mkdtempSync(join(tmpdir(), 'tokendash-replay-api-'));
  for (const key of ['HOME', 'USERPROFILE']) vi.stubEnv(key, home);
  vi.stubEnv('TOKENDASH_SETTINGS_FILE', join(home, 'settings.json'));
  vi.stubEnv('TOKENDASH_USAGE_INDEX_DIR', join(home, 'index'));
  vi.stubEnv('CODEX_HOME', join(home, '.codex'));
  vi.stubEnv('TOKENDASH_CODEX_HOME', '');
  vi.stubEnv('TOKENDASH_CODEX_HOMES', '');
  const dir = join(home, '.codex', 'sessions');
  mkdirSync(dir, { recursive: true });
  const t = new Date(2026, 10, 3, 0, 5).toISOString();
  writeFileSync(join(dir, 'rollout-test.jsonl'), [
    { timestamp: t, type: 'session_meta', payload: { id: 'fixture', cwd: '/work/fixture', timestamp: t } },
    { timestamp: t, type: 'turn_context', payload: { model: 'gpt-5' } },
    { timestamp: t, type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Private assistant transcript' }] } },
    { timestamp: t, type: 'event_msg', payload: { type: 'token_count', info: {
      total_token_usage: { input_tokens: 90, output_tokens: 10, total_tokens: 100 },
    } } },
  ].map(line => JSON.stringify(line)).join('\n'));
  const { createApp } = await import('../../server/index.js');
  server = createApp(0).listen(0, '127.0.0.1');
  await once(server, 'listening');
  url = 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/api/usage-replay?';
});

afterAll(async () => {
  if (server) await new Promise<void>(resolve => server.close(() => resolve()));
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

describe('usage replay HTTP boundary', () => {
  it.each([
    'agent=codex&date=2026-02-29',
    'agent=codex&date=2026-11-03&hour=24',
    'agent=claude&date=2026-11-03&hour=-1',
    'agent=claude&date=2026-11-03&hour=2&hour=3',
    'agent=all&date=2026-11-03',
    'agent=codex&date=2026-11-03&metric=unknown',
    'agent=claude',
  ])('rejects invalid query %s', async query => {
    expect((await fetch(url + query)).status).toBe(400);
  });

  it('returns midnight usage and safe summaries without exposing source files or message contents', async () => {
    const response = await fetch(url + 'agent=codex&date=2026-11-03&hour=0&project=fixture&metric=cost');
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const data: UsageReplayResponse = await response.json();
    expect(data.devices).toMatchObject([{ host: '', hours: [{ hour: 0, tokens: 100 }] }]);
    expect(data.sessions).toMatchObject([{ session: { id: 'fixture' }, tokens: 100, calls: 1 }]);
    expect(data.sessions[0].cost).toBeCloseTo(data.devices[0].hours[0].cost, 10);
    expect(JSON.stringify(data)).not.toMatch(/Private assistant transcript|rollout-test|sourceFile|contentPreview/);
  });

  it('keeps the timeline but clears rankings for a different hour', async () => {
    const response = await fetch(url + 'agent=codex&date=2026-11-03&hour=1');
    expect(await response.json()).toMatchObject({ devices: [{ hours: [{ hour: 0 }] }], sessions: [] });
  });
});
