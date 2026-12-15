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

const ticket = (n: number, status: string, extra: Row = {}): Row => ({
  key: `QA-${n}`, source: 'jira', summary: `Ticket number ${n}`, description: null, type: 'Story', status, phase: null, points: null,
  url: null, assignees: [], assignedToMe: null, repo: null, fetchedAt: '2026-01-01T00:00:00Z', ...extra,
});
// Seven open, so Home lists the newest five; QA-7 has a repo of its own, so it can be hired straight away.
const TICKETS: Row[] = [
  ticket(1, 'To Do'), ticket(2, 'In Progress'), ticket(3, 'To Do'), ticket(4, 'In Progress'),
  ticket(5, 'To Do'), ticket(6, 'To Do'), ticket(7, 'To Do', { repo: HOME }),
];

function withJira(health: Row): Row {
  const ok = { id: 'jira', status: 'ok', error: null, lastPoll: '2026-01-01T00:00:00Z' };
  return { ...health, tracker: ok, trackers: { ...health.trackers, jira: ok } };
}

/** Opens the office with Jira connected and seven tickets on its board; `full` leaves no desk free, and `queued` waits at the door. */
async function open(page: Page, view: string, { full = false, queued = [] as string[] } = {}): Promise<void> {
  const user = { id: USER_ID, aud: 'authenticated', role: 'authenticated', email: 'qa@example.com', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' };
  const session = { access_token: 'qa-access', refresh_token: 'qa-refresh', token_type: 'bearer', expires_in: 86400, expires_at: 4102444800, user };
  await page.addInitScript(([key, value, shown]) => {
    if (sessionStorage.getItem('qa-kept')) return;
    sessionStorage.setItem('qa-kept', '1');
    localStorage.setItem(key!, value!);
    localStorage.setItem('agent-office.view', shown!);
    localStorage.setItem('agent-office.standup-enabled', 'false');
    sessionStorage.setItem('agent-office.sideHidden', '1');
  }, [STORAGE_KEY, JSON.stringify(session), view]);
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
  const fill = (snapshot: Row) => ({
    ...snapshot,
    tickets: TICKETS,
    health: withJira(snapshot.health),
    onboarding: { ...snapshot.onboarding, done: ['power', 'code', 'hire'], tourDismissed: true },
    ...(full ? { limits: { ...snapshot.limits, deskCount: 0 } } : {}),
    ...(queued.length ? { queue: queued.map((ticketKey) => ({ ticketKey, summary: ticketKey })) } : {}),
  });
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
  await expect(page.locator('#startup')).toHaveClass(/done/, { timeout: 30_000 });
}

const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: join(SHOTS, `${name}.png`) });
};
const pickUp = (page: Page) => page.locator('.home-pick-up:visible');
const cards = (page: Page) => pickUp(page).locator('.ticket .key b');

test.beforeAll(async () => {
  await call('POST', '/api/account', { userId: USER_ID });
});

// The spaces and their filters live in the office's database, which every test shares: each leaves Default alone, unfiltered.
test.afterEach(async () => {
  for (const space of (await call('GET', '/api/state')).body.spaces) if (space.id !== 'main') await call('DELETE', `/api/spaces/${space.id}`);
  await call('PATCH', '/api/spaces/main', { hire: { filterSource: null, filterStatuses: null, filterMine: null, filterUnassigned: null, ticketSort: null } });
});

