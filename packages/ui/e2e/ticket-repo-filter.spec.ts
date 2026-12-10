import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const HOME = process.env.AGENT_OFFICE_E2E_HOME!;
const USER_ID = '3f2b8c1e-5d4a-4b7e-8c9d-1a2b3c4d5e6f';
const STORAGE_KEY = 'sb-hxqmsyucmccdohamoapl-auth-token';
const SHOTS = process.env.AGENT_OFFICE_SHOTS;

const call = async (method: string, path: string, body?: unknown) => {
  const response = await fetch(`http://127.0.0.1:${process.env.AGENT_OFFICE_E2E_PORT}${path}`, {
    method,
    headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), 'x-agent-office-token': readFileSync(join(HOME, 'session-token'), 'utf8').trim() },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json().catch(() => ({}))) as Record<string, any> };
};

type Row = Record<string, any>;

const ticket = (key: string, source: string, summary: string, status: string): Row => ({
  key, source, summary, description: null, type: 'Issue', status, phase: null, points: null,
  url: null, assignees: [], assignedToMe: null, repo: null, fetchedAt: '2026-01-01T00:00:00Z',
});
const TICKETS: Row[] = [
  ticket('acme/web#12', 'github', 'Web: dark mode toggle', 'open'),
  ticket('acme/api#7', 'github', 'API: rate limit headers', 'open'),
  ticket('QA-1', 'jira', 'Fix the login button', 'To Do'),
];

// No tracker is signed in here, so the snapshot and health say GitHub and Jira are.
function withTrackers(health: Row): Row {
  const ok = (id: string) => ({ id, status: 'ok', error: null, lastPoll: '2026-01-01T00:00:00Z' });
  return { ...health, tracker: ok('github'), trackers: { ...health.trackers, jira: ok('jira'), github: ok('github') } };
}

async function openHire(page: Page): Promise<void> {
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
  {
    const fill = (snapshot: Row) => ({ ...snapshot, tickets: TICKETS, health: withTrackers(snapshot.health) });
    await page.route('**/api/state', async (route) => {
      const res = await route.fetch();
      await route.fulfill({ response: res, json: fill(await res.json()) });
    });
    await page.routeWebSocket('**/ws', (ws) => {
      const server = ws.connectToServer();
      ws.onMessage((message) => server.send(message));
      server.onMessage((message) => {
        const event = JSON.parse(String(message)) as Row;
        if (event.type === 'snapshot' && event.snapshot) event.snapshot = fill(event.snapshot);
        if (event.type === 'health') event.health = withTrackers(event.health);
        ws.send(JSON.stringify(event));
      });
    });
  }
  await page.goto('/');
  await expect(page.locator('#signIn')).toBeHidden();
  await page.locator('#openTickets').click();
  await expect(page.locator('#ticketPanel')).toBeVisible();
}

const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: join(SHOTS, `${name}.png`) });
};

const tab = (page: Page, name: string) => page.locator('#spaces').getByRole('tab', { name: new RegExp(`^${name}:`) });
// Hire and Filter each toggle, so they are only clicked while closed.
const hire = async (page: Page) => {
  if (await page.locator('#ticketPanel').isHidden()) await page.locator('#openTickets').click();
  await expect(page.locator('#ticketPanel')).toBeVisible();
};
const filter = async (page: Page) => {
  if (!(await page.locator('#ticketFilter').evaluate((d) => (d as HTMLDetailsElement).open))) await page.locator('#ticketFilter summary').click();
};

let billing = '';

test.beforeAll(async () => {
  await call('POST', '/api/account', { userId: USER_ID });
  await call('PATCH', '/api/spaces/main', { hire: { filterSource: 'github' } });
  const made = await call('POST', '/api/spaces', { name: 'Billing' });
  billing = made.body.id ?? made.body.space?.id;
  await call('PATCH', `/api/spaces/${billing}`, { hire: { filterSource: 'github' } });
});

test.afterAll(async () => {
  await call('PATCH', '/api/spaces/main', { hire: { filterSource: null, filterRepos: null } });
  if (billing) await call('DELETE', `/api/spaces/${billing}`);
});

// ASK-358, "in the hire filter, allow users to choose which repo to view when github is selected, remembered between spaces".
test('Hire panel Repo filter narrows GitHub tickets, is kept for each space, and hides for another source', async ({ page }) => {
  await openHire(page);
  const pop = page.locator('#sourceFilter');
  const list = page.locator('#ticketList');
  await filter(page);
  await expect(pop.getByText('Repo', { exact: true })).toBeVisible();
  await expect(pop.getByLabel('acme/web')).not.toBeChecked();
  await expect(pop.getByLabel('acme/api')).not.toBeChecked();
  await expect(list).toContainText('Web: dark mode toggle');
  await expect(list).toContainText('API: rate limit headers');

  await pop.getByLabel('acme/web').check();
  await expect(list).toContainText('Web: dark mode toggle');
  await expect(list).not.toContainText('API: rate limit headers');
  await expect(page.locator('#filterCount')).toHaveText('1');
  await shot(page, 'repo-1-web');

  await tab(page, 'Billing').click();
  await hire(page);
  await expect(list).toContainText('API: rate limit headers');
  await filter(page);
  await expect(pop.getByLabel('acme/web')).not.toBeChecked();
  await pop.getByLabel('acme/api').check();
  await expect(list).not.toContainText('Web: dark mode toggle');
  await shot(page, 'repo-2-billing');

  await tab(page, 'Default').click();
  await hire(page);
  await expect(list).toContainText('Web: dark mode toggle');
  await expect(list).not.toContainText('API: rate limit headers');
  await filter(page);
  await expect(pop.getByLabel('acme/web')).toBeChecked();

  await pop.getByLabel('Jira').check();
  await expect(pop.getByText('Repo', { exact: true })).toHaveCount(0);
  await expect(list).toContainText('Fix the login button');
  await shot(page, 'repo-3-jira');
  await pop.getByLabel('GitHub').check();
  await expect(pop.getByLabel('acme/web')).toBeChecked();
});
