import { expect, test, type Locator } from '@playwright/test';
import { mockApiRoutes } from './fixtures.js';

test.use({ timezoneId: 'Asia/Shanghai' });

// Each pair is the stripe's actual start and end as a percentage of the track.
function stripeBounds(stripes: Locator) {
  return stripes.evaluateAll(nodes => nodes.map(node => {
    // A refresh can detach a stripe between the locator lookup and this poll.
    if (!node.isConnected || !node.parentElement) return [];
    const track = node.parentElement.getBoundingClientRect();
    const bar = node.getBoundingClientRect();
    return [bar.left, bar.right].map(x => Math.round((x - track.left) / track.width * 1000) / 10);
  }));
}

test('reopening the menu updates the pace of unchanged cached 5h and weekly limits', async ({ page }) => {
  await page.addInitScript(() => {
    Object.assign(window, { __TAURI__: {
      core: { invoke: async (name: string) => name === 'get_desktop_settings'
        ? { hourlyRange: '1d', appearance: 'system', language: 'en' } : '' },
      event: { listen: async (name: string, receive: (event: { payload: boolean }) => void) => {
        window.addEventListener(name, event => receive({ payload: (event as CustomEvent).detail }));
      } },
    } });
  });
  const visible = (value: boolean) => page.evaluate(show => {
    window.dispatchEvent(new CustomEvent('popover-visibility', { detail: show }));
  }, value);
  const now = Date.now();
  const resetsAt = new Date(now + 3 * 3_600_000).toISOString();
  await page.clock.setFixedTime(now);
  await mockApiRoutes(page, { agents: ['codex'] });
  await page.route('**/api/quota*', route => route.fulfill({ json: { providers: [{
    provider: 'codex', displayName: 'OpenAI Codex', freshness: 'cached',
    fetchedAt: new Date(now).toISOString(), status: { state: 'ok' },
    windows: [
      { id: '5h', label: '5-Hour', durationMins: 300, usedPercent: 50, remainingPercent: 50, resetsAt },
      { id: 'weekly', label: 'Weekly', durationMins: 10080, usedPercent: 1, remainingPercent: 99, resetsAt },
    ],
  }] } }));
  await page.goto('/menubar.html?lang=en');
  const stripes = page.locator('.chip-pace');
  await expect(stripes).toHaveCount(1);
  await visible(false);
  await page.clock.setFixedTime(now + 2 * 3_600_000);
  await visible(true);
  await expect.poll(() => stripeBounds(stripes)).toEqual([[50, 80], [1, 99.4]]);
});

test('GLM can spend part or all of an idle 5h window within its weekly pace', async ({ page }) => {
  const now = Date.now();
  await page.clock.setFixedTime(now);
  await mockApiRoutes(page, { agents: ['codex'] });
  let weeklyUsed = 40;
  await page.route('**/api/quota*', route => route.fulfill({ json: { providers: [{
    provider: 'glm', displayName: 'GLM Coding Plan', planName: 'Pro', freshness: 'live',
    fetchedAt: new Date(now).toISOString(), status: { state: 'ok' },
    windows: [
      { id: 'glm_5h', label: '5-Hour Window', durationMins: 300, usedPercent: 0, remainingPercent: 100, limit: 12_000 },
      { id: 'glm_weekly', label: 'Weekly', durationMins: 10080, usedPercent: weeklyUsed,
        remainingPercent: 100 - weeklyUsed, limit: 60_000, resetsAt: new Date(now + 84 * 3_600_000).toISOString() },
    ],
  }] } }));
  await page.goto('/menubar.html?lang=en');
  const stripes = page.locator('.chip-pace');
  await expect.poll(() => stripeBounds(stripes)).toEqual([[0, 50], [40, 50]]);
  weeklyUsed = 20;
  await page.locator('.refresh-btn').click();
  await expect.poll(() => stripeBounds(stripes)).toEqual([[0, 100], [20, 50]]);
  weeklyUsed = 55;
  await page.locator('.refresh-btn').click();
  await expect(stripes).toHaveCount(0);
});

test('Antigravity uses each model group’s own weekly balance and estimated ratio', async ({ page }) => {
  const now = Date.now();
  await page.clock.setFixedTime(now);
  await mockApiRoutes(page, { agents: ['codex'] });
  const pair = (modelName: string, weeklyUsed: number, estimatedWeeklyToFiveHourRatio?: number) => [
    { id: `${modelName}_5h`, label: `${modelName} · 5-Hour`, modelName, durationMins: 300, usedPercent: 40,
      remainingPercent: 60, resetsAt: new Date(now + 2 * 3_600_000).toISOString(), estimatedWeeklyToFiveHourRatio },
    { id: `${modelName}_weekly`, label: `${modelName} · Weekly`, modelName, durationMins: 10080, usedPercent: weeklyUsed,
      remainingPercent: 100 - weeklyUsed, resetsAt: new Date(now + 84 * 3_600_000).toISOString() },
  ];
  let windows = [...pair('Gemini Models', 40, 5), ...pair('Claude and GPT models', 45, 3)];
  await page.route('**/api/quota*', route => route.fulfill({ json: { providers: [{
    provider: 'antigravity', displayName: 'Antigravity', freshness: 'live',
    fetchedAt: new Date(now).toISOString(), status: { state: 'ok' }, windows,
  }] } }));
  await page.goto('/menubar.html?lang=en');
  const stripes = page.locator('.chip-pace');
  await expect.poll(() => stripeBounds(stripes)).toEqual([[40, 90], [40, 50], [40, 55], [45, 50]]);

  // With no estimate, only Gemini can fall back to its clock. Claude has hit its weekly pace.
  windows = [...pair('Gemini Models', 40), ...pair('Claude and GPT models', 50)];
  await page.locator('.refresh-btn').click();
  await expect(stripes).toHaveCount(2);
  await expect.poll(() => stripeBounds(stripes)).toEqual([[40, 60], [40, 50]]);
});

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
      windows: [{ id: 'weekly', label: 'Weekly', usedPercent, remainingPercent: 100 - usedPercent,
        resetsAt: new Date(Date.now() + 2 * 3_600_000).toISOString() }],
    }] } });
  });
  await page.goto('/menubar.html?lang=zh-CN');
  const card = page.locator('.quota-card').filter({ hasText: 'OpenAI Codex' });
  const refresh = page.locator('.refresh-btn');
  await expect(card.locator('.chip-pct')).toHaveText('33%');
  const pace = card.locator('.chip-pace');
  await expect(pace).toBeVisible();
  await expect(card).not.toContainText('更新失败');
  mode = 'stale';
  await refresh.click();
  await expect(card).toContainText(/更新失败.*上次成功更新.*16:45/);
  await expect(card.locator('.chip-pct')).toHaveText('33%');
  await expect(pace).toHaveCount(0);
  mode = 'live';
  await refresh.click();
  await expect(card.locator('.chip-pct')).toHaveText('40%');
  await expect(pace).toBeVisible();
  await expect(card).not.toContainText('更新失败');
  mode = 'offline';
  await refresh.click();
  await expect(card).toContainText(/更新失败.*20:00/);
  await expect(card.locator('.chip-pct')).toHaveText('40%');
  await expect(pace).toHaveCount(0);
});
