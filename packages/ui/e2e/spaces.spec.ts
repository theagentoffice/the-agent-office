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

const row = (page: Page) => page.locator('#spaces');
// Folded into the overflow tab, a tab is hidden, and counted all the same.
const tabs = (page: Page) => row(page).getByRole('tablist', { name: 'Spaces' }).getByRole('tab', { includeHidden: true });
const current = (page: Page) => row(page).getByRole('tab', { selected: true });
const tab = (page: Page, name: string) => row(page).getByRole('tab', { name: new RegExp(`^${name}:`) });
const add = (page: Page) => row(page).getByRole('button', { name: 'Add a space' });
const more = (page: Page) => row(page).locator('.space-more');
const editor = (page: Page, name: string) => page.getByRole('dialog', { name: `Edit ${name}` });
const mod = (page: Page) => page.evaluate(() => (/Mac|iPhone|iPad/.test(navigator.platform) ? 'Meta' : 'Control'));

async function edit(page: Page, name: string): Promise<void> {
  await tab(page, name).hover();
  await row(page).getByRole('button', { name: `Edit ${name}` }).click();
  await expect(editor(page, name)).toBeVisible();
}

/** Makes spaces through the API and waits for their tabs. */
async function make(page: Page, ...names: string[]): Promise<void> {
  for (const name of names) await call('POST', '/api/spaces', { name });
  await expect(tabs(page)).toHaveCount(names.length + 1);
}

