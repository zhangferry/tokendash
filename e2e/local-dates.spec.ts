import { expect, test } from '@playwright/test';
import { generateBlocksResponse, generateDailyResponse, mockApiRoutes } from './fixtures.js';

test.use({ timezoneId: 'America/Los_Angeles', locale: 'en-US' });

test('daily totals and hourly activity use the same local day after spring DST', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-03-09T07:30:00Z'));
  await mockApiRoutes(page, { agents: ['codex'] });
  const daily = generateDailyResponse('codex');
  daily.daily = ['2026-03-02', '2026-03-03', '2026-03-08', '2026-03-09', '2026-03-10']
    .map((date, i) => ({ ...daily.daily[i], date, totalTokens: 100 + i }));
  await page.route('**/api/daily*', route => route.fulfill({ json: daily }));
  const sample = generateBlocksResponse('codex').blocks[0];
  const blocks = [
    { ...sample, startTime: '2026-03-09T06:00:00Z', totalTokens: 41 },
    { ...sample, startTime: '2026-03-09T00:00:00', totalTokens: 103 },
  ];
  await page.route('**/api/blocks*', route => route.fulfill({ json: { blocks } }));
  await page.goto('/');
  await page.getByRole('button', { name: 'Today', exact: true }).click();
  const rows = page.locator('table tbody tr');
  await expect(rows).toHaveCount(1);
  await expect(rows.getByRole('cell', { name: 'Mar 9', exact: true })).toBeVisible();
  await expect(rows.getByRole('cell', { name: '103', exact: true })).toBeVisible();
  await expect(page.getByText('0:00 - 103 tokens', { exact: true })).toHaveCount(1);
  await expect(page.getByText('23:00 - 41 tokens', { exact: true })).toHaveCount(0);

  await page.getByRole('button', { name: '7D', exact: true }).click();
  await expect(rows.locator('td:first-child')).toHaveText(['Mar 9', 'Mar 8', 'Mar 3']);
});
