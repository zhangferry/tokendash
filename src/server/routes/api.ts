import { getPriceCatalog } from '../../shared/modelPricing.js';
import { type Router, type Request, type Response } from 'express';
import { getDaily } from './daily.js';
import { getMonthly } from './monthly.js';
import { getSession } from './session.js';
import { getProjects } from './projects.js';
import { getBlocks } from './blocks.js';
import { getAnalytics } from './analytics.js';
import { getSessionAnalyticsRoute, getSessionDetailRoute } from './sessionAnalytics.js';
import { getUsageReplay } from './usageReplay.js';
import { detectAvailableAgents } from '../agentDetection.js';
import { quotaService } from '../quota/index.js';
import type { QuotaProviderId } from '../quota/index.js';
import { cache } from '../cache.js';
import { getCodexDataPathStatuses, getCustomCodexDataPaths, getEnvironmentCodexDataPaths, getOfficialCodexDataPaths } from '../codexDataSources.js';
import { updateCodexCustomDataPaths, readAppSettings, writeAppSettings } from '../appSettings.js';
import { validateAppSettings } from '../../shared/schemas.js';
import { sshDeviceRoutes } from './sshDevices.js';

async function getQuota(_req: Request, res: Response): Promise<void> {
  // Fresh data only — quotaService handles cache, stale retention, and per-provider
  // failure isolation internally. One provider's error never fails the whole response.
  const force = _req.query.refresh === '1' || _req.query.refresh === 'true';
  try {
    const only = _req.query.provider === 'codex' ? 'codex' : undefined;
    const data = force ? await quotaService.refreshAll(only) : await quotaService.fetchAll(only);
    res.json(data);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    res.status(500).json({ error: 'Failed to fetch quota', hint: message });
  }
}

const editableQuotaProviders = new Set<QuotaProviderId>(['glm', 'kimi', 'minimax']);

async function validateQuotaCredential(req: Request, res: Response): Promise<void> {
  const provider = req.body?.provider;
  const apiKey = typeof req.body?.apiKey === 'string' ? req.body.apiKey.trim() : '';
  const baseUrl = typeof req.body?.baseUrl === 'string' ? req.body.baseUrl.trim() : undefined;

  if (!editableQuotaProviders.has(provider) || !apiKey) {
    res.status(400).json({
      error: 'Invalid credential request',
      hint: 'A supported provider and non-empty token are required.',
    });
    return;
  }

  const result = await quotaService.validateCredential(provider, {
    apiKey,
    baseUrl: baseUrl || undefined,
  });
  res.status(result.valid ? 200 : 422).json(result);
}

export interface AppInfo {
  packageName: string;
  version: string;
  dashboardUrl?: string;
}

function buildSettingsResponse() {
  return validateAppSettings({
    billing: { exchangeRate: readAppSettings().billing?.exchangeRate ?? 6 },
    language: readAppSettings().language ?? 'system',
    codex: {
      officialDataPaths: getOfficialCodexDataPaths(),
      environmentDataPaths: getEnvironmentCodexDataPaths(),
      customDataPaths: getCustomCodexDataPaths(),
      resolvedDataPaths: getCodexDataPathStatuses(),
    },
  });
}

function getSettings(_req: Request, res: Response): void {
  try {
    res.json(buildSettingsResponse());
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    res.status(500).json({ error: 'Failed to read settings', hint: message });
  }
}

function updateCodexDataPaths(req: Request, res: Response): void {
  try {
    const paths = Array.isArray(req.body?.paths)
      ? req.body.paths.filter((path: unknown): path is string => typeof path === 'string')
      : null;
    if (!paths) {
      res.status(400).json({
        error: 'Invalid settings request',
        hint: 'Expected body: { "paths": ["/path/to/codex-compatible/home"] }',
      });
      return;
    }

    updateCodexCustomDataPaths(paths);
    cache.clear();
    res.json(buildSettingsResponse());
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    res.status(500).json({ error: 'Failed to update Codex data paths', hint: message });
  }
}

function getAgents(_req: Request, res: Response): void {
  try {
    const agents = detectAvailableAgents();
    const available: string[] = [];
    if (agents.claude) available.push('claude');
    if (agents.codex) available.push('codex');
    if (agents.openclaw) available.push('openclaw');
    if (agents.opencode) available.push('opencode');
    if (agents.pi) available.push('pi');
    if (agents.deepseek) available.push('deepseek');
    if (agents.antigravity) available.push('antigravity');
    res.json({ available, default: available[0] || null });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    res.status(500).json({ error: 'Failed to detect agents', hint: message });
  }
}

function getAppInfo(info: AppInfo): (_req: Request, res: Response) => void {
  return (req: Request, res: Response) => {
    const host = req.get('host');
    res.json({
      ...info,
      dashboardUrl: host ? `${req.protocol}://${host}` : info.dashboardUrl,
    });
  };
}

export function registerApiRoutes(router: Router, appInfo: AppInfo): void {
  router.put('/settings/billing', (req, res) => {
    const rate = req.body?.exchangeRate;
    if (typeof rate !== 'number' || !Number.isFinite(rate) || rate <= 0) {
      res.status(400).json({ error: 'Exchange rate must be a finite number greater than zero.' });
      return;
    }
    try {
      writeAppSettings({ ...readAppSettings(), billing: { exchangeRate: rate } });
      cache.clear();
      res.json(buildSettingsResponse());
    } catch (failure) {
      res.status(500).json({ error: failure instanceof Error ? failure.message : 'Failed to save the exchange rate.' });
    }
  });
  router.put('/settings/language', (req, res) => {
    const language = req.body?.language;
    if (language !== 'system' && language !== 'en' && language !== 'zh-CN') {
      res.status(400).json({ error: 'Language must be one of: system, en, zh-CN.' });
      return;
    }
    try {
      writeAppSettings({ ...readAppSettings(), language });
      res.json(buildSettingsResponse());
    } catch (failure) {
      res.status(500).json({ error: failure instanceof Error ? failure.message : 'Failed to save the language.' });
    }
  });
  router.get('/app-info', getAppInfo(appInfo));
  router.get('/agents', getAgents);
  router.get('/pricing', (_req, res) => res.json({ prices: getPriceCatalog() }));
  router.get('/settings', getSettings);
  router.use('/settings/ssh-devices', sshDeviceRoutes());
  router.put('/settings/codex-data-paths', updateCodexDataPaths);
  router.get('/daily', getDaily);
  router.get('/monthly', getMonthly);
  router.get('/session', getSession);
  router.get('/projects', getProjects);
  router.get('/blocks', getBlocks);
  router.get('/analytics', getAnalytics);
  router.get('/session-analytics', getSessionAnalyticsRoute);
  router.get('/usage-replay', getUsageReplay);
  router.get('/sessions/:id', getSessionDetailRoute);
  router.get('/quota', getQuota);
  router.post('/quota/validate', validateQuotaCredential);
}
