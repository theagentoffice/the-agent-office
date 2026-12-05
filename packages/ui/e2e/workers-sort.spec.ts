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

// The order is one office setting, which every test shares: each leaves it at the default.
test.afterEach(async () => {
  await call('PUT', '/api/settings/workers-sort', { sort: 'oldest' });
});

// Hiring a worker starts a real coding agent, which the office has no sign-in for here, so the snapshot the page loads
// is given Pam's row copied into four workers: Ava (hired first), Ben, Cat (waiting on you) and Hal, Ava's helper (hired last),
// and three previous ones.
async function withWorkers(page: Page): Promise<void> {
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
    const worker = (id: string, name: string, createdAt: string, extra: Row = {}): Row => ({
      ...pam, id, name, builtInPam: false, spaceId: 'main', createdAt, ticketKey: `QA-${id}`, ticketSummary: `${name}'s ticket`, status: 'idle', suggestions: [], ...extra,
    });
    snapshot.agents.push(
      worker('ava', 'Ava', '2026-01-01T00:00:00Z'),
      worker('ben', 'Ben', '2026-02-01T00:00:00Z'),
      worker('cat', 'Cat', '2026-03-01T00:00:00Z', { status: 'needs_you' }),
      worker('hal', 'Hal', '2026-04-01T00:00:00Z', { helpingId: 'ava', helperMode: 'split' }),
    );
    // Previous workers are finished, so none of them needs you: Zed was hired first, then Yan, then Xia.
    snapshot.previous = [
      worker('xia', 'Xia', '2026-03-01T00:00:00Z', { status: 'done', conversations: [] }),
      worker('zed', 'Zed', '2026-01-01T00:00:00Z', { status: 'done', conversations: [] }),
      worker('yan', 'Yan', '2026-02-01T00:00:00Z', { status: 'done', conversations: [] }),
    ];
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

const list = (page: Page) => page.locator('#workersList .worker-row');
const sort = (page: Page) => page.getByRole('combobox', { name: 'Sort workers' });

// ef454c86 (ASK-288): "A Sort dropdown beside the Workers search offers Oldest first (the default), Newest first and
// Needs you first." "Pam first, then by hire time; Needs you first puts those waiting on you ... ahead, oldest first
// within each group. Reviewers and helpers still nest under their worker."
test.describe('Workers panel Sort', () => {
  test('offers Oldest first, Newest first and Needs you first, and starts on Oldest first', async ({ page }) => {
    await withWorkers(page);
    await expect(sort(page).locator('option')).toHaveText(['Oldest first', 'Newest first', 'Needs you first']);
    await expect(sort(page)).toHaveValue('oldest');
  });

  test('Oldest first lists Pam, then the workers by hire time, with a helper under its worker', async ({ page }) => {
    await withWorkers(page);
    await expect(list(page)).toContainText(['Pam', 'Ava', 'Hal', 'Ben', 'Cat']);
  });

  test('Newest first lists Pam, then the newest hire first, with a helper still under its worker', async ({ page }) => {
    await withWorkers(page);
    await sort(page).selectOption('newest');
    await expect(list(page)).toContainText(['Pam', 'Cat', 'Ben', 'Ava', 'Hal']);
  });

  test('Needs you first lists the worker waiting on you straight after Pam, and the rest oldest first', async ({ page }) => {
    await withWorkers(page);
    await sort(page).selectOption('needs_you');
    await expect(list(page)).toContainText(['Pam', 'Cat', 'Ava', 'Hal', 'Ben']);
  });

  // ef454c86: "The Previous tab sorts by hire too, oldest first when Needs you first is picked."
  test('the Previous tab lists by hire time too: oldest first, newest first for Newest first, and oldest first again for Needs you first', async ({ page }) => {
    await withWorkers(page);
    await page.getByRole('tab', { name: /^Previous/ }).click();
    await expect(list(page)).toContainText(['Zed', 'Yan', 'Xia']);
    await sort(page).selectOption('newest');
    await expect(list(page)).toContainText(['Xia', 'Yan', 'Zed']);
    await sort(page).selectOption('needs_you');
    await expect(list(page)).toContainText(['Zed', 'Yan', 'Xia']);
  });

  test('a pick is saved for the whole office, and is still picked after a reload', async ({ page }) => {
    await withWorkers(page);
    await sort(page).selectOption('newest');
    await expect.poll(async () => (await call('GET', '/api/settings')).body.workersSort).toBe('newest');
    await page.reload();
    await page.getByRole('button', { name: 'Workers', exact: true }).click();
    await expect(sort(page)).toHaveValue('newest');
    await expect(list(page)).toContainText(['Pam', 'Cat', 'Ben', 'Ava', 'Hal']);
  });

  // The route's own message: "sort must be oldest, newest or needs_you."
  test('the office refuses any other order with "sort must be oldest, newest or needs_you." and keeps the one it had', async () => {
    await call('PUT', '/api/settings/workers-sort', { sort: 'newest' });
    for (const sort of ['sideways', '', 3, null]) {
      const refused = await call('PUT', '/api/settings/workers-sort', { sort });
      expect(refused.status).toBe(400);
      expect(refused.body.error).toBe('sort must be oldest, newest or needs_you.');
    }
    expect((await call('GET', '/api/settings')).body.workersSort).toBe('newest');
  });
});
