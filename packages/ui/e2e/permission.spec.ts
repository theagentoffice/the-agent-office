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
  // Auto mode, on by default, hides the levels these tests pick from.
  await api('/api/settings/auto-approve', { method: 'PUT', body: JSON.stringify({ enabled: false }) });
});

test.afterAll(async () => {
  await api('/api/settings/auto-approve', { method: 'PUT', body: JSON.stringify({ enabled: true }) });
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

const FULL_AUTO_HELP = 'Full auto: Approves everything itself. Still asks before publishing an artifact, posting to Slack or using a tool you set to ask first.';

// e367fdee: "pick the permission level on the hire card"; ASK-252 brought it back, with Model and Effort under Worker settings.
test.describe('Hire → Ask for anything → Permission', () => {
  test.beforeEach(async ({ page }) => {
    await signedIn(page);
    await page.locator('#openTickets').click();
  });

  test('the card has its own Permission dropdown with Ask first, Standard and Full auto', async ({ page }) => {
    const card = page.locator('.ticket.ask');
    const field = card.locator('.hire-permission .setup-field');
    await expect(field.locator('.setup-label')).toHaveText('Permission');
    await expect(field.locator('select option')).toHaveText(['Ask first', 'Standard', 'Full auto']);
  });

  test('an info icon on the label says what each of the three levels does', async ({ page }) => {
    const info = page.locator('.ticket.ask .hire-permission').getByLabel('About permission');
    await expect(info).toBeVisible();
    const help = (await info.getAttribute('title'))!;
    expect(help).toContain('Ask first: Asks before every edit, read and command, even ones you always allow.');
    expect(help).toContain('Standard: Edits and reads its own folder, and runs what you have allowed.');
    expect(help).toContain(FULL_AUTO_HELP);
  });

  test('Worker settings holds Model, Effort and Name, but not Permission, which is on the card itself', async ({ page }) => {
    const card = page.locator('.ticket.ask', { hasText: 'Ask for anything' });
    await card.getByRole('button', { name: 'Worker settings' }).click();
    await expect(card.locator('.hire-setup-body .setup-label', { hasText: /^Model$/ })).toBeVisible();
    await expect(card.getByRole('textbox', { name: 'Name' })).toBeVisible();
    await expect(card.locator('.setup-label', { hasText: /^Permission$/ })).toHaveCount(1);
    await expect(card.locator('.hire-permission .setup-label')).toHaveText('Permission');
  });

  test('picking a level changes the dropdown', async ({ page }) => {
    const select = page.locator('.ticket.ask .hire-permission select');
    await select.selectOption({ label: 'Full auto' });
    await expect(select).toHaveValue('auto');
    await select.selectOption({ label: 'Ask first' });
    await expect(select).toHaveValue('ask');
  });

  test('auto mode in Settings hides the Permission dropdown, and turning it off brings it back', async ({ page }) => {
    const permission = page.locator('.ticket.ask', { hasText: 'Ask for anything' }).locator('.hire-permission');
    await expect(permission).toBeVisible();
    const override = async (label: 'On' | 'Off') => {
      await page.getByRole('button', { name: 'Settings' }).first().click();
      await page.getByRole('tab', { name: 'General', exact: true }).click();
      await page.locator('#permissionsCard').getByRole('tab', { name: label, exact: true }).click();
      await page.locator('#openTickets').click();
    };
    try {
      // Without a reload: the panel follows the switch.
      await override('On');
      await expect(permission).toBeHidden();
      await override('Off');
      await expect(permission).toBeVisible();
    } finally {
      await api('/api/settings/auto-approve', { method: 'PUT', body: JSON.stringify({ enabled: false }) });
    }
  });
});

// 8fe00e8e: "An info icon on the Permission label shows what Ask first, Standard and Full auto each do, wherever the dropdown is:
// the hire card, a worker's chat settings, the Workers list and Settings."
test.describe('The Permission info icon beside every other dropdown', () => {
  test.beforeEach(async ({ page }) => {
    await signedIn(page);
  });

  const expectHelp = async (field: ReturnType<Page['locator']>) => {
    await expect(field.locator('.setup-label')).toContainText('Permission');
    await expect(field.locator('select option')).toHaveText(['Ask first', 'Standard', 'Full auto']);
    const help = (await field.getByLabel('About permission').getAttribute('title'))!;
    expect(help).toContain('Ask first: Asks before every edit, read and command, even ones you always allow.');
    expect(help).toContain('Standard: Edits and reads its own folder, and runs what you have allowed.');
    expect(help).toContain(FULL_AUTO_HELP);
  };

  test('Settings → General → New workers has it', async ({ page }) => {
    await page.getByRole('button', { name: 'Settings' }).first().click();
    await page.getByRole('tab', { name: 'General', exact: true }).click();
    const card = page.locator('#newWorkersCard');
    await expect(card.locator('b', { hasText: 'New workers' })).toBeVisible();
    await expectHelp(card.locator('.setup-field'));
  });

  test('the Workers list has it under Setup for Pam', async ({ page }) => {
    await page.getByRole('button', { name: 'Workers', exact: true }).click();
    await page.getByRole('button', { name: 'Setup and look for Pam', exact: true }).click();
    const row = page.locator('#workersList .worker-row', { hasText: 'Pam' });
    await expectHelp(row.locator('.setup-field', { hasText: 'Permission' }));
  });

  // 08d8ef22: "The chat's settings box had model and effort only; Permission now sits under them, as on the hire card."
  test("Pam's chat settings list Permission under Model and Effort, with the icon, and a pick is saved to her on Save", async ({ page }) => {
    const saved: unknown[] = [];
    await page.route('**/api/agents/*/setup', async (route) => {
      if (route.request().method() === 'PUT') saved.push(route.request().postDataJSON());
      await route.continue();
    });
    await page.getByRole('button', { name: 'Workers', exact: true }).click();
    await page.locator('#workersList .worker-row', { hasText: 'Pam' }).click();
    await page.getByRole('button', { name: "Change Pam's model, effort, permission and runner" }).click();
    const box = page.locator('#aSetupControls');
    const labels = await box.locator('.setup-label').allTextContents();
    expect(labels.map((l) => l.trim()).filter((l) => ['Model', 'Effort', 'Permission'].includes(l))).toEqual(['Model', 'Effort', 'Permission']);
    const field = box.locator('.setup-field', { hasText: 'Permission' });
    await expectHelp(field);
    await field.locator('select').selectOption({ label: 'Full auto' });
    expect(saved).toEqual([]);
    await box.getByRole('button', { name: 'Save' }).click();
    await expect.poll(() => saved).toContainEqual(expect.objectContaining({ permission: 'auto' }));
  });
});
