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

test.beforeAll(async () => {
  await call('POST', '/api/account', { userId: USER_ID });
});

const ticket = (n: number, summary: string): Row => ({
  key: `QA-${n}`, source: 'jira', summary, description: null, type: 'Story', status: 'To Do', phase: null, points: null,
  url: null, assignees: [], assignedToMe: null, repo: null, fetchedAt: '2026-01-01T00:00:00Z',
});

const TICKETS = [
  ticket(1, 'Fix the login button'),
  ...Array.from({ length: 14 }, (_, i) => ticket(i + 2, `Tidy the settings page, part ${i + 1}`)),
];

// No tracker is signed in here, so the snapshot and health the page gets say Jira is, with tickets on its board.
function withJira(health: Row): Row {
  const ok = { id: 'jira', status: 'ok', error: null, lastPoll: '2026-01-01T00:00:00Z' };
  return { ...health, tracker: ok, trackers: { ...health.trackers, jira: ok } };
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
  await page.goto('/');
  await expect(page.locator('#signIn')).toBeHidden();
  await page.locator('#openTickets').click();
  await expect(page.locator('#ticketPanel')).toBeVisible();
}

const cards = (page: Page) => page.locator('#ticketList .ticket:not(.ask)');

// ASK-274, "move the search and filter below the ask for anything".
test.describe('Hire panel Tickets section', () => {
  test.beforeEach(async ({ page }) => {
    await openHire(page);
  });

  test('search and Filter sit under a Tickets heading below the ask card, not in the header', async ({ page }) => {
    await expect(page.locator('#ticketPanel .ph #ticketSearch')).toHaveCount(0);
    const order = await page.locator('#ticketList > *').evaluateAll((nodes) => nodes.map((n) => n.id || n.className));
    expect(order.indexOf('ticketsHead')).toBe(order.indexOf('ticket ask') + 1);
    await expect(page.locator('#ticketsHead')).toContainText('Tickets');
    await expect(page.locator('#ticketsHead #ticketSearch')).toBeVisible();
    await expect(page.locator('#ticketsHead #ticketFilter')).toBeVisible();
    await expect(cards(page)).toHaveCount(TICKETS.length);
  });

  test('searching narrows the tickets, keeps the ask card and keeps typing in the box', async ({ page }) => {
    const search = page.getByRole('searchbox', { name: 'Search tickets' });
    await search.click();
    await search.pressSequentially('login');
    await expect(cards(page)).toHaveCount(1);
    await expect(cards(page)).toContainText('Fix the login button');
    await expect(search).toBeFocused();
    await expect(page.locator('.ticket.ask', { hasText: 'Ask for anything' })).toBeVisible();

    await search.fill('nothing like this');
    await expect(page.locator('#ticketList .empty')).toHaveText('No ticket matches "nothing like this".');
  });

  test('the Tickets heading stays at the top while the tickets scroll', async ({ page }) => {
    const list = page.locator('#ticketList');
    await list.evaluate((el) => { el.scrollTop = el.scrollHeight; });
    const top = async (selector: string) => (await page.locator(selector).boundingBox())!.y;
    expect(Math.abs((await top('#ticketsHead')) - (await top('#ticketList')))).toBeLessThan(2);
    await expect(page.locator('#ticketsHead #ticketSearch')).toBeInViewport();
  });
});

test.describe('Hire panel Discuss default', () => {
  test.beforeEach(async ({ page }) => {
    await openHire(page);
  });

  test('Discuss is the second, highlighted button on the ask card and on every ticket card', async ({ page }) => {
    for (const actions of [page.locator('.ticket.ask .hire-actions'), page.locator('#ticketList .ticket:not(.ask) .hire-actions').first()]) {
      await expect(actions.locator('button').first()).toHaveText('Hire a worker');
      await expect(actions.locator('button').first()).not.toHaveClass(/primary/);
      await expect(actions.locator('button').nth(1)).toHaveText('Discuss');
      await expect(actions.locator('button').nth(1)).toHaveClass(/primary/);
    }
  });

  test('Enter on the ask card sends a Discuss hire, and Shift+Enter adds a line', async ({ page }) => {
    await page.locator('.ticket.ask .repo-pick button').first().click();
    await page.getByLabel(/No repo/).check();
    const input = page.getByPlaceholder(/find out why the column lock test/);
    await input.fill('look into the flaky test');
    await input.press('Shift+Enter');
    await input.pressSequentially('and report back');
    expect(await input.inputValue()).toBe('look into the flaky test\nand report back');

    let sent: Row | null = null;
    await page.route('**/api/agents', async (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      sent = route.request().postDataJSON() as Row;
      return route.fulfill({ status: 500, json: { error: 'stop here' } });
    });
    await input.press('Enter');
    await expect.poll(() => sent?.discuss).toBe(true);
    expect(sent!.task).toBe('look into the flaky test\nand report back');
  });
});
