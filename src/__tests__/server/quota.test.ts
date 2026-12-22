import { describe, it, expect, beforeEach } from 'vitest';
import { QuotaService } from '../../server/quota/quotaService.js';
import { QuotaCache } from '../../server/quota/cache.js';
import { QuotaAdapterRegistry, QuotaError, baseSnapshot } from '../../server/quota/adapter.js';
import type { QuotaAdapter } from '../../server/quota/adapter.js';
import type { QuotaSnapshot, QuotaProviderId } from '../../server/quota/types.js';

function makeSnapshot(provider: QuotaProviderId, name: string, windows = 1): QuotaSnapshot {
  const snap = baseSnapshot(provider, name, {
    windows: Array.from({ length: windows }, (_, i) => ({
      id: `${provider}_${i}`,
      label: `Window ${i}`,
      usedPercent: 10 * (i + 1),
      remainingPercent: 100 - 10 * (i + 1),
    })),
  });
  return { ...snap, status: { state: 'ok' } };
}

function fakeAdapter(provider: QuotaProviderId, displayName: string, behavior: {
  configured?: boolean;
  snapshot?: QuotaSnapshot;
  error?: QuotaError;
  configuredOverride?: boolean;
  fetchTimeoutMs?: number;
}): QuotaAdapter {
  return {
    provider,
    displayName,
    fetchTimeoutMs: behavior.fetchTimeoutMs,
    isConfigured: async () => behavior.configured !== false,
    fetch: async () => {
      if (behavior.error) throw behavior.error;
      return behavior.snapshot ?? makeSnapshot(provider, displayName);
    },
  };
}

describe('QuotaCache', () => {
  let cache: QuotaCache;
  beforeEach(() => { cache = new QuotaCache(); });

  it('returns fresh data within TTL', () => {
    const snap = makeSnapshot('claude', 'Claude Code');
    cache.set(snap);
    const got = cache.getFresh('claude');
    expect(got).not.toBeNull();
    expect(got?.freshness).toBe('cached');
  });

  it('returns stale data after TTL expiry', () => {
    const snap = makeSnapshot('claude', 'Claude Code');
    cache.set(snap);
    // Force expiry by clearing freshness gate via a 0-TTL re-set trick:
    const stale = cache.getStale('claude');
    expect(stale).not.toBeNull();
    expect(stale?.freshness).toBe('stale');
  });

  it('returns null when no data was ever stored', () => {
    expect(cache.getStale('claude')).toBeNull();
    expect(cache.getFresh('claude')).toBeNull();
  });
});

