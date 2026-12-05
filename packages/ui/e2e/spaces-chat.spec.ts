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

const worker = (pam: Row, id: string, name: string, spaceId: string): Row => ({
  ...pam, id, name, builtInPam: false, spaceId, ticketKey: `QA-${id}`, ticketSummary: `${name}'s ticket`, status: 'idle', suggestions: [],
});

/** Opens `name`'s chat from Workers, as a person does. */
async function chatWith(page: Page, name: string): Promise<void> {
  if (await page.locator('#workersPanel').isHidden()) await page.getByRole('button', { name: 'Workers', exact: true }).click();
  await page.locator('#workersPanel .worker-row', { hasText: name }).click();
  await expect(page.locator('#aName')).toHaveText(name);
}

async function switchTo(page: Page, space: string): Promise<void> {
  await page.locator('#spaces .space-trigger').click();
  await page.getByRole('menuitemradio', { name: new RegExp(`^${space}`) }).click();
}

// 9d7d5896 (ASK-119), "Spaces: reopen the chat that was open when switching back": "The chat open in the space left is
// remembered and reopens on the way back. Without one to reopen, a worker's chat from the space left closes."
test.describe('Spaces reopen the chat that was open', () => {
  test.beforeEach(async ({ page }) => {
    await withWorkers(page, (pam, reviews) => ({
      agents: [
        // Two conversations, so that its chat has History to open.
        { ...worker(pam, 'ava', 'Ava', 'main'), conversations: [1, 2].map((id) => ({ id, chatId: null, title: `Chat ${id}`, messageCount: 1, createdAt: '2026-01-01T00:00:00Z' })) },
        worker(pam, 'ben', 'Ben', reviews),
      ],
      previous: [{ ...worker(pam, 'olga', 'Olga', 'main'), status: 'done', conversations: [] }],
    }));
  });

  test("switching back to a space opens the chat that was open there, and each space keeps its own", async ({ page }) => {
    await chatWith(page, 'Ava');
    await switchTo(page, 'Reviews');
    // Ava's chat is not Reviews': it closes rather than follow.
    await expect(page.locator('#agentPanel')).toBeHidden();
    await chatWith(page, 'Ben');
    await switchTo(page, 'Default');
    await expect(page.locator('#aName')).toHaveText('Ava');
    await switchTo(page, 'Reviews');
    await expect(page.locator('#aName')).toHaveText('Ben');
  });

  test("a space left with its chat closed comes back with no worker's chat open", async ({ page }) => {
    await chatWith(page, 'Ava');
    await page.locator('#closeAgent').click();
    await expect(page.locator('#agentPanel')).toBeHidden();
    await switchTo(page, 'Reviews');
    await switchTo(page, 'Default');
    await expect(page.locator('#agentPanel')).toBeHidden();
  });

  // 9d7d5896, second commit: "restore archived chats and closed views, and reset chat controls on return".
  test("switching back reopens the chat of a previous worker that was open there", async ({ page }) => {
    await page.getByRole('tab', { name: /^Previous/ }).click();
    await page.locator('#workersPanel .worker-row', { hasText: 'Olga' }).click();
    await expect(page.locator('#aName')).toHaveText('Olga');
    await switchTo(page, 'Reviews');
    await page.locator('#workersHere').click();
    await chatWith(page, 'Ben');
    await switchTo(page, 'Default');
    await expect(page.locator('#aName')).toHaveText('Olga');
  });

  test("switching back puts the chat's History away, as it was not open when it was left", async ({ page }) => {
    await chatWith(page, 'Ava');
    await page.locator('#chatHistory').click();
    await expect(page.locator('#chatHistory')).toHaveAttribute('aria-expanded', 'true');
    await switchTo(page, 'Reviews');
    await switchTo(page, 'Default');
    await expect(page.locator('#aName')).toHaveText('Ava');
    await expect(page.locator('#chatHistory')).toHaveAttribute('aria-expanded', 'false');
  });

  // store.ts: "The side panel each worker last had open, put back when they are opened again."
  test("switching back opens the chat with the side panel it had open", async ({ page }) => {
    await chatWith(page, 'Ava');
    await page.locator('#viewFiles').click();
    await expect(page.locator('#diffPanel')).toBeVisible();
    await switchTo(page, 'Reviews');
    await switchTo(page, 'Default');
    await expect(page.locator('#aName')).toHaveText('Ava');
    await expect(page.locator('#diffPanel')).toBeVisible();
  });
});
