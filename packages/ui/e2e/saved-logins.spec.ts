import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const HOME = process.env.AGENT_OFFICE_E2E_HOME!;
const BASE = `http://127.0.0.1:${process.env.AGENT_OFFICE_E2E_PORT}`;
const USER_ID = '3f2b8c1e-5d4a-4b7e-8c9d-1a2b3c4d5e6f';
const STORAGE_KEY = 'sb-hxqmsyucmccdohamoapl-auth-token';

type Login = { repo: string; origin: string; username: string };

const call = async (method: string, path: string, body?: unknown, token = readFileSync(join(HOME, 'session-token'), 'utf8').trim()) => {
  const response = await fetch(`${BASE}${path}`, {
    method,
    headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), 'x-agent-office-token': token },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json().catch(() => ({}))) as { error?: string } };
};

// What the office holds is behind the computer's keychain, which a test run has no use of, so the page is given the
// logins it asks for and the test reads what the page sends back.
async function openSavedLogins(page: Page, logins: Login[], unavailable?: { reason?: string }): Promise<{ patched: Record<string, unknown>[]; deleted: string[] }> {
  const held = [...logins];
  const patched: Record<string, unknown>[] = [];
  const deleted: string[] = [];
  const user = { id: USER_ID, aud: 'authenticated', role: 'authenticated', email: 'qa@example.com', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' };
  const session = { access_token: 'qa-access', refresh_token: 'qa-refresh', token_type: 'bearer', expires_in: 86400, expires_at: 4102444800, user };
  await page.addInitScript(([key, value]) => localStorage.setItem(key, value!), [STORAGE_KEY, JSON.stringify(session)]);
  const rows: Record<string, unknown> = {
    profiles: { user_id: USER_ID, username: 'qa', username_set_at: '2026-01-01T00:00:00Z' },
    onboarding_referrals: { user_id: USER_ID, source: 'other', other_text: 'qa', answered_at: '2026-01-01T00:00:00Z' },
  };
  await page.route('**://*.supabase.co/**', (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/auth/v1/user') return route.fulfill({ json: user });
    const one = rows[url.pathname.startsWith('/rest/v1/') ? url.pathname.slice('/rest/v1/'.length) : ''];
    if (!one) return route.fulfill({ json: [] });
    return route.fulfill({ json: (route.request().headers().accept ?? '').includes('vnd.pgrst.object') ? one : [one] });
  });
  await page.route(/\/api\/logins(\?|$)/, (route) => {
    const request = route.request();
    if (request.method() === 'PATCH') {
      const change = request.postDataJSON() as { repo: string; origin: string; site: string; username: string; password: string };
      patched.push(change);
      const at = held.findIndex((l) => l.repo === change.repo && l.origin === change.origin);
      held[at] = { repo: change.repo, origin: new URL(change.site).origin, username: change.username };
    } else if (request.method() === 'DELETE') {
      const url = new URL(request.url());
      deleted.push(`${url.searchParams.get('repo')} ${url.searchParams.get('origin')}`);
      const at = held.findIndex((l) => l.repo === url.searchParams.get('repo') && l.origin === url.searchParams.get('origin'));
      held.splice(at, 1);
    }
    return route.fulfill({ json: unavailable ? { available: false, ...unavailable, logins: [] } : { available: true, logins: held } });
  });
  await page.goto('/');
  await expect(page.locator('#signIn')).toBeHidden();
  await page.getByRole('button', { name: 'Settings' }).first().click();
  await page.getByRole('tablist', { name: 'Settings sections' }).getByRole('tab', { name: 'Saved logins', exact: true }).click();
  return { patched, deleted };
}

const card = (page: Page) => page.locator('#savedLoginsCard');
const row = (page: Page, host: string) => card(page).locator('.secret-row', { hasText: host });

const SHOP = { repo: '/work/shop-app', origin: 'https://shop.example.com', username: 'ana@example.com' };
const ADMIN = { repo: '/work/shop-app', origin: 'https://admin.example.com', username: 'root' };
const BLOG = { repo: '/work/blog', origin: 'https://blog.example.com', username: 'writer' };

test.describe('Settings > Saved logins', () => {
  test('with nothing saved says "No logins saved yet. Sign in to your app in Preview and choose Save."', async ({ page }) => {
    await openSavedLogins(page, []);
    await expect(page.locator('#settingsSub')).toHaveText('Logins saved from Preview, for every repo');
    await expect(card(page)).toContainText('Logins saved from Preview, for each repo.');
    await expect(card(page).locator('.secret-none')).toHaveText('No logins saved yet. Sign in to your app in Preview and choose Save.');
    await expect(card(page).locator('.secret-row')).toHaveCount(0);
  });

  test('lists the logins "for each repo" under the repo\'s name, with the site and user, and never shows a password', async ({ page }) => {
    await openSavedLogins(page, [SHOP, ADMIN, BLOG]);
    await expect(card(page).locator('.secret-heading')).toHaveText(['shop-app', 'blog']);
    await expect(card(page).locator('.secret-none')).toHaveCount(0);
    await expect(row(page, 'shop.example.com')).toContainText('ana@example.com');
    await expect(row(page, 'admin.example.com')).toContainText('root');
    await expect(row(page, 'blog.example.com')).toContainText('writer');
    // "Passwords stay on this computer, locked with its keychain, and are never shown."
    await expect(card(page).locator('.secret-dots')).toHaveText(['••••••', '••••••', '••••••']);
    await expect(card(page).locator('input')).toHaveCount(0);
  });

  test('Edit opens Site, Username and "New password, blank keeps the saved one"; Cancel puts the row back and sends nothing', async ({ page }) => {
    const { patched } = await openSavedLogins(page, [SHOP]);
    await card(page).getByRole('button', { name: 'Edit the login for shop.example.com in shop-app' }).click();
    await expect(card(page).getByLabel('Site', { exact: true })).toHaveValue('https://shop.example.com');
    await expect(card(page).getByLabel('Username', { exact: true })).toHaveValue('ana@example.com');
    await expect(card(page).getByLabel('New password, blank keeps the saved one')).toHaveValue('');
    await card(page).getByLabel('Username', { exact: true }).fill('someone-else');
    await card(page).getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(card(page).locator('input')).toHaveCount(0);
    await expect(row(page, 'shop.example.com')).toContainText('ana@example.com');
    expect(patched).toEqual([]);
  });

  test('Save in Edit changes the site and user, and a blank password is sent blank so the saved one is kept', async ({ page }) => {
    const { patched } = await openSavedLogins(page, [SHOP]);
    await card(page).getByRole('button', { name: 'Edit the login for shop.example.com in shop-app' }).click();
    await card(page).getByLabel('Site', { exact: true }).fill('https://store.example.com');
    await card(page).getByLabel('Username', { exact: true }).fill('ana.new@example.com');
    await card(page).getByRole('button', { name: 'Save', exact: true }).click();
    await expect(row(page, 'store.example.com')).toContainText('ana.new@example.com');
    await expect(row(page, 'shop.example.com')).toHaveCount(0);
    await expect(card(page).locator('input')).toHaveCount(0);
    expect(patched).toEqual([{ repo: SHOP.repo, origin: SHOP.origin, site: 'https://store.example.com', username: 'ana.new@example.com', password: '' }]);
  });

  test('Delete removes that login and leaves the others, and the last one leaves "No logins saved yet."', async ({ page }) => {
    const { deleted } = await openSavedLogins(page, [SHOP, BLOG]);
    await card(page).getByRole('button', { name: 'Delete the login for shop.example.com in shop-app' }).click();
    await expect(row(page, 'shop.example.com')).toHaveCount(0);
    await expect(row(page, 'blog.example.com')).toBeVisible();
    await expect(card(page).locator('.secret-heading')).toHaveText(['blog']);
    await card(page).getByRole('button', { name: 'Delete the login for blog.example.com in blog' }).click();
    await expect(card(page).locator('.secret-none')).toHaveText('No logins saved yet. Sign in to your app in Preview and choose Save.');
    expect(deleted).toEqual([`${SHOP.repo} ${SHOP.origin}`, `${BLOG.repo} ${BLOG.origin}`]);
  });
});

test.describe('Settings > Saved logins without a keychain', () => {
  test('shows the reason the office gives, and no login rows or "No logins saved yet."', async ({ page }) => {
    await openSavedLogins(page, [SHOP], { reason: 'Saving secrets needs The Agent Office desktop app.' });
    await expect(card(page).locator('.secret-off')).toHaveText('Saving secrets needs The Agent Office desktop app.');
    await expect(card(page).locator('.secret-row')).toHaveCount(0);
    await expect(card(page).locator('.secret-none')).toHaveCount(0);
  });

  test('with no reason given says "Logins cannot be saved here."', async ({ page }) => {
    await openSavedLogins(page, [SHOP], {});
    await expect(card(page).locator('.secret-off')).toHaveText('Logins cannot be saved here.');
    await expect(card(page).locator('.secret-row')).toHaveCount(0);
  });
});

test.describe('/api/logins refusals', () => {
  test('a wrong session token is refused with "Bad or missing session token." on a read, an edit and a delete', async () => {
    const refused = { status: 401, body: { error: 'Bad or missing session token.' } };
    expect(await call('GET', '/api/logins', undefined, 'not-the-token')).toEqual(refused);
    expect(await call('PATCH', '/api/logins', { repo: '/x', origin: 'https://x.test' }, 'not-the-token')).toEqual(refused);
    expect(await call('DELETE', '/api/logins?repo=%2Fx&origin=https%3A%2F%2Fx.test', undefined, 'not-the-token')).toEqual(refused);
  });

  test('an edit with no repo or site, or with a username that is not text, is refused with "Give the repo and site of the login, and what to change."', async () => {
    const refused = { status: 400, body: { error: 'Give the repo and site of the login, and what to change.' } };
    expect(await call('PATCH', '/api/logins', {})).toEqual(refused);
    expect(await call('PATCH', '/api/logins', { repo: '/nowhere/not-a-repo' })).toEqual(refused);
    expect(await call('PATCH', '/api/logins', { repo: '/nowhere/not-a-repo', origin: 'https://x.test', username: 7 })).toEqual(refused);
  });

  test('deleting a login that is not saved is refused with "No login is saved for that site."', async () => {
    expect(await call('DELETE', '/api/logins')).toEqual({ status: 404, body: { error: 'No login is saved for that site.' } });
    expect(await call('DELETE', '/api/logins?repo=%2Fnowhere%2Fnot-a-repo&origin=https%3A%2F%2Fx.test')).toEqual({ status: 404, body: { error: 'No login is saved for that site.' } });
  });
});
