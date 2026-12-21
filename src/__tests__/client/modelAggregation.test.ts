import { describe, it, expect } from 'vitest';
import { mergeProjectEntries, modelTokenMode, modelBreakdownTokens } from '../../client/utils/modelAggregation.js';
import type { DailyEntry } from '../../shared/types.js';

function makeEntry(overrides: Partial<DailyEntry> & Pick<DailyEntry, 'totalTokens' | 'modelBreakdowns'>): DailyEntry {
  return {
    date: '2026-05-19',
    inputTokens: 0,
    outputTokens: 0,
    cacheCreationTokens: 0,
    cacheReadTokens: 0,
    totalCost: 0,
    modelsUsed: [],
    ...overrides,
  };
}

describe('modelTokenMode', () => {
  it('returns inputOutput when totalTokens matches input+output', () => {
    const entry = makeEntry({
      totalTokens: 3_000,
      modelBreakdowns: [
        { modelName: 'claude-sonnet', inputTokens: 1_000, outputTokens: 500, cacheCreationTokens: 0, cacheReadTokens: 200, cost: 0 },
        { modelName: 'gpt-5.4', inputTokens: 1_000, outputTokens: 500, cacheCreationTokens: 0, cacheReadTokens: 300, cost: 0 },
      ],
    });

    expect(modelTokenMode(entry)).toBe('inputOutput');
  });

  it('returns withReadCache when totalTokens is closer to input+output+cacheRead', () => {
    const entry = makeEntry({
      totalTokens: 3_500,
      modelBreakdowns: [
        { modelName: 'claude-sonnet', inputTokens: 1_000, outputTokens: 500, cacheCreationTokens: 0, cacheReadTokens: 1_000, cost: 0 },
        { modelName: 'gpt-5.4', inputTokens: 500, outputTokens: 500, cacheCreationTokens: 0, cacheReadTokens: 0, cost: 0 },
      ],
    });

    // inputOutput sum = 1000+500+500+500 = 2500, diff from 3500 = 1000
    // withReadCache sum = 2500+1000 = 3500, diff from 3500 = 0
    expect(modelTokenMode(entry)).toBe('withReadCache');
  });

  it('returns withAllCache when totalTokens includes cache creation and cache read', () => {
    const entry = makeEntry({
      totalTokens: 3_700,
      modelBreakdowns: [
        { modelName: 'claude-sonnet', inputTokens: 1_000, outputTokens: 500, cacheCreationTokens: 200, cacheReadTokens: 1_000, cost: 0 },
        { modelName: 'gpt-5.4', inputTokens: 500, outputTokens: 500, cacheCreationTokens: 0, cacheReadTokens: 0, cost: 0 },
      ],
    });

    expect(modelTokenMode(entry)).toBe('withAllCache');
  });

  it('returns inputOutput for Claude-style entries where totalTokens = input + output', () => {
    const entry = makeEntry({
      totalTokens: 1_050,
      modelBreakdowns: [
        { modelName: 'claude-sonnet', inputTokens: 1_000, outputTokens: 50, cacheCreationTokens: 0, cacheReadTokens: 0, cost: 0 },
      ],
    });

    expect(modelTokenMode(entry)).toBe('inputOutput');
  });

  it('handles empty model breakdowns', () => {
    const entry = makeEntry({
      totalTokens: 0,
      modelBreakdowns: [],
    });

    expect(modelTokenMode(entry)).toBe('inputOutput');
  });
});

describe('modelBreakdownTokens', () => {
  const breakdown = {
    modelName: 'claude-sonnet',
    inputTokens: 1_000,
    outputTokens: 200,
    cacheCreationTokens: 0,
    cacheReadTokens: 500,
    cost: 0,
  };

  it('returns input+output in inputOutput mode', () => {
    expect(modelBreakdownTokens(breakdown, 'inputOutput')).toBe(1_200);
  });

  it('returns input+output+cacheRead in withCache mode', () => {
    expect(modelBreakdownTokens(breakdown, 'withReadCache')).toBe(1_700);
  });

  it('returns input+output+cacheCreation+cacheRead in withAllCache mode', () => {
    const withCreate = { ...breakdown, cacheCreationTokens: 300 };
    expect(modelBreakdownTokens(withCreate, 'withAllCache')).toBe(2_000);
  });

  it('returns input+output when cacheRead is zero regardless of mode', () => {
    const noCache = { ...breakdown, cacheReadTokens: 0 };
    expect(modelBreakdownTokens(noCache, 'inputOutput')).toBe(1_200);
    expect(modelBreakdownTokens(noCache, 'withReadCache')).toBe(1_200);
  });

  it('prefers the breakdown total when the parser provides it', () => {
    const withTotal = { ...breakdown, totalTokens: 2_000 };
    expect(modelBreakdownTokens(withTotal, 'inputOutput')).toBe(2_000);
    expect(modelBreakdownTokens(withTotal, 'withAllCache')).toBe(2_000);
  });
});

