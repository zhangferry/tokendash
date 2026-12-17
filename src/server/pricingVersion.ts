import { createHash } from 'node:crypto';
import { getPriceCatalog, getPricingExchangeRate, type PriceTable } from '../shared/modelPricing.js';
import amax from '../shared/amaxPricing.json' with { type: 'json' };

let lastTable: PriceTable | undefined;
let digest: string;

// A refresh with identical prices must not trigger a full session re-index.
// Bump the policy revision for changes to aliases or supplemental pricing.
export function pricingVersion(): string {
  const table = getPriceCatalog();
  if (table !== lastTable) {
    digest = createHash('sha256').update(JSON.stringify([table, amax.prices])).digest('hex').slice(0, 16);
    lastTable = table;
  }
  return 'prices-v6-' + digest + '-' + getPricingExchangeRate();
}
