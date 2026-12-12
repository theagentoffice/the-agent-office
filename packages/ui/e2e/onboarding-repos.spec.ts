import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const HOME = process.env.AGENT_OFFICE_E2E_HOME!;
/** The server's home folder, where the checklist looks for repos (playwright.config.ts). */
const MAC_HOME = join(HOME, 'home');
/** Repos outside the home folder, for the Mac's folder picker to find. */
const ELSEWHERE = join(HOME, 'elsewhere');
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

const repo = (path: string): void => {
  mkdirSync(path, { recursive: true });
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: path });
};

/** Nine repos under the home folder, one of them nested, so the checklist gets its filter. */
const AT_HOME = ['work/api', 'work/web', 'work/docs', 'clients/acme/portal', 'side/blog', 'side/cli', 'side/game', 'side/notes', 'side/site'];

const removeAll = async (): Promise<void> => {
  const paths = ((await call('GET', '/api/repos?refresh=1')).body.repos as Array<{ path: string }>).map((r) => r.path);
  if (paths.length) await call('POST', '/api/repos/remove-many', { paths });
};

test.beforeAll(async () => {
  await call('POST', '/api/account', { userId: USER_ID });
  // Step 2 is the one to do only while the office has no repos.
  await removeAll();
  for (const path of AT_HOME) repo(join(MAC_HOME, path));
  repo(join(ELSEWHERE, 'legacy'));
  repo(join(ELSEWHERE, 'archive', 'old-app'));
});

test.afterAll(async () => {
  await removeAll();
  for (const dir of ['work', 'clients', 'side']) rmSync(join(MAC_HOME, dir), { recursive: true, force: true });
  rmSync(ELSEWHERE, { recursive: true, force: true });
});

/** Opens the office with Pam's first-day card at step 2; `picks` are the folders the Mac's folder picker answers with, in turn. */
async function open(page: Page, picks: string[] = []): Promise<void> {
  const user = { id: USER_ID, aud: 'authenticated', role: 'authenticated', email: 'qa@example.com', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' };
  const session = { access_token: 'qa-access', refresh_token: 'qa-refresh', token_type: 'bearer', expires_in: 86400, expires_at: 4102444800, user };
  await page.addInitScript(([key, value]) => {
    localStorage.setItem(key, value);
    localStorage.setItem('agent-office.view', 'classic');
    localStorage.setItem('agent-office.standup-enabled', 'false');
    // Pam's card steps aside for an open Workers pane.
    sessionStorage.setItem('agent-office.sideHidden', '1');
  }, [STORAGE_KEY, JSON.stringify(session)] as const);
  // In a browser the server opens the Mac's folder picker.
  await page.route('**/api/folders/choose', (route) => route.fulfill({ json: { path: picks.shift() ?? null } }));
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
  // There is no coding agent signed in here, so step 1 is taken as done.
  const fill = <T extends { onboarding: Record<string, unknown> }>(holder: T): T => {
    const done = (holder.onboarding.done as string[]).filter((id) => id !== 'power' && id !== 'hire');
    holder.onboarding = { ...holder.onboarding, done: ['power', ...done], skipped: [], tourDismissed: false, tourReplay: null };
    return holder;
  };
  await page.route('**/api/state', async (route) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, json: fill((await res.json()) as { onboarding: Record<string, unknown> }) });
  });
  await page.routeWebSocket('**/ws', (ws) => {
    const server = ws.connectToServer();
    ws.onMessage((message) => server.send(message));
    server.onMessage((message) => {
      const event = JSON.parse(String(message)) as { type: string; snapshot?: { onboarding: Record<string, unknown> }; onboarding?: Record<string, unknown> };
      if (event.type === 'snapshot' && event.snapshot) fill(event.snapshot);
      if (event.type === 'onboarding') fill(event as { onboarding: Record<string, unknown> });
      ws.send(JSON.stringify(event));
    });
  });
  await page.goto('/');
  await expect(page.locator('#signIn')).toBeHidden();
}

