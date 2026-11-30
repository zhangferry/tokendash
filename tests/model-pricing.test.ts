import { afterEach, describe, expect, it } from 'vitest';
import { FALLBACK_PRICING_MODEL, getPricing, getPricingWithFallback, isModelPriced, isPriceable, modelCost, modelCostWithFallback, normalizePricingModel, pricingKeyCandidates, setPricingExchangeRate } from '../src/shared/modelPricing.js';

afterEach(() => setPricingExchangeRate(6));

describe('模型计费规则', () => {
  it('按模型名称匹配，忽略供应商并使用 Go 单价', () => {
    expect(normalizePricingModel('provider/GLM-5.2')).toBe('glm-5.2');
    expect(modelCost('provider/GLM-5.2', 1_000_000, 1_000_000, 1_000_000)).toBeCloseTo(6.06);
    expect(modelCost('other/glm-5.2', 1_000_000, 1_000_000, 1_000_000)).toBeCloseTo(6.06);
  });

  it('将缓存写入与缓存读取分开计价', () => {
    expect(modelCost('qwen3.8-max', 1_000_000, 0, 1_000_000, 1_000_000)).toBeCloseTo(4.75);
  });

  it('保留未知价格，不套用其他模型', () => {
    expect(getPricing('unknown')).toBeUndefined();
    expect(modelCost('glm-5.2', 0, 0, 0, 1)).toBeUndefined();
  });

  it('按每次请求的上下文长度选择价格', () => {
    expect(getPricing('gpt-6-luna', 272_000)?.input).toBe(0.1);
    expect(getPricing('gpt-6-luna', 272_001)?.input).toBe(0.2);
  });

  it('兜底价目固定为 gpt-6.1-sol，未识别模型按它计价且始终可用', () => {
    expect(FALLBACK_PRICING_MODEL).toBe('gpt-6.1-sol');
    expect(getPricing(FALLBACK_PRICING_MODEL)).toMatchObject({ input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 });
    expect(isPriceable('anything')).toBe(true);
    expect(getPricingWithFallback('totally-unknown-model', 300_000).input).toBe(4);
    expect(modelCostWithFallback('totally-unknown-model', 200_000, 200_000, 0)).toBeCloseTo(2.4);
    expect(isModelPriced('totally-unknown-model')).toBe(false);
  });

  it('推理档位尾缀不改变基础模型的价目', () => {
    expect(pricingKeyCandidates('claude-opus-5-5-high')).toContain('claude-opus-5-5');
    expect(pricingKeyCandidates('gemini-4-hydrogen-tiered-high')).toContain('gemini-4-hydrogen');
    expect(modelCost('claude-opus-5-5-high', 1_000_000, 0, 0)).toBeCloseTo(4);
    expect(modelCost('gemini-4-hydrogen-tiered-high', 0, 1_000_000, 0)).toBeCloseTo(7.5);
  });

  it('主流模型使用 2026-11 官方美元价（长上下文档位随上下文切换）', () => {
    expect(getPricing('gpt-6.1-sol', 272_000)?.input).toBe(2);
    expect(getPricing('gpt-6.1-sol', 272_001)?.input).toBe(4);
    expect(getPricing('gpt-6.2-astra')).toMatchObject({ input: 8, output: 40, cacheRead: 0.4 });
    expect(getPricing('gpt-6.1-terra')).toMatchObject({ input: 1, output: 5, cacheRead: 0.05 });
    expect(getPricing('gpt-5.6-terra')).toMatchObject({ input: 2, output: 12, cacheRead: 0.2 });
    expect(getPricing('gemini-4-carbon')).toMatchObject({ input: 4, output: 20, cacheRead: 0.2 });
    expect(getPricing('gemini-4-neon')).toMatchObject({ input: 3, output: 15, cacheRead: 0.15 });
    expect(getPricing('gemini-4-hydrogen')).toMatchObject({ input: 1.5, output: 7.5, cacheRead: 0.075 });
    expect(getPricing('claude-opus-5-5')).toMatchObject({ input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 });
    expect(getPricing('claude-sonnet-5-5')).toMatchObject({ input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 });
    expect(getPricing('glm-5.4')).toEqual(getPricing('glm-5.3'));
    expect(getPricing('glm-5.3-flashx')).toMatchObject({ input: 0.35, output: 1.23, cacheRead: 0.1 });
    expect(modelCost('deepseek-flash', 1_000_000, 0, 0, 0, '2026-11-30T02:00:00Z')).toBeCloseTo(0.3);
  });

  it('按 UTC 时间区分 DeepSeek 高峰与非高峰价格', () => {
    expect(modelCost('deepseek-v4.1-flash', 1_000_000, 0, 0, 0, '2026-10-16T02:00:00Z')).toBeCloseTo(0.3);
    expect(modelCost('deepseek-v4.1-flash', 1_000_000, 0, 0, 0, '2026-10-17T02:00:00Z')).toBeCloseTo(0.15);
  });

  it('按设置汇率换算 AMAX 人民币价格，人民币价值保持不变', () => {
    setPricingExchangeRate(6);
    // kimi-k2.6 only has an AMAX (CNY) price; gpt-6.1-sol now carries a fixed USD list price.
    const first = modelCost('amax/kimi-k2.6', 1000, 100, 500)!;
    setPricingExchangeRate(6.68);
    const second = modelCost('other/kimi-k2.6', 1000, 100, 500)!;
    expect(first * 6).toBeCloseTo(second * 6.68, 10);
    expect(second).toBeLessThan(first);
    expect(getPricing('glm-5.2')?.input).toBe(1.4);
  });

  it('拒绝非正数和无限汇率', () => {
    expect(() => setPricingExchangeRate(0)).toThrow();
    expect(() => setPricingExchangeRate(Infinity)).toThrow();
  });

  it('候选键覆盖裸模型 id：补横线、去渠道尾缀、去变体号与厂商前缀、显式别名', () => {
    expect(modelCost('fakemodel/gpt6.1-sol', 1_000_000, 0, 0)).toBeDefined();
    expect(modelCost('fakemodel/gpt5.6-sol', 1_000_000, 0, 0)).toBeDefined();
    expect(modelCost('fakemodel/deepseek-flash', 1_000_000, 0, 0, 0, '2026-10-17T02:00:00Z')).toBeDefined();
    expect(modelCost('aiden/ark-deepseek-v4.1-flash-1017', 1_000_000, 0, 0, 0, '2026-10-17T02:00:00Z')).toBeDefined();
    expect(modelCost('flux/flux-zhangfei-ferry/gpt-6.1-sol-codex', 1_000_000, 0, 0)).toBeDefined();
    // 别名与直接键等价
    expect(modelCost('deepseek-flash', 1_000_000, 0, 0, 0, '2026-10-17T02:00:00Z')).toBeCloseTo(modelCost('deepseek-v4.1-flash', 1_000_000, 0, 0, 0, '2026-10-17T02:00:00Z')!);
    // 未知模型仍不套用其他模型价格
    expect(getPricing('totally-unknown-model')).toBeUndefined();
    expect(modelCost('totally-unknown-model', 1_000_000, 0, 0)).toBeUndefined();
  });

  it('兜底计价：未知模型按 gpt-6.1-sol 价目估算且永不缺失', () => {
    const fallback = modelCost('gpt-6.1-sol', 1_000_000, 500_000, 2_000_000, 100_000)!;
    expect(modelCostWithFallback('totally-unknown-model', 1_000_000, 500_000, 2_000_000, 100_000)).toBeCloseTo(fallback);
    expect(isModelPriced('totally-unknown-model')).toBe(false);
    expect(isModelPriced('fakemodel/gpt6.1-sol')).toBe(true);
    // 已知模型不受兜底影响
    expect(modelCostWithFallback('glm-5.2', 1_000_000, 1_000_000, 1_000_000)).toBeCloseTo(6.06);
  });
});
