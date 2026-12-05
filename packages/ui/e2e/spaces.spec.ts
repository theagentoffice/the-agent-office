import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const HOME = process.env.AGENT_OFFICE_E2E_HOME!;
const USER_ID = '3f2b8c1e-5d4a-4b7e-8c9d-1a2b3c4d5e6f';
const STORAGE_KEY = 'sb-hxqmsyucmccdohamoapl-auth-token';

const call = async (method: string, path: string, body?: unknown) => {
  const response = await fetch(`http://127.0.0.1:${process.env.AGENT_OFFICE_E2E_PORT}${path}`, {
    method,
    headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), 'x-agent-office-token': readFileSync(join(HOME, 'session-token'), 'utf8').trim() },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json().catch(() => ({}))) as Record<string, any> };
};

const spaces = async (): Promise<{ id: string; name: string }[]> => (await call('GET', '/api/state')).body.spaces;
const names = async (): Promise<string[]> => (await spaces()).map((s) => s.name);

test.beforeAll(async () => {
  await call('POST', '/api/account', { userId: USER_ID });
});

// The spaces live in the office's database, which every test shares: each leaves it with Default alone.
test.afterEach(async () => {
  for (const space of await spaces()) if (space.id !== 'main') await call('DELETE', `/api/spaces/${space.id}`);
});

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

const pill = (page: Page) => page.locator('#spaces .space-trigger');
const menu = (page: Page) => page.getByRole('menu', { name: 'Spaces' });

async function openList(page: Page): Promise<void> {
  await pill(page).click();
  await expect(menu(page)).toBeVisible();
}

