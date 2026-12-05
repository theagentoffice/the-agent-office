import { expect, test, type Page } from '@playwright/test';

const USER_ID = '3f2b8c1e-5d4a-4b7e-8c9d-1a2b3c4d5e6f';
const STORAGE_KEY = 'sb-hxqmsyucmccdohamoapl-auth-token';
const CARDS = ['#ticketsFromCard', '#remoteCard', '#slackCard', '#figmaCard'];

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

const tab = (page: Page, name: string) => page.getByRole('tab', { name, exact: true });

async function expectConnectors(page: Page): Promise<void> {
  await expect(tab(page, 'Connectors')).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#settingsSub')).toHaveText('Ticket sources, Slack, Figma and your phone, connected to the office');
  for (const card of CARDS) await expect(page.locator(card)).toBeVisible();
}

test.describe('Settings → Connectors (issue #580)', () => {
  test.beforeEach(async ({ page }) => {
    await signedIn(page);
  });

  test('the Connectors tab sits after Agents and shows Tickets from, Remote control, Slack and Figma', async ({ page }) => {
    await page.getByRole('button', { name: 'Settings' }).first().click();
    const names = await page.getByRole('tablist', { name: 'Settings sections' }).getByRole('tab').allTextContents();
    expect(names.indexOf('Connectors')).toBe(names.indexOf('Agents') + 1);
    await tab(page, 'Connectors').click();
    await expectConnectors(page);
    await expect(page.locator('#ticketsFromCard')).toContainText('Tickets from');
    await expect(page.locator('.settings-list > :first-child')).toHaveAttribute('id', 'ticketsFromCard');
    await expect(page.locator('#remoteCard')).toContainText('Remote control');
    await expect(page.locator('#remoteCard').getByRole('link', { name: 'iPhone app' })).toHaveAttribute('href', 'https://apps.apple.com/us/app/the-agent-office/id6838154629');
    await expect(page.locator('#slackCard')).toContainText('Slack');
    await expect(page.locator('#figmaCard')).toContainText('Figma');
  });

  test('General and Agents no longer show Remote control, Slack or Figma', async ({ page }) => {
    await page.getByRole('button', { name: 'Settings' }).first().click();
    for (const [name, loaded] of [['General', '#accountCard'], ['Agents', '#runnersCard']]) {
      await tab(page, name).click();
      await expect(page.locator(loaded)).toBeVisible();
      for (const card of CARDS) await expect(page.locator(card)).toHaveCount(0);
    }
  });

  test('the Connectors tab can be reached and opened with the keyboard', async ({ page }) => {
    await page.getByRole('button', { name: 'Settings' }).first().click();
    await tab(page, 'Agents').focus();
    await page.keyboard.press('Tab');
    await expect(tab(page, 'Connectors')).toBeFocused();
    await page.keyboard.press('Enter');
    await expectConnectors(page);
  });

  test('the phone dot in the top bar opens Connectors on the Remote control card', async ({ page }) => {
    await page.locator('#phoneBtn').click();
    await expectConnectors(page);
    await expect(page.locator('#remoteCard')).toHaveClass(/settings-focus/);
  });

  test('works at phone width', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole('button', { name: 'Settings' }).first().click();
    await tab(page, 'Connectors').click();
    await expectConnectors(page);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });
});
