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

const TICKETS: Row[] = [{
  key: 'QA-1', source: 'jira', summary: 'Fix the login button', description: null, type: 'Story', status: 'To Do', phase: null, points: null,
  url: null, assignees: [], assignedToMe: null, repo: null, fetchedAt: '2026-01-01T00:00:00Z',
}];

// No tracker is signed in here, so a test that wants Jira has the snapshot and health say it is.
function withJira(health: Row): Row {
  const ok = { id: 'jira', status: 'ok', error: null, lastPoll: '2026-01-01T00:00:00Z' };
  return { ...health, tracker: ok, trackers: { ...health.trackers, jira: ok } };
}

async function openHire(page: Page, jira: boolean): Promise<void> {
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
  if (jira) {
    const fill = (snapshot: Row) => ({ ...snapshot, tickets: TICKETS, health: withJira(snapshot.health) });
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
        if (event.type === 'health') event.health = withJira(event.health);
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

test.beforeAll(async () => {
  await call('POST', '/api/account', { userId: USER_ID });
});

// ASK-353, "in the ticket source add a no source option, some repos dont do tracking".
test.describe('Hire panel Source filter: No source', () => {
  test('hides the tickets and the Assignment and Status filters, and the choice stays for the space', async ({ page }) => {
    await openHire(page, true);
    await page.locator('#ticketFilter summary').click();
    const pop = page.locator('#sourceFilter');
    await expect(pop.getByLabel('Jira')).toBeChecked();
    await expect(pop.getByText('Assignment')).toBeVisible();
    await expect(page.locator('#ticketList')).toContainText('Fix the login button');
    await shot(page, '1-jira');

    await pop.getByLabel('No source').check();
    await expect(pop.getByText('Assignment')).toHaveCount(0);
    await expect(pop.getByText('Status')).toHaveCount(0);
    await expect(page.locator('#ticketList')).toContainText('No ticket source for this space.');
    await expect(page.locator('#ticketList')).not.toContainText('Fix the login button');
    await shot(page, '2-no-source');

    await page.reload();
    await page.locator('#openTickets').click();
    await expect(page.locator('#ticketList')).toContainText('No ticket source for this space.');
    await page.locator('#ticketFilter summary').click();
    await expect(page.locator('#sourceFilter').getByLabel('No source')).toBeChecked();

    // Back to a tracker, so the space is left as it was found.
    await page.locator('#sourceFilter').getByLabel('Jira').check();
    await expect(page.locator('#ticketList')).toContainText('Fix the login button');
  });

  test('is offered with no tracker connected, and replaces the Connect card', async ({ page }) => {
    await openHire(page, false);
    await page.locator('#ticketFilter summary').click();
    const pop = page.locator('#sourceFilter');
    await expect(pop.getByLabel('No source')).not.toBeChecked();
    await expect(page.locator('#ticketList')).toContainText('Connect');
    await shot(page, '3-nothing-connected');

    await pop.getByLabel('No source').check();
    await expect(page.locator('#ticketList')).toContainText('No ticket source for this space.');
    await expect(page.locator('#ticketList')).not.toContainText('Connect');
    await shot(page, '4-no-source-nothing-connected');

    // A radio can't be unticked, so put the space back by hand.
    await call('PATCH', '/api/spaces/main', { hire: { filterSource: null } });
  });
});
