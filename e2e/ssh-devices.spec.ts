import { expect, test } from '@playwright/test';
import { generateDailyResponse, mockApiRoutes } from './fixtures.js';
import type { SshDeviceStatus } from '../src/shared/types.js';

const device: SshDeviceStatus = {
  host: 'dev-box',
  enabled: true,
  agents: ['codex', 'claude'],
  lastSync: '2026-11-04T06:30:00Z',
  tokens: 123456,
};

test('device breakdown follows the time range, metric and remote settings link', async ({ page }) => {
  await mockApiRoutes(page, { agents: ['claude'] });
  const days = generateDailyResponse('claude').daily;
  const today = { ...days.at(-1)!, totalTokens: 1234, totalCost: 0.75 };
  const earlier = { ...days[0], totalTokens: 300, totalCost: 0.25 };
  await page.route('**/api/projects**', route => route.fulfill({ json: {
    sshHosts: ['dev-box'],
    projects: { local: [{ ...today, totalTokens: 20 }], 'dev-box · demo': [earlier, today] },
  } }));
  await page.route('**/api/settings/ssh-devices', route => route.fulfill({ json: { devices: [device] } }));
  await page.goto('/?lang=en');
  const breakdown = page.getByRole('region', { name: 'By device' });
  await expect(breakdown).toContainText('This device 20 tokens');
  await expect(breakdown).toContainText('dev-box 1,234 tokens');
  await page.getByRole('button', { name: 'ALL', exact: true }).click();
  await expect(breakdown).toContainText('dev-box 1,534 tokens');
  await page.getByRole('button', { name: 'Cost', exact: true }).click();
  await expect(breakdown).toContainText('dev-box $1.00');
  await breakdown.getByRole('link').click();
  await expect(page.getByRole('dialog').getByLabel('SSH host')).toBeVisible();
});

test('SSH devices support adding, syncing, pausing and removing from Settings', async ({ page }) => {
  await mockApiRoutes(page);
  let devices: SshDeviceStatus[] = [];
  await page.route('**/api/settings/ssh-devices**', async route => {
    const request = route.request();
    if (request.method() !== 'GET') {
      expect(request.headers()['content-type']).toBe('application/json');
      const body = request.postDataJSON();
      expect(body.host).toBe(device.host);
      if (request.method() === 'PUT') {
        devices = devices.map(entry => ({ ...entry, enabled: body.enabled }));
      } else if (request.method() === 'DELETE') {
        devices = [];
      } else if (request.url().endsWith('/sync')) {
        devices = devices.map(entry => ({ ...entry, tokens: entry.tokens + 1 }));
      } else {
        expect(request.method()).toBe('POST');
        expect(body).toEqual({ host: device.host });
        devices = [device];
      }
    }
    await route.fulfill({ json: { devices } });
  });

  await page.goto('/?lang=en');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Settings' });
  await dialog.locator('textarea').fill('/draft/local-path');
  await dialog.getByRole('button', { name: 'SSH devices' }).click();
  await expect(dialog.getByText('Only local usage is included so far.')).toBeVisible();
  const add = dialog.getByRole('button', { name: 'Connect and add' });
  await expect(add).toBeDisabled();
  await dialog.getByLabel('SSH host').fill('  dev-box  ');
  const refresh = page.waitForRequest(request => {
    const url = new URL(request.url());
    return url.pathname === '/api/daily' && url.searchParams.get('refresh') === '1';
  });
  await add.click();
  await refresh;
  await expect(dialog.getByLabel('SSH host')).toHaveValue('');
  await expect(dialog.getByText('123,456 tokens')).toBeVisible();
  await expect(dialog.getByText('Claude Code', { exact: true })).toBeVisible();
  await expect(dialog.getByText('Codex', { exact: true })).toBeVisible();
  const include = dialog.getByRole('switch', { name: 'Include dev-box in totals' });
  const sync = dialog.getByRole('button', { name: 'Sync now' });
  await expect(include).toBeChecked();
  await include.click();
  await expect(include).not.toBeChecked();
  await expect(sync).toBeDisabled();
  await include.click();
  await sync.click();
  await expect(dialog.getByText('123,457 tokens')).toBeVisible();
  await dialog.getByRole('button', { name: 'Remove', exact: true }).click();
  await dialog.getByRole('button', { name: 'Remove device' }).click();
  await expect(dialog.getByText('Only local usage is included so far.')).toBeVisible();
  await dialog.getByRole('button', { name: 'General' }).click();
  await expect(dialog.locator('textarea')).toHaveValue('/draft/local-path');
});

