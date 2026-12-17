import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { normalizePiProjectPath, parsePiSession } from '../../server/piParser.js';

describe('parsePiSession', () => {
  it('only infers output from a total when no token breakdown was reported', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tokendash-pi-usage-'));
    try {
      const file = join(dir, 'session.jsonl');
      const messages = [{ cacheRead: 50_000 }, { cacheWrite: 50_000 }, {}].map(buckets => ({
        type: 'message', timestamp: '2026-12-17T03:00:00Z',
        message: { role: 'assistant', model: 'gpt-6.3-astra', usage: { totalTokens: 50_000, ...buckets } },
      }));
      writeFileSync(file, [{ type: 'session', id: 'test' }, ...messages].map(line => JSON.stringify(line)).join('\n'));
      expect(parsePiSession(file)?.tokenEvents).toMatchObject([
        { cacheReadTokens: 50_000, outputTokens: 0, totalTokens: 50_000, cost: 0.02 },
        { cacheWriteTokens: 50_000, outputTokens: 0, totalTokens: 50_000, cost: 0.5 },
        { outputTokens: 50_000, totalTokens: 50_000, cost: 2 },
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('normalizePiProjectPath', () => {
  it('keeps distinct absolute paths distinct while removing only trailing separators', () => {
    expect(normalizePiProjectPath('D:\\work\\api\\')).toBe('D:\\work\\api');
    expect(normalizePiProjectPath('D:\\archive\\api')).toBe('D:\\archive\\api');
    expect(normalizePiProjectPath('/work/api/')).toBe('/work/api');
  });
});