test.describe('Spaces in the HUD', () => {
  test.beforeEach(async ({ page }) => {
    await signedIn(page);
  });

  // spaces.ts: "a pill in the HUD, next to the level, for the space on screen, whose list switches between them".
  test('a new office shows one pill, for the Default space, with no desks taken', async ({ page }) => {
    await expect(pill(page)).toBeVisible();
    await expect(pill(page).locator('.space-name')).toHaveText('Default');
    // spaceSummary: "the desks taken"; Pam, who is in every space, takes none.
    await expect(pill(page).locator('.space-count')).toHaveText('0');
    await expect(pill(page)).toHaveAccessibleName('Space: Default, 0 at desks');
  });

  // spaces.ts: "The pill: ... the arrow that opens the list"; "Add a space, after a divider at the end of the list".
  test('the pill opens the list of spaces, Default checked and Add a space at the end, and Escape closes it', async ({ page }) => {
    await expect(menu(page)).toHaveCount(0);
    await openList(page);
    const rows = menu(page).getByRole('menuitemradio');
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toHaveAccessibleName('Default: 0 at desks');
    await expect(rows.first()).toHaveAttribute('aria-checked', 'true');
    await expect(menu(page).getByRole('menuitem', { name: 'Add a space' })).toBeEnabled();
    await page.keyboard.press('Escape');
    await expect(menu(page)).toHaveCount(0);
  });

  test('hovering the pill opens the list, which stays open while the pointer is in it, and leaving closes it', async ({ page }) => {
    await pill(page).hover();
    await expect(menu(page)).toBeVisible();
    await menu(page).getByRole('menuitemradio').first().hover();
    await page.waitForTimeout(400);
    await expect(menu(page)).toBeVisible();
    await page.mouse.move(5, 400);
    await expect(menu(page)).toHaveCount(0);
  });

  // protocol.ts / manager.ts: "Default is never deleted"; spaces.ts only draws Delete when the space is not the main one.
  test('Default can be edited but has no Delete', async ({ page }) => {
    await openList(page);
    await expect(menu(page).getByRole('button', { name: 'Edit Default' })).toBeVisible();
    await expect(menu(page).getByRole('button', { name: 'Delete Default' })).toHaveCount(0);
  });

  // store.ts createSpace: "Adds a space after the others ... and switches to it."
  test('adding a space by name puts it last in the list and shows it on screen', async ({ page }) => {
    await openList(page);
    await menu(page).getByRole('menuitem', { name: 'Add a space' }).click();
    await page.getByLabel('Name the new space').fill('Reviews');
    await page.keyboard.press('Enter');
    await expect(pill(page).locator('.space-name')).toHaveText('Reviews');
    expect(await names()).toEqual(['Default', 'Reviews']);
    await openList(page);
    await expect(menu(page).getByRole('menuitemradio')).toHaveText([/Default/, /Reviews/]);
    await expect(menu(page).getByRole('menuitemradio', { name: /^Reviews/ })).toHaveAttribute('aria-checked', 'true');
  });

  // spaces.ts nameField: Escape "finish(false)" leaves nothing saved.
  test('Escape in the new space box adds nothing', async ({ page }) => {
    await openList(page);
    await menu(page).getByRole('menuitem', { name: 'Add a space' }).click();
    await page.getByLabel('Name the new space').fill('Nope');
    await page.keyboard.press('Escape');
    expect(await names()).toEqual(['Default']);
  });

  // spaces.ts: spaces "edits (name and skin)".
  test('Edit renames a space, and the pill and the list show the new name', async ({ page }) => {
    await call('POST', '/api/spaces', { name: 'Reviews' });
    await expect(pill(page).locator('.space-name')).toHaveText('Default');
    await openList(page);
    await menu(page).getByRole('menuitemradio', { name: /^Reviews/ }).click();
    await expect(pill(page).locator('.space-name')).toHaveText('Reviews');
    await openList(page);
    await menu(page).getByRole('button', { name: 'Edit Reviews' }).click();
    await page.getByLabel('Rename Reviews').fill('Reviewing');
    await page.keyboard.press('Enter');
    await expect(pill(page).locator('.space-name')).toHaveText('Reviewing');
    expect(await names()).toEqual(['Default', 'Reviewing']);
  });

  // spaces.ts: spaces "adds, edits (name and skin), deletes"; manager.ts deleteSpace: "Deletes an empty space."
  test('Delete removes an empty space, and the screen falls back to the first space', async ({ page }) => {
    await call('POST', '/api/spaces', { name: 'Reviews' });
    await openList(page);
    await menu(page).getByRole('menuitemradio', { name: /^Reviews/ }).click();
    await expect(pill(page).locator('.space-name')).toHaveText('Reviews');
    await openList(page);
    await menu(page).getByRole('button', { name: 'Delete Reviews' }).click();
    // store.ts setSpaces: "a deleted space on screen gives way to the first".
    await expect(pill(page).locator('.space-name')).toHaveText('Default');
    expect(await names()).toEqual(['Default']);
  });

  // spaces.ts: "whose list switches between them".
  test('clicking a space in the list switches to it and closes the list', async ({ page }) => {
    await call('POST', '/api/spaces', { name: 'Reviews' });
    await openList(page);
    await menu(page).getByRole('menuitemradio', { name: /^Reviews/ }).click();
    await expect(menu(page)).toHaveCount(0);
    await expect(pill(page).locator('.space-name')).toHaveText('Reviews');
  });

  // shortcuts.ts: "Cmd + 1–9: Switch to that space. Shows the space at that place in the strip over the office."
  test('Cmd+1–9 shows the space at that place in the strip, and a number past the last does nothing', async ({ page }) => {
    await call('POST', '/api/spaces', { name: 'Reviews' });
    await call('POST', '/api/spaces', { name: 'Docs' });
    await expect(page.getByRole('button', { name: 'Workers', exact: true })).toBeVisible();
    await expect(async () => {
      await page.locator('body').click({ position: { x: 5, y: 5 } });
      await page.keyboard.press(`${(await page.evaluate(() => (/Mac|iPhone|iPad/.test(navigator.platform) ? 'Meta' : 'Control')))}+Digit3`);
      await expect(pill(page).locator('.space-name')).toHaveText('Docs', { timeout: 500 });
    }).toPass();
    const mod = await page.evaluate(() => (/Mac|iPhone|iPad/.test(navigator.platform) ? 'Meta' : 'Control'));
    await page.keyboard.press(`${mod}+Digit2`);
    await expect(pill(page).locator('.space-name')).toHaveText('Reviews');
    await page.keyboard.press(`${mod}+Digit1`);
    await expect(pill(page).locator('.space-name')).toHaveText('Default');
    await page.keyboard.press(`${mod}+Digit9`);
    await expect(pill(page).locator('.space-name')).toHaveText('Default');
  });

  // shortcuts.ts: "Next space: Switches to the space after this one, from the last back round to the first."
  test('Next space and Previous space step through the strip and wrap round the ends', async ({ page }) => {
    await call('POST', '/api/spaces', { name: 'Reviews' });
    await expect(page.getByRole('button', { name: 'Workers', exact: true })).toBeVisible();
    const mod = await page.evaluate(() => (/Mac|iPhone|iPad/.test(navigator.platform) ? 'Meta' : 'Control'));
    await expect(async () => {
      await page.locator('body').click({ position: { x: 5, y: 5 } });
      await page.keyboard.press(`${mod}+ArrowRight`);
      await expect(pill(page).locator('.space-name')).toHaveText('Reviews', { timeout: 500 });
    }).toPass();
    await page.keyboard.press(`${mod}+ArrowRight`);
    await expect(pill(page).locator('.space-name')).toHaveText('Default');
    await page.keyboard.press(`${mod}+ArrowLeft`);
    await expect(pill(page).locator('.space-name')).toHaveText('Reviews');
  });

  // spaces.ts: "An office has at most 9 spaces." is the title of Add a space once the ninth exists.
  test('Add a space is disabled with "An office has at most 9 spaces." once there are nine', async ({ page }) => {
    for (let i = 2; i <= 9; i++) await call('POST', '/api/spaces', { name: `Space ${i}` });
    await expect.poll(async () => (await spaces()).length).toBe(9);
    await page.reload();
    await expect(page.locator('#signIn')).toBeHidden();
    await openList(page);
    await expect(menu(page).getByRole('menuitemradio')).toHaveCount(9);
    const add = menu(page).getByRole('menuitem', { name: 'Add a space' });
    await expect(add).toBeDisabled();
    await expect(add).toHaveAttribute('title', 'An office has at most 9 spaces.');
  });
});

