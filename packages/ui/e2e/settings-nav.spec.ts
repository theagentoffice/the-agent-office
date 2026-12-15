import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const HOME = process.env.AGENT_OFFICE_E2E_HOME!;
const USER_ID = '3f2b8c1e-5d4a-4b7e-8c9d-1a2b3c4d5e6f';
const STORAGE_KEY = 'sb-hxqmsyucmccdohamoapl-auth-token';
const SECTIONS = ['General', 'Instructions', 'Toolkit', 'Agents', 'Connectors', 'Repos', 'Saved logins', 'Memory', 'Shortcuts', 'Perks', 'Profile'];

const api = (path: string, init: RequestInit = {}) =>
  fetch(`http://127.0.0.1:${process.env.AGENT_OFFICE_E2E_PORT}${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', 'x-agent-office-token': readFileSync(join(HOME, 'session-token'), 'utf8').trim() },
  });

const resetHouseRules = () => api('/api/settings/worker-instructions/houseRules', { method: 'PUT', body: JSON.stringify({ text: '' }) });

test.beforeAll(async () => {
  await api('/api/account', { method: 'POST', body: JSON.stringify({ userId: USER_ID }) });
});

async function signedIn(page: Page): Promise<void> {
  const user = { id: USER_ID, aud: 'authenticated', role: 'authenticated', email: 'qa@example.com', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' };
  const session = { access_token: 'qa-access', refresh_token: 'qa-refresh', token_type: 'bearer', expires_in: 86400, expires_at: 4102444800, user };
  await page.addInitScript(([key, value]) => localStorage.setItem(key, value), [STORAGE_KEY, JSON.stringify(session)]);
  const rows: Record<string, unknown> = {
    profiles: { user_id: USER_ID, username: 'qa', username_set_at: '2026-01-01T00:00:00Z' },
    onboarding_referrals: { user_id: USER_ID, source: 'other', other_text: 'qa', answered_at: '2026-01-01T00:00:00Z' },
  };
  await page.route('**://*.supabase.co/**', (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/auth/v1/user') return route.fulfill({ json: user });
    const table = url.pathname.startsWith('/rest/v1/') ? url.pathname.slice('/rest/v1/'.length) : '';
    const row = rows[table];
    if (!row) return route.fulfill({ json: [] });
    const one = (route.request().headers().accept ?? '').includes('vnd.pgrst.object');
    return route.fulfill({ json: one ? row : [row] });
  });
  await page.goto('/');
  await expect(page.locator('#signIn')).toBeHidden();
}

const nav = (page: Page) => page.getByRole('tablist', { name: 'Settings sections' });
const tab = (page: Page, name: string) => nav(page).getByRole('tab', { name, exact: true });
const openSettings = (page: Page) => page.getByRole('button', { name: 'Settings' }).first().click();

test.describe('Settings left nav', () => {
  test.beforeEach(async ({ page }) => {
    await resetHouseRules();
    await signedIn(page);
    await openSettings(page);
  });

  test.afterAll(async () => {
    await resetHouseRules();
  });

  test('lists every section in one column to the left of the content', async ({ page }) => {
    await expect(nav(page)).toHaveAttribute('aria-orientation', 'vertical');
    await expect(nav(page).getByRole('tab')).toHaveText(SECTIONS);
    const general = (await tab(page, 'General').boundingBox())!;
    const profile = (await tab(page, 'Profile').boundingBox())!;
    const body = (await page.locator('#settingsBody').boundingBox())!;
    expect(profile.x).toBe(general.x);
    expect(profile.y).toBeGreaterThan(general.y);
    expect(general.x + general.width).toBeLessThanOrEqual(body.x);
  });

  test('Instructions shows the Worker instructions card, and General no longer does', async ({ page }) => {
    await expect(page.locator('#accountCard')).toBeVisible();
    await expect(page.locator('#workerInstructionsCard')).toHaveCount(0);
    await tab(page, 'Instructions').click();
    await expect(tab(page, 'Instructions')).toHaveAttribute('aria-selected', 'true');
    await expect(tab(page, 'General')).toHaveAttribute('aria-selected', 'false');
    await expect(page.locator('#settingsSub')).toHaveText('What every new worker is told before it starts');
    await expect(page.locator('#workerInstructionsCard')).toBeVisible();
    await expect(page.locator('#accountCard')).toHaveCount(0);
  });

  test('a saved instruction is still there after Settings is closed and opened again', async ({ page }) => {
    await tab(page, 'Instructions').click();
    const text = page.getByRole('textbox', { name: 'House rules', exact: true });
    await text.fill('Always write tests first.');
    await page.locator('.setting-text', { has: text }).getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.locator('#workerInstructionsCard')).toContainText('Saved. The next worker you hire gets it.');

    await page.locator('#closeSettings').click();
    await openSettings(page);
    await expect(tab(page, 'Instructions')).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('textbox', { name: 'House rules', exact: true })).toHaveValue('Always write tests first.');
  });

  test('the office://settings/worker-instructions link opens the Instructions section', async ({ page }) => {
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('open-setting', { detail: 'worker-instructions' })));
    await expect(tab(page, 'Instructions')).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('#workerInstructionsCard')).toHaveClass(/settings-focus/);
  });

  test('the arrow keys move between sections and Enter opens one', async ({ page }) => {
    await tab(page, 'General').focus();
    await page.keyboard.press('ArrowDown');
    await expect(tab(page, 'Instructions')).toBeFocused();
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('ArrowUp');
    await expect(tab(page, 'Profile')).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect(page.locator('#workerInstructionsCard')).toBeVisible();
  });

  test('at 375px wide nothing scrolls sideways and every section can be opened', async ({ page }) => {
    // Eleven sections at about 2.5s a click used 27s of the default 30s alone, and went over in a full run.
    test.setTimeout(90_000);
    await page.setViewportSize({ width: 375, height: 812 });
    for (const name of SECTIONS) {
      await tab(page, name).click();
      await expect(tab(page, name)).toHaveAttribute('aria-selected', 'true');
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    }
  });
});