test('SSH device link opens localized Settings and failed sync keeps the last total', async ({ page }) => {
  await mockApiRoutes(page);
  await page.route('**/api/settings/ssh-devices**', async route => {
    const request = route.request();
    if (request.method() === 'GET') return route.fulfill({ json: { devices: [device] } });
    const error = request.url().endsWith('/sync') ? 'timeout' : 'auth';
    return route.fulfill({ status: 422, json: { error } });
  });
  await page.setViewportSize({ width: 375, height: 640 });
  await page.goto('/?lang=zh-CN#ssh-devices');
  const dialog = page.getByRole('dialog', { name: '设置' });
  await expect(dialog.getByText('123,456 个 Token')).toBeVisible();
  await dialog.getByLabel('SSH 主机').fill('worker@dev-box');
  await dialog.getByRole('button', { name: '连接并添加' }).click();
  await expect(dialog.getByRole('alert')).toContainText('SSH 认证失败');
  await expect(dialog.getByLabel('SSH 主机')).toHaveValue('worker@dev-box');
  await dialog.getByRole('button', { name: '立即同步' }).click();
  await expect(dialog.getByRole('alert')).toContainText('设备响应超时');
  await expect(dialog.getByRole('alert')).toContainText('当前显示上次成功同步的用量');
  await expect(dialog.getByText('123,456 个 Token')).toBeVisible();
  await expect(dialog.getByRole('switch')).toBeChecked();
});

test('tray manages SSH devices in place and only connects on explicit submission', async ({ page }) => {
  await mockApiRoutes(page, { agents: ['codex'] });
  await page.setViewportSize({ width: 380, height: 760 });
  const saved = { ...device, host: 'Mac-Studio', tokens: 128_600_000 };
  let devices = [saved];
  let attempts = 0;
  const mutations: string[] = [];
  await page.route('**/api/settings/ssh-devices**', async route => {
    const req = route.request();
    if (req.url().endsWith('/aliases')) return route.fulfill({ json: { aliases: ['Mac-Studio', 'dev-box', 'build-linux'] } });
    if (req.method() !== 'GET') {
      const { host, enabled } = req.postDataJSON();
      mutations.push(req.method() + ' ' + host);
      if (req.method() === 'PUT') devices = devices.map(d => d.host === host ? { ...d, enabled } : d);
      else if (req.method() === 'DELETE') devices = devices.filter(d => d.host !== host);
      else if (req.url().endsWith('/sync')) {
        if (!attempts++) return route.fulfill({ status: 422, json: { error: 'timeout' } });
        devices = devices.map(d => d.host === host ? { ...d, tokens: 300_000 } : d);
      } else devices.push({ ...device, host });
    }
    return route.fulfill({ json: { devices } });
  });
  await page.goto('/menubar.html?lang=zh-CN');
  await page.getByTitle('打开设置').click();
  const configure = page.getByRole('button', { name: '配置 SSH 设备' });
  await configure.click();
  const dialog = page.getByRole('dialog', { name: 'SSH 设备' });
  const input = dialog.getByRole('combobox', { name: 'SSH 主机' });
  await input.click();
  await expect(dialog.getByRole('option')).toHaveCount(2);
  const dir = process.env.TOKENDASH_TEST_RENDER_DIR;
  if (dir) await page.screenshot({ path: dir + '/ssh-tray-picker.png' });
  await input.press('Escape');
  await expect(dialog.getByRole('listbox')).toHaveCount(0);
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: '从 SSH 配置中选择主机' }).click();
  await expect(dialog.getByRole('option')).toHaveCount(2);
  await input.fill('dev');
  await input.press('ArrowDown');
  await input.press('Enter');
  await expect(input).toHaveValue('dev-box');
  await expect(dialog.getByRole('listbox')).toHaveCount(0);
  expect(mutations).toEqual([]);
  const refreshed = page.waitForRequest(req => req.url().includes('/api/daily?') && req.url().includes('refresh=1'));
  await dialog.getByRole('button', { name: '连接并添加' }).click();
  await refreshed;
  await expect(input).toHaveValue('');
  const row = dialog.getByRole('listitem').filter({ hasText: 'dev-box' });
  await expect(row).toContainText('123.5K');
  if (dir) await page.screenshot({ path: dir + '/ssh-tray.png' });
  const toggle = row.getByRole('switch');
  await toggle.click();
  await expect(toggle).not.toBeChecked();
  await expect(row.getByRole('button', { name: '立即同步' })).toBeDisabled();
  await toggle.click();
  await row.getByRole('button', { name: '立即同步' }).click();
  await expect(row.getByRole('alert')).toContainText('设备响应超时');
  await expect(row).toContainText('123.5K');
  if (dir) await page.screenshot({ path: dir + '/ssh-tray-error.png' });
  await row.getByRole('button', { name: '重试' }).click();
  await expect(row).toContainText('300.0K');
  await expect(row.getByRole('alert')).toHaveCount(0);
  await row.getByRole('button', { name: '移除' }).click();
  await row.getByRole('button', { name: '取消' }).click();
  await row.getByRole('button', { name: '移除' }).click();
  await row.getByRole('button', { name: '确认移除' }).click();
  await expect(row).toHaveCount(0);
  expect(mutations).toEqual(['POST dev-box', 'PUT dev-box', 'PUT dev-box', 'POST dev-box', 'POST dev-box', 'DELETE dev-box']);
  await input.click();
  await dialog.getByRole('option', { name: 'build-linux' }).click();
  await expect(input).toHaveValue('build-linux');
  await dialog.getByRole('button', { name: '完成' }).click();
  await expect(configure).toBeVisible();
  expect(page.context().pages()).toHaveLength(1);
  await expect(page).toHaveURL(/menubar\.html\?lang=zh-CN$/);
});

