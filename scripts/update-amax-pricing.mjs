import { readFileSync, writeFileSync } from 'node:fs';
import ts from 'typescript';

// Pass a saved /api/pricing response as the first argument for an offline rebuild.
const output = new URL('../src/shared/amaxPricing.json', import.meta.url);
const previous = JSON.parse(readFileSync(output, 'utf8'));
async function loadPricing(path) {
  if (path) return JSON.parse(readFileSync(path, 'utf8'));
  const response = await fetch('https://ai.amaxsmp.com/api/pricing', { signal: AbortSignal.timeout(20000) });
  if (!response.ok) throw new Error(`The pricing API returned HTTP ${response.status}`);
  return response.json();
}

function rate(value, multiplier) {
  if (!Number.isFinite(value) || value < 0 || !Number.isFinite(multiplier) || multiplier < 0) throw new Error('Invalid rate.');
  // Apply ratios before rounding. For example, Kimi's 6.5 × 4.153846153846 is ¥27.
  return Number((value * multiplier).toFixed(10));
}

function tierRates(node, multiplier) {
  if (!ts.isCallExpression(node) || node.expression.getText() !== 'tier') throw new Error('Unsupported pricing expression.');
  const rates = {};
  function visit(part) {
    if (ts.isBinaryExpression(part) && part.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      visit(part.left); visit(part.right); return;
    }
    // cacheWrite(10, "720:20") quotes the default write and a separate 12h rate.
    // Usage containing only an aggregate write count uses the default TTL.
    if (ts.isCallExpression(part) && part.expression.getText() === 'cacheWrite' && ts.isNumericLiteral(part.arguments[0])) {
      rates.cacheWrite = rate(Number(part.arguments[0].text), multiplier);
      return;
    }
    if (!ts.isBinaryExpression(part) || part.operatorToken.kind !== ts.SyntaxKind.AsteriskToken || !ts.isIdentifier(part.left) || !ts.isNumericLiteral(part.right)) throw new Error('Unsupported price item.');
    const key = { p: 'input', c: 'output', cr: 'cacheRead', cc: 'cacheWrite' }[part.left.text];
    if (!key) throw new Error('Unsupported billing unit.');
    rates[key] = rate(Number(part.right.text), multiplier);
  }
  visit(node.arguments[1]);
  if (rates.input === undefined || rates.output === undefined) throw new Error('Incomplete tier.');
  return rates;
}

function parseTier(expression, multiplier, lowerBound) {
  if (!ts.isConditionalExpression(expression)) return tierRates(expression, multiplier);
  const condition = expression.condition.getText().replace(/\s+/g, '');
  if (condition === '(hour("Asia/Shanghai")*60+minute("Asia/Shanghai")>=480&&hour("Asia/Shanghai")*60+minute("Asia/Shanghai")<1320)') {
    return { ...tierRates(expression.whenFalse, multiplier), peak: tierRates(expression.whenTrue, multiplier), peakSchedule: 'dailyCST' };
  }
  // A middle range can repeat the preceding lower bound on either side of &&.
  const bounds = condition.split('&&').filter(term => lowerBound === undefined || term !== `len>${lowerBound}`);
  const upper = bounds.length === 1 && /^len(<|<=)(\d+)$/.exec(bounds[0]);
  if (!upper) throw new Error('Unsupported tier condition.');
  const threshold = Number(upper[2]) - (upper[1] === '<' ? 1 : 0);
  if (!Number.isSafeInteger(threshold) || threshold <= (lowerBound ?? 0)) throw new Error('Invalid tier bounds.');
  return { ...tierRates(expression.whenTrue, multiplier), threshold, long: parseTier(expression.whenFalse, multiplier, threshold) };
}

function tokenPrice(model) {
  if (model.billing_mode === 'tiered_expr') {
    const source = ts.createSourceFile('pricing.ts', model.billing_expr, ts.ScriptTarget.Latest, true);
    if (source.parseDiagnostics.length || source.statements.length !== 1) throw new Error('Invalid tier expression.');
    return parseTier(source.statements[0].expression, model.model_overseas_multiplier ?? 1);
  }
  // Flat model_ratio already includes AMAX's overseas multiplier. Applying it
  // here a second time would overcharge imported models by another factor of 7.
  if (model.billing_mode) throw new Error('Unsupported billing mode.');
  const input = rate(model.model_ratio, 2);
  return {
    input, output: rate(model.completion_ratio, input),
    ...(model.cache_ratio == null ? {} : { cacheRead: rate(model.cache_ratio, input) }),
    ...(model.create_cache_ratio == null ? {} : { cacheWrite: rate(model.create_cache_ratio, input) }),
  };
}

const data = await loadPricing(process.argv[2]);
if (data.success === false || !Array.isArray(data.data) || !data.data.length || !Number.isFinite(data.server_time_ms)) {
  throw new Error('Expected a dated AMAX model list.');
}
const modelKey = name => name.trim().toLowerCase().replace(/-(?:\d{4}-\d{2}-\d{2}|\d{8})$/, '');
const prices = Object.create(null);
const listed = new Set();
const skipped = [];
const mediaOnly = new Set(['video', 'openai-video', 'image-generation', 'image-edit']);
for (const model of data.data) {
  const key = modelKey(model.model_name);
  listed.add(key);
  if (model.quota_type !== 0 || (model.supported_endpoint_types?.length &&
    model.supported_endpoint_types.every(type => mediaOnly.has(type)))) {
    skipped.push([key, 'non-token or media-only']);
    continue;
  }
  // The shared USD table handles DeepSeek's weekday and peak-hour logic.
  if (key.startsWith('deepseek-')) {
    skipped.push([key, 'shared USD table']);
    continue;
  }
  try {
    prices[key] = tokenPrice(model);
  } catch (error) {
    skipped.push([key, error.message]);
  }
}
if (!Object.keys(prices).length) throw new Error('No supported token prices found.');
const retained = [];
for (const [name, price] of Object.entries(previous.prices)) {
  const key = modelKey(name);
  if (listed.has(key)) continue;
  prices[key] = price;
  retained.push(key);
}
const retrieved = new Date(data.server_time_ms).toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' });
writeFileSync(output, JSON.stringify({ source: 'https://ai.amaxsmp.com/models', retrieved, currency: 'CNY', prices }, null, 2) + '\n');
console.log(JSON.stringify({ count: Object.keys(prices).length, retained, skipped }));
