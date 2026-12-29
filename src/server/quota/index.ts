/**
 * Quota module entry point.
 *
 * Builds the singleton adapter registry + service. The rest of the server
 * imports `quotaService` from here; adapters are wired in registration order,
 * which becomes the dashboard display order.
 */
import { homedir } from 'node:os';
import { join } from 'node:path';
import { QuotaAdapterRegistry } from './adapter.js';
import { QuotaRatioEstimator } from './ratioEstimator.js';
import { QuotaCache } from './cache.js';
import { QuotaService } from './quotaService.js';
import { CodexResetTracker } from './codexResets.js';
import { codexAdapter } from './adapters/codex.js';
import { claudeAdapter } from './adapters/claude.js';
import { glmAdapter } from './adapters/glm.js';
import { minimaxAdapter } from './adapters/minimax.js';
import { kimiAdapter } from './adapters/kimi.js';
import { antigravityAdapter } from './adapters/antigravity.js';

export type {
  QuotaCredentialInput,
  QuotaCredentialValidation,
  QuotaSnapshot,
  QuotaWindow,
  QuotaProviderStatus,
  QuotaResponse,
  QuotaProviderId,
} from './types.js';

const registry = new QuotaAdapterRegistry();
registry.register(claudeAdapter);
registry.register(codexAdapter);
registry.register(glmAdapter);
registry.register(minimaxAdapter);
registry.register(kimiAdapter);
registry.register(antigravityAdapter);

export const quotaCache = new QuotaCache();
const ratios = new QuotaRatioEstimator(join(homedir(), '.tokendash', 'quota-ratios-v1.json'));
const resets = new CodexResetTracker(join(homedir(), '.tokendash', 'codex-resets-v1.json'));
export const quotaService = new QuotaService(registry, quotaCache, null, undefined, ratios, resets);
