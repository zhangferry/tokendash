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
