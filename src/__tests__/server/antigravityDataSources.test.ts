import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const state = vi.hoisted(() => ({ home: '', denied: '' }));
vi.mock('node:os', async original => ({ ...await original<typeof import('node:os')>(), homedir: () => state.home }));
vi.mock('node:fs', async original => {
  const actual = await original<typeof import('node:fs')>();
  return {
    ...actual,
    readdirSync: (...args: Parameters<typeof actual.readdirSync>) => {
      if (String(args[0]) === state.denied) throw Object.assign(new Error('fixture permission denied'), { code: 'EACCES' });
      return actual.readdirSync(...args);
    },
  };
});

import { getAntigravityRoots, isAntigravityAccessible, scanAntigravitySources } from '../../server/antigravityDataSources.js';

function conversation(root: string, id: string): void {
  mkdirSync(join(root, 'conversations'), { recursive: true });
  writeFileSync(join(root, 'conversations', `${id}.db`), 'synthetic database path');
}
function t3Root(account: string): string {
  return join(state.home, '.t3', 'userdata', 'providers', 'antigravity', account, 'antigravity-acp');
}

beforeEach(() => {
  state.home = realpathSync(mkdtempSync(join(tmpdir(), 'tokendash-antigravity-discovery-')));
  state.denied = '';
  vi.stubEnv('TOKENDASH_ANTIGRAVITY_DIRS', undefined);
});
afterEach(() => {
  vi.unstubAllEnvs();
  state.denied = '';
  rmSync(state.home, { recursive: true, force: true });
});

describe('Antigravity data source discovery', () => {
  it('keeps standard roots when T3 is not installed', () => {
    expect(getAntigravityRoots()).toEqual(['antigravity', 'antigravity-ide', 'antigravity-cli'].map(name => join(state.home, '.gemini', name)));
    expect(scanAntigravitySources()).toEqual({ sources: [], errors: [], failedRoots: [] });
  });

  it('discovers persisted T3 ACP sessions for every account alongside standard sessions', () => {
    const standard = join(state.home, '.gemini', 'antigravity-cli');
    conversation(standard, 'standard-session');
    conversation(t3Root('account-a'), 't3-session-a');
    conversation(t3Root('account-b'), 't3-session-b');
    expect(getAntigravityRoots()).toEqual(expect.arrayContaining([standard, t3Root('account-a'), t3Root('account-b')]));
    const scan = scanAntigravitySources();
    expect(scan.sources.map(source => source.id).sort()).toEqual(['standard-session', 't3-session-a', 't3-session-b']);
    expect(scan.errors).toEqual([]);
    expect(isAntigravityAccessible()).toBe(true);
  });

  it('does not scan other providers, credentials, backups, or arbitrary application directories', () => {
    conversation(join(state.home, '.t3', 'userdata', 'providers', 'other', 'account-a', 'antigravity-acp'), 'other-provider');
    conversation(join(state.home, '.t3', 'userdata', 'providers', 'antigravity-backup', 'account-a', 'antigravity-acp'), 'backup-provider');
    conversation(join(state.home, '.gemini', 'antigravity-backup'), 'backup-session');
    conversation(join(state.home, '.t3', 'userdata', 'providers', 'antigravity', 'backups', 'account-a', 'antigravity-acp'), 'nested-backup');
    const account = join(state.home, '.t3', 'userdata', 'providers', 'antigravity', 'account-a');
    conversation(join(account, 'unrelated-data'), 'unrelated-app');
    writeFileSync(join(account, 'credentials.json'), 'not read');
    expect(scanAntigravitySources().sources).toEqual([]);
  });

  it('lets an explicit root override replace both standard and T3 discovery, including an empty list', () => {
    conversation(t3Root('account-a'), 't3-session');
    const custom = join(state.home, 'custom');
    conversation(custom, 'custom-session');
    vi.stubEnv('TOKENDASH_ANTIGRAVITY_DIRS', JSON.stringify([custom, custom]));
    expect(getAntigravityRoots()).toEqual([custom]);
    expect(scanAntigravitySources().sources.map(source => source.id)).toEqual(['custom-session']);
    vi.stubEnv('TOKENDASH_ANTIGRAVITY_DIRS', '[]');
    expect(scanAntigravitySources().sources).toEqual([]);
  });

  it('counts a symlinked account data directory only once', () => {
    const original = t3Root('account-a');
    conversation(original, 'one-session');
    const alias = t3Root('account-alias');
    mkdirSync(join(alias, '..'), { recursive: true });
    symlinkSync(original, alias, 'dir');
    expect(scanAntigravitySources().sources.map(source => source.id)).toEqual(['one-session']);
  });

  it('preserves the logical T3 discovery path when storage is symlinked outside its provider directory', () => {
    const original = join(state.home, 'external-data');
    conversation(original, 'linked-session');
    const alias = t3Root('account-linked');
    mkdirSync(join(alias, '..'), { recursive: true });
    symlinkSync(original, alias, 'dir');
    expect(scanAntigravitySources().sources).toEqual([
      expect.objectContaining({ id: 'linked-session', root: original, discoveryRoot: alias }),
    ]);
  });

  it('reports an unreadable T3 provider directory while preserving healthy standard sources', () => {
    conversation(join(state.home, '.gemini', 'antigravity'), 'healthy-session');
    state.denied = join(state.home, '.t3', 'userdata', 'providers', 'antigravity');
    const scan = scanAntigravitySources();
    expect(scan.sources.map(source => source.id)).toEqual(['healthy-session']);
    expect(scan.failedRoots).toContain(state.denied);
    expect(scan.errors).toEqual([expect.objectContaining({ agent: 'antigravity', message: expect.stringMatching(/T3.*(read|scan)/i) })]);
  });
});
