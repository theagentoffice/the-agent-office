import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const HOME = process.env.AGENT_OFFICE_E2E_HOME!;
// An account of its own, so the goal and Pam's notes about it stay out of the other specs' office.
const USER_ID = '5b6c7d8e-9f0a-4b1c-8d2e-3f4a5b6c7d8e';
const SHARED_USER_ID = '3f2b8c1e-5d4a-4b7e-8c9d-1a2b3c4d5e6f';
const STORAGE_KEY = 'sb-hxqmsyucmccdohamoapl-auth-token';
// Outside the home folder, whose repos the first-day card lists for the other specs.
const REPO = join(HOME, 'goals-spec', 'sitekit');

const call = async (path: string, body: unknown, headers: Record<string, string> = {}) => {
  const res = await fetch(`http://127.0.0.1:${process.env.AGENT_OFFICE_E2E_PORT}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-agent-office-token': readFileSync(join(HOME, 'session-token'), 'utf8').trim(), ...headers },
    body: JSON.stringify(body),
  });
  return res.json() as Promise<Record<string, any>>;
};

/** One of Pam's office tools, called as her coding agent calls it. */
const pamTool = async (name: string, args: unknown): Promise<string> => {
  const res = await call('/api/mcp/office/built-in-pam', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, { accept: 'application/json, text/event-stream' });
  return res.result.content[0].text as string;
};

type Row = Record<string, unknown>;

test.beforeAll(async () => {
  await call('/api/account', { userId: USER_ID });
  mkdirSync(REPO, { recursive: true });
  execFileSync('git', ['init', '-q', '-b', 'main', REPO]);
  execFileSync('git', ['-C', REPO, '-c', 'user.email=qa@example.com', '-c', 'user.name=qa', 'commit', '-q', '--allow-empty', '-m', 'init']);
  await call('/api/repos/add', { path: REPO });
});

test.afterAll(async () => {
  await call('/api/account', { userId: USER_ID });
  await call('/api/repos/remove-many', { paths: [REPO] });
  await call('/api/account', { userId: SHARED_USER_ID });
  rmSync(join(HOME, 'goals-spec'), { recursive: true, force: true });
});

// Signed in to this spec's account in `view`, with `fill` adding to the snapshot the page loads.
async function open(page: Page, view: string, fill: (snapshot: { agents: Row[]; goals?: Row[] }) => void = () => undefined): Promise<void> {
  const user = { id: USER_ID, aud: 'authenticated', role: 'authenticated', email: 'qa@example.com', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' };
  const session = { access_token: 'qa-access', refresh_token: 'qa-refresh', token_type: 'bearer', expires_in: 86400, expires_at: 4102444800, user };
  await page.addInitScript(([key, value, v]) => {
    if (sessionStorage.getItem('qa-kept')) return;
    sessionStorage.setItem('qa-kept', '1');
    localStorage.setItem(key, value);
    localStorage.setItem('agent-office.view', v);
    sessionStorage.setItem('agent-office.toolsHidden', '1');
  }, [STORAGE_KEY, JSON.stringify(session), view] as const);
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
  await page.route('**/api/state', async (route) => {
    const res = await route.fetch();
    const json = (await res.json()) as { agents: Row[] };
    fill(json);
    await route.fulfill({ response: res, json });
  });
  // The page also takes a snapshot from the socket, which would replace the one above.
  await page.routeWebSocket('**/ws', (ws) => {
    const server = ws.connectToServer();
    ws.onMessage((message) => server.send(message));
    server.onMessage((message) => {
      const event = JSON.parse(String(message)) as { type: string; snapshot?: { agents: Row[] } };
      if (event.type === 'snapshot' && event.snapshot) fill(event.snapshot);
      ws.send(JSON.stringify(event));
    });
  });
  await page.goto('/');
  await expect(page.locator('#signIn')).toBeHidden();
  await expect(page.locator('#startup')).toHaveClass(/done/, { timeout: 30_000 });
  await page.locator('.guide-skip:visible').first().waitFor({ timeout: 2500 }).catch(() => {});
  // The recap first: it covers the setup card's skip.
  for (const sel of ['.standup-close:visible', '.guide-skip:visible']) {
    const button = page.locator(sel).first();
    if (await button.isVisible()) await button.click();
  }
}

/** A goal mid-way, with Ava and Ben on two of its tasks, for the worker tags. */
const fakeGoal = {
  id: 90, title: 'Search page', state: 'running', warnings: [], newRepos: [], removed: false, createdAt: '2026-12-12T09:00:00Z', updatedAt: '2026-12-12T10:00:00Z',
  tasks: [
    { n: 1, title: 'Search index', repo: '/code/sitekit', brief: 'x', after: [], size: 'S', state: 'done', reason: null, agentId: 'cara', prUrl: null },
    { n: 2, title: 'Search box', repo: '/code/sitekit', brief: 'x', after: [1], size: 'M', state: 'working', reason: null, agentId: 'ava', prUrl: null },
    { n: 3, title: 'Search API', repo: '/code/api', brief: 'x', after: [], size: 'M', state: 'needs_you', reason: "Its PR didn't merge itself. Checks passed, but a person needs to merge: a person requested changes.", agentId: 'ben', prUrl: 'https://github.com/acme/api/pull/43' },
    { n: 4, title: 'Search docs', repo: '/code/sitekit', brief: 'x', after: [3], size: 'S', state: 'waiting', reason: null, agentId: null, prUrl: null },
  ],
};

// Hiring starts a real coding agent, which the office has no sign-in for here, so the snapshot gets Ava and Ben, copied from Pam's row, on the goal.
const withGoalWorkers = (snapshot: { agents: Row[]; goals?: Row[] }) => {
  const pam = snapshot.agents.find((a) => a.builtInPam)!;
  const worker = (id: string, name: string, deskIndex: number, n: number, extra: Row) => ({
    ...pam, id, name, deskIndex, builtInPam: false, spaceId: 'main', ticketKey: `ASK-${n + 10}`, ticketSummary: fakeGoal.tasks[n - 1]!.title, goalId: 90, suggestions: [], worktreePath: '/code/sitekit', ...extra,
  });
  if (!snapshot.agents.some((a) => a.id === 'ava')) snapshot.agents.push(
    worker('ava', 'Ava', 0, 2, { status: 'working', bubble: 'Wiring the search box' }),
    worker('ben', 'Ben', 1, 3, { status: 'review', bubble: 'PR ready for review', prUrl: 'https://github.com/acme/api/pull/43', worktreePath: '/code/api' }),
  );
  snapshot.goals = [fakeGoal, ...(snapshot.goals ?? []).filter((g) => g.id !== 90)];
};

// theagentoffice/the-agent-office#72: Pam plans a goal, the user approves it once, and the office runs it.
test.describe('Missions (goals)', () => {
  test('create, approve, watch, unblock and finish a goal, in Classic view alone', async ({ page }) => {
    test.setTimeout(120_000);
    // Pam's coding agent would call this when the user asks for a goal; here the test calls her tool itself.
    expect(await pamTool('propose_plan', {
      title: 'Dark mode',
      tasks: [
        { title: 'Colour tokens', repo: 'sitekit', brief: 'Add the dark colour tokens', size: 'S' },
        { title: 'Settings toggle', repo: 'sitekit', brief: 'Add a Dark mode switch to Settings', after: [1], size: 'M' },
        { title: 'Docs', repo: 'sitekit', brief: 'Document dark mode', after: [2], size: 'S' },
      ],
    })).toMatch(/Mission \d+ is proposed/);

    await open(page, 'classic');
    // The Missions tab sits beside Hire and Workers.
    await page.locator('#workersPanel .side-tabs').getByRole('tab', { name: 'Workers' }).waitFor();
    await expect(page.locator('#workersPanel .side-tabs').getByRole('tab', { name: 'Missions' })).toBeVisible();
    await page.locator('#workersPanel .worker-row', { hasText: 'Pam' }).click();
    const card = page.locator('.plan-card').last();
    await expect(card).toContainText('Plan: Dark mode');
    await expect(card).toContainText("sitekit isn't on GitHub");
    await expect(card.getByRole('button', { name: 'Edit' })).toBeVisible();
    await expect(card.getByRole('button', { name: 'Discard' })).toBeVisible();
    await expect(card).toContainText('size M');

    // Until it is approved, the Missions tab offers no Retry or Skip: nothing of the plan moves on.
    await page.locator('#workersPanel .side-tabs').getByRole('tab', { name: 'Missions' }).click();
    const goals = page.locator('#goalsPanel');
    // New mission opens Pam's chat with the request started in her box, not sent.
    await goals.getByRole('button', { name: 'New mission' }).click();
    await expect(page.locator('#aName')).toHaveText('Pam');
    await expect(page.locator('#chatInput')).toHaveValue('Plan a mission: ');
    await expect(page.locator('#chatInput')).toBeFocused();
    await page.locator('#chatInput').fill('');
    await goals.locator('.goal-row', { hasText: 'Dark mode' }).click();
    await expect(goals.locator('.goal-task')).toHaveCount(3);
    await expect(goals.getByRole('button', { name: /^(Retry|Skip) task/ })).toHaveCount(0);

    // Approve once: the office runs it from here.
    await card.getByRole('button', { name: 'Approve and start' }).click();
    await expect(card).toContainText('Running');
    await card.getByRole('button', { name: 'Open in Missions' }).click();
    await expect(goals).toBeVisible();
    // No coding agent is signed in here, so the hire fails, and the task says why.
    await expect(goals.locator('.goal-task').first()).toContainText('Failed', { timeout: 30_000 });
    await expect(goals.locator('.goal-task').first()).toContainText('No worker could be hired');

    // Retry hires afresh, from the keyboard.
    const retry = goals.getByRole('button', { name: /^Retry task 1,/ });
    await retry.focus();
    await page.keyboard.press('Enter');
    await expect(goals.locator('.goal-task').first()).toContainText('Failed', { timeout: 30_000 });

    // Unblocked by skipping each task in turn, from the keyboard: what waits on it starts.
    for (const n of [1, 2, 3]) {
      const skip = goals.getByRole('button', { name: new RegExp(`^Skip task ${n},`) });
      await expect(skip).toBeVisible({ timeout: 30_000 });
      await skip.focus();
      await page.keyboard.press('Enter');
      await expect(goals.locator('.goal-task').nth(n - 1)).toContainText('Skipped');
    }
    await expect(goals.locator('.goal-head')).toContainText('Done');
    await expect(card).toContainText('Done');

    const back = goals.getByRole('button', { name: 'Back to all missions' });
    await back.focus();
    await page.keyboard.press('Enter');
    await expect(goals.locator('.goal-row')).toContainText('3 of 3 finished');
    await expect(page.locator('[data-focus^="goal-row-"]')).toBeFocused();
    // Pam's chat had one note for the failures that came together, from the office.
    await expect(page.locator('#agentBody')).toContainText('Mission: Dark mode');

    // A finished mission can be removed: it leaves the list, and Pam's plan card still shows it.
    await goals.locator('.goal-row', { hasText: 'Dark mode' }).click();
    await goals.getByRole('button', { name: 'Remove' }).click();
    await expect(goals.locator('.goal-row', { hasText: 'Dark mode' })).toHaveCount(0);
    await expect(goals.getByRole('button', { name: 'New mission' })).toBeFocused();
    await expect(card).toContainText('Plan: Dark mode');
    await expect(card.getByRole('button', { name: 'Open in Missions' })).toHaveCount(0);
  });

  test('tags each goal worker with its goal and task, and moves between the tabs with the arrow keys', async ({ page }) => {
    await open(page, 'classic', withGoalWorkers);
    const workers = page.locator('#workersPanel');
    if (await workers.isHidden()) await page.locator('#openWorkers').dispatchEvent('click');
    await expect(workers.locator('.worker-row', { hasText: 'Ava' }).locator('.goal-tag')).toHaveText('Mission: Search page · #2');
    await expect(workers.locator('.worker-row', { hasText: 'Ben' }).locator('.goal-tag')).toHaveText('Mission: Search page · #3');
    await expect(workers.locator('.worker-row', { hasText: 'Pam' }).locator('.goal-tag')).toHaveCount(0);
    await workers.locator('.worker-row', { hasText: 'Ava' }).click();
    await expect(page.locator('#aGoal')).toHaveText('Mission: Search page · #2');

    // A tablist: only the shown tab is in the Tab order, and the arrows, Home and End move along it.
    const tab = (panel: string, name: string) => page.locator(`#${panel} .side-tabs`).getByRole('tab', { name });
    await expect(tab('workersPanel', 'Workers')).toHaveAttribute('tabindex', '0');
    await expect(tab('workersPanel', 'Missions')).toHaveAttribute('tabindex', '-1');
    await tab('workersPanel', 'Workers').focus();
    await page.keyboard.press('ArrowRight');
    await expect(page.locator('#goalsPanel')).toBeVisible();
    await expect(tab('goalsPanel', 'Missions')).toBeFocused();
    await page.keyboard.press('Home');
    await expect(page.locator('#ticketPanel')).toBeVisible();
    await expect(tab('ticketPanel', 'Hire')).toBeFocused();
    await page.keyboard.press('ArrowLeft');
    await expect(tab('goalsPanel', 'Missions')).toBeFocused();

    const goals = page.locator('#goalsPanel');
    await goals.locator('.goal-row', { hasText: 'Search page' }).click();
    await expect(goals.locator('.goal-task').nth(2)).toContainText('Needs you');
    await expect(goals.locator('.goal-task').nth(3)).toContainText('Waits on #2 and #3');
    // Only a finished or cancelled mission can be removed.
    await expect(goals.getByRole('button', { name: 'Remove' })).toHaveCount(0);
    await expect(goals.locator('.goal-task').nth(2).getByRole('link', { name: 'Open PR' })).toHaveAttribute('href', 'https://github.com/acme/api/pull/43');
    // web's tasks run one after another, and its last opens the one PR there.
    await expect(goals.locator('.goal-task').nth(0)).toContainText('Done');
    await expect(goals.locator('.goal-task').nth(3)).toContainText('opens the PR');
    await expect(goals.locator('.goal-task').nth(1)).not.toContainText('opens the PR');
    await goals.locator('.goal-task').nth(1).getByRole('button', { name: 'Open chat' }).click();
    await expect(page.locator('#aName')).toHaveText('Ava');
  });

  test('explains what a mission is, open at first, and keeps it folded away once the user closes it', async ({ page }) => {
    await open(page, 'classic', withGoalWorkers);
    const goals = page.locator('#goalsPanel');
    const showMissions = async () => {
      if (await page.locator('#workersPanel').isHidden()) await page.locator('#openWorkers').dispatchEvent('click');
      await page.locator('#workersPanel .side-tabs').getByRole('tab', { name: 'Missions' }).click();
      await expect(goals).toBeVisible();
    };
    await showMissions();
    const about = goals.locator('.goals-about');
    await expect(about).toHaveJSProperty('open', true);
    await expect(about).toContainText('Work bigger than one task');
    // New mission spans the list, as wide as the missions under it.
    const width = async (sel: string) => Math.round((await goals.locator(sel).first().boundingBox())!.width);
    expect(await width('.goals-new')).toBe(await width('.goal-row'));

    await about.locator('summary').click();
    await expect(about).toHaveJSProperty('open', false);
    await expect(about.getByText('Work bigger than one task')).toBeHidden();
    await page.reload();
    await expect(page.locator('#startup')).toHaveClass(/done/, { timeout: 30_000 });
    for (const sel of ['.standup-close:visible', '.guide-skip:visible']) {
      const button = page.locator(sel).first();
      if (await button.isVisible()) await button.click();
    }
    await showMissions();
    await expect(about).toHaveJSProperty('open', false);
    await about.locator('summary').click();
    await expect(about).toHaveJSProperty('open', true);
  });

  test('shows the goal tag over a goal worker in the Office view, and reads it out on its nameplate', async ({ page }) => {
    await open(page, 'office', withGoalWorkers);
    const home = page.locator('#closeHome:visible');
    if (await home.isVisible()) await home.click();
    await expect(page.locator('.bubble .goal-tag', { hasText: 'Mission: Search page · #3' })).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('.bubble[aria-label*="Mission: Search page · #3"]')).toHaveCount(1);
    await expect(page.locator('#openGoals')).toHaveText('Missions');
  });
});