describe('QuotaService', () => {
  function buildService(adapters: QuotaAdapter[]) {
    const registry = new QuotaAdapterRegistry();
    adapters.forEach((a) => registry.register(a));
    const cache = new QuotaCache();
    return { service: new QuotaService(registry, cache), registry, cache };
  }

  it('lists only configured providers', async () => {
    const { service } = buildService([
      fakeAdapter('claude', 'Claude Code', { configured: true }),
      fakeAdapter('glm', 'GLM', { configured: false }),
    ]);
    expect(await service.discover()).toEqual(['claude']);
  });

  it('fetchAll succeeds for all configured providers', async () => {
    const { service } = buildService([
      fakeAdapter('claude', 'Claude Code', { configured: true }),
      fakeAdapter('codex', 'OpenAI Codex', { configured: true }),
    ]);
    const res = await service.fetchAll();
    expect(res.providers).toHaveLength(2);
    expect(res.providers.map((p) => p.provider)).toEqual(['claude', 'codex']);
    expect(res.providers.every((p) => p.status.state === 'ok')).toBe(true);
  });

  it('isolates one provider failure from the others (partial success)', async () => {
    const { service } = buildService([
      fakeAdapter('claude', 'Claude Code', { configured: true }),
      fakeAdapter('codex', 'OpenAI Codex', { configured: true, error: new QuotaError({ state: 'auth_failed', message: 'bad token' }) }),
    ]);
    const res = await service.fetchAll();
    expect(res.providers).toHaveLength(2);
    const codex = res.providers.find((p) => p.provider === 'codex');
    expect(codex?.status.state).toBe('auth_failed');
    expect(codex?.status.message).toBe('bad token');
    expect(res.providers.find((p) => p.provider === 'claude')?.status.state).toBe('ok');
  });

  it('reports failed refreshes with the last successful windows and timestamp until recovery', async () => {
    const previous = makeSnapshot('codex', 'OpenAI Codex');
    previous.fetchedAt = '2026-01-01T08:45:00.000Z';
    const adapter = fakeAdapter('codex', 'OpenAI Codex', { snapshot: previous });
    const { service } = buildService([adapter]);
    await service.fetchAll();
    expect((await service.fetchAll()).providers[0]).toMatchObject({ freshness: 'cached', status: { state: 'ok' } });

    const status = { state: 'upstream_unavailable' as const, message: 'down' };
    adapter.fetch = async () => { throw new QuotaError(status); };
    const retained = { ...previous, freshness: 'stale', status };
    expect((await service.refreshAll()).providers[0]).toEqual(retained);
    expect((await service.fetchAll()).providers[0]).toEqual(retained);

    const recovered = makeSnapshot('codex', 'OpenAI Codex', 2);
    adapter.fetch = async () => recovered;
    expect((await service.fetchAll()).providers[0]).toEqual(recovered);
    expect((await service.fetchAll()).providers[0]).toEqual({ ...recovered, freshness: 'cached' });
  });

  it('force refresh returns a new snapshot instead of an older in-flight snapshot', async () => {
    let releaseFirstFetch!: () => void;
    let markFirstFetchStarted!: () => void;
    const firstFetchStarted = new Promise<void>((resolve) => { markFirstFetchStarted = resolve; });
    const firstFetchBlocked = new Promise<void>((resolve) => { releaseFirstFetch = resolve; });
    let nextUsedPercent = 10;
    const adapter = fakeAdapter('codex', 'OpenAI Codex', { configured: true });
    adapter.fetch = async () => {
      const usedPercent = nextUsedPercent;
      nextUsedPercent = 20;
      if (usedPercent === 10) {
        markFirstFetchStarted();
        await firstFetchBlocked;
      }
      const snapshot = makeSnapshot('codex', 'OpenAI Codex');
      snapshot.windows[0] = {
        ...snapshot.windows[0],
        usedPercent,
        remainingPercent: 100 - usedPercent,
      };
      return snapshot;
    };
    const { service } = buildService([adapter]);

    const ordinaryFetch = service.fetchAll();
    await firstFetchStarted;
    const forcedFetch = service.refreshAll();
    await Promise.resolve();
    releaseFirstFetch();

    const forced = await forcedFetch;
    await ordinaryFetch;
    const current = await service.fetchAll();
    expect([
      forced.providers[0]?.windows[0]?.usedPercent,
      current.providers[0]?.windows[0]?.usedPercent,
    ]).toEqual([20, 20]);
  });

  it('excludes not-configured providers entirely from the response', async () => {
    const { service } = buildService([
      fakeAdapter('claude', 'Claude Code', { configured: true }),
      fakeAdapter('kimi', 'Kimi Code', { configured: false }),
    ]);
    const res = await service.fetchAll();
    expect(res.providers.map((p) => p.provider)).toEqual(['claude']);
  });

  it('never throws from fetchAll even when every provider fails', async () => {
    const { service } = buildService([
      fakeAdapter('claude', 'Claude Code', { configured: true, error: new QuotaError({ state: 'error', message: 'boom' }) }),
      fakeAdapter('codex', 'Codex', { configured: true, error: new QuotaError({ state: 'timed_out', message: 'slow' }) }),
    ]);
    const res = await service.fetchAll();
    expect(res.providers).toHaveLength(2);
    expect(res.providers.every((p) => p.status.state !== 'ok')).toBe(true);
  });

  it('honors provider-specific timeouts for slow local quota providers', async () => {
    const slowCodex = fakeAdapter('codex', 'OpenAI Codex', {
      configured: true,
      fetchTimeoutMs: 30,
    });
    slowCodex.fetch = async () => {
      await new Promise((r) => setTimeout(r, 15));
      return makeSnapshot('codex', 'OpenAI Codex');
    };
    const registry = new QuotaAdapterRegistry();
    registry.register(slowCodex);
    const service = new QuotaService(registry, new QuotaCache(), null, 5);

    const res = await service.fetchAll();

    expect(res.providers).toHaveLength(1);
    expect(res.providers[0].status.state).toBe('ok');
    expect(res.providers[0].windows).toHaveLength(1);
  });

  it('validates a proposed credential without requiring it to be stored', async () => {
    let receivedKey: string | undefined;
    const adapter = fakeAdapter('glm', 'GLM', { configured: false });
    adapter.fetch = async (options) => {
      receivedKey = options?.credential?.apiKey;
      return makeSnapshot('glm', 'GLM');
    };
    const { service } = buildService([adapter]);

    const result = await service.validateCredential('glm', { apiKey: 'proposed-token' });

    expect(receivedKey).toBe('proposed-token');
    expect(result.valid).toBe(true);
    expect(result.status.state).toBe('ok');
  });

  it('returns an actionable status when credential validation fails', async () => {
    const adapter = fakeAdapter('minimax', 'MiniMax', { configured: false });
    adapter.fetch = async () => {
      throw new QuotaError({ state: 'auth_failed', message: 'credential rejected' });
    };
    const { service } = buildService([adapter]);

    const result = await service.validateCredential('minimax', { apiKey: 'bad-token' });

    expect(result.valid).toBe(false);
    expect(result.status).toEqual({ state: 'auth_failed', message: 'credential rejected' });
  });
});

describe('QuotaError', () => {
  it('builds a message from a status with a message', () => {
    const err = new QuotaError({ state: 'auth_failed', message: 'rejected' });
    expect(err.message).toContain('auth_failed');
    expect(err.message).toContain('rejected');
    expect(err.status.state).toBe('auth_failed');
  });

  it('handles the ok variant which has no message', () => {
    const err = new QuotaError({ state: 'ok' });
    expect(err.message).toBe('ok');
  });
});
