import { expect, test } from '@playwright/test';
import { mockApiRoutes } from './fixtures.js';

test('Coding Plan shows Antigravity model families and their independent quota windows', async ({ page }) => {
  await mockApiRoutes(page, { agents: ['antigravity'] });
  await page.route('**/api/quota*', route => route.fulfill({ json: {
    providers: [{
      provider: 'antigravity', displayName: 'Antigravity', planName: 'Pro',
      fetchedAt: new Date().toISOString(), freshness: 'live', status: { state: 'ok' },
      windows: [
        { id: 'gemini_5h', label: 'Gemini · 5-Hour', modelName: 'Gemini Models', usedPercent: 8.3, remainingPercent: 91.7, durationMins: 300 },
        { id: 'gemini_weekly', label: 'Gemini · Weekly', modelName: 'Gemini Models', usedPercent: 8.9, remainingPercent: 91.1, durationMins: 10080 },
        { id: 'claude_5h', label: 'Claude + GPT · 5-Hour', modelName: 'Claude + GPT', usedPercent: 0, remainingPercent: 100, durationMins: 300 },
        { id: 'claude_weekly', label: 'Claude + GPT · Weekly', modelName: 'Claude + GPT', usedPercent: 50, remainingPercent: 50, durationMins: 10080 },
      ],
    }],
  } }));
  await page.goto('/menubar.html');
  const card = page.locator('.quota-card').filter({ hasText: 'Antigravity' });
  await expect(card).toBeVisible();
  await expect(card).not.toContainText('Account quota used');
  await expect(card.locator('.quota-window-group .chip-tag')).toHaveText(['5h', 'Wk', '5h', 'Wk']);
  await expect(card.getByText('Gemini', { exact: true })).toHaveCount(0);
  await expect(card.getByText('Claude + GPT', { exact: true })).toHaveCount(1);
  await expect(card.locator('.chip-tag').filter({ hasText: /^5h$/ })).toHaveCount(2);
  await expect(card.locator('.chip-tag').filter({ hasText: /^Wk$/ })).toHaveCount(2);
  await expect(card.locator('.chip-pct')).toHaveText(['8%', '9%', '0%', '50%']);
  await expect(card).not.toContainText('1970');
});
