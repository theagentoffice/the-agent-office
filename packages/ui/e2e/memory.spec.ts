import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const HOME = process.env.AGENT_OFFICE_E2E_HOME!;
const USER_ID = '3f2b8c1e-5d4a-4b7e-8c9d-1a2b3c4d5e6f';
const STORAGE_KEY = 'sb-hxqmsyucmccdohamoapl-auth-token';
const REPO_NAME = 'scratch-repo';

const api = (path: string, init: RequestInit = {}) =>
  fetch(`http://127.0.0.1:${process.env.AGENT_OFFICE_E2E_PORT}${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', 'x-agent-office-token': readFileSync(join(HOME, 'session-token'), 'utf8').trim() },
  });

let repoPath = '';

// Playwright restarts the worker after a failed test, which runs beforeAll again.
// Keeping the path under HOME reuses the first repo instead of adding a second one.
test.beforeAll(async () => {
  const saved = join(HOME, 'scratch-repo-path');
  if (existsSync(saved)) {
    repoPath = readFileSync(saved, 'utf8');
    return;
  }
  const root = mkdtempSync(join(tmpdir(), 'ao-ui-e2e-repo-'));
  repoPath = join(root, REPO_NAME);
  mkdirSync(repoPath);
  const git = (...args: string[]) => execFileSync('git', ['-C', repoPath, ...args], { stdio: 'ignore' });
  git('init', '-b', 'main');
  writeFileSync(join(repoPath, 'README.md'), 'scratch\n');
  git('add', '.');
  git('-c', 'user.name=QA', '-c', 'user.email=qa@example.com', 'commit', '-m', 'init');
  await api('/api/account', { method: 'POST', body: JSON.stringify({ userId: USER_ID }) });
  const added = await api('/api/repos/add', { method: 'POST', body: JSON.stringify({ path: repoPath }) });
  expect(added.status).toBe(200);
  writeFileSync(saved, repoPath);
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

async function openSettingsTab(page: Page, tab: string): Promise<void> {
  await page.getByRole('button', { name: 'Settings' }).first().click();
  await page.getByRole('tab', { name: tab, exact: true }).click();
}


const lessons = async () => ((await (await api('/api/memories?repo=*')).json()) as { memories: { id: number; lesson: string; kind: string; files: string[] }[] }).memories;
const seeded: number[] = [];
// A DELETE with a JSON content type and no body is refused, so it sends an empty one.
const forget = (id: number) => api(`/api/memories/${id}`, { method: 'DELETE', body: '{}' });

async function seed(lesson: string): Promise<number> {
  const res = await api('/api/memories', { method: 'POST', body: JSON.stringify({ repo: '*', lesson }) });
  const id = ((await res.json()) as { memory: { id: number } }).memory.id;
  seeded.push(id);
  return id;
}

async function openGlobalMemory(page: Page): Promise<void> {
  await signedIn(page);
  await openSettingsTab(page, 'Memory');
  await page.locator('#memoryRepo').selectOption({ label: 'All repos (global)' });
}

test.afterEach(async () => {
  for (const id of seeded.splice(0)) await forget(id);
  for (const m of await lessons()) if (m.lesson.startsWith('QA memory')) await forget(m.id);
});

// What the tab does: memory.ts says it holds "the lessons Office Memory keeps for a repo, or the global ones ... to read, search, add to,
// correct, delete and export." The exact wording of its messages ("Lesson saved.", "Lesson deleted.", "Write the lesson first.", and
// "Delete this lesson? Workers will no longer be briefed with it.") is not written down anywhere else. gt3240 confirmed in the ASK-372 job
// that the current wording is the intended wording, so these assertions hold it to that. His answer was about the Memory tab's wording as a
// whole, so it covers the Export button's messages too: "Exported global-memories.md." and "Could not export:". The same goes for the
// messages when the office refuses a change: "Could not load memories:", "Could not save:" and "Could not delete:".
test.describe('Memory tab', () => {
  test('correct: editing a lesson saves the new words, kind and related files, and says "Lesson saved."', async ({ page }) => {
    const id = await seed('QA memory before');
    await openGlobalMemory(page);
    const card = page.locator(`.memory-card[data-memory-id="${id}"]`);
    await card.getByRole('button', { name: 'Edit lesson' }).click();
    const form = page.getByRole('form', { name: 'Edit lesson' });
    await form.getByLabel('Lesson').fill('QA memory after');
    await form.getByLabel('Kind').selectOption({ label: 'Gotcha' });
    await form.getByLabel('Related files').fill('src/api.ts, src/api.test.ts');
    await form.getByRole('button', { name: 'Save' }).click();
    await expect(page.locator('#memoryStatus')).toHaveText('Lesson saved.');
    await expect(card.locator('.memory-lesson')).toHaveText('QA memory after');
    await expect(card.getByRole('list', { name: 'Related files' }).locator('li')).toHaveText(['src/api.ts', 'src/api.test.ts']);
    expect((await lessons()).find((m) => m.id === id)).toMatchObject({ lesson: 'QA memory after', kind: 'gotcha', files: ['src/api.ts', 'src/api.test.ts'] });
  });

  test('cancel: Cancel and Escape leave the edit form without changing the lesson', async ({ page }) => {
    const id = await seed('QA memory unchanged');
    await openGlobalMemory(page);
    const card = page.locator(`.memory-card[data-memory-id="${id}"]`);
    for (const leave of ['Cancel', 'Escape']) {
      await card.getByRole('button', { name: 'Edit lesson' }).click();
      const form = page.getByRole('form', { name: 'Edit lesson' });
      await form.getByLabel('Lesson').fill('QA memory typed and thrown away');
      if (leave === 'Cancel') await form.getByRole('button', { name: 'Cancel' }).click();
      else await form.getByLabel('Lesson').press('Escape');
      await expect(form).toBeHidden();
      await expect(page.locator('#settingsPanel')).toBeVisible();
      await expect(card.locator('.memory-lesson')).toHaveText('QA memory unchanged');
    }
    expect((await lessons()).find((m) => m.id === id)?.lesson).toBe('QA memory unchanged');
  });

  test('error: adding an empty lesson says "Write the lesson first." and adds nothing', async ({ page }) => {
    await openGlobalMemory(page);
    const before = (await lessons()).length;
    await page.locator('#memoryAdd').click();
    const form = page.getByRole('form', { name: 'Add a lesson' });
    await form.getByLabel('Lesson').fill('   ');
    await form.getByRole('button', { name: 'Add lesson' }).click();
    await expect(form.getByRole('alert')).toHaveText('Write the lesson first.');
    expect((await lessons()).length).toBe(before);
  });

  test('cancel: Cancel closes the add form and adds nothing', async ({ page }) => {
    await openGlobalMemory(page);
    const before = (await lessons()).length;
    await page.locator('#memoryAdd').click();
    const form = page.getByRole('form', { name: 'Add a lesson' });
    await form.getByLabel('Lesson').fill('QA memory never added');
    await form.getByRole('button', { name: 'Cancel' }).click();
    await expect(form).toBeHidden();
    await expect(page.getByText('QA memory never added')).toHaveCount(0);
    expect((await lessons()).length).toBe(before);
  });

  test('delete: asks first, Keep keeps the lesson, Delete removes it and says "Lesson deleted."', async ({ page }) => {
    const id = await seed('QA memory to delete');
    await openGlobalMemory(page);
    const card = page.locator(`.memory-card[data-memory-id="${id}"]`);
    await card.getByRole('button', { name: 'Delete lesson' }).click();
    const confirm = card.getByRole('group', { name: 'Confirm delete' });
    await expect(confirm).toContainText('Delete this lesson? Workers will no longer be briefed with it.');
    await confirm.getByRole('button', { name: 'Keep' }).click();
    await expect(confirm).toBeHidden();
    await expect(card).toBeVisible();
    expect((await lessons()).some((m) => m.id === id)).toBe(true);

    await card.getByRole('button', { name: 'Delete lesson' }).click();
    await card.getByRole('group', { name: 'Confirm delete' }).getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(page.locator('#memoryStatus')).toHaveText('Lesson deleted.');
    await expect(card).toBeHidden();
    expect((await lessons()).some((m) => m.id === id)).toBe(false);
  });

  // The tab's Export button is titled "Download these memories as Markdown".
  test('export: Export downloads the lessons as global-memories.md and says "Exported global-memories.md."', async ({ page }) => {
    await seed('QA memory to export');
    await openGlobalMemory(page);
    const download = page.waitForEvent('download');
    await page.locator('#memoryExport').click();
    const file = await download;
    expect(file.suggestedFilename()).toBe('global-memories.md');
    expect(readFileSync((await file.path())!, 'utf8')).toContain('QA memory to export');
    await expect(page.locator('#memoryStatus')).toHaveText('Exported global-memories.md.');
    await expect(page.locator('#memoryExport')).toBeEnabled();
  });

  test('export error: when the office cannot make the file it says "Could not export:" and Export works again', async ({ page }) => {
    await seed('QA memory export fails');
    await openGlobalMemory(page);
    await page.route('**/api/memories/export*', (route) => route.fulfill({ status: 500, json: { error: 'disk full' } }));
    await page.locator('#memoryExport').click();
    await expect(page.locator('#memoryStatus')).toContainText('Could not export:');
    await expect(page.locator('#memoryExport')).toBeEnabled();
  });

  test('load error: when the lessons cannot be loaded it says "Could not load memories:" and Try again shows them', async ({ page }) => {
    await seed('QA memory behind a failed load');
    const list = (url: URL) => url.pathname === '/api/memories';
    await page.route(list, (route) => (route.request().method() === 'GET' ? route.fulfill({ status: 500, json: { error: 'disk full' } }) : route.fallback()));
    await openGlobalMemory(page);
    await expect(page.getByRole('alert').filter({ hasText: 'Could not load memories:' })).toBeVisible();
    await page.unroute(list);
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect(page.getByText('QA memory behind a failed load')).toBeVisible();
  });

  test('save error: when the office refuses a lesson it says "Could not save:", keeps what was typed, and Add lesson works again', async ({ page }) => {
    await openGlobalMemory(page);
    const refuse = (route: { fulfill(options: { status: number; json: unknown }): Promise<void> }) => route.fulfill({ status: 500, json: { error: 'disk full' } });
    await page.route((url) => url.pathname === '/api/memories', refuse, { times: 1 });
    await page.locator('#memoryAdd').click();
    const form = page.getByRole('form', { name: 'Add a lesson' });
    await form.getByLabel('Lesson').fill('QA memory refused once');
    await form.getByRole('button', { name: 'Add lesson' }).click();
    await expect(form.getByRole('alert')).toContainText('Could not save:');
    await expect(form.getByLabel('Lesson')).toHaveValue('QA memory refused once');
    await form.getByRole('button', { name: 'Add lesson' }).click();
    await expect(page.locator('#memoryStatus')).toHaveText('Lesson added.');
  });

  test('delete error: when the office refuses a delete it says "Could not delete:", keeps the lesson, and Delete works again', async ({ page }) => {
    const id = await seed('QA memory that cannot be deleted yet');
    await openGlobalMemory(page);
    const card = page.locator(`.memory-card[data-memory-id="${id}"]`);
    await page.route((url) => url.pathname === `/api/memories/${id}`, (route) => route.fulfill({ status: 500, json: { error: 'disk full' } }), { times: 1 });
    await card.getByRole('button', { name: 'Delete lesson' }).click();
    const confirm = card.getByRole('group', { name: 'Confirm delete' });
    await confirm.getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(confirm).toContainText('Could not delete:');
    await expect(card).toBeVisible();
    await confirm.getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(page.locator('#memoryStatus')).toHaveText('Lesson deleted.');
    await expect(card).toBeHidden();
  });
});
