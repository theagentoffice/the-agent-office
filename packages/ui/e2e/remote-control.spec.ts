import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const HOME = process.env.AGENT_OFFICE_E2E_HOME!;
const BASE = `http://127.0.0.1:${process.env.AGENT_OFFICE_E2E_PORT}`;
const USER_ID = '3f2b8c1e-5d4a-4b7e-8c9d-1a2b3c4d5e6f';
const STORAGE_KEY = 'sb-hxqmsyucmccdohamoapl-auth-token';

const call = async (method: string, path: string, body?: unknown, token = readFileSync(join(HOME, 'session-token'), 'utf8').trim()) => {
  const response = await fetch(`${BASE}${path}`, {
    method,
    headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), 'x-agent-office-token': token },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json().catch(() => ({}))) as { error?: string; remote?: unknown } };
};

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

test.describe('Settings → Connectors → Remote control (issue #420)', () => {
  test.beforeEach(async ({ page }) => {
    await signedIn(page);
    await page.getByRole('button', { name: 'Settings' }).first().click();
    await page.getByRole('tab', { name: 'Connectors', exact: true }).click();
  });

  test('the card says to sign in at theagentoffice.app/remote with this account, then allow the phone here', async ({ page }) => {
    const card = page.locator('#remoteCard');
    await expect(card).toContainText('Remote control');
    await expect(card).toContainText('Get the iPhone app or sign in at theagentoffice.app/remote with this account, then allow your phone here.');
    await expect(card.getByRole('link', { name: 'theagentoffice.app/remote' })).toHaveAttribute('href', 'https://theagentoffice.app/remote');
  });

  test('a new office has remote control on, with no approved phone and none asking to connect', async ({ page }) => {
    const card = page.locator('#remoteCard');
    await expect(card.getByRole('tab', { name: 'On', exact: true })).toHaveAttribute('aria-selected', 'true');
    await expect(card.getByRole('tab', { name: 'Off', exact: true })).toHaveAttribute('aria-selected', 'false');
    await expect(card.getByRole('button', { name: 'Revoke' })).toHaveCount(0);
    await expect(card.getByRole('button', { name: 'Allow' })).toHaveCount(0);
    await expect(card.getByRole('button', { name: 'Deny' })).toHaveCount(0);
  });

  test('the office reports remote control on, with no phones and none waiting', async () => {
    const settings = await call('GET', '/api/settings');
    expect(settings.status).toBe(200);
    expect((settings.body as { remote?: { enabled: boolean; devices: unknown[]; pending: unknown[] } }).remote).toMatchObject({ enabled: true, devices: [], pending: [] });
  });
});

test('remote control refuses a setting that is not true or false with "enabled must be true or false."', async () => {
  const refusal = { status: 400, body: { error: 'enabled must be true or false.' } };
  expect(await call('PUT', '/api/settings/remote', {})).toEqual(refusal);
  expect(await call('PUT', '/api/settings/remote', { enabled: 'yes' })).toEqual(refusal);
  expect(await call('PUT', '/api/settings/remote', { enabled: 1 })).toEqual(refusal);
});

test('the signed-in session is refused with "Send the signed-in session." when the user or token is missing', async () => {
  const refusal = { status: 400, body: { error: 'Send the signed-in session.' } };
  expect(await call('POST', '/api/remote/session', {})).toEqual(refusal);
  expect(await call('POST', '/api/remote/session', { userId: USER_ID })).toEqual(refusal);
  expect(await call('POST', '/api/remote/session', { accessToken: 'x' })).toEqual(refusal);
});

test('remote control endpoints refuse a wrong session token with "Bad or missing session token."', async () => {
  const refusal = { status: 401, body: { error: 'Bad or missing session token.' } };
  expect(await call('PUT', '/api/settings/remote', { enabled: true }, 'not-the-token')).toEqual(refusal);
  expect(await call('POST', '/api/remote/claim', {}, 'not-the-token')).toEqual(refusal);
  expect(await call('DELETE', '/api/remote/devices/x', undefined, 'not-the-token')).toEqual(refusal);
});

test('allowing a phone that is not asking is refused with a conflict and a message, and changes nothing', async () => {
  const refused = await call('POST', '/api/remote/devices/no-such-phone/allow', {});
  expect(refused.status).toBe(409);
  expect(refused.body.error).toBeTruthy();
  const settings = await call('GET', '/api/settings');
  expect((settings.body as { remote?: unknown }).remote).toMatchObject({ devices: [], pending: [] });
});

test('denying or revoking a phone that is not there answers quietly with the unchanged remote control', async () => {
  for (const [method, path] of [['POST', '/api/remote/devices/no-such-phone/deny'], ['DELETE', '/api/remote/devices/no-such-phone']]) {
    const answered = await call(method, path, method === 'POST' ? {} : undefined);
    expect(answered.status).toBe(200);
    expect(answered.body.remote).toMatchObject({ devices: [], pending: [] });
  }
});
