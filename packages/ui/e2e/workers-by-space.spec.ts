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

type Row = Record<string, unknown>;

test.beforeAll(async () => {
  await call('POST', '/api/account', { userId: USER_ID });
});

// The spaces live in the office's database, which every test shares: each leaves it with Default alone.
test.afterEach(async () => {
  for (const space of (await call('GET', '/api/state')).body.spaces as { id: string }[]) if (space.id !== 'main') await call('DELETE', `/api/spaces/${space.id}`);
});

// Hiring a worker starts a real coding agent, which the office has no sign-in for here, so the snapshot the page loads
// is given Pam's row copied into workers in two spaces (Ava and Ben in Default and Reviews, each with a helper or a previous one).
async function withWorkers(page: Page, build: (pam: Row, spaceId: string) => { agents: Row[]; previous: Row[] }): Promise<void> {
  const reviews = (await call('POST', '/api/spaces', { name: 'Reviews' })).body.space.id as string;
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
  const fill = (snapshot: { agents: Row[]; previous: Row[] }) => {
    const pam = snapshot.agents.find((a) => a.builtInPam)!;
    const given = build(pam, reviews);
    snapshot.agents.push(...given.agents);
    snapshot.previous = given.previous;
    return snapshot;
  };
  await page.route('**/api/state', async (route) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, json: fill((await res.json()) as { agents: Row[]; previous: Row[] }) });
  });
  // The page also takes a snapshot from the socket, which would replace the one above.
  await page.routeWebSocket('**/ws', (ws) => {
    const server = ws.connectToServer();
    ws.onMessage((message) => server.send(message));
    server.onMessage((message) => {
      const event = JSON.parse(String(message)) as { type: string; snapshot?: { agents: Row[]; previous: Row[] } };
      if (event.type === 'snapshot' && event.snapshot) fill(event.snapshot);
      ws.send(JSON.stringify(event));
    });
  });
  await page.goto('/');
  await expect(page.locator('#signIn')).toBeHidden();
  await page.getByRole('button', { name: 'Workers', exact: true }).click();
}

const worker = (pam: Row, id: string, name: string, spaceId: string, extra: Row = {}): Row => ({
  ...pam, id, name, builtInPam: false, spaceId, ticketKey: `QA-${id}`, ticketSummary: `${name}'s ticket`, status: 'idle', suggestions: [], ...extra,
});

const list = (page: Page) => page.locator('#workersList .worker-row');

