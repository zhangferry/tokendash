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

  it('无日志金额的免费型号保持零费用，渠道别名沿用对应的公开价格', () => {
    for (const id of ['deepseek-v4.1-flash-free', 'qwen3.6-plus-free', 'glm-4.7-free', 'minimax-m2.5-free']) {
      expect(modelCostWithFallback(id, 1000, 100, 500, 20)).toBe(0);
    }
    expect(getPricing('antigravity-claude-opus-4-5-thinking')).toEqual(getPricing('claude-opus-4-5'));
    expect(getPricing('antigravity-gemini-3-flash')?.input).toBe(0.5);
    expect(getPricing('gemini-3-pro-preview')?.input).toBe(2);
    expect(getPricing('gpt-5.3-codex-spark')?.input).toBe(1.75);
  });

  it('保留未知价格，不套用其他模型', () => {
    expect(getPricing('unknown')).toBeUndefined();
    expect(modelCost('glm-5.2', 0, 0, 0, 1)).toBe(0); // Z.ai publishes free cache storage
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

  it('主流模型使用 2026-12 官方美元价（长上下文档位随上下文切换）', () => {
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
    expect(getPricing('glm-5.3-flashx')).toMatchObject({ input: 0.37, output: 1.25, cacheRead: 0.075 });
    expect(modelCost('deepseek-flash', 1_000_000, 0, 0, 0, '2026-11-30T02:00:00Z')).toBeCloseTo(0.3);
  });

  it('按 UTC 时间区分 DeepSeek 高峰与非高峰价格', () => {
    expect(modelCost('deepseek-v4.1-flash', 1_000_000, 0, 0, 0, '2026-10-16T02:00:00Z')).toBeCloseTo(0.3);
    expect(modelCost('deepseek-v4.1-flash', 1_000_000, 0, 0, 0, '2026-10-17T02:00:00Z')).toBeCloseTo(0.15);
  });

  it('按设置汇率换算 AMAX 人民币价格，人民币价值保持不变', () => {
    setPricingExchangeRate(6);
    // ernie-5.1 only has an AMAX (CNY) price; gpt-6.1-sol now carries a fixed USD list price.
    const first = modelCost('amax/ernie-5.1', 1000, 100, 0)!;
    setPricingExchangeRate(6.68);
    const second = modelCost('other/ernie-5.1', 1000, 100, 0)!;
    expect(first * 6).toBeCloseTo(second * 6.68, 10);
    expect(second).toBeLessThan(first);
    expect(getPricing('glm-5.2')?.input).toBe(1.4);
  });

  it('按单次请求的含缓存输入量选择 Astra 标准与长档，不再回退到 Sol', () => {
    const model = 'openai/GPT6.3-Astra-Codex-high-2026-12-10';
    expect(getPricing(model, 272_000)).toMatchObject({ input: 8, output: 40, cacheRead: 0.4, cacheWrite: 10 });
    expect(getPricing(model, 272_001)).toMatchObject({ input: 16, output: 60, cacheRead: 0.8, cacheWrite: 20 });
    expect(modelCostWithFallback(model, 2_000, 100, 270_000)).toBeCloseTo(0.128, 10);
    expect(modelCostWithFallback(model, 2_001, 100, 270_000)).toBeCloseTo(0.254016, 10);
    expect(getPricing('GLM5.4')).toMatchObject({ input: 1.4, output: 4.4, cacheRead: 0.26, cacheWrite: 0 });
    expect(modelCost('glm-5.4', 0, 0, 100_000)).toBeLessThan(modelCost(model, 0, 0, 100_000)!);
  });

  it('缓存价缺失时保留已知费率，未知型号尊重原始日志的费用', () => {
    expect(modelCostWithFallback('gpt-5.4-pro', 1000, 100, 1000)).toBeCloseTo(0.078, 10);
    expect(modelCostWithFallback('unknown-model', 1000, 1, 2000, 0, undefined, 0)).toBe(0);
    expect(modelCostWithFallback('unknown-model', 1000, 1, 2000, 0, undefined, 1.2)).toBe(1.2);
    expect(getPricing('claude-sonnet-5')).toMatchObject({ input: 2, output: 10, cacheRead: 0.2 });
    expect(getPricing('claude-opus-5.5-high')).toEqual(getPricing('claude-opus-5-5'));
    expect(getPricing('minimax-m3', 512001)?.input).toBe(0.6);
    expect(getPricing('deepseek-flash-nothinking')).toEqual(getPricing('deepseek-flash'));
    for (const id of ['deepseek-v4-flash', 'deepseek-v4-flash-vision-exp']) {
      expect(getPricing(id, 0, '2026-12-17T02:00:00Z')?.input).toBe(0.3);
      expect(getPricing(id, 0, '2026-12-17T12:00:00Z')?.input).toBe(0.15);
    }
    expect(getPricing('constructor')).toBeUndefined();
  });

  it('按请求逐层匹配人民币三档价目，并按北京时间区分每日峰谷', () => {
    setPricingExchangeRate(6);
    const cny = (tokens: number) => getPricing('qwen3.5-plus', tokens)!.input * 6;
    expect(cny(128000)).toBeCloseTo(0.8);
    expect(cny(128001)).toBeCloseTo(2);
    expect(cny(256000)).toBeCloseTo(2);
    expect(cny(256001)).toBeCloseTo(4);
    const hourly = (hour: string) => getPricing('ernie-5.5-flash-preview', 0, '2026-12-13T' + hour + ':00Z')!.input * 6;
    expect(hourly('00:00')).toBeCloseTo(2);
    expect(hourly('13:59')).toBeCloseTo(2);
    expect(hourly('14:00')).toBeCloseTo(1);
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
