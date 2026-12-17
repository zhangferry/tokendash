import { z } from 'zod';
import type { ModelPricing } from '../shared/modelPricing.js';

export const CATALOG_URL = 'https://models.dev/api.json';

// Use the provider's USD API catalog before a reseller. Keep Go as the
// reference for the remaining models, independent of the local agent.
const nativeSources = [
  ['moonshotai', /^kimi-/], ['minimax', /^minimax-/], ['xai', /^grok-\d/],
  ['openai', /^gpt-/], ['anthropic', /^claude-/], ['google', /^gemini-/], ['zai', /^glm-/],
] as const;
const sources = [
  ...nativeSources,
  ['volcengine', /^(?:doubao-seed-.+|(?:glm|kimi|deepseek)-.+-\d{6})$/],
  ['opencode-go', /./],
  // Zen lists historical free offers separately from the Go catalog.
  ['opencode', /(?:-free$|^gemini-3-(?:pro|flash)$|^gpt-5\.3-codex-spark$)/],
] as const;

const amount = z.number().finite().min(0).max(10_000);
const rate = z.object({
  input: amount, output: amount, cache_read: amount.optional(), cache_write: amount.optional(),
});
const cost = rate.extend({
  tiers: z.array(rate.extend({
    tier: z.object({ type: z.literal('context'), size: z.number().int().positive() }),
  })).max(5).optional(),
});

function prices(value: z.infer<typeof rate>): ModelPricing {
  return {
    input: value.input, output: value.output,
    ...(value.cache_read !== undefined && { cacheRead: value.cache_read }),
    ...(value.cache_write !== undefined && { cacheWrite: value.cache_write }),
  };
}

export function extractCatalog(data: unknown): Record<string, ModelPricing> {
  const catalog: Record<string, ModelPricing> = Object.create(null);
  for (const [provider, pattern] of sources) {
    const models = (data as Record<string, { models?: Record<string, { cost?: unknown }> }>)?.[provider]?.models;
    if (!models) continue;
    modelLoop: for (const [name, model] of Object.entries(models)) {
      const id = name.toLowerCase();
      if (!pattern.test(id) || !/^[a-z0-9][a-z0-9._-]{1,99}$/.test(id) || !model?.cost || catalog[id]) continue;
      // A missing native listing must not silently switch existing models to reseller prices.
      if (provider === 'opencode-go' && nativeSources.some(([, prefix]) => prefix.test(id))
        && !/-(free|contributor)$/.test(id)) continue;
      // DeepSeek's time-of-day schedule is not represented by the flat feed.
      if (/^(deepseek-v4-pro|deepseek-v4\.1-flash)$/.test(id)) continue;
      const parsed = cost.safeParse(model.cost);
      if (!parsed.success) continue;
      const base = prices(parsed.data);
      let current = base;
      let last = 0;
      for (const tier of parsed.data.tiers ?? []) {
        if (tier.tier.size <= last) continue modelLoop;
        last = tier.tier.size;
        current.threshold = last;
        current.long = prices(tier);
        current = current.long;
      }
      catalog[id] = base;
    }
  }
  if (!Object.keys(catalog).length) throw new Error('Empty model catalog');
  return Object.fromEntries(Object.entries(catalog).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
}
