import { expect, test, type Page } from '@playwright/test';
import { mockApiRoutes } from './fixtures.js';

// Language is an explicit dashboard choice persisted under `dashboard_language`
// (see src/client/i18n/index.ts). Currency follows the language until the user
// picks one: zh-CN → CNY (¥), en → USD ($).

async function openDashboardIn(page: Page, language: 'en' | 'zh-CN') {
  await page.addInitScript(value => window.localStorage.setItem('dashboard_language', JSON.stringify(value)), language);
  await mockApiRoutes(page);
  await page.goto('/', { waitUntil: 'domcontentloaded' });
}

// The cost-savings card: `<span>label</span><span>¥0.00</span>`.
const savingsCard = (page: Page, label: string) =>
  page.getByText(label, { exact: true }).locator('xpath=following-sibling::span');

test('Simplified Chinese renders translated labels with CNY costs', async ({ page }) => {
  await openDashboardIn(page, 'zh-CN');
  await expect(page.getByText('总 Tokens', { exact: true }).first()).toBeVisible();
  await expect(page.getByText('时间范围', { exact: true })).toBeVisible();
  await expect(page.getByText('模型趋势', { exact: true })).toBeVisible();
  // Icon-only refresh button: its accessible name comes from the translated `title`.
  await expect(page.getByRole('button', { name: /刷新/ })).toBeVisible();
  await expect(savingsCard(page, '预估节省费用')).toContainText('¥');
  await expect(savingsCard(page, '预估节省费用')).not.toContainText('$');
  await expect(page.getByText('Total tokens', { exact: true })).toHaveCount(0);
});

test('English keeps the original labels with USD costs', async ({ page }) => {
  await openDashboardIn(page, 'en');
  await expect(page.getByText('Total tokens', { exact: true }).first()).toBeVisible();
  await expect(page.getByText('Time range', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: /Refresh data/ })).toBeVisible();
  await expect(savingsCard(page, 'Est. Cost Saved')).toContainText('$');
  await expect(savingsCard(page, 'Est. Cost Saved')).not.toContainText('¥');
});
