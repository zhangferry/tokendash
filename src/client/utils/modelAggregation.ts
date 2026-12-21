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

/** Resolve each project's cache accounting before adding its model totals. */
export function mergeProjectEntries(entries: DailyEntry[]): DailyEntry[] {
  const merged: Record<string, DailyEntry> = {};
  for (const entry of entries) {
    const mode = modelTokenMode(entry);
    const copyBreakdown = (breakdown: DailyEntry['modelBreakdowns'][number]) => ({
      ...breakdown,
      totalTokens: modelBreakdownTokens(breakdown, mode),
      estimatedTokens: breakdown.estimatedTokens ?? 0,
    });
    const existing = merged[entry.date];
    if (!existing) {
      merged[entry.date] = {
        ...entry,
        estimatedTokens: entry.estimatedTokens ?? 0,
        modelsUsed: [...entry.modelsUsed],
        modelBreakdowns: entry.modelBreakdowns.map(copyBreakdown),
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
    existing.estimatedTokens += entry.estimatedTokens ?? 0;
    existing.modelsUsed = [...new Set([...existing.modelsUsed, ...entry.modelsUsed])];
    for (const breakdown of entry.modelBreakdowns) {
      const target = existing.modelBreakdowns.find((item) => item.modelName === breakdown.modelName);
      if (!target) {
        existing.modelBreakdowns.push(copyBreakdown(breakdown));
        continue;
      }
      target.totalTokens = (target.totalTokens ?? 0) + modelBreakdownTokens(breakdown, mode);
      target.inputTokens += breakdown.inputTokens;
      target.outputTokens += breakdown.outputTokens;
      target.cacheCreationTokens += breakdown.cacheCreationTokens;
      target.cacheReadTokens += breakdown.cacheReadTokens;
      target.cost += breakdown.cost;
      if (breakdown.costAvailable === false) target.costAvailable = false;
      target.estimatedTokens += breakdown.estimatedTokens ?? 0;
    }
  }
  return Object.values(merged).sort((a, b) => a.date.localeCompare(b.date));
}
