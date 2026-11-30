import { expect, test } from '@playwright/test';
import { generateDailyResponse, mockApiRoutes } from './fixtures.js';
import { formatTokens } from '../src/client/utils/formatters.js';

test('Antigravity exposes token filters and hides unsupported session and tool analytics', async ({ page }) => {
  await mockApiRoutes(page, { agents: ['antigravity'] });
  // A session selection persisted while viewing another agent must not hide usage.
  await page.addInitScript(() => localStorage.setItem('dashboard_metric', JSON.stringify('sessions')));
  await page.goto('/');
  await expect(page.locator('button[aria-haspopup="menu"]')).toContainText('Antigravity');
  await expect(page.locator('span:text-is("Total tokens")')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sessions', exact: true })).toHaveCount(0);
  await expect(page.getByText('Session analytics', { exact: true })).toHaveCount(0);
  await expect(page.getByText('Tool call distribution', { exact: true })).toHaveCount(0);
  await expect(page.getByText('Model trend', { exact: true })).toBeVisible();
  const project = page.locator('select').first();
  await expect(project.locator('option')).toHaveCount(3);
  await project.selectOption('/Users/test/antigravity-project');
  await expect(page.locator('span:text-is("Total tokens")')).toBeVisible();
  await project.selectOption('');
  await page.getByRole('button', { name: 'Today', exact: true }).click();
  const expected = generateDailyResponse('antigravity').daily.at(-1)!.totalTokens;
  const totalCard = page.locator('div:has(> span:text-is("Total tokens"))').first();
  await expect(totalCard.locator('span').nth(1)).toHaveText(formatTokens(expected));
  await page.getByRole('button', { name: 'Cost', exact: true }).click();
  // Every model has a price (list or gpt-6.1-sol fallback), so cost is always a figure — never a "partial estimate" warning.
  await expect(page.getByRole('status').filter({ hasText: /model prices are unavailable|Totals are incomplete/i })).toHaveCount(0);
  await expect(page.getByText(/partial estimate/i)).toHaveCount(0);
  await expect(page.locator('div:has(> span:text-is("Total cost"))').first().locator('span').nth(1)).toHaveText(/^\$[\d.,]+/);
});

test('All Agents includes Antigravity token usage', async ({ page }) => {
  await mockApiRoutes(page, { agents: ['claude', 'antigravity'] });
  await page.goto('/');
  await expect(page.locator('span:text-is("Total tokens")')).toBeVisible();
  await page.getByRole('button', { name: 'Today', exact: true }).click();
  await page.locator('button[aria-haspopup="menu"]').click();
  await expect(page.getByRole('menuitemradio', { name: 'Antigravity', exact: true })).toBeVisible();
  await page.getByRole('menuitemradio', { name: 'All Agents' }).click();
  const expected = generateDailyResponse('claude').daily.at(-1)!.totalTokens
    + generateDailyResponse('antigravity').daily.at(-1)!.totalTokens;
  const totalCard = page.locator('div:has(> span:text-is("Total tokens"))').first();
  await expect(totalCard.locator('span').nth(1)).toHaveText(formatTokens(expected));
});

test('Antigravity shows legacy coverage gaps as notes without flagging totals as broken', async ({ page }) => {
  await mockApiRoutes(page, { agents: ['antigravity'] });
  await page.route('**/api/daily*', route => route.fulfill({
    json: {
      ...generateDailyResponse('antigravity'),
      coverageNotes: ['4 legacy .pb conversations are not readable offline.'],
    },
  }));
  await page.goto('/');
  await expect(page.locator('span:text-is("Total tokens")')).toBeVisible();
  // Coverage gaps stay out of the product UI; they must not surface as a warning or an explanatory note.
  await expect(page.getByText(/not readable offline/i)).toHaveCount(0);
  await expect(page.getByRole('status').filter({ hasText: 'Totals are incomplete' })).toHaveCount(0);
});

test('All Agents retains healthy usage when Antigravity fails', async ({ page }) => {
  await mockApiRoutes(page, { agents: ['claude', 'antigravity'], failedAgent: 'antigravity' });
  await page.goto('/');
  await expect(page.locator('span:text-is("Total tokens")')).toBeVisible();
  await page.locator('button[aria-haspopup="menu"]').click();
  await page.getByRole('menuitemradio', { name: 'All Agents' }).click();
  await expect(page.locator('span:text-is("Total tokens")')).toBeVisible();
  await expect(page.getByRole('status').filter({ hasText: 'Totals are incomplete' })).toContainText('Antigravity');
});

test('failed Antigravity refresh retains its last successful totals', async ({ page }) => {
  await mockApiRoutes(page, { agents: ['antigravity'] });
  await page.goto('/');
  await expect(page.locator('button[aria-haspopup="menu"]')).toContainText('Antigravity');
  const totalCard = page.locator('div:has(> span:text-is("Total tokens"))').first();
  await expect(totalCard).toBeVisible();
  const previousTotal = await totalCard.locator('span').nth(1).innerText();
  await page.route('**/api/daily*', route => route.fulfill({
    status: 502,
    json: { error: 'Antigravity database could not be read' },
  }));
  await page.getByRole('button', { name: /Refresh data/ }).click();
  await expect(page.getByRole('alert')).toContainText('Totals retain the last successful data');
  await expect(totalCard.locator('span').nth(1)).toHaveText(previousTotal);
});