test('tray supports manual SSH addresses without config, retries and handles long device lists', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.setViewportSize({ width: 380, height: 660 });
  await mockApiRoutes(page);
  let loads = 0;
  let adds = 0;
  await page.route('**/api/settings/ssh-devices**', route => {
    const req = route.request();
    if (req.url().endsWith('/aliases')) return route.abort();
    if (req.method() === 'GET') return loads++ === 0 ? route.abort() : route.fulfill({ json: { devices: [] } });
    expect(req.postDataJSON()).toEqual({ host: 'me@workstation' });
    if (!adds++) return route.fulfill({ status: 422, json: { error: 'auth' } });
    return route.fulfill({ json: { devices: Array.from({ length: 8 }, (_, i) =>
      ({ ...device, host: i === 0 ? 'me@workstation' : 'dev-' + 'x'.repeat(65) + i })) } });
  });
  await page.goto('/menubar.html?lang=en');
  await page.getByTitle('Open settings').click();
  await page.getByRole('button', { name: 'Configure SSH devices' }).click();
  const dialog = page.getByRole('dialog', { name: 'SSH devices' });
  await dialog.getByRole('button', { name: 'Retry' }).click();
  await expect(dialog.getByText('Only local usage is included so far.')).toBeVisible();
  const input = dialog.getByRole('combobox');
  await input.fill(' me@workstation ');
  await dialog.getByRole('button', { name: 'Connect and add' }).click();
  await expect(dialog.getByRole('alert')).toContainText('SSH authentication');
  await expect(input).toHaveValue(' me@workstation ');
  if (process.env.TOKENDASH_TEST_RENDER_DIR) {
    await page.screenshot({ path: process.env.TOKENDASH_TEST_RENDER_DIR + '/ssh-tray-en.png' });
  }
  await dialog.getByRole('button', { name: 'Retry' }).click();
  await expect(dialog.getByRole('listitem')).toHaveCount(8);
  await expect(dialog.getByRole('alert')).toHaveCount(0);
  const last = dialog.getByRole('listitem').last();
  await last.scrollIntoViewIfNeeded();
  await expect(last.getByRole('switch')).toBeInViewport();
  expect(await last.evaluate(row => row.scrollWidth <= row.clientWidth)).toBe(true);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
});
