import { createHash } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';

const USER_ID = '7c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f';

async function signedOutDesktop(page: Page) {
  const user = { id: USER_ID, aud: 'authenticated', role: 'authenticated', email: 'qa@example.com', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' };
  const rows: Record<string, unknown> = {
    profiles: { user_id: USER_ID, username: 'qa', username_set_at: '2026-01-01T00:00:00Z' },
    onboarding_referrals: { user_id: USER_ID, source: 'other', other_text: 'qa', answered_at: '2026-01-01T00:00:00Z' },
  };
  const challenges = new Map<string, string>();
  const exchanged: string[] = [];
  await page.addInitScript(() => {
    const win = window as unknown as { __opened: string[]; __callback?: (url: string) => void; desktop: unknown };
    win.__opened = [];
    const bridge: Record<string, unknown> = {
      authRedirect: async () => 'http://127.0.0.1:4329/auth/callback',
      openExternal: async (url: string) => { win.__opened.push(url); },
      onAuthCallback: (listener: (url: string) => void) => { win.__callback = listener; },
    };
    win.desktop = new Proxy(bridge, { get: (target, key: string) => (key in target ? target[key] : () => Promise.resolve(null)) });
  });
  await page.route('**://*.supabase.co/**', (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/auth/v1/token' && url.searchParams.get('grant_type') === 'pkce') {
      const { auth_code, code_verifier } = route.request().postDataJSON() as { auth_code: string; code_verifier: string };
      exchanged.push(auth_code);
      if (challenges.get(auth_code) !== createHash('sha256').update(code_verifier).digest('base64url')) {
        return route.fulfill({ status: 400, json: { code: 'bad_code_verifier', msg: 'code challenge does not match previously saved code verifier' } });
      }
      return route.fulfill({ json: { access_token: 'qa-access', refresh_token: 'qa-refresh', token_type: 'bearer', expires_in: 86400, expires_at: 4102444800, user } });
    }
    if (url.pathname === '/auth/v1/user') return route.fulfill({ json: user });
    const row = rows[url.pathname.startsWith('/rest/v1/') ? url.pathname.slice('/rest/v1/'.length) : ''];
    if (!row) return route.fulfill({ json: [] });
    const one = (route.request().headers().accept ?? '').includes('vnd.pgrst.object');
    return route.fulfill({ json: one ? row : [row] });
  });
  await page.goto('/');
  await expect(page.locator('#signIn')).toBeVisible();
  const opened = async () => (await page.evaluate(() => (window as unknown as { __opened: string[] }).__opened)).map((url) => new URL(url));
  return {
    exchanged,
    providers: async () => (await opened()).map((url) => url.searchParams.get('provider')),
    returnFrom: async (attempt: number, code: string) => {
      challenges.set(code, (await opened())[attempt].searchParams.get('code_challenge')!);
      await page.evaluate((callback) => (window as unknown as { __callback: (url: string) => void }).__callback(callback), `agent-office://auth/callback?code=${code}`);
    },
  };
}

test.describe('Sign in with Apple or Google in the Mac app', () => {
  test('waits on one browser sign-in at a time, and the Apple sign-in it waits on finishes', async ({ page }) => {
    const { providers, returnFrom } = await signedOutDesktop(page);
    await page.locator('#signInApple').click();

    await expect(page.locator('#signInStatus')).toHaveText('Apple sign-in opened in your browser.');
    await expect(page.locator('#signInApple')).toBeDisabled();
    await expect(page.locator('#signInGoogle')).toBeDisabled();
    await expect(page.locator('#signInOAuthCancel')).toBeVisible();
    await page.locator('#signInGoogle').click({ force: true });
    expect(await providers()).toEqual(['apple']);

    await returnFrom(0, 'apple-code');
    await expect(page.locator('#signIn')).toBeHidden();
  });

  test('Cancel ends the wait, and the cancelled sign-in coming back does not spoil the next one', async ({ page }) => {
    const { providers, returnFrom } = await signedOutDesktop(page);
    await page.locator('#signInApple').click();
    await expect(page.locator('#signInOAuthCancel')).toBeEnabled();
    await page.locator('#signInOAuthCancel').click();

    await expect(page.locator('#signInOAuthCancel')).toBeHidden();
    await expect(page.locator('#signInStatus')).toHaveText('');
    await expect(page.locator('#signInApple')).toBeEnabled();
    await page.locator('#signInGoogle').click();
    expect(await providers()).toEqual(['apple', 'google']);

    await returnFrom(0, 'apple-code');
    await expect(page.locator('#signInStatus')).toContainText('Still waiting on your browser');
    await expect(page.locator('#signIn')).toBeVisible();
    await expect(page.locator('#signInApple')).toBeDisabled();
    await expect(page.locator('#signInGoogle')).toBeDisabled();
    await expect(page.locator('#signInOAuthCancel')).toBeVisible();
    await expect(page.locator('#signInOAuthCancel')).toBeEnabled();
    await page.locator('#signInApple').click({ force: true });
    expect(await providers()).toEqual(['apple', 'google']);

    await returnFrom(1, 'google-code');
    await expect(page.locator('#signIn')).toBeHidden();
  });

  test('a cancelled sign-in finished in the browser anyway does not sign in', async ({ page }) => {
    const { exchanged, returnFrom } = await signedOutDesktop(page);
    await page.locator('#signInApple').click();
    await expect(page.locator('#signInOAuthCancel')).toBeEnabled();
    await page.locator('#signInOAuthCancel').click();

    await returnFrom(0, 'apple-code');
    await page.waitForTimeout(500);
    expect(exchanged).toEqual([]);
    await expect(page.locator('#signIn')).toBeVisible();
    await expect(page.locator('#signInStatus')).toHaveText('');
    await expect(page.locator('#signInApple')).toBeEnabled();
  });
});
