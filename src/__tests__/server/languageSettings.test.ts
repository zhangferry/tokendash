import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { normalizeAppLanguage, readAppSettings, writeAppSettings } from '../../server/appSettings.js';

describe('shared language setting', () => {
  let dir: string;
  let previous: string | undefined;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'tokendash-language-'));
    previous = process.env.TOKENDASH_SETTINGS_FILE;
    process.env.TOKENDASH_SETTINGS_FILE = join(dir, 'settings.json');
  });

  afterEach(() => {
    if (previous === undefined) delete process.env.TOKENDASH_SETTINGS_FILE;
    else process.env.TOKENDASH_SETTINGS_FILE = previous;
    rmSync(dir, { recursive: true, force: true });
  });

  it('defaults to following the system and rejects unknown values', () => {
    expect(readAppSettings().language).toBe('system');
    expect(normalizeAppLanguage('zh-CN')).toBe('zh-CN');
    expect(normalizeAppLanguage('fr')).toBe('system');
  });

  it('round-trips the language next to the billing rate without dropping either', () => {
    writeAppSettings({ ...readAppSettings(), billing: { exchangeRate: 7.1 }, language: 'zh-CN' });
    const saved = readAppSettings();
    expect(saved.language).toBe('zh-CN');
    expect(saved.billing?.exchangeRate).toBe(7.1);
    writeFileSync(process.env.TOKENDASH_SETTINGS_FILE!, JSON.stringify({ billing: { exchangeRate: 6 }, language: 'xx' }));
    expect(readAppSettings().language).toBe('system');
  });
});

describe('PUT /settings/language', () => {
  it('validates, persists and echoes the language in GET /settings', async () => {
    const express = (await import('express')).default;
    const { registerApiRoutes } = await import('../../server/routes/api.js');
    const dir = mkdtempSync(join(tmpdir(), 'tokendash-language-api-'));
    const previous = process.env.TOKENDASH_SETTINGS_FILE;
    process.env.TOKENDASH_SETTINGS_FILE = join(dir, 'settings.json');
    try {
      const app = express();
      app.use(express.json());
      const router = express.Router();
      app.use('/api', router);
      registerApiRoutes(router, { packageName: '@zhangferry-dev/tokendash', version: '0.0.0-test', dashboardUrl: '' });
      const server = app.listen(0, '127.0.0.1');
      await new Promise<void>(done => server.once('listening', done));
      const { port } = server.address() as { port: number };
      const base = `http://127.0.0.1:${port}/api`;
      try {
        expect((await fetch(`${base}/settings`)).status).toBe(200);
        const before = await (await fetch(`${base}/settings`)).json();
        expect(before.language).toBe('system');

        const bad = await fetch(`${base}/settings/language`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ language: 'fr' }) });
        expect(bad.status).toBe(400);

        const ok = await fetch(`${base}/settings/language`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ language: 'zh-CN' }) });
        expect(ok.status).toBe(200);
        expect((await ok.json()).language).toBe('zh-CN');
        expect((await (await fetch(`${base}/settings`)).json()).language).toBe('zh-CN');
        expect(readAppSettings().language).toBe('zh-CN');
      } finally {
        server.close();
      }
    } finally {
      if (previous === undefined) delete process.env.TOKENDASH_SETTINGS_FILE;
      else process.env.TOKENDASH_SETTINGS_FILE = previous;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
