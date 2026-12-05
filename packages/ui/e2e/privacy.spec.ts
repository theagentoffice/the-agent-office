import { expect, test, type Page } from '@playwright/test';

const USER_ID = '3f2b8c1e-5d4a-4b7e-8c9d-1a2b3c4d5e6f';
const STORAGE_KEY = 'sb-hxqmsyucmccdohamoapl-auth-token';

async function signedIn(page: Page): Promise<void> {
  const user = { id: USER_ID, aud: 'authenticated', role: 'authenticated', email: 'qa@example.com', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' };
  const session = { access_token: 'qa-access', refresh_token: 'qa-refresh', token_type: 'bearer', expires_in: 86400, expires_at: 4102444800, user };
  await page.addInitScript(([key, value]) => localStorage.setItem(key!, value!), [STORAGE_KEY, JSON.stringify(session)]);
  const rows: Record<string, unknown> = {
    profiles: { user_id: USER_ID, username: 'qa', username_set_at: '2026-01-01T00:00:00Z' },
    onboarding_referrals: { user_id: USER_ID, source: 'other', other_text: 'qa', answered_at: '2026-01-01T00:00:00Z' },
  };
  await page.route('**://*.supabase.co/**', (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/auth/v1/user') return route.fulfill({ json: user });
    const row = rows[url.pathname.startsWith('/rest/v1/') ? url.pathname.slice('/rest/v1/'.length) : ''];
    if (!row) return route.fulfill({ json: [] });
    return route.fulfill({ json: (route.request().headers().accept ?? '').includes('vnd.pgrst.object') ? row : [row] });
  });
  await page.goto('/');
  await expect(page.locator('#signIn')).toBeHidden();
}

const openPrivacy = async (page: Page) => {
  await page.getByRole('button', { name: 'Settings' }).first().click();
  await page.getByRole('tab', { name: 'General', exact: true }).click();
  return page.locator('#privacyCard');
};

// 7e625f8a (#651): "Settings has a Share error details switch, on by default; off sends the fingerprint without the signature."
// The card says: "Saved in this browser only."
test.describe('Settings → General → Privacy', () => {
  test('Share error details is on until it is turned off', async ({ page }) => {
    await signedIn(page);
    const card = await openPrivacy(page);
    await expect(card).toContainText('Saved in this browser only.');
    await expect(card.getByRole('tab', { name: 'On', exact: true })).toHaveAttribute('aria-selected', 'true');
    await expect(card.getByRole('tab', { name: 'Off', exact: true })).toHaveAttribute('aria-selected', 'false');
  });

  test('turning it off is kept after a reload, and turning it on again is kept too', async ({ page }) => {
    await signedIn(page);
    let card = await openPrivacy(page);
    await card.getByRole('tab', { name: 'Off', exact: true }).click();
    await page.reload();
    await expect(page.locator('#signIn')).toBeHidden();
    card = await openPrivacy(page);
    await expect(card.getByRole('tab', { name: 'Off', exact: true })).toHaveAttribute('aria-selected', 'true');
    await card.getByRole('tab', { name: 'On', exact: true }).click();
    await page.reload();
    await expect(page.locator('#signIn')).toBeHidden();
    card = await openPrivacy(page);
    await expect(card.getByRole('tab', { name: 'On', exact: true })).toHaveAttribute('aria-selected', 'true');
  });
});