describe('mergeProjectEntries', () => {
  it('keeps all model names and combines legacy estimates without adding cache reads twice', () => {
    const part = { modelName: 'local', inputTokens: 100, outputTokens: 20, cacheReadTokens: 30, cacheCreationTokens: 0, cost: 0 };
    const first = makeEntry({ totalTokens: 120, modelsUsed: ['local'], modelBreakdowns: [part] });
    const second = makeEntry({ totalTokens: 160, estimatedTokens: 10, modelsUsed: ['local', 'extra'], modelBreakdowns: [
      { ...part, totalTokens: 150, estimatedTokens: 0 },
      { ...part, modelName: 'extra', inputTokens: 10, outputTokens: 0, cacheReadTokens: 0, estimatedTokens: 10 },
    ] });
    const [merged] = mergeProjectEntries([first, second]);
    expect(merged.modelsUsed).toEqual(['local', 'extra']);
    expect(merged.estimatedTokens).toBe(10);
    expect(merged.modelBreakdowns.map(b => [b.totalTokens, b.estimatedTokens])).toEqual([[270, 0], [10, 10]]);
    expect(merged.totalTokens).toBe(280);
    expect(first.modelBreakdowns[0]).toEqual(part);
  });

  it('accumulates each model total once when parsers omit breakdown totalTokens', () => {
    const first = makeEntry({
      totalTokens: 1_000,
      modelBreakdowns: [
        { modelName: 'local', inputTokens: 1_000, outputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0, cost: 0, estimatedTokens: 0 },
      ],
    });
    const second = makeEntry({
      totalTokens: 2_000,
      modelBreakdowns: [
        { modelName: 'local', inputTokens: 2_000, outputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0, cost: 0, estimatedTokens: 0 },
      ],
    });

    const [merged] = mergeProjectEntries([first, second]);
    expect(merged.totalTokens).toBe(3_000);
    expect(merged.modelBreakdowns).toHaveLength(1);
    expect(merged.modelBreakdowns[0].totalTokens).toBe(3_000);
  });

  it('prefers parser-provided breakdown totals when merging projects', () => {
    const first = makeEntry({
      totalTokens: 1_500,
      modelBreakdowns: [
        { modelName: 'qwen', inputTokens: 400, outputTokens: 100, cacheCreationTokens: 0, cacheReadTokens: 500, cost: 0, estimatedTokens: 500, totalTokens: 1_000 },
      ],
    });
    const second = makeEntry({
      totalTokens: 2_500,
      modelBreakdowns: [
        { modelName: 'qwen', inputTokens: 400, outputTokens: 100, cacheCreationTokens: 0, cacheReadTokens: 500, cost: 0, estimatedTokens: 500, totalTokens: 2_000 },
      ],
    });

    const [merged] = mergeProjectEntries([first, second]);
    expect(merged.modelBreakdowns[0].totalTokens).toBe(3_000);
  });

  it('keeps different models and dates separate and sorts by date', () => {
    const early = makeEntry({
      date: '2026-05-18',
      totalTokens: 100,
      modelBreakdowns: [
        { modelName: 'claude', inputTokens: 100, outputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0, cost: 0, estimatedTokens: 0 },
      ],
    });
    const late = makeEntry({
      date: '2026-05-19',
      totalTokens: 200,
      modelBreakdowns: [
        { modelName: 'gpt', inputTokens: 200, outputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0, cost: 0, estimatedTokens: 0 },
      ],
    });

    const merged = mergeProjectEntries([late, early]);
    expect(merged.map((entry) => entry.date)).toEqual(['2026-05-18', '2026-05-19']);
    expect(merged[0].modelBreakdowns.map((breakdown) => breakdown.modelName)).toEqual(['claude']);
    expect(merged[1].modelBreakdowns.map((breakdown) => breakdown.modelName)).toEqual(['gpt']);
  });
});
