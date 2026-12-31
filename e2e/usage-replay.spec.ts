import { expect, test } from '@playwright/test';
import { generateDailyResponse, generateSessionDetail, mockApiRoutes } from './fixtures.js';

test('a trend bar opens that date and the chosen hour links to the right local task', async ({ page }) => {
  await mockApiRoutes(page, { agents: ['codex'] });
  const detail = generateSessionDetail('codex', 'ses_codex_0000');
  const second = detail.events.find(event => event.id === 'user-2')!;
  const firstCallAt = new Date(Date.parse(second.timestamp) + 1000).toISOString();
  detail.events.splice(detail.events.indexOf(second) + 1, 0, {
    ...detail.events.find(event => event.type === 'llm_call')!, id: 'llm-2', timestamp: firstCallAt,
  });
  await page.route('**/api/sessions/**', route => route.fulfill({ json: detail }));
  const requests: URLSearchParams[] = [];
  await page.route('**/api/usage-replay*', route => {
    const params = new URL(route.request().url()).searchParams;
    requests.push(params);
    return route.fulfill({ json: {
      devices: [
        { host: '', hours: [{ hour: 0, tokens: 40, cost: 1 }, { hour: 14, tokens: 100, cost: 2 }] },
        { host: 'studio', lastSync: '2026-11-02T00:00:00Z', error: 'sync_failed', hours: [{ hour: 14, tokens: 50, cost: 3 }] },
      ],
      sessions: [{ session: detail.session, calls: 1, tokens: 80, cost: 1, models: ['gpt-5'], firstCallAt }],
    } });
  });
  await page.goto('/?lang=en');
  // Project distribution can render first. Only trend bars open replay.
  const firstBar = page.locator('.recharts-bar-rectangle path[cursor="pointer"]').first();
  await expect(firstBar).toBeVisible();
  expect(requests).toHaveLength(0);
  await firstBar.click();
  const replay = page.getByRole('dialog', { name: 'Usage replay' });
  await expect(replay.getByText('studio')).toBeVisible();
  await expect(replay.getByText('Last sync failed')).toBeVisible();
  expect(requests[0].get('date')).toBe(generateDailyResponse('codex').daily.at(-30)?.date);
  expect(requests[0].has('hour')).toBe(false);
  await replay.getByRole('button', { name: 'Peak at 14:00' }).click();
  await expect(replay.getByText('80% of local')).toBeVisible();
  expect(requests.at(-1)?.get('hour')).toBe('14');
  const row = replay.getByRole('button', { name: /Session task 1/ });
  await row.click();
  await expect(page.locator('[data-od-id="task-input"]').getByText('Input · Task 2', { exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(row).toBeFocused();
  await expect(replay.getByText('14:00 – 15:00')).toBeVisible();
  await replay.getByRole('button', { name: 'Show full day' }).click();
  await expect(replay.getByText('Full day')).toBeVisible();
  await replay.locator('[data-hour="0"]').click();
  await expect.poll(() => requests.at(-1)?.get('hour')).toBe('0');
  await page.keyboard.press('Escape');
  await expect(replay).not.toBeVisible();
});

test('cost replay can retry and shows remote-only usage on a narrow screen', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => localStorage.setItem('dashboard_metric', JSON.stringify('usd')));
  await mockApiRoutes(page, { agents: ['claude'] });
  let attempts = 0;
  await page.route('**/api/usage-replay*', route => {
    expect(new URL(route.request().url()).searchParams.get('metric')).toBe('cost');
    if (!attempts++) return route.fulfill({ status: 500, json: { error: 'unavailable' } });
    return route.fulfill({ json: {
      devices: [{ host: 'studio', hours: [{ hour: 12, tokens: 10, cost: 8 }] }], sessions: [],
    } });
  });
  await page.goto('/?lang=zh-CN');
  await page.getByRole('button', { name: '用量回放' }).click();
  const replay = page.getByRole('dialog', { name: '用量回放' });
  await replay.getByRole('button', { name: '重试' }).click();
  await expect(replay.getByText('这个时段没有本机会话。')).toBeVisible();
  await expect(replay.getByText('本机会话 · 费用排名')).toBeVisible();
  await expect(replay.locator('[data-session]')).toHaveCount(0);
  expect(await replay.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
});
