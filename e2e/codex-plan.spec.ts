import { expect, test, type Locator } from '@playwright/test';
import { mockApiRoutes } from './fixtures.js';

test.use({ timezoneId: 'Asia/Shanghai' });

test('an expiry alert focuses one static row, with alert controls only in Settings', async ({ page }) => {
  const now = Date.parse('2026-12-27T21:00:00Z');
  const at = (hours: number) => new Date(now + hours * 3_600_000).toISOString();
  await page.clock.setFixedTime(now);
  await page.setViewportSize({ width: 380, height: 310 });
  await mockApiRoutes(page, { agents: ['codex'] });
  let offline = false;
  await page.route('**/api/quota*', route => offline ? route.abort() : route.fulfill({ json: { providers: [{
    provider: 'codex', displayName: 'OpenAI Codex', freshness: 'live', planName: 'Pro',
    fetchedAt: at(0), status: { state: 'ok' },
    windows: [{ id: 'weekly', label: 'Weekly', durationMins: 10080, usedPercent: 4, remainingPercent: 96, resetsAt: at(164) }],
    codexResets: {
      availableCount: 3, credits: [{ id: 'later', expiresAt: at(11) }, { id: 'credit', expiresAt: at(9) }, { id: 'unknown' }],
      announcement: { id: 'post', scheduledAt: at(2.25), sourceUrl: 'https://x.com/OpenAI/status/123' },
    },
  }] } }));
  await page.goto('/menubar.html?lang=zh-CN&codexReset=credits');
  const card = page.locator('.quota-card').filter({ hasText: 'OpenAI Codex' });
  const expiry = card.locator('.reset-info').filter({ hasText: '重置券' });
  const toggle = page.getByRole('checkbox', { name: 'Codex 重置提醒' });
  await expect(expiry).toBeInViewport();
  await expect(expiry).toHaveText('重置券今天 14:00 到期');
  await expect(expiry.locator('summary, button, a, [tabindex]')).toHaveCount(0);
  await expect(card.locator('details')).toHaveCount(0);
  await expect(page.getByText('Codex 重置券即将到期')).toHaveCount(0);
  await expect(page.getByRole('checkbox')).toHaveCount(0);
  const preview = card.locator('.upcoming');
  await expect(preview.getByRole('link', { name: '预计 2h 15m 后额外重置' })).toHaveAttribute('href', 'https://x.com/OpenAI/status/123');
  await expect(preview.getByRole('link', { name: /GPT Resets/ })).toHaveAttribute('href', 'https://gpt-resets.com/');
  await expect(preview).not.toContainText(/预告可能|预告原文|常规重置|07:15/);
  await expect(preview.locator('summary')).toHaveCount(0);
  if (process.env.TOKENDASH_TEST_RENDER_DIR) {
    await card.screenshot({ path: process.env.TOKENDASH_TEST_RENDER_DIR + '/tray.png' });
  }
  await page.getByTitle('打开设置').click();
  await expect(toggle).toBeChecked();
  await expect(page.getByRole('checkbox', { name: /^Codex / })).toHaveCount(1);
  await expect(page.getByText('有额外重置消息时提醒，错过预告时在重置后补发。重置券到期前 24 小时提醒。')).toBeVisible();
  await expect(page.getByLabel('到期提醒时间')).toHaveCount(0);
  const noticeSettings = page.locator('.card').filter({ has: toggle });
  await expect(noticeSettings.getByRole('spinbutton')).toHaveValue('80');
  if (process.env.TOKENDASH_TEST_RENDER_DIR) {
    await noticeSettings.screenshot({ path: process.env.TOKENDASH_TEST_RENDER_DIR + '/tray-settings.png' });
  }
  await toggle.uncheck();
  await page.locator('.settings-header button').click();
  await expect(card.locator('.chip-pct')).toHaveText('4%');
  await expect(card.locator('.reset-info')).toHaveCount(0);
  await page.getByTitle('打开设置').click();
  await expect(toggle).not.toBeChecked();
  await expect(noticeSettings.getByRole('spinbutton')).toHaveValue('80');
  await toggle.check();
  await page.locator('.settings-header button').click();
  await expect(expiry).toHaveText('重置券今天 14:00 到期');
  await expect(preview).toBeVisible();
  offline = true;
  await page.locator('.refresh-btn').click();
  await expect(card).toContainText('更新失败');
  await expect(card.locator('.reset-info')).toHaveCount(0);
});

