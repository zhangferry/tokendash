import type { DailyEntry } from '../../shared/types.js';

export function modelTokenMode(entry: DailyEntry): 'inputOutput' | 'withReadCache' | 'withAllCache' {
  const inputOutput = entry.modelBreakdowns.reduce((sum, b) => sum + b.inputTokens + b.outputTokens, 0);
  const withReadCache = entry.modelBreakdowns.reduce((sum, b) => sum + b.inputTokens + b.outputTokens + b.cacheReadTokens, 0);
  const withAllCache = entry.modelBreakdowns.reduce((sum, b) => sum + b.inputTokens + b.outputTokens + b.cacheCreationTokens + b.cacheReadTokens, 0);
  const candidates = [
    { mode: 'inputOutput' as const, diff: Math.abs(entry.totalTokens - inputOutput) },
    { mode: 'withReadCache' as const, diff: Math.abs(entry.totalTokens - withReadCache) },
    { mode: 'withAllCache' as const, diff: Math.abs(entry.totalTokens - withAllCache) },
  ];
  return candidates.reduce((best, candidate) => candidate.diff < best.diff ? candidate : best).mode;
}

export function modelBreakdownTokens(breakdown: DailyEntry['modelBreakdowns'][number], mode: ReturnType<typeof modelTokenMode>): number {
  if (breakdown.totalTokens !== undefined) return breakdown.totalTokens;
  const base = breakdown.inputTokens + breakdown.outputTokens;
  if (mode === 'withAllCache') return base + breakdown.cacheCreationTokens + breakdown.cacheReadTokens;
  if (mode === 'withReadCache') return base + breakdown.cacheReadTokens;
  return base;
}

/** 合并多项目同一天的条目；明细 totalTokens 在累加前定型，避免 fallback 把已累加的分量再算一次。 */
export function mergeProjectEntries(entries: DailyEntry[]): DailyEntry[] {
  const merged: Record<string, DailyEntry> = {};
  for (const entry of entries) {
    const existing = merged[entry.date];
    if (!existing) {
      const mode = modelTokenMode(entry);
      merged[entry.date] = {
        ...entry,
        modelsUsed: [...entry.modelsUsed],
        modelBreakdowns: entry.modelBreakdowns.map((breakdown) => ({
          ...breakdown,
          totalTokens: modelBreakdownTokens(breakdown, mode),
        })),
      };
      continue;
    }
    existing.inputTokens += entry.inputTokens;
    existing.outputTokens += entry.outputTokens;
    existing.cacheCreationTokens += entry.cacheCreationTokens;
    existing.cacheReadTokens += entry.cacheReadTokens;
    existing.totalTokens += entry.totalTokens;
    existing.totalCost += entry.totalCost;
    if (entry.costAvailable === false) existing.costAvailable = false;
    existing.estimatedTokens += entry.estimatedTokens;
    const mode = modelTokenMode(entry);
    for (const breakdown of entry.modelBreakdowns) {
      const target = existing.modelBreakdowns.find((item) => item.modelName === breakdown.modelName);
      if (!target) {
        existing.modelBreakdowns.push({ ...breakdown, totalTokens: modelBreakdownTokens(breakdown, mode) });
        continue;
      }
      const targetTokens = target.totalTokens ?? modelBreakdownTokens({ ...target }, mode);
      target.inputTokens += breakdown.inputTokens;
      target.outputTokens += breakdown.outputTokens;
      target.cacheCreationTokens += breakdown.cacheCreationTokens;
      target.cacheReadTokens += breakdown.cacheReadTokens;
      target.cost += breakdown.cost;
      if (breakdown.costAvailable === false) target.costAvailable = false;
      target.totalTokens = targetTokens + modelBreakdownTokens(breakdown, mode);
      target.estimatedTokens += breakdown.estimatedTokens;
    }
  }
  return Object.values(merged).sort((a, b) => a.date.localeCompare(b.date));
}
