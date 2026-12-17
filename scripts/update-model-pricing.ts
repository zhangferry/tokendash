// Run with npx tsx scripts/update-model-pricing.ts [saved-models.dev-api.json].
import { readFileSync, writeFileSync } from 'node:fs';
import { CATALOG_URL, extractCatalog } from '../src/server/pricingCatalog.js';
import { mergePrices } from '../src/server/priceRefresh.js';
import { getPriceCatalog } from '../src/shared/modelPricing.js';

async function download() {
  const response = await fetch(CATALOG_URL, { signal: AbortSignal.timeout(60_000) });
  if (!response.ok) throw new Error('Model catalog returned ' + response.status);
  return response.json();
}

const fresh = extractCatalog(process.argv[2] ? JSON.parse(readFileSync(process.argv[2], 'utf8')) : await download());
const prices = mergePrices(getPriceCatalog(), fresh);
const retrieved = new Date().toISOString().slice(0, 10);
writeFileSync('src/shared/usdPricing.json', JSON.stringify({ source: CATALOG_URL, retrieved, prices }, null, 2) + '\n');
console.log('Refreshed ' + Object.keys(prices).length + ' USD prices');
