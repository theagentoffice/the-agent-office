import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const HOME = process.env.AGENT_OFFICE_E2E_HOME!;
const BASE = `http://127.0.0.1:${process.env.AGENT_OFFICE_E2E_PORT}`;
const USER_ID = '3f2b8c1e-5d4a-4b7e-8c9d-1a2b3c4d5e6f';
const STORAGE_KEY = 'sb-hxqmsyucmccdohamoapl-auth-token';

const call = async (method: string, path: string, body?: unknown) => {
  const response = await fetch(`${BASE}${path}`, {
    method,
    headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), 'x-agent-office-token': readFileSync(join(HOME, 'session-token'), 'utf8').trim() },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json().catch(() => ({}))) as Record<string, unknown> };
};

/** A repo with the team's security guide committed in it. */
const repo = (() => {
  const dir = join(mkdtempSync(join(tmpdir(), 'ao-ui-e2e-review-')), 'qa-review-app');
  mkdirSync(join(dir, '.claude', 'skills', 'security-review'), { recursive: true });
  writeFileSync(join(dir, '.claude', 'skills', 'security-review', 'SKILL.md'), '---\nname: Security review\ndescription: The team security checklist\n---\nCheck auth and secrets.\n');
  const git = (...args: string[]) => execFileSync('git', ['-C', dir, ...args], { stdio: 'ignore' });
  git('init', '-b', 'main');
  git('add', '.');
  git('-c', 'user.name=QA', '-c', 'user.email=qa@example.com', 'commit', '-m', 'init');
  return dir;
})();

const settingsOf = async () => {
  const repos = (await call('GET', '/api/automation')).body.repos as Array<{ path: string; settings: { review: boolean; reviewSkill: string | null } }>;
  return repos.find((r) => r.path.endsWith('/qa-review-app'))!.settings;
};

test.beforeAll(async () => {
  await call('POST', '/api/account', { userId: USER_ID });
  expect((await call('POST', '/api/repos/add', { path: repo })).status).toBe(200);
});

test.afterAll(async () => {
  await call('POST', '/api/repos/remove-many', { paths: [repo] });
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

const openRow = async (page: Page) => {
  await page.getByRole('button', { name: 'Settings' }).first().click();
  await page.getByRole('tab', { name: 'Repos', exact: true }).click();
  const row = page.locator('.automation-row', { hasText: 'qa-review-app' });
  await row.locator('.automation-head').click();
  return row;
};

// Issue #36: "Each repo row in Settings → Repos gets Review before the PR (on/off)", and under it an optional Review skill.
test.describe('Settings → Repos → Review before the PR', () => {
  test('is on for a new repo, and turns off for that repo alone', async ({ page }) => {
    await signedIn(page);
    const row = await openRow(page);
    const review = row.getByLabel('Review before the PR');
    await expect(review).toBeChecked();
    await expect(row).toContainText("Every worker's finished work in this repo is reviewed first.");
    await review.locator('..').click();
    await expect(review).not.toBeChecked();
    await expect(row).toContainText('Workers here open their PR as soon as the work is done.');
    await expect.poll(async () => (await settingsOf()).review).toBe(false);
    await call('PUT', '/api/automation', { path: repo, review: true });
  });

  test('offers the skills committed in the repo, saves the pick, and keeps it after a reload', async ({ page }) => {
    await signedIn(page);
    const row = await openRow(page);
    const skill = row.getByLabel('Review skill');
    await expect(skill).toHaveValue('');
    await expect(skill.locator('option', { hasText: 'Security review (in the repo)' })).toHaveCount(1);
    await skill.selectOption('security-review');
    await expect.poll(async () => (await settingsOf()).reviewSkill).toBe('security-review');
    await page.reload();
    await expect(page.locator('#signIn')).toBeHidden();
    await expect((await openRow(page)).getByLabel('Review skill')).toHaveValue('security-review');
    await call('PUT', '/api/automation', { path: repo, reviewSkill: null });
  });

  test('refuses a skill the repo does not have, and keeps what was saved', async () => {
    for (const body of [{ reviewSkill: 'no-such-skill' }, { reviewSkill: 3 }, { review: 'yes' }]) {
      expect((await call('PUT', '/api/automation', { path: repo, ...body })).status, JSON.stringify(body)).toBe(400);
    }
    expect(await settingsOf()).toMatchObject({ review: true, reviewSkill: null });
  });
});