test.describe('Spaces as tabs', () => {
  test.beforeEach(async ({ page }) => {
    await signedIn(page);
  });

  // spaces.ts: "a row of tabs under the HUD, one per space as in Chrome ... with a + tab last to add one".
  test('a new office shows one tab, for the Default space with no desks taken, then +, and no list', async ({ page }) => {
    await expect(tabs(page)).toHaveCount(1);
    await expect(current(page)).toHaveAccessibleName('Default: 0 at desks');
    await expect(current(page).locator('.space-name')).toHaveText('Default');
    await expect(current(page).locator('.space-count')).toHaveText('0');
    await expect(add(page)).toBeEnabled();
    await expect(more(page)).toBeHidden();
    await expect(page.getByRole('menu')).toHaveCount(0);
  });

  test('with three spaces it shows three tabs and +, in their order, and no overflow', async ({ page }) => {
    await make(page, 'Reviews', 'Docs');
    await expect(tabs(page)).toHaveText([/Default/, /Reviews/, /Docs/]);
    await expect(add(page)).toBeVisible();
    await expect(more(page)).toBeHidden();
  });

  // spaces.ts: "A tab's pencil edits its space (name, skin and delete)".
  test('a tab shows its pencil when pointed at, always on the current tab, and it opens the name, the skins and Delete', async ({ page }) => {
    await make(page, 'Reviews');
    const pencil = row(page).getByRole('button', { name: 'Edit Reviews' });
    await page.mouse.move(5, 500);
    await expect(row(page).getByRole('button', { name: 'Edit Default' })).toBeVisible();
    await expect(pencil).toBeHidden();
    await tab(page, 'Reviews').hover();
    await expect(pencil).toBeVisible();
    await pencil.click();
    await expect(editor(page, 'Reviews').getByLabel('Rename Reviews')).toBeFocused();
    await expect(editor(page, 'Reviews').getByRole('radiogroup', { name: 'Skin for Reviews' })).toBeVisible();
    await expect(editor(page, 'Reviews').getByRole('button', { name: 'Delete Reviews' })).toBeEnabled();
  });

  // styles.css: on another tab the pencil floats over the count, so a badge there makes it move into the row instead.
  test('the pencil on another tab does not cover its badge, and only that tab widens', async ({ page }) => {
    await make(page, 'Reviews', 'Docs');
    // A worker waiting on you is what makes the badge; the tab is given one here so the test needs no worker.
    await page.evaluate(() => {
      const badge = document.createElement('span');
      badge.className = 'space-badge';
      badge.textContent = '1';
      document.querySelector<HTMLElement>('.space-tab-wrap:not(.on) .space-tab')!.appendChild(badge);
    });
    const badged = row(page).locator('.space-tab-wrap', { has: page.locator('.space-badge') });
    const plain = row(page).locator('.space-tab-wrap:not(.on)', { hasNot: page.locator('.space-badge') });
    const width = async (wrap: typeof badged) => (await wrap.boundingBox())!.width;
    await page.mouse.move(5, 500);
    const [badgedAt, plainAt] = [await width(badged), await width(plain)];
    await badged.hover();
    await expect(badged.locator('.space-tab-edit')).toBeVisible();
    const [badge, pencil] = [(await badged.locator('.space-badge').boundingBox())!, (await badged.locator('.space-tab-edit').boundingBox())!];
    expect(badge.x + badge.width).toBeLessThanOrEqual(pencil.x);
    expect(await width(badged)).toBeGreaterThan(badgedAt);
    await expect(badged.locator('.space-count')).toBeVisible();
    await plain.hover();
    expect(await width(plain)).toBe(plainAt);
  });

  // protocol.ts / manager.ts: "Default is never deleted".
  test('Default can be edited but has no Delete', async ({ page }) => {
    await edit(page, 'Default');
    await expect(editor(page, 'Default').getByRole('button', { name: /Delete/ })).toHaveCount(0);
  });

  // store.ts createSpace: "Adds a space after the others ... and switches to it."
  test('+ turns into a name box, and Enter adds the space as the last tab and shows it', async ({ page }) => {
    await add(page).click();
    await page.getByLabel('Name the new space').fill('Reviews');
    await page.keyboard.press('Enter');
    await expect(current(page).locator('.space-name')).toHaveText('Reviews');
    await expect(tabs(page)).toHaveText([/Default/, /Reviews/]);
    await expect(add(page)).toBeVisible();
    expect(await names()).toEqual(['Default', 'Reviews']);
  });

  test('Escape, or an empty name, in the new space box adds nothing', async ({ page }) => {
    await add(page).click();
    await expect(page.getByLabel('Name the new space')).toBeFocused();
    await page.getByLabel('Name the new space').fill('Nope');
    await page.keyboard.press('Escape');
    await expect(add(page)).toBeVisible();
    await add(page).click();
    await expect(page.getByLabel('Name the new space')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(add(page)).toBeVisible();
    expect(await names()).toEqual(['Default']);
    await expect(tabs(page)).toHaveCount(1);
  });

  // SPACE_NAME_MAX = 30; a tab shows 18 characters and the whole name in its tooltip.
  test('a 30-character name is saved, a 31st cannot be typed, and the tab cuts it with "…" with the whole name in its tooltip', async ({ page }) => {
    const name = 'Platform reliability and docs!';
    expect(name).toHaveLength(30);
    await add(page).click();
    await page.getByLabel('Name the new space').pressSequentially(`${name}X`);
    await expect(page.getByLabel('Name the new space')).toHaveValue(name);
    await page.keyboard.press('Enter');
    await expect(current(page).locator('.space-name')).toHaveText('Platform reliabil…');
    // tooltip.ts lifts the title into its own bubble while the tab is pointed at.
    await current(page).hover();
    await expect(page.locator('#appTooltip')).toHaveText(new RegExp(`^${name} \\(`));
    expect(await names()).toEqual(['Default', name]);
  });

  test('the editor renames a space, and so does a double click on its tab', async ({ page }) => {
    await make(page, 'Reviews');
    await edit(page, 'Reviews');
    await page.getByLabel('Rename Reviews').fill('Reviewing');
    await page.keyboard.press('Enter');
    await expect(tab(page, 'Reviewing')).toBeVisible();
    await tab(page, 'Reviewing').dblclick();
    await page.getByLabel('Rename Reviewing').fill('Docs');
    await page.keyboard.press('Enter');
    await expect(tab(page, 'Docs')).toBeVisible();
    expect(await names()).toEqual(['Default', 'Docs']);
  });

  // spaces.ts deleteStep: 'Delete at the foot of a space's editor, then "Delete name?" to be sure'.
  test('Delete asks to be sure: Cancel keeps the space, Delete removes it and the screen falls back to the first space', async ({ page }) => {
    await make(page, 'Reviews');
    await tab(page, 'Reviews').click();
    await expect(current(page).locator('.space-name')).toHaveText('Reviews');
    await edit(page, 'Reviews');
    await editor(page, 'Reviews').getByRole('button', { name: 'Delete Reviews' }).click();
    await expect(editor(page, 'Reviews')).toContainText('Delete Reviews?');
    await editor(page, 'Reviews').getByRole('button', { name: 'Cancel' }).click();
    await expect(editor(page, 'Reviews').getByRole('button', { name: 'Delete Reviews' })).toBeFocused();
    expect(await names()).toEqual(['Default', 'Reviews']);
    await editor(page, 'Reviews').getByRole('button', { name: 'Delete Reviews' }).click();
    await editor(page, 'Reviews').getByRole('button', { name: 'Delete', exact: true }).click();
    // store.ts setSpaces: "a deleted space on screen gives way to the first".
    await expect(current(page).locator('.space-name')).toHaveText('Default');
    await expect(tabs(page)).toHaveCount(1);
    expect(await names()).toEqual(['Default']);
  });

  test('clicking a tab switches to it', async ({ page }) => {
    await make(page, 'Reviews');
    await tab(page, 'Reviews').click();
    await expect(current(page).locator('.space-name')).toHaveText('Reviews');
    await expect(tab(page, 'Default')).toHaveAttribute('aria-selected', 'false');
  });

  // shortcuts.ts: "Cmd + 1–9: Switch to that space. Shows the space at that place in the tabs."
  test('Cmd+1–9 shows the space at that place in the tabs, and a number past the last does nothing', async ({ page }) => {
    await make(page, 'Reviews', 'Docs');
    const key = await mod(page);
    await expect(async () => {
      await page.locator('body').click({ position: { x: 5, y: 500 } });
      await page.keyboard.press(`${key}+Digit3`);
      await expect(current(page).locator('.space-name')).toHaveText('Docs', { timeout: 500 });
    }).toPass();
    await page.keyboard.press(`${key}+Digit2`);
    await expect(current(page).locator('.space-name')).toHaveText('Reviews');
    await page.keyboard.press(`${key}+Digit1`);
    await expect(current(page).locator('.space-name')).toHaveText('Default');
    await page.keyboard.press(`${key}+Digit9`);
    await expect(current(page).locator('.space-name')).toHaveText('Default');
  });

  // shortcuts.ts: "Next space: Switches to the space after this one, from the last back round to the first."
  test('Next space and Previous space step through the tabs and wrap round the ends', async ({ page }) => {
    await make(page, 'Reviews');
    const key = await mod(page);
    await expect(async () => {
      await page.locator('body').click({ position: { x: 5, y: 500 } });
      await page.keyboard.press(`${key}+ArrowRight`);
      await expect(current(page).locator('.space-name')).toHaveText('Reviews', { timeout: 500 });
    }).toPass();
    await page.keyboard.press(`${key}+ArrowRight`);
    await expect(current(page).locator('.space-name')).toHaveText('Default');
    await page.keyboard.press(`${key}+ArrowLeft`);
    await expect(current(page).locator('.space-name')).toHaveText('Reviews');
  });

  test('← and → move between the tabs, the overflow tab and +, and Enter switches', async ({ page }) => {
    await make(page, 'Reviews');
    await tab(page, 'Default').focus();
    await page.keyboard.press('ArrowRight');
    await expect(tab(page, 'Reviews')).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await expect(add(page)).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await expect(tab(page, 'Default')).toBeFocused();
    await page.keyboard.press('ArrowLeft');
    await expect(add(page)).toBeFocused();
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('Enter');
    await expect(current(page).locator('.space-name')).toHaveText('Reviews');
    // Tab reaches the pencil after its tab.
    await page.keyboard.press('Tab');
    await expect(row(page).getByRole('button', { name: 'Edit Reviews' })).toBeFocused();
  });

  // spaces.ts moveSpace, with the order route: "Puts the spaces in a new order".
  test('Cmd+Shift+← / → moves a focused tab, the office keeps the order, and Cmd+1–9 follows it', async ({ page }) => {
    await make(page, 'Reviews', 'Docs');
    const key = await mod(page);
    await tab(page, 'Docs').focus();
    await page.keyboard.press(`${key}+Shift+ArrowLeft`);
    await expect(tabs(page)).toHaveText([/Default/, /Docs/, /Reviews/]);
    await expect(tab(page, 'Docs')).toBeFocused();
    await page.keyboard.press(`${key}+Shift+ArrowLeft`);
    await expect(tabs(page)).toHaveText([/Docs/, /Default/, /Reviews/]);
    await expect.poll(names).toEqual(['Docs', 'Default', 'Reviews']);
    await page.locator('body').click({ position: { x: 5, y: 500 } });
    await page.keyboard.press(`${key}+Digit1`);
    await expect(current(page).locator('.space-name')).toHaveText('Docs');
  });

  test('a tab dragged onto another moves there', async ({ page }) => {
    await make(page, 'Reviews', 'Docs');
    const wrap = (name: string) => row(page).locator('.space-tab-wrap', { has: page.getByRole('tab', { name: new RegExp(`^${name}:`) }) });
    await wrap('Docs').dragTo(wrap('Default'), { targetPosition: { x: 4, y: 10 } });
    await expect(tabs(page)).toHaveText([/Docs/, /Default/, /Reviews/]);
    await expect.poll(names).toEqual(['Docs', 'Default', 'Reviews']);
  });

  // spaces.ts layout(): "folding the last ones into the overflow tab, never the current one".
  test('narrowed, the last tabs fold into one "+N" tab with the rest in its list, the current tab and + still showing; widened, they come back', async ({ page }) => {
    await make(page, 'Reviews', 'Docs', 'Billing', 'Platform', 'Support', 'Research');
    // Wide enough for every tab, beside the level and the HUD's buttons.
    await page.setViewportSize({ width: 2000, height: 1000 });
    await tab(page, 'Research').click();
    await page.setViewportSize({ width: 560, height: 900 });
    await expect(more(page)).toBeVisible();
    await expect(current(page).locator('.space-name')).toHaveText('Research');
    await expect(current(page)).toBeVisible();
    await expect(add(page)).toBeVisible();
    const shown = await tabs(page).filter({ visible: true }).count();
    await expect(more(page)).toHaveText(`+${7 - shown}`);
    await more(page).click();
    const list = page.getByRole('menu', { name: 'More spaces' });
    await expect(list.getByRole('menuitemradio')).toHaveCount(7 - shown);
    // The first ones show, so Reviews is a tab and Support, the second last, is in the list.
    await expect(tab(page, 'Reviews')).toBeVisible();
    await list.getByRole('menuitemradio', { name: /^Support/ }).click();
    await expect(current(page).locator('.space-name')).toHaveText('Support');
    await expect(current(page)).toBeVisible();
    await page.setViewportSize({ width: 2000, height: 1000 });
    await expect(more(page)).toBeHidden();
    await expect(tabs(page).filter({ visible: true })).toHaveCount(7);
  });

  // spaces.ts: "An office has at most 9 spaces." is the title of + once the ninth exists.
  test('+ is disabled with "An office has at most 9 spaces." once there are nine', async ({ page }) => {
    for (let i = 2; i <= 9; i++) await call('POST', '/api/spaces', { name: `Space ${i}` });
    await expect.poll(async () => (await spaces()).length).toBe(9);
    await page.reload();
    await expect(page.locator('#signIn')).toBeHidden();
    await expect(tabs(page)).toHaveCount(9);
    await expect(add(page)).toBeDisabled();
    await expect(add(page)).toHaveAttribute('title', 'An office has at most 9 spaces.');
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
