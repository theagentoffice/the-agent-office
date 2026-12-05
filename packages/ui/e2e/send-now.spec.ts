import { expect, test, type Page } from '@playwright/test';

const USER_ID = '3f2b8c1e-5d4a-4b7e-8c9d-1a2b3c4d5e6f';
const STORAGE_KEY = 'sb-hxqmsyucmccdohamoapl-auth-token';

/** Pam's chat: the message that started her turn. Two more, typed while it runs, wait above the input. */
const GO = 90_001;
const FIRST = 1;
const SECOND = 2;
const waitingMessage = (id: number, text: string) => ({ id, text, attachments: [], createdAt: '2026-01-01T00:00:01Z' });
const BOTH = [waitingMessage(FIRST, 'Check Safari too'), waitingMessage(SECOND, 'And the mobile app')];

type Snapshot = { agents: Record<string, unknown>[]; messages: Record<string, unknown>[] };

// Whether a message waits for a busy worker depends on a real agent CLI mid-turn, which the office has no sign-in for
// here, so the snapshot the page loads is given Pam mid-turn with messages waiting, and what the page sends back is recorded.
async function withQueued(page: Page, extra: Record<string, unknown>, answer: { status: number; json: unknown } = { status: 200, json: { ok: true } }): Promise<Array<{ path: string; body: unknown }>> {
  const user = { id: USER_ID, aud: 'authenticated', role: 'authenticated', email: 'qa@example.com', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' };
  const session = { access_token: 'qa-access', refresh_token: 'qa-refresh', token_type: 'bearer', expires_in: 86400, expires_at: 4102444800, user };
  await page.addInitScript(([key, value]) => localStorage.setItem(key, value!), [STORAGE_KEY, JSON.stringify(session)]);
  const rows: Record<string, unknown> = {
    profiles: { user_id: USER_ID, username: 'qa', username_set_at: '2026-01-01T00:00:00Z' },
    onboarding_referrals: { user_id: USER_ID, source: 'other', other_text: 'qa', answered_at: '2026-01-01T00:00:00Z' },
  };
  await page.route('**://*.supabase.co/**', (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/auth/v1/user') return route.fulfill({ json: user });
    const one = rows[url.pathname.startsWith('/rest/v1/') ? url.pathname.slice('/rest/v1/'.length) : ''];
    if (!one) return route.fulfill({ json: [] });
    return route.fulfill({ json: (route.request().headers().accept ?? '').includes('vnd.pgrst.object') ? one : [one] });
  });
  const givePam = (snapshot: Snapshot) => {
    for (const agent of snapshot.agents) {
      if (!agent.builtInPam) continue;
      Object.assign(agent, { status: 'working', ...extra });
      const said = (id: number, text: string) => ({ id, agentId: agent.id, conversationId: agent.conversationId, role: 'you', text, attachments: [], createdAt: '2026-01-01T00:00:00Z' });
      snapshot.messages = [...snapshot.messages.filter((m) => m.agentId !== agent.id), said(GO, 'Look into the login bug')];
    }
    return snapshot;
  };
  await page.route('**/api/state', async (route) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, json: givePam((await res.json()) as Snapshot) });
  });
  // The page also takes a snapshot from the socket, which would replace the one above.
  await page.routeWebSocket('**/ws', (ws) => {
    const server = ws.connectToServer();
    ws.onMessage((message) => server.send(message));
    server.onMessage((message) => {
      const event = JSON.parse(String(message)) as { type: string; snapshot?: Snapshot };
      if (event.type === 'snapshot' && event.snapshot) givePam(event.snapshot);
      ws.send(JSON.stringify(event));
    });
  });
  const asked: Array<{ path: string; body: unknown }> = [];
  await page.route(/\/api\/agents\/[^/]+\/(send|remove)-queued$/, async (route) => {
    asked.push({ path: new URL(route.request().url()).pathname, body: route.request().postDataJSON() });
    await route.fulfill({ status: answer.status, json: answer.json });
  });
  await page.goto('/');
  await expect(page.locator('#signIn')).toBeHidden();
  await page.getByRole('button', { name: 'Workers', exact: true }).click();
  await page.locator('#workersList .worker-row', { hasText: 'Pam' }).click();
  await expect(page.locator('#agentBody .msg.you', { hasText: 'Look into the login bug' })).toBeVisible();
  return asked;
}

/** The Send now and Remove row under a waiting message, above the input. */
const under = (page: Page, text: string) => page.locator('#queueBar .queued', { hasText: text }).locator('.send-now');

