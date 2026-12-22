import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readAppSettings, updateCodexCustomDataPaths } from '../../server/appSettings.js';
import { getCodexDataPathStatuses } from '../../server/codexDataSources.js';

let root: string;
let official: string;
let usage: string;
let account: string;
let binary: string;

beforeEach(() => {
  vi.resetModules();
  root = mkdtempSync(join(tmpdir(), 'tokendash-quota-'));
  official = join(root, 'official');
  usage = join(root, 'extra');
  account = join(root, 'plan account');
  binary = join(root, 'plan CLI');
  for (const home of [usage, account]) {
    mkdirSync(home);
    writeFileSync(join(home, 'auth.json'), '{}');
  }
  vi.stubEnv('TOKENDASH_SETTINGS_FILE', join(root, 'settings.json'));
  vi.stubEnv('CODEX_HOME', official);
  vi.stubEnv('CODEX_BIN', process.execPath);
  vi.stubEnv('TOKENDASH_CODEX_HOME', usage);
  vi.stubEnv('TOKENDASH_CODEX_HOMES', '');
  updateCodexCustomDataPaths([usage]);
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

describe('Codex plan account', () => {
  it.runIf(process.platform !== 'win32')('discovers the default login without quota settings or Codex environment variables', async () => {
    vi.stubEnv('HOME', root);
    vi.stubEnv('CODEX_HOME', undefined);
    vi.stubEnv('CODEX_BIN', undefined);
    vi.stubEnv('TOKENDASH_CODEX_HOME', undefined);
    vi.stubEnv('TOKENDASH_SETTINGS_FILE', join(root, 'no-settings.json'));
    vi.stubEnv('PATH', '/usr/bin:/bin');
    const cliDir = join(root, 'Applications', 'ChatGPT.app', 'Contents', 'Resources', 'codex-cli', 'bin');
    mkdirSync(cliDir, { recursive: true });
    writeFileSync(join(cliDir, 'codex'), '#!/bin/sh\nexit 0\n', { mode: 0o700 });
    mkdirSync(join(root, '.codex'));
    writeFileSync(join(root, '.codex', 'auth.json'), '{}');
    const { codexAdapter } = await import('../../server/quota/adapters/codex.js');
    expect(await codexAdapter.isConfigured()).toBe(true);
  });

  it('never queries a login found only in extra usage paths', async () => {
    const { codexAdapter } = await import('../../server/quota/adapters/codex.js');
    expect(await codexAdapter.isConfigured()).toBe(false);
    mkdirSync(official);
    writeFileSync(join(official, 'auth.json'), '{}');
    expect(await codexAdapter.isConfigured()).toBe(true);
  });

  it('reports a broken pin even when the default account is signed in', async () => {
    mkdirSync(official);
    writeFileSync(join(official, 'auth.json'), '{}');
    const quota = { home: join(root, 'missing'), binary: process.execPath };
    writeFileSync(process.env.TOKENDASH_SETTINGS_FILE!, JSON.stringify({ codex: { quota } }));
    const { codexAdapter } = await import('../../server/quota/adapters/codex.js');
    expect(await codexAdapter.isConfigured()).toBe(true);
    await expect(codexAdapter.fetch()).rejects.toMatchObject({ status: { state: 'auth_failed' } });
  });

  it.runIf(process.platform !== 'win32')('runs the pinned CLI in its own home without changing usage paths', async () => {
    writeFileSync(binary, `#!/usr/bin/env node
      if (process.env.CODEX_HOME !== ${JSON.stringify(account)}) process.exit(1);
      require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
        const { id, method } = JSON.parse(line);
        if (!id) return;
        const result = method === 'account/rateLimits/read'
          ? { rateLimits: { primary: { usedPercent: 40, windowDurationMins: 10080 } } } : {};
        console.log(JSON.stringify({ id, result }));
      });
    `, { mode: 0o700 });
    const quota = { home: account, binary };
    writeFileSync(process.env.TOKENDASH_SETTINGS_FILE!, JSON.stringify({ codex: { quota } }));
    updateCodexCustomDataPaths([usage]);
    expect(readAppSettings().codex.quota).toEqual(quota);
    expect(getCodexDataPathStatuses().map(source => source.path)).toEqual([official, usage]);

    const { codexAdapter } = await import('../../server/quota/adapters/codex.js');
    expect(await codexAdapter.isConfigured()).toBe(true);
    expect((await codexAdapter.fetch()).windows[0].remainingPercent).toBe(60);
    expect(process.env.CODEX_HOME).toBe(official);

    // An executable wrapper with a missing interpreter passes X_OK but fails
    // to spawn. The desktop hides not_configured, even with retained limits.
    writeFileSync(binary, '#!/missing/codex/interpreter\n');
    await expect(codexAdapter.fetch()).rejects.toMatchObject({ status: { state: 'upstream_unavailable' } });
    rmSync(binary);
    await expect(codexAdapter.fetch()).rejects.toMatchObject({ status: { state: 'upstream_unavailable' } });
  });
});