// ASK-254, "Workers panel shows only the current space's workers, except while searching".
test.describe('Workers panel by space', () => {
  test.beforeEach(async ({ page }) => {
    await withWorkers(page, (pam, reviews) => ({
      agents: [
        worker(pam, 'ava', 'Ava', 'main'),
        worker(pam, 'ben', 'Ben', reviews),
        // A helper is in its worker's space, whatever its own says.
        worker(pam, 'hal', 'Hal', 'main', { helpingId: 'ben', helperMode: 'split' }),
      ],
      previous: [
        worker(pam, 'old-ava', 'Olga', 'main', { status: 'done', conversations: [] }),
        worker(pam, 'old-ben', 'Omar', reviews, { status: 'done', conversations: [] }),
        // A worker whose space was deleted is in the main space.
        worker(pam, 'old-gwen', 'Gwen', 'a-space-that-is-gone', { status: 'done', conversations: [] }),
      ],
    }));
  });

  test('lists the space on screen: Pam, who is in every space, and its own workers, but nobody from another space', async ({ page }) => {
    await expect(page.locator('#workersSub')).toHaveText('2 workers');
    await expect(list(page).filter({ hasText: 'Pam' })).toHaveCount(1);
    await expect(list(page).filter({ hasText: 'Ava' })).toHaveCount(1);
    await expect(list(page).filter({ hasText: 'Ben' })).toHaveCount(0);
    await expect(list(page).filter({ hasText: 'Hal' })).toHaveCount(0);
  });

  test('switching to another space lists that space\'s workers, with the helper under its worker', async ({ page }) => {
    await page.locator('#spaces').getByRole('tab', { name: /^Reviews/ }).click();
    await expect(page.locator('#workersSub')).toHaveText('3 workers');
    await expect(list(page).filter({ hasText: 'Ava' })).toHaveCount(0);
    await expect(list(page)).toContainText(['Pam', 'Ben', 'Hal']);
  });

  // spaces.ts deleteRefusal: "Why a space can't be deleted from its editor: someone is still in it."
  test("a space's Delete is greyed out, saying why, while a worker is in it", async ({ page }) => {
    const reviews = page.locator('#spaces').getByRole('tab', { name: /^Reviews:/ });
    await reviews.hover();
    await page.locator('#spaces').getByRole('button', { name: 'Edit Reviews' }).click();
    const editor = page.getByRole('dialog', { name: 'Edit Reviews' });
    await expect(editor.getByRole('button', { name: 'Delete Reviews' })).toBeDisabled();
    await expect(editor).toContainText('Move or fire everyone in Reviews first.');
  });

  // spaces.ts: "A worker dropped on a tab moves there."
  test("a worker's card dropped on another space's tab moves it there, and its own space's tab does not take it", async ({ page }) => {
    const moves: unknown[] = [];
    await page.route('**/api/agents/ava/move', async (route) => {
      moves.push(route.request().postDataJSON());
      await route.fulfill({ json: { id: 'ava', name: 'Ava' } });
    });
    await page.getByRole('radio', { name: 'Cards' }).click();
    const card = page.locator('#cards .wcard', { hasText: 'Ava' });
    await card.dragTo(page.locator('#spaces').getByRole('tab', { name: /^Default:/ }));
    expect(moves).toEqual([]);
    await card.dragTo(page.locator('#spaces').getByRole('tab', { name: /^Reviews:/ }));
    await expect.poll(() => moves.length).toBe(1);
    expect((moves[0] as { spaceId: string }).spaceId).toMatch(/^s-/);
  });

  test('a search looks through every space, and a row from another space says which', async ({ page }) => {
    await page.locator('#workersSearch').fill('Ben');
    await expect(page.locator('#workersSub')).toHaveText('1 of 4 workers');
    await expect(list(page)).toHaveCount(1);
    await expect(list(page).first()).toContainText('Ben');
    await expect(list(page).first().locator('.worker-where')).toContainText('Reviews');
    // A worker in the space on screen says nothing of its space.
    await page.locator('#workersSearch').fill('Ava');
    await expect(list(page)).toHaveCount(1);
    await expect(list(page).first().locator('.worker-where')).toHaveCount(0);
  });

  test('clearing the search brings back only the space on screen', async ({ page }) => {
    await page.locator('#workersSearch').fill('Ben');
    await expect(list(page)).toHaveCount(1);
    await page.locator('#workersSearch').fill('');
    await expect(list(page).filter({ hasText: 'Ben' })).toHaveCount(0);
    await expect(page.locator('#workersSub')).toHaveText('2 workers');
  });

  test('the Previous tab lists this space\'s previous workers, with one whose space was deleted counted as Default, and a search adds the other spaces\' with their space named', async ({ page }) => {
    await expect(page.getByRole('tab', { name: 'Previous (2)', exact: true })).toBeVisible();
    await page.getByRole('tab', { name: /^Previous/ }).click();
    await expect(page.locator('#workersSub')).toHaveText('2 previous workers');
    await expect(list(page)).toHaveCount(2);
    await expect(list(page)).toContainText(['Olga', 'Gwen']);
    await expect(list(page).filter({ hasText: 'Omar' })).toHaveCount(0);

    await page.locator('#workersSearch').fill('Omar');
    await expect(page.locator('#workersSub')).toHaveText('1 of 3 previous workers');
    await expect(list(page).first()).toContainText('Omar');
    await expect(list(page).first()).toContainText('Reviews');
  });
});
