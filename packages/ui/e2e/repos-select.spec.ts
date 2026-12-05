import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const HOME = process.env.AGENT_OFFICE_E2E_HOME!;
const BASE = `http://127.0.0.1:${process.env.AGENT_OFFICE_E2E_PORT}`;
const USER_ID = '3f2b8c1e-5d4a-4b7e-8c9d-1a2b3c4d5e6f';
const STORAGE_KEY = 'sb-hxqmsyucmccdohamoapl-auth-token';
const NAMES = ['qa-pick-one', 'qa-pick-two', 'qa-pick-three'];

const paths: Record<string, string> = {};

const call = async (method: string, path: string, body?: unknown) => {
  const response = await fetch(`${BASE}${path}`, {
    method,
    headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), 'x-agent-office-token': readFileSync(join(HOME, 'session-token'), 'utf8').trim() },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json().catch(() => ({}))) as { error?: string; repos?: { name: string; path: string }[] } };
};

const listed = async (): Promise<string[]> => ((await call('GET', '/api/repos')).body.repos ?? []).map((r) => r.name);

// Playwright restarts the worker after a failed test, which runs beforeAll again: the repos are kept under HOME.
async function addRepos(): Promise<void> {
  const saved = join(HOME, 'repos-select-paths.json');
  if (!existsSync(saved)) {
    const root = mkdtempSync(join(tmpdir(), 'ao-ui-e2e-pick-'));
    for (const name of NAMES) {
      const dir = join(root, name);
      mkdirSync(dir);
      const git = (...args: string[]) => execFileSync('git', ['-C', dir, ...args], { stdio: 'ignore' });
      git('init', '-b', 'main');
      writeFileSync(join(dir, 'README.md'), `${name}\n`);
      git('add', '.');
      git('-c', 'user.name=QA', '-c', 'user.email=qa@example.com', 'commit', '-m', 'init');
      paths[name] = dir;
    }
    writeFileSync(saved, JSON.stringify(paths));
  } else Object.assign(paths, JSON.parse(readFileSync(saved, 'utf8')));
  for (const name of NAMES) expect((await call('POST', '/api/repos/add', { path: paths[name] })).status).toBe(200);
}

test.beforeAll(async () => {
  await call('POST', '/api/account', { userId: USER_ID });
});

// Each test starts with the three repos added, and leaves none of them in the office.
test.beforeEach(async ({ page }) => {
  await addRepos();
  await signedIn(page);
  await page.getByRole('button', { name: 'Settings' }).first().click();
  await page.getByRole('tab', { name: 'Repos', exact: true }).click();
  await expect(tick(page, NAMES[0]!)).toBeVisible();
});

test.afterEach(async () => {
  await call('POST', '/api/repos/remove-many', { paths: NAMES.map((n) => paths[n]) });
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

const tick = (page: Page, name: string) => page.getByRole('checkbox', { name: `Select ${name}`, exact: true });
// A Check again that went through: GitHub was asked afresh and answered, and the status line is empty rather than an error.
const checkAgain = async (page: Page) => {
  const answered = page.waitForResponse((r) => r.url().includes('/api/repos/github-accounts?refresh=1') && r.ok());
  await page.getByRole('button', { name: 'Check again', exact: true }).click();
  await answered;
  await expect(page.locator('.gh-accounts > .msg-line')).toHaveText('');
};
const deleteSelected = (page: Page, count: number) => page.getByRole('button', { name: `Delete selected (${count})` });

// ASK-94: "Each repo row gets a checkbox, and a Delete selected (N) button appears next to Check again once any repo is ticked.
// It removes the ticked repos in one call ... Ticks survive Check again; repos that disappear drop out."
test.describe('Settings → Repos: select and delete repos', () => {
  test('each repo has a checkbox, and Delete selected shows only once one is ticked, counting the ticks', async ({ page }) => {
    await expect(page.getByRole('button', { name: /^Delete selected/ })).toBeHidden();
    await tick(page, NAMES[0]!).check();
    await expect(deleteSelected(page, 1)).toBeVisible();
    await tick(page, NAMES[1]!).check();
    await expect(deleteSelected(page, 2)).toBeVisible();
    await tick(page, NAMES[1]!).uncheck();
    await expect(deleteSelected(page, 1)).toBeVisible();
    await tick(page, NAMES[0]!).uncheck();
    await expect(page.getByRole('button', { name: /^Delete selected/ })).toBeHidden();
  });

  test('ticks survive Check again', async ({ page }) => {
    await tick(page, NAMES[0]!).check();
    await checkAgain(page);
    await expect(tick(page, NAMES[0]!)).toBeChecked();
    await expect(tick(page, NAMES[1]!)).not.toBeChecked();
    await expect(deleteSelected(page, 1)).toBeVisible();
  });

  test('Delete selected removes only the ticked repos, says how many, and leaves their folders on disk', async ({ page }) => {
    await tick(page, NAMES[0]!).check();
    await tick(page, NAMES[2]!).check();
    await deleteSelected(page, 2).click();

    await expect(page.getByText('Removed 2 repos from the office. Their folders are still on disk; Add repo brings them back.')).toBeVisible();
    await expect(tick(page, NAMES[0]!)).toHaveCount(0);
    await expect(tick(page, NAMES[2]!)).toHaveCount(0);
    await expect(tick(page, NAMES[1]!)).toBeVisible();
    await expect(page.getByRole('button', { name: /^Delete selected/ })).toBeHidden();
    const names = await listed();
    expect(names).toContain(NAMES[1]);
    expect(names).not.toContain(NAMES[0]);
    expect(names).not.toContain(NAMES[2]);
    expect(existsSync(paths[NAMES[0]!]!)).toBe(true);
    expect(existsSync(paths[NAMES[2]!]!)).toBe(true);
  });

  test('removing one ticked repo says "Removed 1 repo from the office. Its folder is still on disk; Add repo brings it back."', async ({ page }) => {
    await tick(page, NAMES[1]!).check();
    await deleteSelected(page, 1).click();
    await expect(page.getByText('Removed 1 repo from the office. Its folder is still on disk; Add repo brings it back.')).toBeVisible();
    await expect(tick(page, NAMES[1]!)).toHaveCount(0);
  });

  test('a repo removed elsewhere drops out of the ticks at the next Check again', async ({ page }) => {
    await tick(page, NAMES[0]!).check();
    await tick(page, NAMES[1]!).check();
    await expect(deleteSelected(page, 2)).toBeVisible();
    expect((await call('POST', '/api/repos/remove', { path: paths[NAMES[0]!] })).status).toBe(200);
    await checkAgain(page);
    await expect(tick(page, NAMES[0]!)).toHaveCount(0);
    await expect(deleteSelected(page, 1)).toBeVisible();
  });

  test('the API refuses an empty list, or paths that are not text, with "Say which repos to remove."', async () => {
    for (const paths of [[], [''], [5], 'not-a-list']) {
      expect(await call('POST', '/api/repos/remove-many', { paths })).toEqual({ status: 400, body: { error: 'Say which repos to remove.' } });
    }
    expect(await call('POST', '/api/repos/remove-many', {})).toEqual({ status: 400, body: { error: 'Say which repos to remove.' } });
  });
});