test.describe('Spaces API', () => {
  const NAME_ERROR = 'Name the space in 1 to 30 characters.';

  test('a space is added at the end with the name given, trimmed', async () => {
    const made = await call('POST', '/api/spaces', { name: '  Reviews  ' });
    expect(made.status).toBe(200);
    expect(made.body.space).toMatchObject({ name: 'Reviews', style: null });
    expect(await names()).toEqual(['Default', 'Reviews']);
  });

  // manager.ts spaceName: "1 to 30 characters" (SPACE_NAME_MAX = 30).
  test('an empty, blank, missing or over-30-character name is refused with "Name the space in 1 to 30 characters."', async () => {
    for (const body of [{}, { name: '' }, { name: '   ' }, { name: 42 }, { name: 'x'.repeat(31) }]) {
      expect(await call('POST', '/api/spaces', body)).toEqual({ status: 400, body: { error: NAME_ERROR } });
    }
    expect(await names()).toEqual(['Default']);
    expect((await call('POST', '/api/spaces', { name: 'x'.repeat(30) })).status).toBe(200);
  });

  test('renaming to an empty or over-30-character name is refused and keeps the name', async () => {
    const { body } = await call('POST', '/api/spaces', { name: 'Reviews' });
    for (const name of ['', '  ', 'x'.repeat(31)]) {
      expect(await call('PATCH', `/api/spaces/${body.space.id}`, { name })).toEqual({ status: 400, body: { error: NAME_ERROR } });
    }
    expect(await names()).toEqual(['Default', 'Reviews']);
    expect((await call('PATCH', `/api/spaces/${body.space.id}`, { name: 'Docs' })).body.space).toMatchObject({ name: 'Docs' });
  });

  // manager.ts createSpace: "An office has at most 9 spaces." (MAX_SPACES = 9).
  test('a tenth space is refused with "An office has at most 9 spaces."', async () => {
    for (let i = 2; i <= 9; i++) expect((await call('POST', '/api/spaces', { name: `Space ${i}` })).status).toBe(200);
    expect(await call('POST', '/api/spaces', { name: 'One too many' })).toEqual({ status: 400, body: { error: 'An office has at most 9 spaces.' } });
    expect(await spaces()).toHaveLength(9);
  });

  // manager.ts needSpace: "That space is gone. Pick another one." with reason not_found.
  test('an unknown space id is refused with 404 "That space is gone. Pick another one." on rename, delete and view', async () => {
    const gone = { status: 404, body: { error: 'That space is gone. Pick another one.' } };
    expect(await call('PATCH', '/api/spaces/s-nothing', { name: 'Docs' })).toEqual(gone);
    expect(await call('DELETE', '/api/spaces/s-nothing')).toEqual(gone);
    expect(await call('POST', '/api/spaces/view', { id: 's-nothing' })).toEqual(gone);
    expect(await call('POST', '/api/spaces/view', {})).toEqual(gone);
  });

  test('viewing a space that exists is accepted', async () => {
    expect(await call('POST', '/api/spaces/view', { id: 'main' })).toEqual({ status: 200, body: { ok: true } });
  });

  // manager.ts: "Default is never deleted".
  test('Default cannot be deleted: "Default is where everyone starts, so it stays."', async () => {
    expect(await call('DELETE', '/api/spaces/main')).toEqual({ status: 400, body: { error: 'Default is where everyone starts, so it stays.' } });
    expect(await names()).toEqual(['Default']);
  });

  // manager.ts reorderSpaces: "Puts the spaces in a new order: every space's id, once each."
  test('reordering takes every space id once, and refuses a partial, repeated, unknown or missing list', async () => {
    const a = (await call('POST', '/api/spaces', { name: 'Reviews' })).body.space.id as string;
    const b = (await call('POST', '/api/spaces', { name: 'Docs' })).body.space.id as string;
    const refusal = { status: 400, body: { error: 'Pass every space’s id once, in the new order.' } };
    for (const ids of [['main', a], ['main', a, a], ['main', a, 's-nothing'], 'main', undefined]) {
      expect(await call('POST', '/api/spaces/order', { ids })).toEqual(refusal);
    }
    expect(await names()).toEqual(['Default', 'Reviews', 'Docs']);
    expect(await call('POST', '/api/spaces/order', { ids: [b, 'main', a] })).toEqual({ status: 200, body: { ok: true } });
    expect(await names()).toEqual(['Docs', 'Default', 'Reviews']);
  });

  // manager.ts moveAgent: "Refused ... for Pam, who is in every space"; and an unknown worker is not at a desk.
  test('moving Pam is refused with "Pam is in every space.", and an unknown worker with 404', async () => {
    const pam = ((await call('GET', '/api/state')).body.agents as { id: string; builtInPam?: boolean }[]).find((a) => a.builtInPam)!;
    expect(await call('POST', `/api/agents/${pam.id}/move`, { spaceId: 'main' })).toEqual({ status: 400, body: { error: 'Pam is in every space.' } });
    expect(await call('POST', '/api/agents/no-such-worker/move', { spaceId: 'main' })).toEqual({ status: 404, body: { error: 'No agent no-such-worker is at a desk.' } });
  });
});
