import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const HOME = process.env.AGENT_OFFICE_E2E_HOME!;
const USER_ID = '3f2b8c1e-5d4a-4b7e-8c9d-1a2b3c4d5e6f';
const STORAGE_KEY = 'sb-hxqmsyucmccdohamoapl-auth-token';
const REPO_NAME = 'scratch-repo';

let repoPath = '';

const api = (path: string, init: RequestInit = {}) =>
  fetch(`http://127.0.0.1:${process.env.AGENT_OFFICE_E2E_PORT}${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', 'x-agent-office-token': readFileSync(join(HOME, 'session-token'), 'utf8').trim() },
  });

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

test.describe('Settings → Repos', () => {
  test.beforeEach(async ({ page }) => {
    await signedIn(page);
    await openSettingsTab(page, 'Repos');
  });

  test('the Repos tab says it holds repositories, their GitHub accounts, and Automatic QA and Auto-development', async ({ page }) => {
    await expect(page.locator('#settingsSub')).toHaveText('Repositories, their GitHub accounts, and Automatic QA and Auto-development');
    await expect(page.getByRole('tab', { name: 'Repos', exact: true })).toHaveAttribute('aria-selected', 'true');
  });

  test('the repo is listed with Automatic QA and Auto-development both off', async ({ page }) => {
    const row = page.locator('.automation-row', { hasText: REPO_NAME });
    await expect(row).toBeVisible();
    await expect(row.locator('.pill')).toHaveText('Off');
  });

  test('the Agents tab no longer lists repositories', async ({ page }) => {
    await page.getByRole('tab', { name: 'Agents', exact: true }).click();
    await expect(page.locator('#settingsSub')).toHaveText('Coding agents and auto-compact for the office');
    await expect(page.locator('.automation')).toHaveCount(0);
  });

  // Auto-compact card: "Each agent's workers compact their context once it is this full"; a slider for each agent that is on.
  const LABELS: Record<string, string> = { claude: 'Claude Code', acp: 'Cursor', copilot: 'Copilot', codex: 'Codex' };
  const enabledAgents = async () => ((await (await api('/api/state')).json()) as { enabledRunners: string[] }).enabledRunners;

  test('Agents → Auto-compact has a 30 to 90 slider in steps of 5 for each agent that is on, an "Agent\'s default" box, and no office-wide slider', async ({ page }) => {
    const agents = await enabledAgents();
    expect(agents.length).toBeGreaterThan(0);
    await page.getByRole('tab', { name: 'Agents', exact: true }).click();
    const card = page.locator('#autoCompactCard');
    await expect(card.getByText('Auto-compact', { exact: true })).toBeVisible();
    await expect(card.locator('input[type=range]')).toHaveCount(agents.length);
    for (const agent of agents) {
      const slider = card.getByRole('slider', { name: `${LABELS[agent]} auto-compact at`, exact: true });
      await expect(slider).toHaveAttribute('min', '30');
      await expect(slider).toHaveAttribute('max', '90');
      await expect(slider).toHaveAttribute('step', '5');
      await expect(slider).toHaveValue('65');
      await expect(slider).toBeEnabled();
    }
    await expect(card.getByRole('checkbox', { name: "Agent's default" })).toHaveCount(agents.length);
    await expect(card.getByRole('slider', { name: 'Auto-compact at', exact: true })).toHaveCount(0);
  });

  test('ticking "Agent\'s default" on an agent leaves its auto-compact to the agent and unticking brings its slider back at the office\'s percent', async ({ page }) => {
    const [agent] = await enabledAgents();
    await page.getByRole('tab', { name: 'Agents', exact: true }).click();
    const row = page.locator('#autoCompactCard .sub-setting', { hasText: LABELS[agent as string] });
    const slider = row.getByRole('slider');
    const own = row.getByRole('checkbox', { name: "Agent's default" });
    try {
      await own.check();
      await expect(slider).toBeDisabled();
      await expect(row.locator('.compact-value')).toHaveText('—');
      await expect.poll(async () => ((await (await api('/api/state')).json()) as { autoCompact: { perRunner?: Record<string, unknown> } }).autoCompact.perRunner?.[agent as string]).toBeNull();
      await own.uncheck();
      await expect(slider).toBeEnabled();
      await expect(slider).toHaveValue('65');
      await expect(row.locator('.compact-value')).toHaveText('65%');
    } finally {
      await api('/api/settings/auto-compact', { method: 'PUT', body: JSON.stringify({ percent: 65 }) });
    }
  });

  test('the repo card starts collapsed, opens on a click, and stays open when a switch is flipped', async ({ page }) => {
    const row = page.locator('.automation-row', { hasText: REPO_NAME });
    const head = row.locator('.automation-head');
    await expect(head).toHaveAttribute('aria-expanded', 'false');
    await expect(row.getByRole('checkbox', { name: 'Automatic QA', exact: true })).toBeHidden();
    await head.click();
    await expect(head).toHaveAttribute('aria-expanded', 'true');
    await row.locator('.perk-row', { hasText: 'Automatic QA' }).locator('.perk-slider').click();
    await expect(row.locator('.pill')).toHaveText('QA on');
    await expect(head).toHaveAttribute('aria-expanded', 'true');
    await row.locator('.perk-row', { hasText: 'Automatic QA' }).locator('.perk-slider').click();
    await expect(row.locator('.pill')).toHaveText('Off');
  });

  test('turning Automatic QA on shows QA on and its QA command field, and off again returns to Off', async ({ page }) => {
    const row = page.locator('.automation-row', { hasText: REPO_NAME });
    await row.locator('.automation-head').click();
    const qa = row.getByRole('checkbox', { name: 'Automatic QA', exact: true });
    await row.locator('.perk-row', { hasText: 'Automatic QA' }).locator('.perk-slider').click();
    await expect(qa).toBeChecked();
    await expect(row.locator('.pill')).toHaveText('QA on');
    await expect(row.getByText('QA command')).toBeVisible();
    await row.locator('.perk-row', { hasText: 'Automatic QA' }).locator('.perk-slider').click();
    await expect(qa).not.toBeChecked();
    await expect(row.locator('.pill')).toHaveText('Off');
  });

  test('turning Auto-development on shows Development on and its Ready label field', async ({ page }) => {
    const row = page.locator('.automation-row', { hasText: REPO_NAME });
    await row.locator('.automation-head').click();
    const dev = row.getByRole('checkbox', { name: 'Auto-development', exact: true });
    await row.locator('.perk-row', { hasText: 'Auto-development' }).locator('.perk-slider').click();
    await expect(dev).toBeChecked();
    await expect(row.locator('.pill')).toHaveText('Development on');
    await expect(row.getByText('Ready label')).toBeVisible();
    await row.locator('.perk-row', { hasText: 'Auto-development' }).locator('.perk-slider').click();
    await expect(dev).not.toBeChecked();
    await expect(row.locator('.pill')).toHaveText('Off');
  });
});

test('Memory keeps global lessons under All repos, apart from a repo', async ({ page }) => {
  await signedIn(page);
  await openSettingsTab(page, 'Memory');
  const pick = page.locator('#memoryRepo');
  await pick.selectOption({ label: 'All repos (global)' });
  await expect(page.locator('#memoryList').getByText('No global lessons yet.', { exact: false })).toBeVisible();

  const lesson = 'Write commit messages in the imperative';
  try {
    await page.locator('#memoryAdd').click();
    await page.getByPlaceholder('What should workers in every repo know?').fill(lesson);
    await page.getByRole('button', { name: 'Add lesson' }).click();
    await expect(page.locator('#memorySub')).toHaveText('1 lesson in all repos');

    await pick.selectOption(repoPath);
    await expect(page.locator('#memorySub')).toHaveText(new RegExp(`in ${REPO_NAME}$`));
    await expect(page.locator('#memoryList').getByText(lesson)).toBeHidden();
  } finally {
    // Leaves this lesson, and only this one, out of the tests after it, whether or not an assertion above failed.
    const global = (await (await api('/api/memories?repo=*')).json()) as { memories: { id: number; lesson: string }[] };
    for (const m of global.memories.filter((memory) => memory.lesson === lesson)) await api(`/api/memories/${m.id}`, { method: 'DELETE', body: '{}' });
  }
});

test('Memory shows each lesson by its number, and finds it by #<id> or <id>', async ({ page }) => {
  const ids: number[] = [];
  try {
    for (const repo of [repoPath, '*']) {
      const res = await api('/api/memories', { method: 'POST', body: JSON.stringify({ repo, lesson: `Numbered lesson for ${repo}` }) });
      ids.push(((await res.json()) as { memory: { id: number } }).memory.id);
    }
    await signedIn(page);
    await openSettingsTab(page, 'Memory');
    const pick = page.locator('#memoryRepo');
    const search = page.locator('#memorySearch');
    for (const [i, choice] of [{ value: repoPath }, { label: 'All repos (global)' }].entries()) {
      const id = ids[i]!;
      await search.fill('');
      await pick.selectOption(choice);
      const card = page.locator(`.memory-card[data-memory-id="${id}"]`);
      await expect(card.locator('.memory-id')).toHaveText(`#${id}`);
      for (const query of [`#${id}`, String(id)]) {
        await search.fill(query);
        await expect(page.locator('#memorySub')).toHaveText(/ matching in /);
        await expect(page.locator('#memoryList .memory-card').first()).toHaveAttribute('data-memory-id', String(id));
      }
    }
  } finally {
    // A DELETE with a JSON content type and no body is refused, so it sends an empty one.
    for (const id of ids) await api(`/api/memories/${id}`, { method: 'DELETE', body: '{}' });
  }
});

test('Memory with no repo says to add one in the Repos tab', async ({ page }) => {
  await api('/api/repos/remove', { method: 'POST', body: JSON.stringify({ path: repoPath }) });
  try {
    await signedIn(page);
    await openSettingsTab(page, 'Memory');
    await expect(page.locator('#memoryList').getByText('Add a repo in the Repos tab, and its lessons will be kept here.')).toBeVisible();
  } finally {
    await api('/api/repos/add', { method: 'POST', body: JSON.stringify({ path: repoPath }) });
  }
});
