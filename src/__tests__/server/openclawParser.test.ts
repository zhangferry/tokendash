import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const state = vi.hoisted(() => ({ home: '' }));
vi.mock('node:os', async original => ({ ...await original<typeof import('node:os')>(), homedir: () => state.home }));

let parser: typeof import('../../server/openclawParser.js');
const timestamp = Date.parse('2026-12-17T12:00:00Z');

function message(provider: string, model: string, usage: object) {
  return JSON.stringify({ type: 'message', message: { role: 'assistant', timestamp, provider, model, usage } });
}

function session(agent: string, name: string, messages: string[]) {
  const dir = join(state.home, '.openclaw', 'agents', agent, 'sessions');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name + '.jsonl'), messages.join('\n'));
}

beforeAll(async () => {
  state.home = mkdtempSync(join(tmpdir(), 'tokendash-openclaw-'));
  vi.stubEnv('TOKENDASH_SETTINGS_FILE', join(state.home, 'settings.json'));
  parser = await import('../../server/openclawParser.js');
  session('work', 'first', [
    message('anthropic', 'claude-sonnet-4-6', { input: 100_000, output: 1000, cacheRead: 40_000, cacheWrite: 2000, cost: { total: 9 } }),
    message('openai', 'gpt-5.4', { input: 20_000, output: 1000, cacheRead: 5000 }),
  ]);
  session('work', 'second', [
    message('anthropic', 'claude-sonnet-4-6', { input: 5000, output: 1000, cacheRead: 10_000 }),
  ]);
  session('custom', 'third', [
    message('local', 'unlisted-paid', { input: 1000, cost: { total: 0.75 } }),
    message('local', 'unlisted-no-price', { input: 1000 }),
  ]);
});

afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(state.home, { recursive: true, force: true });
});

describe('OpenClaw per-request billing', () => {
  it('checks the realtime cutoff against event instants before formatting local minutes', () => {
    const options = { project: 'work', granularity: '1m' as const, timezone: 'Asia/Kathmandu' };
    const clock = vi.spyOn(Date, 'now').mockReturnValue(timestamp + 15 * 60_000);
    try {
      expect(parser.getBlocksResponse(options).blocks[0].startTime).toBe('2026-12-17T17:45:00');
      clock.mockReturnValue(timestamp + 15 * 60_000 + 1);
      expect(parser.getBlocksResponse(options).blocks).toEqual([]);
    } finally {
      clock.mockRestore();
    }
  });

  it('keeps each model’s own tokens and cost across sessions in daily and project summaries', () => {
    const { daily, totals } = parser.getDailyResponse({ project: 'work' });
    expect(daily).toHaveLength(1);
    expect(daily[0].modelBreakdowns).toHaveLength(2);
    expect(daily[0].modelBreakdowns).toEqual(expect.arrayContaining([
      expect.objectContaining({
        modelName: 'anthropic/claude-sonnet-4-6', inputTokens: 105_000, outputTokens: 2000,
        cacheReadTokens: 50_000, cacheCreationTokens: 2000, cost: expect.closeTo(0.3675, 10),
      }),
      expect.objectContaining({
        modelName: 'openai/gpt-5.4', inputTokens: 20_000, outputTokens: 1000,
        cacheReadTokens: 5000, cacheCreationTokens: 0, cost: expect.closeTo(0.06625, 10),
      }),
    ]));
    expect(totals.totalTokens).toBe(185_000);
    expect(totals.totalCost).toBeCloseTo(0.43375, 10);
    expect(parser.getProjectsResponse().projects.work).toEqual(daily);
    const { blocks } = parser.getBlocksResponse({ project: 'work' });
    expect(blocks).toHaveLength(1);
    expect(blocks[0].totalTokens).toBe(totals.totalTokens);
    expect(blocks[0].costUSD).toBeCloseTo(totals.totalCost, 10);
  });

  it('uses reported totals for unlisted models before falling back to a reference price', () => {
    const { daily } = parser.getDailyResponse({ project: 'custom' });
    expect(daily[0].modelBreakdowns.map(model => model.cost)).toEqual([0.75, 0.002]);
  });
});
