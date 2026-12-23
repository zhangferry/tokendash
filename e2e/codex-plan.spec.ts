import { expect, test } from '@playwright/test';
import { mockApiRoutes } from './fixtures.js';

test.use({ timezoneId: 'Asia/Shanghai' });

test('a failed first quota request is distinct from a successful empty response', async ({ page }) => {
  await mockApiRoutes(page, { agents: ['codex'] });
  let offline = true;
  await page.route('**/api/quota*', route => offline
    ? route.fulfill({ status: 503 })
    : route.fulfill({ json: { providers: [] } }));
  await page.goto('/menubar.html?lang=zh-CN');
  const error = page.getByText('编程套餐加载失败，请刷新重试。');
  const empty = page.getByText('尚未配置编程套餐。');
  await expect(error).toBeVisible();
  await expect(empty).not.toBeVisible();
  offline = false;
  await page.locator('.refresh-btn').click();
  await expect(empty).toBeVisible();
  await expect(error).not.toBeVisible();
});

test('a previous plan without windows reports a network failure and recovers', async ({ page }) => {
  await mockApiRoutes(page, { agents: ['codex'] });
  let offline = false;
  await page.route('**/api/quota*', route => offline ? route.abort() : route.fulfill({ json: { providers: [{
    provider: 'codex', displayName: 'OpenAI Codex', freshness: 'live',
    fetchedAt: '2026-12-22T12:00:00Z', status: { state: 'ok' }, windows: [],
  }] } }));
  await page.goto('/menubar.html?lang=en');
  const card = page.locator('.quota-card').filter({ hasText: 'OpenAI Codex' });
  const refresh = page.locator('.refresh-btn');
  await expect(card).toContainText('No active limits reported.');
  offline = true;
  await refresh.click();
  await expect(card).toContainText('Could not load coding plans. Refresh to retry.');
  await expect(card).not.toContainText('Last updated');
  offline = false;
  await refresh.click();
  await expect(card).toContainText('No active limits reported.');
  await expect(card).not.toContainText('Could not load coding plans.');
});

test('Codex retains the last successful limits visibly until a refresh succeeds', async ({ page }) => {
  await mockApiRoutes(page, { agents: ['codex'] });
  let mode: 'cached' | 'stale' | 'offline' | 'live' = 'cached';
  await page.route('**/api/quota*', route => {
    if (mode === 'offline') return route.fulfill({ status: 503 });
    const usedPercent = mode === 'live' ? 40 : 33;
    return route.fulfill({ json: { providers: [{
      provider: 'codex', displayName: 'OpenAI Codex', freshness: mode,
      fetchedAt: mode === 'live' ? '2026-12-22T12:00:00Z' : '2026-12-22T08:45:00.000Z',
      status: { state: mode === 'stale' ? 'upstream_unavailable' : 'ok' },
      windows: [{ id: 'weekly', label: 'Weekly', usedPercent, remainingPercent: 100 - usedPercent }],
    }] } });
  });
  await page.goto('/menubar.html?lang=zh-CN');
  const card = page.locator('.quota-card').filter({ hasText: 'OpenAI Codex' });
  const refresh = page.locator('.refresh-btn');
  await expect(card.locator('.chip-pct')).toHaveText('33%');
  await expect(card).not.toContainText('更新失败');
  mode = 'stale';
  await refresh.click();
  await expect(card).toContainText(/更新失败.*上次成功更新.*16:45/);
  await expect(card.locator('.chip-pct')).toHaveText('33%');
  mode = 'live';
  await refresh.click();
  await expect(card.locator('.chip-pct')).toHaveText('40%');
  await expect(card).not.toContainText('更新失败');
  mode = 'offline';
  await refresh.click();
  await expect(card).toContainText(/更新失败.*20:00/);
  await expect(card.locator('.chip-pct')).toHaveText('40%');
});
