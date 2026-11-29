import { afterEach, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const scan = vi.hoisted(() => vi.fn());
vi.mock('../../server/antigravityDataSources.js', async original => ({
  ...await original<typeof import('../../server/antigravityDataSources.js')>(),
  scanAntigravitySources: scan,
}));
import { getDailyResponse, resetAntigravityCache } from '../../server/antigravityParser.js';

let directory: string;
afterEach(() => {
  resetAntigravityCache();
  if (directory) rmSync(directory, { recursive: true, force: true });
});

it('retains cached child roots when a provider parent becomes unreadable without retaining unrelated siblings', () => {
  directory = mkdtempSync(join(tmpdir(), 'antigravity-parent-recovery-'));
  const parent = join(directory, 'providers');
  const source = (name: string, root: string, input: number) => {
    mkdirSync(root, { recursive: true });
    const transcript = join(root, 'transcript_full.jsonl');
    writeFileSync(transcript, JSON.stringify({
      type: 'PLANNER_RESPONSE', step_index: 1, created_at: '2026-11-29T09:15:00Z',
      input_tokens: input, output_tokens: 0, model: 'test-model',
    }) + '\n');
    return { id: name, root, transcript };
  };
  const t3 = source('t3', join(parent, 'account', 'antigravity-acp'), 10);
  const linked = { ...source('linked', join(directory, 'external-data'), 5), discoveryRoot: join(parent, 'linked-account', 'antigravity-acp') };
  const other = source('removed', join(directory, 'providers-backup', 'account'), 20);
  scan.mockReturnValue({ sources: [t3, linked, other], errors: [], failedRoots: [] });
  expect(getDailyResponse().totals.totalTokens).toBe(35);

  scan.mockReturnValue({
    sources: [],
    errors: [{ agent: 'antigravity', message: 'The provider directory could not be read.' }],
    failedRoots: [parent],
  });
  const response = getDailyResponse({ force: true });
  expect(response.totals.totalTokens).toBe(15);
  expect(response.sourceErrors).toHaveLength(1);
});
