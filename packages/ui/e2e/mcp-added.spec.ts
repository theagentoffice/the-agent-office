import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const HOME = process.env.AGENT_OFFICE_E2E_HOME!;
const USER_ID = '3f2b8c1e-5d4a-4b7e-8c9d-1a2b3c4d5e6f';
const STORAGE_KEY = 'sb-hxqmsyucmccdohamoapl-auth-token';

test.beforeAll(async () => {
  await fetch(`http://127.0.0.1:${process.env.AGENT_OFFICE_E2E_PORT}/api/account`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-agent-office-token': readFileSync(join(HOME, 'session-token'), 'utf8').trim() },
    body: JSON.stringify({ userId: USER_ID }),
  });
});

async function signIn(page: Page): Promise<void> {
  // Settings takes about 2.5s a click here, and this opens it through three.
  test.setTimeout(90_000);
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

async function openMcps(page: Page): Promise<void> {
  await signIn(page);
  await page.getByRole('button', { name: 'Settings' }).first().click();
  await page.getByRole('tab', { name: 'Toolkit', exact: true }).click();
  await page.getByRole('tab', { name: 'MCPs', exact: true }).click();
}

/** The servers as the office saved them, header values and all. */
function saved(): Array<{ name: string; url: string; headers: Record<string, string>; added?: boolean }> {
  const file = readdirSync(HOME, { recursive: true, encoding: 'utf8' }).find((f) => f.endsWith('mcp-state.json'));
  return file ? JSON.parse(readFileSync(join(HOME, file), 'utf8')).servers : [];
}

const form = (page: Page) => page.locator('form.library-form');
const row = (page: Page, name: string) => page.locator('table.library-matrix tr', { has: page.getByRole('button', { name, exact: true }) });

// library.ts: Add server takes a name, a URL and optional headers; Edit keeps a hidden header value left empty; Remove asks first.
test('adds a server with a header, edits it keeping the hidden value, turns it on and removes it', async ({ page }) => {
  await openMcps(page);
  await page.getByRole('button', { name: 'Add server' }).click();
  await expect(form(page).locator('h2')).toHaveText('Add an MCP server');

  // A server off this Mac over plain http is turned away by the office, and the form keeps what was typed.
  await form(page).getByRole('textbox', { name: /^Name/ }).fill('docs');
  await form(page).getByRole('textbox', { name: /^URL/ }).fill('http://docs.example.com/mcp');
  await form(page).getByRole('button', { name: 'Add header' }).click();
  await form(page).getByLabel('Header 1 name').fill('Authorization');
  await form(page).getByLabel('Header 1 value').fill('Bearer secret-1');
  await form(page).getByRole('button', { name: 'Add server' }).click();
  await expect(form(page).locator('.error-box')).toHaveText('Use https:// for a server that is not on this Mac.');
  await expect(form(page).getByLabel('Header 1 value')).toHaveValue('Bearer secret-1');

  await form(page).getByRole('textbox', { name: /^URL/ }).fill('https://docs.example.com/mcp');
  await form(page).getByRole('button', { name: 'Add server' }).click();
  await expect(form(page)).toBeHidden();
  await expect(page.locator('.library-sync-note')).toHaveText('Added docs. Turn it on to give it to workers.');
  await expect(row(page, 'docs')).toContainText('https://docs.example.com/mcp');
  await expect(row(page, 'docs')).toContainText('Added in the office');
  expect(saved().find((s) => s.name === 'docs')?.headers).toEqual({ Authorization: 'Bearer secret-1' });

  // Edit: the saved value is not shown, and left empty it stays as saved.
  await row(page, 'docs').getByRole('button', { name: 'Edit docs' }).click();
  await expect(form(page).getByLabel('Header 1 value')).toHaveValue('');
  await expect(form(page).getByLabel('Header 1 value')).toHaveAttribute('placeholder', 'Saved; type to change it');
  await form(page).getByRole('textbox', { name: /^Name/ }).fill('team-docs');
  await form(page).getByRole('button', { name: 'Save' }).click();
  await expect(form(page)).toBeHidden();
  await expect(row(page, 'team-docs')).toBeVisible();
  expect(saved().find((s) => s.name === 'team-docs')).toMatchObject({ url: 'https://docs.example.com/mcp', headers: { Authorization: 'Bearer secret-1' }, added: true });

  await row(page, 'team-docs').getByLabel('On: team-docs').check();
  await expect(row(page, 'team-docs').getByLabel('On: team-docs')).toBeChecked();
  await expect(row(page, 'team-docs').getByLabel('On: team-docs')).toBeEnabled();

  page.once('dialog', (dialog) => void dialog.accept());
  await row(page, 'team-docs').getByRole('button', { name: 'Remove team-docs' }).click();
  await expect(page.locator('.library-sync-note')).toHaveText('Removed team-docs.');
  await expect(row(page, 'team-docs')).toHaveCount(0);
  expect(saved().some((s) => s.name === 'team-docs')).toBe(false);
});

test('the form says what is missing before sending', async ({ page }) => {
  await openMcps(page);
  await page.getByRole('button', { name: 'Add server' }).click();
  await form(page).getByRole('textbox', { name: /^Name/ }).fill('docs');
  await form(page).getByRole('textbox', { name: /^URL/ }).fill('docs.example.com');
  await form(page).getByRole('button', { name: 'Add server' }).click();
  await expect(form(page).locator('.error-box')).toHaveText('Give the server a web address, starting with https://.');
  await form(page).getByRole('button', { name: 'Cancel' }).click();
  await expect(form(page)).toBeHidden();
  expect(saved().some((s) => s.name === 'docs')).toBe(false);
});

// settings.ts: Pam's open_screen and office://settings/ links open a capability by id.
test("Pam's Add an MCP server entry opens the MCPs tab, with Add server", async ({ page }) => {
  await signIn(page);
  await page.getByRole('button', { name: 'Settings' }).first().click();
  await expect(page.getByRole('tab', { name: 'General', exact: true })).toHaveAttribute('aria-selected', 'true');
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('open-setting', { detail: 'add-mcp-server' })));
  await expect(page.getByRole('tab', { name: 'MCPs', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('button', { name: 'Add server' })).toBeVisible();
});