const checklist = (page: Page) => page.locator('#guide .guide-repos');
const row = (page: Page, name: string) => checklist(page).locator('.guide-repo', { has: page.locator('b', { hasText: new RegExp(`^${name}$`) }) });

// ASK-360: step 2 of Pam's first-day card lists the repos found on the Mac to tick, rather than whole folders.
test.describe("Pam's first-day card, step 2", () => {
  test('lists each repo found under the home folder with its folder, none ticked, and filters a long list', async ({ page }) => {
    await open(page);
    await expect(page.locator('#guide')).toContainText('Found on your Mac. Tick the repos workers can work in:');
    await expect(checklist(page).locator('.guide-repo')).toHaveCount(AT_HOME.length);
    await expect(row(page, 'portal')).toContainText('~/clients/acme/portal');
    await expect(checklist(page).locator('input:checked')).toHaveCount(0);
    const add = page.locator('#guide').getByRole('button', { name: 'Add repos' });
    await expect(add).toBeDisabled();
    // The GitHub and folder path box is gone.
    await expect(page.locator('#guide').getByLabel('Repo to add')).toHaveCount(0);

    const filter = page.locator('#guide').getByLabel('Filter repos');
    await filter.fill('side/');
    await expect(checklist(page).locator('.guide-repo')).toHaveCount(5);
    await row(page, 'blog').click();
    await filter.fill('nothing-like-this');
    await expect(checklist(page)).toContainText('No repos match.');
    // A ticked repo stays ticked while it is filtered out.
    await expect(page.locator('#guide').getByRole('button', { name: 'Add 1 repo' })).toBeEnabled();
  });

  test('finds a repo with the folder picker and ticks it, and lists the repos of a folder unticked', async ({ page }) => {
    await open(page, [join(ELSEWHERE, 'legacy'), ELSEWHERE, join(MAC_HOME, 'work', 'api')]);
    await expect(checklist(page).locator('.guide-repo')).toHaveCount(AT_HOME.length);
    const find = page.locator('#guide').getByRole('button', { name: "Don't see it? Click here to find it" });

    await find.click();
    await expect(page.locator('#guide')).toContainText('Found legacy, ticked below.');
    await expect(checklist(page).locator('.guide-repo').first()).toContainText('legacy');
    await expect(row(page, 'legacy').locator('input')).toBeChecked();

    await find.click();
    await expect(page.locator('#guide')).toContainText(`Found 2 repos in ${ELSEWHERE}.`);
    await expect(row(page, 'old-app').locator('input')).not.toBeChecked();
    await expect(checklist(page).locator('.guide-repo')).toHaveCount(AT_HOME.length + 2);

    // A repo already listed is ticked, not listed twice.
    await find.click();
    await expect(row(page, 'api').locator('input')).toBeChecked();
    await expect(row(page, 'api')).toHaveCount(1);
    await expect(page.locator('#guide').getByRole('button', { name: 'Add 2 repos' })).toBeEnabled();
  });

  test('adds the ticked repos, and the step shows them ready', async ({ page }) => {
    await open(page);
    await row(page, 'api').click();
    await row(page, 'portal').click();
    await page.locator('#guide').getByRole('button', { name: 'Add 2 repos' }).click();
    await expect(page.locator('#guide .guide-step.done', { hasText: '2 repos ready' })).toBeVisible();
    const names = ((await call('GET', '/api/repos')).body.repos as Array<{ name: string }>).map((r) => r.name).sort();
    expect(names).toEqual(['api', 'portal']);

    // Add more code lists only the repos the office does not have yet.
    await page.locator('#guide').getByText('Add more code').click();
    await expect(checklist(page).locator('.guide-repo')).toHaveCount(AT_HOME.length - 2);
    await expect(row(page, 'api')).toHaveCount(0);
  });
});
