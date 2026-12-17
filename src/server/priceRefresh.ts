import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import bundled from '../shared/usdPricing.json' with { type: 'json' };
import { getPriceCatalog, setPriceCatalog, type ModelPricing, type PriceTable } from '../shared/modelPricing.js';
import { CATALOG_URL, extractCatalog } from './pricingCatalog.js';

const REFRESH_MS = 6 * 60 * 60 * 1000;
const LIMIT = 16 * 1024 * 1024;
const amount = z.number().finite().min(0).max(10_000);
const rate: z.ZodType<ModelPricing> = z.lazy(() => z.object({
  input: amount, output: amount, cacheRead: amount.optional(), cacheWrite: amount.optional(),
  threshold: z.number().int().positive().optional(), long: rate.optional(),
}).refine(row => (row.threshold === undefined) === (row.long === undefined)));
const snapshot = z.object({
  fetchedAt: z.number().int().positive(),
  prices: z.record(z.string().regex(/^[a-z0-9][a-z0-9._-]{1,99}$/), rate),
});

// The network never receives model names, usage, local paths or credentials.
export async function downloadPrices(): Promise<PriceTable> {
  const response = await fetch(CATALOG_URL, { signal: AbortSignal.timeout(45_000), redirect: 'error' });
  if (!response.ok || !response.body) throw new Error('Catalog HTTP ' + response.status);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > LIMIT) {
      await reader.cancel();
      throw new Error('Oversized model catalog');
    }
    chunks.push(value);
  }
  return extractCatalog(JSON.parse(Buffer.concat(chunks).toString('utf8')));
}

// Missing metadata in any context tier is not a price cut.
function missingRates(old: ModelPricing, price: ModelPricing): boolean {
  return (old.input > 0 && price.input === 0) || (old.output > 0 && price.output === 0)
    || (old.cacheRead !== undefined && price.cacheRead === undefined)
    || (old.cacheWrite !== undefined && price.cacheWrite === undefined)
    || (!!old.long && (!price.long || missingRates(old.long, price.long)));
}

export function mergePrices(previous: PriceTable, next: PriceTable): PriceTable {
  const merged = { ...previous };
  for (const [id, price] of Object.entries(next)) {
    const old = previous[id];
    if (old && missingRates(old, price)) continue;
    merged[id] = price;
  }
  return Object.fromEntries(Object.keys(merged).sort().map(key => [key, merged[key]]));
}

export function startPriceRefresh(directory = join(homedir(), '.tokendash'), download = downloadPrices) {
  if (process.env.TOKENDASH_DISABLE_PRICE_REFRESH === '1') return () => {};
  const file = join(directory, 'model-prices-v1.json');
  let fetchedAt = 0;
  try {
    const saved = snapshot.parse(JSON.parse(readFileSync(file, 'utf8')));
    if (saved.fetchedAt >= Date.parse(bundled.retrieved) && saved.fetchedAt <= Date.now()) {
      setPriceCatalog(mergePrices(bundled.prices, saved.prices));
      fetchedAt = saved.fetchedAt;
    }
  } catch { /* First launch or unusable cache. Start with the bundled rates. */ }

  let busy = false;
  const refresh = async () => {
    if (busy || Date.now() - fetchedAt < REFRESH_MS) return;
    busy = true;
    try {
      const prices = mergePrices(getPriceCatalog(), await download());
      fetchedAt = Date.now();
      setPriceCatalog(prices);
      mkdirSync(directory, { recursive: true });
      const tmp = file + '.' + process.pid + '.tmp';
      writeFileSync(tmp, JSON.stringify({ fetchedAt, prices }), { mode: 0o600 });
      renameSync(tmp, file);
    } catch {
      // Offline or restricted networks must not prevent local accounting.
    } finally {
      busy = false;
    }
  };
  void refresh();
  const timer = setInterval(refresh, 60 * 60 * 1000);
  timer.unref();
  return () => clearInterval(timer);
}