// ASK-359: "in the home screen below the checklist, we should see the latest ticket that the user can work on, and the
// filter options, and it works and should be in sync with the filters in the hire pane, sync to each space".
test.describe('Home: Tickets to pick up', () => {
  // releases/0.24.0.md: "Each space remembers its choice, and Home's Tickets to pick up follows it."
  test('follows the space\'s Hire Sort', async ({ page }) => {
    expect((await call('PATCH', '/api/spaces/main', { hire: { ticketSort: 'status' } })).status).toBe(200);
    await open(page, 'office');
    // Status A–Z: In Progress before To Do, and newest first among equals.
    await expect(cards(page)).toHaveText(['QA-4', 'QA-2', 'QA-7', 'QA-6', 'QA-5']);
    expect((await call('PATCH', '/api/spaces/main', { hire: { ticketSort: 'oldest' } })).status).toBe(200);
    await page.reload();
    await expect(page.locator('#startup')).toHaveClass(/done/, { timeout: 30_000 });
    await expect(cards(page)).toHaveText(['QA-1', 'QA-2', 'QA-3', 'QA-4', 'QA-5']);
  });

  test('lists the newest five under the checklist, and See all opens Hire', async ({ page }) => {
    await open(page, 'office');
    const section = pickUp(page);
    await expect(section.getByRole('heading', { name: 'Tickets to pick up' })).toBeVisible();
    await expect(cards(page)).toHaveText(['QA-7', 'QA-6', 'QA-5', 'QA-4', 'QA-3']);
    // Under the checklist, above Show Home on startup.
    const order = await page.locator('#homePanel .home > *').evaluateAll((nodes) => nodes.map((n) => n.className));
    expect(order.indexOf('home-section home-pick-up')).toBe(order.indexOf('home-section home-learn') + 1);
    expect(order.at(-1)).toBe('home-startup');
    // Home's cards keep their buttons small at the right, Discuss last.
    const actions = section.locator('.ticket', { hasText: 'QA-7' }).locator('.hire-actions');
    await expect(actions.getByRole('button')).toHaveText(['Hire a worker', 'Discuss']);
    const row = (await actions.boundingBox())!;
    const discuss = (await actions.getByRole('button', { name: 'Discuss' }).boundingBox())!;
    expect(discuss.width).toBeLessThan(row.width / 3);
    expect(discuss.x + discuss.width).toBeCloseTo(row.x + row.width, 0);
    await section.evaluate((n) => n.scrollIntoView({ block: 'start' }));
    await shot(page, '1-home-tickets');

    await section.getByRole('button', { name: 'See all in Hire' }).click();
    await expect(page.locator('#ticketPanel')).toBeVisible();
    await expect(page.locator('#ticketList .ticket .key b')).toHaveCount(7);
  });

  test('follows the filters changed in Hire, and its link opens them', async ({ page }) => {
    await open(page, 'classic');
    await pickUp(page).getByRole('button', { name: 'Change filters in Hire' }).click();
    await expect(page.locator('#ticketPanel')).toBeVisible();
    await expect(page.locator('#ticketFilter')).toHaveAttribute('open', '');
    await page.locator('#sourceFilter').getByLabel('In Progress').check();
    await expect(cards(page)).toHaveText(['QA-4', 'QA-2']);
    await expect(pickUp(page).getByRole('button', { name: 'See all in Hire' })).toHaveCount(0);
    await shot(page, '2-home-follows-hire-filter');

    // Hire's search narrows Hire alone.
    await page.locator('#ticketFilter summary').click();
    await page.locator('#ticketSearch').fill('number 4');
    await expect(page.locator('#ticketList .ticket .key b')).toHaveText(['QA-4']);
    await expect(cards(page)).toHaveText(['QA-4', 'QA-2']);

    await page.locator('#ticketSearch').fill('');
    await page.locator('#ticketFilter summary').click();
    await page.locator('#sourceFilter').getByLabel('No source').check();
    await expect(pickUp(page)).toContainText('No ticket source for this space.');
    await expect(cards(page)).toHaveCount(0);
    await shot(page, '3-home-no-source');
  });

  test('shows each space’s own filters as its tab is picked', async ({ page }) => {
    await open(page, 'office');
    await call('PATCH', '/api/spaces/main', { hire: { filterStatuses: ['in progress'] } });
    const { body } = await call('POST', '/api/spaces', { name: 'Reviews' });
    const reviews = body.space.id as string;
    await call('PATCH', `/api/spaces/${reviews}`, { hire: { filterStatuses: ['to do'] } });
    await page.reload();
    await expect(page.locator('#startup')).toHaveClass(/done/, { timeout: 30_000 });
    // Making a space switches to it.
    const tab = (name: string) => page.locator('#spaces').getByRole('tab', { name: new RegExp(`^${name}:`) });
    await tab('Default').click();
    await expect(cards(page)).toHaveText(['QA-4', 'QA-2']);

    await tab('Reviews').click();
    await expect(cards(page)).toHaveText(['QA-7', 'QA-6', 'QA-5', 'QA-3', 'QA-1']);
    await pickUp(page).evaluate((n) => n.scrollIntoView({ block: 'start' }));
    await shot(page, '4-home-other-space');
    await page.locator('#openTickets').click();
    await page.locator('#ticketFilter summary').click();
    await expect(page.locator('#sourceFilter').getByLabel('To Do')).toBeChecked();
    await expect(page.locator('#sourceFilter').getByLabel('In Progress')).not.toBeChecked();
  });

  test('hires for a ticket from Home, into the space on screen', async ({ page }) => {
    await open(page, 'office');
    let sent: Row | null = null;
    // A real hire starts a coding agent, which this office has no sign-in for, so the request is caught and refused.
    await page.route('**/api/agents', async (route) => {
      if (route.request().method() !== 'POST') return route.fallback();
      sent = route.request().postDataJSON() as Row;
      await route.fulfill({ status: 400, json: { error: 'Caught by the test' } });
    });
    const card = pickUp(page).locator('.ticket', { hasText: 'QA-7' });
    await card.getByRole('button', { name: 'Discuss' }).click();
    await expect.poll(() => sent).not.toBeNull();
    expect(sent).toMatchObject({ ticketKey: 'QA-7', repo: HOME, discuss: true, spaceId: 'main' });
  });

  test('leaves out tickets queued at the door, so older ones that can be picked up show', async ({ page }) => {
    await open(page, 'office', { queued: ['QA-7', 'QA-6', 'QA-5', 'QA-4', 'QA-3'] });
    await expect(cards(page)).toHaveText(['QA-2', 'QA-1']);
    await expect(pickUp(page).getByRole('button', { name: 'Queued at the door' })).toHaveCount(0);
    await expect(pickUp(page).getByRole('button', { name: 'See all in Hire' })).toHaveCount(0);
  });

  test('greys out its buttons in a full space, with the reason Hire gives', async ({ page }) => {
    await open(page, 'office', { full: true });
    const card = pickUp(page).locator('.ticket', { hasText: 'QA-7' });
    await expect(card.getByRole('button', { name: 'Discuss' })).toBeDisabled();
    await expect(card.getByRole('button', { name: 'Hire a worker' })).toBeDisabled();
    await expect(card.locator('.why')).toHaveText('This space is full. Switch spaces or add one.');
    await card.scrollIntoViewIfNeeded();
    await shot(page, '5-home-space-full');
  });
});
