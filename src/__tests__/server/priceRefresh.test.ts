import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getPriceCatalog, getPricing, setPriceCatalog, setPricingExchangeRate } from '../../shared/modelPricing.js';
import { calculateCost } from '../../server/codexPricing.js';
import { extractCatalog } from '../../server/pricingCatalog.js';
import { mergePrices, startPriceRefresh } from '../../server/priceRefresh.js';
import { pricingVersion } from '../../server/pricingVersion.js';

const bundled = getPriceCatalog();
afterEach(() => {
  setPriceCatalog(bundled);
  setPricingExchangeRate(6);
  vi.unstubAllEnvs();
});

describe('price updates', () => {
  it('selects native rates, preserves free writes and respects the actual tier threshold', () => {
    const cost = { input: 8, output: 40, cache_read: 0.4, cache_write: 10 };
    const glm = { input: 1.4, output: 4.4, cache_read: 0.26, cache_write: 0 };
    const providers = {
      'opencode-go': { models: { 'glm-5.4': { cost }, 'bad': { cost: { input: -1, output: 1 } } } },
      moonshotai: { models: {} }, minimax: { models: {} },
      openai: { models: { 'gpt-6.3-astra': { cost: { ...cost, tiers: [{
        ...cost, input: 16, output: 60, cache_read: 0.8, cache_write: 20, tier: { type: 'context', size: 272000 },
      }] } } } },
      zai: { models: { 'GLM-5.4': { cost: glm } } },
      anthropic: { models: { 'claude-opus-5-5': { cost } } },
      google: { models: { 'gemini-4-neon': { cost } } },
    };
    const prices = extractCatalog(providers);
    expect(prices.bad).toBeUndefined();
    expect(prices['glm-5.4']).toMatchObject({ input: 1.4, cacheWrite: 0 });
    expect(prices['gpt-6.3-astra']).toMatchObject({ threshold: 272000, long: { input: 16, cacheRead: 0.8 } });
    expect(() => extractCatalog({})).toThrow();
    const incomplete = { 'gpt-6.3-astra': { input: 0, output: 0 } };
    expect(mergePrices(prices, incomplete)).toEqual(prices);
  });

  it('accepts new IDs without retired models or unrelated providers and skips malformed tiers', () => {
    const cost = { input: 3, output: 9, cache_read: 0.3 };
    const tier = { ...cost, tier: { type: 'context', size: 100000 } };
    const additions = extractCatalog({ openai: { models: {
      'gpt-future-2026-12-17': { cost },
      'gpt-broken': { cost: { ...cost, tiers: [tier, tier] } },
    } } });
    expect(Object.keys(additions)).toEqual(['gpt-future-2026-12-17']);
    setPriceCatalog(mergePrices(bundled, additions));
    expect(getPricing('openai/gpt-future-2026-12-17')?.input).toBe(3);
    const request = { inputTokens: 1000, cachedInputTokens: 0, outputTokens: 0,
      reasoningOutputTokens: 0, totalTokens: 1000, timestamp: '2026-12-17T01:00:00Z' };
    expect(calculateCost(request, new Set(['gpt-future-2026-12-17']))).toBeCloseTo(0.003, 10);
    expect(getPricing('gpt-6.3-astra')?.input).toBe(8);
  });

  it('retains prior rates if a nested tier loses the cache rate or becomes incomplete', () => {
    const id = 'gpt-6.3-astra';
    const original = bundled[id];
    const broken = { ...original, long: { ...original.long!, cacheRead: undefined } };
    expect(mergePrices(bundled, { [id]: broken })[id]).toEqual(original);
    const valid = { ...original, long: { ...original.long!, cacheRead: 0.5 } };
    expect(mergePrices(bundled, { [id]: valid })[id]).toEqual(valid);
  });

  it('imports explicit free offers and dated regional IDs without changing the base model', () => {
    const free = { input: 0, output: 0, cache_read: 0 };
    const prices = extractCatalog({
      opencode: { models: {
        'deepseek-v4.1-flash-free': { cost: free }, 'glm-5.4': { cost: free },
      } },
      volcengine: { models: { 'glm-5-4-261123': { cost: { input: 1.2, output: 4.2 } } } },
    });
    expect(prices['deepseek-v4.1-flash-free']?.input).toBe(0);
    expect(prices['glm-5-4-261123']?.input).toBe(1.2);
    expect(prices['glm-5.4']).toBeUndefined();
  });

  it('reprices cached inputs once and never treats a daily sum as a long request', () => {
    const model = new Set(['gpt-6.3-astra']);
    const usage = { inputTokens: 500_000, cachedInputTokens: 490_000, outputTokens: 1000,
      reasoningOutputTokens: 500, totalTokens: 501_000 };
    expect(calculateCost(usage, model)).toBeCloseTo(0.316, 10);
    expect(calculateCost({ ...usage, timestamp: '2026-12-17T08:00:00Z' }, model)).toBeCloseTo(0.612, 10);
    expect(calculateCost({ ...usage, timestamp: '2026-12-17T08:00:00Z' }, model))
      .toBeCloseTo(calculateCost({ ...usage, longContextInputTokens: 500000, longContextOutputTokens: 1000,
        longContextCachedInputTokens: 490000 }, model), 10);
  });

  it('keeps offline prices and invalidates caches only when rates change', async () => {
    vi.stubEnv('TOKENDASH_DISABLE_PRICE_REFRESH', '0');
    // Leave the test runner's own timeout and performance clock untouched.
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    const dir = mkdtempSync(join(tmpdir(), 'tokendash-prices-'));
    const before = pricingVersion();
    const quote = { ...bundled['gpt-6.3-astra'], input: 9 };
    const download = vi.fn().mockResolvedValueOnce({ 'gpt-6.3-astra': quote }).mockRejectedValue(new Error('offline'));
    const stop = startPriceRefresh(dir, download);
    try {
      await Promise.resolve();
      expect(getPricing('gpt-6.3-astra')?.input).toBe(9);
      const after = pricingVersion();
      expect(after).not.toBe(before);
      setPriceCatalog(bundled);
      startPriceRefresh(dir, download)();
      expect(pricingVersion()).toBe(after);
      expect(download).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(6 * 3600_000);
      await Promise.resolve();
      expect(download).toHaveBeenCalledTimes(2);
      expect(pricingVersion()).toBe(after);
      setPricingExchangeRate(7);
      expect(pricingVersion()).not.toBe(after);
      writeFileSync(join(dir, 'model-prices-v1.json'), '{bad');
      setPriceCatalog(bundled);
      startPriceRefresh(dir, download)();
      expect(getPricing('gpt-6.3-astra')?.input).toBe(8);
    } finally {
      stop();
      vi.useRealTimers();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