test('the first live expiry replaces the previous one and disappears when none remain', async ({ page }) => {
  const now = Date.parse('2026-12-28T15:59:00Z');
  const at = (seconds: number) => new Date(now + seconds * 1000).toISOString();
  await page.clock.install({ time: now - 5_000 });
  await page.clock.pauseAt(now);
  await mockApiRoutes(page, { agents: ['codex'] });
  await page.route('**/api/quota*', route => route.fulfill({ json: { providers: [{
    provider: 'codex', displayName: 'OpenAI Codex', freshness: 'cached',
    fetchedAt: at(0), status: { state: 'ok' },
    windows: [{ id: 'weekly', label: 'Weekly', durationMins: 10080, usedPercent: 7, remainingPercent: 93, resetsAt: at(3600) }],
    codexResets: { availableCount: 3, credits: [
      { id: 'second', expiresAt: at(120) }, { id: 'first', expiresAt: at(15) }, { id: 'unknown' },
    ] },
  }] } }));
  await page.goto('/menubar.html?lang=en');
  const expiry = page.locator('.reset-info.urgent');
  await expect(expiry).toHaveText('Reset credit expires today 23:59');
  await page.clock.fastForward(15_000);
  await expect(expiry).toHaveText('Reset credit expires tomorrow 00:01');
  await page.clock.fastForward(45_000);
  await expect(expiry).toHaveText('Reset credit expires today 00:01');
  await page.clock.fastForward(60_000);
  await expect(expiry).toHaveCount(0);
});

test('the announcement counts down and disappears at its deadline without a quota update', async ({ page }) => {
  const now = Date.parse('2026-12-28T02:00:00Z');
  await page.clock.install({ time: now - 5_000 });
  await page.clock.pauseAt(now);
  await page.setViewportSize({ width: 380, height: 310 });
  await mockApiRoutes(page, { agents: ['codex'] });
  await page.route('**/api/quota*', route => route.fulfill({ json: { providers: [{
    provider: 'codex', displayName: 'OpenAI Codex', freshness: 'cached',
    fetchedAt: new Date(now).toISOString(), status: { state: 'ok' },
    windows: [{ id: 'weekly', label: 'Weekly', durationMins: 10080, usedPercent: 7, remainingPercent: 93,
      resetsAt: new Date(now + 3_600_000).toISOString() }],
    codexResets: { announcement: { id: 'post', scheduledAt: new Date(now + 90_000).toISOString(),
      sourceUrl: 'https://x.com/OpenAI/status/123' } },
  }] } }));
  await page.goto('/menubar.html?lang=en&codexReset=announcement');
  const preview = page.locator('.upcoming');
  await expect(preview).toBeInViewport();
  await expect(preview).toContainText('Extra reset in 1m');
  await page.clock.fastForward(60_000);
  await expect(preview).toContainText('Extra reset in <1m');
  await page.clock.fastForward(30_000);
  await expect(preview).toHaveCount(0);
  await expect(page.locator('.chip-reset')).toBeVisible();
});

test('notification-only hints and recoveries focus the Codex card without adding rows', async ({ page }) => {
  const now = Date.now();
  const at = (hours: number) => new Date(now + hours * 3_600_000).toISOString();
  await page.clock.setFixedTime(now);
  await page.setViewportSize({ width: 380, height: 310 });
  await mockApiRoutes(page, { agents: ['codex'] });
  await page.route('**/api/quota*', route => route.fulfill({ json: { providers: [{
    provider: 'codex', displayName: 'OpenAI Codex', freshness: 'cached',
    fetchedAt: at(0), status: { state: 'ok' },
    windows: [{ id: 'weekly', label: 'Weekly', durationMins: 10080, usedPercent: 7, remainingPercent: 93, resetsAt: at(167) }],
    codexResets: {
      recovery: { id: 'week', detectedAt: at(-1), previousUsedPercent: 85, usedPercent: 2, resetsAt: at(167) },
      watch: { id: 'hint', observedAt: at(-0.5), expiresAt: at(4) },
    },
  }] } }));
  await page.goto('/menubar.html?lang=zh-CN&codexReset=plan');
  const card = page.locator('.quota-card').filter({ hasText: 'OpenAI Codex' });
  await expect(card).toBeInViewport();
  await expect(card.locator('.reset-info')).toHaveCount(0);
  await expect(card).not.toContainText(/提前恢复|85% → 2%|可能会重置|周额度已重置/);
  await expect(card.locator('.chip-pct')).toHaveText('7%');
  if (process.env.TOKENDASH_TEST_RENDER_DIR) {
    await card.screenshot({ path: process.env.TOKENDASH_TEST_RENDER_DIR + '/tray-recovered.png' });
  }
});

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
