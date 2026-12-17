import bundled from './usdPricing.json' with { type: 'json' };
import amax from './amaxPricing.json' with { type: 'json' };

export interface ModelPricing {
  input: number;
  output: number;
  cacheRead?: number;
  cacheWrite?: number;
  threshold?: number;
  long?: ModelPricing;
  peak?: ModelPricing;
  peakSchedule?: 'dailyCST';
}

export const PRICING_SOURCE = 'https://models.dev/';
export type PriceTable = Record<string, ModelPricing>;
let catalog: PriceTable = bundled.prices;
export function getPriceCatalog(): PriceTable { return catalog; }
export function setPriceCatalog(prices: PriceTable): void { catalog = prices; }

let exchangeRate = 6;

export function setPricingExchangeRate(rate: number): void {
  if (!Number.isFinite(rate) || rate <= 0) throw new Error('Exchange rate must be a finite number greater than zero.');
  exchangeRate = rate;
}

export function getPricingExchangeRate(): number {
  return exchangeRate;
}

// 兜底价目：无法识别的模型按 gpt-6.1-sol 的公开价目估算，保证计费不缺失。
export const FALLBACK_PRICING_MODEL = 'gpt-6.1-sol';

// USD per million tokens. Keep time-dependent pricing and retired models
// outside the live catalog so old sessions still have their own rates.
const SUPPLEMENTAL: PriceTable = {
  'deepseek-v4.1-flash': { input: 0.15, output: 0.6, cacheRead: 0.003, peak: { input: 0.3, output: 1.2, cacheRead: 0.006 } },
  'deepseek-v4-pro': { input: 0.66, output: 1.98, cacheRead: 0.022, peak: { input: 1.32, output: 3.96, cacheRead: 0.044 } },
  'claude-sonnet-4-5': { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
  'claude-sonnet-4': { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
  'claude-opus-4': { input: 15, output: 75, cacheRead: 1.5, cacheWrite: 18.75 },
  'claude-3-5-sonnet': { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
  'claude-3-5-haiku': { input: 0.8, output: 4, cacheRead: 0.08, cacheWrite: 1 },
  'claude-3-opus': { input: 15, output: 75, cacheRead: 1.5, cacheWrite: 18.75 },
  'claude-3-haiku': { input: 0.25, output: 1.25, cacheRead: 0.03, cacheWrite: 0.3 },
  'claude-opus-4-1': { input: 15, output: 75, cacheRead: 1.5, cacheWrite: 18.75 },
  'gpt-5.2-codex': { input: 1.75, output: 14, cacheRead: 0.175 },
  'gpt-5.1-codex': { input: 1.25, output: 10, cacheRead: 0.125 },
  'gpt-5.1-codex-max': { input: 1.25, output: 10, cacheRead: 0.125 },
  'gpt-5.1-codex-mini': { input: 0.25, output: 2, cacheRead: 0.025 },
  'gpt-5-codex': { input: 1.25, output: 10, cacheRead: 0.125 },
  'gpt-5': { input: 1.25, output: 10, cacheRead: 0.125 },
  'gpt-5-mini': { input: 0.25, output: 2, cacheRead: 0.025 },
  'gpt-5-nano': { input: 0.05, output: 0.4, cacheRead: 0.005 },
  'gpt-5-pro': { input: 15, output: 120 },
  'gpt-4.1-nano': { input: 0.1, output: 0.4, cacheRead: 0.025 },
  'codex-mini-latest': { input: 1.5, output: 6, cacheRead: 0.375 },
};

function modelId(model: string): string {
  return model.trim().toLowerCase().split('/').pop()!.replace(/\s+/g, '-');
}

export function normalizePricingModel(model: string): string {
  const name = modelId(model).replace(/-\d{4}-\d{2}-\d{2}$/, '').replace(/-\d{8}$/, '');
  return name === 'gpt-5.6' ? 'gpt-5.6-sol' : name;
}

// 显示名 -> 价目名 的别名，跨供应商生效（价格表本身按模型名匹配，与 provider 无关）。
const MODEL_ALIASES: Record<string, string> = {
  'gemini-3-pro-preview': 'gemini-3-pro',
  'deepseek-flash': 'deepseek-v4.1-flash',
  'deepseek-v4-flash': 'deepseek-v4.1-flash',
  'deepseek-v4-flash-vision-exp': 'deepseek-v4.1-flash',
  'deepseek-flash-nothinking': 'deepseek-v4.1-flash',
  'deepseek-v4-pro-nothinking': 'deepseek-v4-pro',
};

/**
 * 生成查价候选键，按序尝试、任一命中即用。覆盖：
 * - 补横线：gpt6.1-sol -> gpt-6.1-sol
 * - 去渠道尾缀：gpt-6.1-sol-codex -> gpt-6.1-sol
 * - 去变体号 + 厂商前缀：ark-deepseek-v4.1-flash-1017 -> deepseek-v4.1-flash
 * - 显式别名表：deepseek-flash -> deepseek-v4.1-flash
 * - 去推理档位尾缀：claude-opus-5-5-high / gemini-4-hydrogen-tiered-high -> 基础模型
 * 候选键只是"额外尝试"，原样键始终排在最前，不会改变已知模型的命中。
 */
export function pricingKeyCandidates(model: string): string[] {
  const base = normalizePricingModel(model);
  const out = [modelId(model)];
  const add = (value: string | undefined) => {
    if (value && !out.includes(value)) out.push(value);
  };
  add(base);
  // Apply transformations in sequence so combined forms such as
  // provider/GPT6.3-Astra-Codex-high resolve without fuzzy matching.
  const canonical = base.replace(/^(gpt|glm|claude|gemini)(?=\d)/, '$1-')
    .replace(/^(claude-(?:opus|sonnet|haiku|fable)-\d+)\.(\d+)/, '$1-$2');
  add(canonical);
  const tierless = canonical.replace(/-(?:tiered-)?(?:low|medium|high|xhigh|max)$/, '');
  add(tierless);
  const plain = tierless.replace(/-(codex|cli)$/, '').replace(/-\d{3,4}$/, '');
  add(plain);
  const bare = plain.startsWith('antigravity-')
    ? plain.slice('antigravity-'.length).replace(/-thinking$/, '')
    : plain.replace(/^(ark|aiden)-/, '');
  add(bare);
  if (Object.hasOwn(MODEL_ALIASES, bare)) add(MODEL_ALIASES[bare]);
  return out;
}

export function getPricing(model: string, contextTokens = 0, timestamp?: string | number): ModelPricing | undefined {
  const toUSD = (price: ModelPricing): ModelPricing => ({
    ...price, input: price.input / exchangeRate, output: price.output / exchangeRate,
    ...(price.cacheRead === undefined ? {} : { cacheRead: price.cacheRead / exchangeRate }),
    ...(price.cacheWrite === undefined ? {} : { cacheWrite: price.cacheWrite / exchangeRate }),
    ...(price.long ? { long: toUSD(price.long) } : {}),
    ...(price.peak ? { peak: toUSD(price.peak) } : {}),
  });
  const lookup = (name: string): ModelPricing | undefined => {
    if (Object.hasOwn(catalog, name)) return catalog[name];
    if (Object.hasOwn(SUPPLEMENTAL, name)) return SUPPLEMENTAL[name];
    if (Object.hasOwn(amax.prices, name)) return toUSD((amax.prices as PriceTable)[name]);
    return undefined;
  };
  let pricing: ModelPricing | undefined;
  for (const key of pricingKeyCandidates(model)) {
    pricing = lookup(key);
    if (pricing) break;
  }
  if (!pricing) return undefined;
  while (pricing.long && pricing.threshold !== undefined && contextTokens > pricing.threshold) {
    pricing = pricing.long;
  }
  if (pricing.peak && timestamp !== undefined) {
    const date = new Date(timestamp);
    const hour = date.getUTCHours();
    const weekday = date.getUTCDay();
    const peak = pricing.peakSchedule === 'dailyCST' ? hour >= 0 && hour < 14
      : weekday >= 1 && weekday <= 5 && ((hour >= 1 && hour < 4) || (hour >= 6 && hour < 10));
    if (peak) return pricing.peak;
  }
  return pricing;
}

/** 与 getPricing 相同，但模型无价目时返回兜底价目（gpt-6.1-sol），永不返回 undefined。 */
export function getPricingWithFallback(model: string, contextTokens = 0, timestamp?: string | number): ModelPricing {
  return getPricing(model, contextTokens, timestamp) ?? getPricing(FALLBACK_PRICING_MODEL, contextTokens, timestamp)!;
}

export function modelCost(model: string, input: number, output: number, cacheRead: number, cacheWrite = 0, timestamp?: string | number): number | undefined {
  const pricing = getPricing(model, input + cacheRead + cacheWrite, timestamp);
  if (!pricing || (cacheRead > 0 && pricing.cacheRead === undefined) || (cacheWrite > 0 && pricing.cacheWrite === undefined) || (pricing.peak && timestamp === undefined)) return undefined;
  return (input * pricing.input + output * pricing.output + cacheRead * (pricing.cacheRead ?? 0) + cacheWrite * (pricing.cacheWrite ?? 0)) / 1_000_000;
}

/** 兜底价目永远可用：未识别模型一律按 gpt-6.1-sol 估算，UI 不得因此用文案替代金额。 */
export function isPriceable(_model: string): boolean {
  return getPricing(FALLBACK_PRICING_MODEL) !== undefined;
}

// Prefer an exact quote, then a logged amount (including zero). A missing
// cache rate must never reprice a known model's entire request as Sol.
export function modelCostWithFallback(
  model: string, input: number, output: number, cacheRead: number, cacheWrite = 0,
  timestamp?: string | number, reportedCost?: number,
): number {
  const exact = modelCost(model, input, output, cacheRead, cacheWrite, timestamp);
  if (exact !== undefined) return exact;
  if (reportedCost !== undefined && Number.isFinite(reportedCost) && reportedCost >= 0) return reportedCost;
  const rate = getPricingWithFallback(model, input + cacheRead + cacheWrite, timestamp);
  return (input * rate.input + output * rate.output + cacheRead * (rate.cacheRead ?? rate.input)
    + cacheWrite * (rate.cacheWrite ?? rate.input)) / 1_000_000;
}

/** 模型是否有真实价目（不含兜底）。 */
export function isModelPriced(model: string): boolean {
  return getPricing(model) !== undefined;
}
