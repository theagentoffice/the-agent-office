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

type Row = Record<string, any>;

const ticket = (key: string, source: string, summary: string, status: string): Row => ({
  key, source, summary, description: null, type: 'Issue', status, phase: null, points: null,
  url: null, assignees: [], assignedToMe: null, repo: null, fetchedAt: '2026-01-01T00:00:00Z',
});
// QA-3 is the newest. By title they run Alpha, Bravo, Charlie; by status Done, In Progress, To Do.
const TICKETS: Row[] = [
  ticket('QA-1', 'jira', 'Charlie task', 'To Do'),
  ticket('QA-2', 'jira', 'Alpha task', 'Done'),
  ticket('QA-3', 'jira', 'Bravo task', 'In Progress'),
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


const tab = (page: Page, name: string) => page.locator('#spaces').getByRole('tab', { name: new RegExp(`^${name}:`) });
const order = async (page: Page) => (await page.locator('#ticketList .ticket .key b').allTextContents());
const sortBy = async (page: Page, field: string, direction?: string) => {
  if (!(await page.locator('#ticketSort').evaluate((d) => (d as HTMLDetailsElement).open))) await page.locator('#ticketSort summary').click();
  await page.locator('#sortPop').getByText(field, { exact: true }).click();
  if (direction) await page.locator('#sortPop').getByText(direction, { exact: true }).click();
};

let billing = '';

test.beforeAll(async () => {
  await call('POST', '/api/account', { userId: USER_ID });
  await call('PATCH', '/api/spaces/main', { hire: { filterSource: 'jira', ticketSort: null } }); // classic.spec leaves Title Z–A saved here
  const made = await call('POST', '/api/spaces', { name: 'Billing' });
  billing = made.body.id ?? made.body.space?.id;
  await call('PATCH', `/api/spaces/${billing}`, { hire: { filterSource: 'jira' } });
});

test.afterAll(async () => {
  await call('PATCH', '/api/spaces/main', { hire: { filterSource: null, ticketSort: null } });
  if (billing) await call('DELETE', `/api/spaces/${billing}`);
});

// releases/0.24.0.md: "Hire's tickets have a Sort menu: by date, title or status, in either direction. Each space remembers its choice."
test('Hire tickets sort newest first, then by date, title and status in either direction, kept for each space', async ({ page }) => {
  // Eleven picks and a reload took about 25s of the default 30.
  test.setTimeout(90_000);
  await openHire(page);
  await expect(page.locator('#sortName')).toBeHidden();
  expect(await order(page)).toEqual(['QA-3', 'QA-2', 'QA-1']);

  await page.locator('#ticketSort summary').click();
  await expect(page.locator('#sortPop').getByLabel('Newest first')).toBeChecked();
  await sortBy(page, 'Date', 'Oldest first');
  expect(await order(page)).toEqual(['QA-1', 'QA-2', 'QA-3']);
  await expect(page.locator('#sortName')).toHaveText('Oldest');

  await sortBy(page, 'Title', 'A–Z');
  expect(await order(page)).toEqual(['QA-2', 'QA-3', 'QA-1']);
  await expect(page.locator('#sortName')).toHaveText('Title A–Z');
  await sortBy(page, 'Title', 'Z–A');
  expect(await order(page)).toEqual(['QA-1', 'QA-3', 'QA-2']);

  // Picking another field keeps the direction already chosen (second).
  await sortBy(page, 'Status');
  await expect(page.locator('#sortName')).toHaveText('Status Z–A');
  expect(await order(page)).toEqual(['QA-1', 'QA-3', 'QA-2']);
  await sortBy(page, 'Status', 'A–Z');
  expect(await order(page)).toEqual(['QA-2', 'QA-3', 'QA-1']);

  // Another space has its own choice: still the default.
  await page.locator('#ticketSort summary').click();
  await tab(page, 'Billing').click();
  await expect(page.locator('#ticketPanel')).toBeVisible();
  await expect(page.locator('#sortName')).toBeHidden();
  expect(await order(page)).toEqual(['QA-3', 'QA-2', 'QA-1']);

  await tab(page, 'Default').click();
  await expect(page.locator('#sortName')).toHaveText('Status A–Z');
  expect(await order(page)).toEqual(['QA-2', 'QA-3', 'QA-1']);
  await page.reload();
  await page.locator('#openTickets').click();
  await expect(page.locator('#sortName')).toHaveText('Status A–Z');
  expect(await order(page)).toEqual(['QA-2', 'QA-3', 'QA-1']);
});

// ASK-378 / index.html: the Sort menu is a details menu like Filter, which closes on Escape and gives focus back to its button.
test('Sort menu closes on Escape, returning focus to its button', async ({ page }) => {
  await openHire(page);
  await page.locator('#ticketSort summary').click();
  await expect(page.locator('#sortPop')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#sortPop')).toBeHidden();
  await expect(page.locator('#ticketSort summary')).toBeFocused();
});

// protocol.ts, "Keep a space's saved sort when an unknown one is sent" (ASK-373): the request goes through and the saved Sort stays.
test('the server keeps a space\'s saved Sort when an unknown one is sent', async () => {
  expect((await call('PATCH', '/api/spaces/main', { hire: { ticketSort: 'title' } })).status).toBe(200);
  expect((await call('PATCH', '/api/spaces/main', { hire: { ticketSort: 'bogus' } })).status).toBe(200);
  const state = await call('GET', '/api/state');
  const main = (state.body.spaces as Row[]).find((s) => s.id === 'main')!;
  expect((main.hire as Row).ticketSort).toBe('title');
});