// ASK-306: "the send now option for messages in queue ... should stay right below the message to be sent. This way
// when there are more than 1 message, user can decide which one to send now."
// ASK-325: "messages in queue should not be inserted to chat right away, should be in a queueing area with the send now
// button, and inserted into chat only after send now is clicked"
test.describe('Messages waiting above the input', () => {
  test('wait above the input, not in the chat, each with its own Send now, and the one clicked is the one sent', async ({ page }) => {
    const asked = await withQueued(page, { queuedMessages: 2, waitingMessages: BOTH, canSteer: true, sessionLive: true });
    await expect(page.locator('#agentBody .msg.you')).toHaveCount(1);
    await expect(page.locator('#queueBar .queued .msg.you')).toHaveText(['Check Safari too', 'And the mobile app']);
    await expect(under(page, 'Check Safari too').getByRole('button', { name: 'Send now' })).toBeVisible();
    const button = under(page, 'And the mobile app').getByRole('button', { name: 'Send now' });
    await expect(button).toHaveAttribute('title', 'Pam reads it without stopping what it is doing');
    await expect(page.locator('#agentBody .send-now')).toHaveCount(0);
    await button.click();
    await expect.poll(() => asked.length).toBe(1);
    expect(asked[0]!.path).toMatch(/^\/api\/agents\/[^/]+\/send-queued$/);
    expect(asked[0]!.body).toEqual({ messageId: SECOND });
    await expect(button).toBeDisabled();
    await expect(under(page, 'Check Safari too').getByRole('button', { name: 'Send now' })).toBeEnabled();
  });

  test('a worker that cannot read messages mid-turn gets Stop and send, which says it stops the turn', async ({ page }) => {
    const asked = await withQueued(page, { queuedMessages: 2, waitingMessages: BOTH, canSteer: false, sessionLive: true });
    const button = under(page, 'Check Safari too').getByRole('button', { name: 'Stop and send' });
    await expect(button).toHaveAttribute('title', "Pam can't read messages mid-turn, so this stops the turn and sends it");
    await expect(page.locator('#queueBar').getByRole('button', { name: 'Send now' })).toHaveCount(0);
    await button.click();
    await expect.poll(() => asked.length).toBe(1);
    expect(asked[0]!.body).toEqual({ messageId: FIRST });
    await expect(button).toBeDisabled();
  });

  test('a send the office refuses brings the button back, with why beside it', async ({ page }) => {
    const asked = await withQueued(page, { queuedMessages: 2, waitingMessages: BOTH, canSteer: false, sessionLive: true }, { status: 400, json: { error: 'The turn would not stop.' } });
    const row = under(page, 'Check Safari too');
    const button = row.getByRole('button', { name: 'Stop and send' });
    await button.click();
    await expect.poll(() => asked.length).toBe(1);
    await expect(button).toBeEnabled();
    await expect(row).toContainText('The turn would not stop.');
    await expect(under(page, 'And the mobile app')).not.toContainText('The turn would not stop.');
  });

  test('Remove asks the office to take the one clicked out of line', async ({ page }) => {
    const asked = await withQueued(page, { queuedMessages: 2, waitingMessages: BOTH, canSteer: true, sessionLive: true });
    const remove = under(page, 'Check Safari too').getByRole('button', { name: 'Remove' });
    await remove.click();
    await expect.poll(() => asked.length).toBe(1);
    expect(asked[0]!.path).toMatch(/^\/api\/agents\/[^/]+\/remove-queued$/);
    expect(asked[0]!.body).toEqual({ messageId: FIRST });
    await expect(remove).toBeDisabled();
    await expect(under(page, 'And the mobile app').getByRole('button', { name: 'Remove' })).toBeEnabled();
  });

  test('offers Remove but no Send now while the worker is still waking, with no turn to send into or stop', async ({ page }) => {
    await withQueued(page, { queuedMessages: 2, waitingMessages: BOTH, canSteer: true, sessionLive: false });
    await expect(page.locator('#queueBar .queued')).toHaveCount(2);
    await expect(page.locator('#queueBar').getByRole('button', { name: /Send now|Stop and send/ })).toHaveCount(0);
    await expect(page.locator('#queueBar').getByRole('button', { name: 'Remove' })).toHaveCount(2);
  });

  test('shows no waiting area when nothing is waiting', async ({ page }) => {
    await withQueued(page, { queuedMessages: 0, waitingMessages: [], canSteer: true, sessionLive: true });
    await expect(page.locator('#queueBar')).toBeHidden();
    await expect(page.locator('.send-now')).toHaveCount(0);
  });
});
