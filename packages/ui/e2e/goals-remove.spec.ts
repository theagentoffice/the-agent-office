import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const HOME = process.env.AGENT_OFFICE_E2E_HOME!;
// An account of its own, so the goal and Pam's notes about it stay out of the other specs' office.
const USER_ID = '6c7d8e9f-0a1b-4c2d-9e3f-4a5b6c7d8e9f';
const SHARED_USER_ID = '3f2b8c1e-5d4a-4b7e-8c9d-1a2b3c4d5e6f';
const STORAGE_KEY = 'sb-hxqmsyucmccdohamoapl-auth-token';
// Outside the home folder, whose repos the first-day card lists for the other specs.
const REPO = join(HOME, 'goals-remove-spec', 'sitekit');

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
  rmSync(join(HOME, 'goals-remove-spec'),{ recursive: true, force: true });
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


const goals = (page: Page) => page.locator('#goalsPanel');

/** A mission Pam proposed, approved, then cancelled, as the user would have it in Missions. */
async function cancelledMission(title: string): Promise<number> {
  const text = await pamTool('propose_plan', { title, tasks: [{ title: 'First step', repo: 'sitekit', brief: 'Do the first step', size: 'S' }] });
  const id = Number(/Mission (\d+) is proposed/.exec(text)![1]);
  await call('/api/goals/message', { type: 'goal.approve', goalId: id });
  const cancelled = await call('/api/goals/message', { type: 'goal.cancel', goalId: id });
  expect(cancelled.goal.state).toBe('cancelled');
  return id;
}

// releases/0.25.0.md: "Finished and cancelled missions have a **Remove** button in the Missions tab".
// Commit cdf1f56 (ASK-383): "Removing marks the goal removed ... instead of deleting it, so Pam's plan cards still draw it; the Missions list ... skip removed goals."
test.describe('Removing a mission', () => {
  test('a cancelled mission has Remove, and removing it takes it off the list but keeps Pam\'s plan card', async ({ page }) => {
    test.setTimeout(120_000);
    await cancelledMission('Cancelled plan');
    await open(page, 'classic');
    await page.locator('#workersPanel .worker-row', { hasText: 'Pam' }).click();
    const card = page.locator('.plan-card', { hasText: 'Plan: Cancelled plan' });
    await expect(card).toBeVisible();

    await page.locator('#workersPanel .side-tabs').getByRole('tab', { name: 'Missions' }).click();
    await goals(page).locator('.goal-row', { hasText: 'Cancelled plan' }).click();
    await expect(goals(page).locator('.goal-head')).toContainText('Cancelled');
    await goals(page).getByRole('button', { name: 'Remove' }).click();

    await expect(goals(page).locator('.goal-row', { hasText: 'Cancelled plan' })).toHaveCount(0);
    // The plan card "still draws it", without the link into Missions.
    await expect(card).toContainText('Plan: Cancelled plan');
    await expect(card.getByRole('button', { name: 'Open in Missions' })).toHaveCount(0);
  });

  // Only goals.ts states this (see the QUESTION raised with this commit): "A goal removed while open, from here or another window, goes back to the list."
  test('a mission removed from another window, while open, goes back to the list', async ({ page }) => {
    test.setTimeout(120_000);
    const id = await cancelledMission('Gone elsewhere');
    await open(page, 'classic');
    await page.locator('#workersPanel .side-tabs').getByRole('tab', { name: 'Missions' }).click();
    await goals(page).locator('.goal-row', { hasText: 'Gone elsewhere' }).click();
    await expect(goals(page).getByRole('button', { name: 'Remove' })).toBeVisible();

    const removed = await call('/api/goals/message', { type: 'goal.remove', goalId: id });
    expect(removed.goal.removed).toBe(true);

    await expect(goals(page).getByRole('button', { name: 'Back to all missions' })).toHaveCount(0);
    await expect(goals(page).locator('.goal-row', { hasText: 'Gone elsewhere' })).toHaveCount(0);
    await expect(goals(page).getByRole('button', { name: 'New mission' })).toBeVisible();
  });

  // Commit cdf1f56 (ASK-383): "Remove is refused on any other state."
  test('the office refuses to remove a mission that is still running', async () => {
    const text = await pamTool('propose_plan', { title: 'Still going', tasks: [{ title: 'Step', repo: 'sitekit', brief: 'Do it', size: 'S' }] });
    const id = Number(/Mission (\d+) is proposed/.exec(text)![1]);
    await call('/api/goals/message', { type: 'goal.approve', goalId: id });
    const res = await call('/api/goals/message', { type: 'goal.remove', goalId: id });
    expect(res.goal).toBeUndefined();
    expect(JSON.stringify(res)).toContain('Only a finished or cancelled mission can be removed.');
    await call('/api/goals/message', { type: 'goal.cancel', goalId: id });
  });
});
