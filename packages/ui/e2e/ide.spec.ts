import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const HOME = process.env.AGENT_OFFICE_E2E_HOME!;
const USER_ID = '3f2b8c1e-5d4a-4b7e-8c9d-1a2b3c4d5e6f';
const STORAGE_KEY = 'sb-hxqmsyucmccdohamoapl-auth-token';

const api = (path: string, init: RequestInit = {}) =>
  fetch(`http://127.0.0.1:${process.env.AGENT_OFFICE_E2E_PORT}${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', 'x-agent-office-token': readFileSync(join(HOME, 'session-token'), 'utf8').trim() },
  });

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

// ASK-216 (PR #545): "Settings → IDE gets a JetBrains tab."
test.describe('Settings → IDE', () => {
  test.afterAll(async () => {
    await api('/api/settings/editor', { method: 'PUT', body: JSON.stringify({ editor: 'vscode' }) });
  });

  test.beforeEach(async ({ page }) => {
    await api('/api/settings/editor', { method: 'PUT', body: JSON.stringify({ editor: 'vscode' }) });
    await signedIn(page);
    await page.getByRole('button', { name: 'Settings' }).first().click();
  });

  test('the IDE card says "VS Code, Cursor or JetBrains." and offers VS Code, Cursor and JetBrains', async ({ page }) => {
    const card = page.locator('#editorCard');
    await expect(card).toContainText("VS Code, Cursor or JetBrains. A worker's Open in IDE button opens its worktree in this one.");
    const tabs = card.getByRole('tablist', { name: 'IDE' }).getByRole('tab');
    await expect(tabs).toHaveText(['VS Code', 'Cursor', 'JetBrains']);
    await expect(card.getByRole('tab', { name: 'VS Code', exact: true })).toHaveAttribute('aria-selected', 'true');
  });

  test('picking JetBrains saves it, and it is still picked after a reload', async ({ page }) => {
    const card = page.locator('#editorCard');
    await card.getByRole('tab', { name: 'JetBrains', exact: true }).click();
    await expect(card.getByRole('tab', { name: 'JetBrains', exact: true })).toHaveAttribute('aria-selected', 'true');
    await expect(card.getByRole('tab', { name: 'VS Code', exact: true })).toHaveAttribute('aria-selected', 'false');

    await page.reload();
    await page.getByRole('button', { name: 'Settings' }).first().click();
    await expect(page.locator('#editorCard').getByRole('tab', { name: 'JetBrains', exact: true })).toHaveAttribute('aria-selected', 'true');
  });

  // The server's own message: "editor must be cursor, vscode or jetbrains."
  test('the API accepts jetbrains and refuses any other editor with "editor must be cursor, vscode or jetbrains."', async () => {
    const ok = await api('/api/settings/editor', { method: 'PUT', body: JSON.stringify({ editor: 'jetbrains' }) });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ editor: 'jetbrains' });
    for (const editor of ['emacs', '', undefined]) {
      const res = await api('/api/settings/editor', { method: 'PUT', body: JSON.stringify({ editor }) });
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: 'editor must be cursor, vscode or jetbrains.' });
    }
  });
});
