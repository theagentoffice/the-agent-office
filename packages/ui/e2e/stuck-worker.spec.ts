import { expect, test, type Page } from '@playwright/test';

const USER_ID = '3f2b8c1e-5d4a-4b7e-8c9d-1a2b3c4d5e6f';
const STORAGE_KEY = 'sb-hxqmsyucmccdohamoapl-auth-token';
const RUN_ID = 'run-qa-1';

type Snapshot = { agents: Record<string, unknown>[]; messages: Record<string, unknown>[] };

// Whether a worker looks stuck comes from the office's checks on a real agent CLI mid-turn, which the office has no
// sign-in for here, so the snapshot the page loads is given Pam mid-turn with what those checks found, and what the
// page sends back is recorded.
async function withBusyPam(page: Page, extra: Record<string, unknown>, answer: { status: number; json: unknown } = { status: 200, json: { retried: true } }): Promise<Array<{ path: string; body: unknown }>> {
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
      Object.assign(agent, { status: 'working', run: { id: RUN_ID, startedAt: new Date(Date.now() - 600_000).toISOString() }, ...extra });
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
  await page.route('**/api/agents/*/stop-and-retry', async (route) => {
    asked.push({ path: new URL(route.request().url()).pathname, body: route.request().postDataJSON() });
    await route.fulfill({ status: answer.status, json: answer.json });
  });
  await page.goto('/');
  await expect(page.locator('#signIn')).toBeHidden();
  await page.getByRole('button', { name: 'Workers', exact: true }).click();
  await page.locator('#workersList .worker-row', { hasText: 'Pam' }).click();
  await expect(page.locator('#agentBody .live')).toBeVisible();
  return asked;
}

const retry = (page: Page) => page.locator('#agentBody').getByRole('button', { name: /^Stop and retry/ });

// ASK-311: Stop and retry appears only when a busy worker "has really stopped": looksStuck is "why a busy worker looks
// stuck, from the office's checks on its CLI" — exited ("its CLI process is confirmed gone"), no_answer ("its CLI is
// running and has answered no check for a while") or silent ("its CLI cannot be asked ... nothing has been heard from it
// for a long while").
test.describe('Stop and retry only for a worker that looks stuck', () => {
  const since = () => new Date(Date.now() - 120_000).toISOString();

  test('its CLI confirmed gone: the panel says it has stopped running and offers Stop and retry', async ({ page }) => {
    await withBusyPam(page, { looksStuck: { reason: 'exited', since: since() } });
    await expect(page.locator('#agentBody .stuck-line')).toHaveText("Pam's CLI has stopped running.");
    await expect(retry(page)).toBeEnabled();
  });

  test('its CLI running but answering no check: the panel says for how long, and offers Stop and retry', async ({ page }) => {
    await withBusyPam(page, { looksStuck: { reason: 'no_answer', since: since() } });
    await expect(page.locator('#agentBody .stuck-line')).toHaveText(/^Pam's CLI is running but has not answered the office's checks for \S+/);
    await expect(retry(page)).toBeEnabled();
  });

  test('its CLI cannot be asked and nothing is heard: the panel says so, and offers Stop and retry', async ({ page }) => {
    await withBusyPam(page, { looksStuck: { reason: 'silent', since: since() } });
    await expect(page.locator('#agentBody .stuck-line')).toHaveText(/^Nothing heard from Pam for .+, and .+ gives the office no way to check on it\.$/);
    await expect(retry(page)).toBeEnabled();
  });

  test('a busy worker that does not look stuck shows no Stop and retry and no Check status', async ({ page }) => {
    await withBusyPam(page, { looksStuck: null });
    await expect(page.locator('#agentBody .stuck-line')).toHaveCount(0);
    await expect(retry(page)).toHaveCount(0);
    await expect(page.locator('#agentBody').getByRole('button', { name: /Check status/ })).toHaveCount(0);
  });

  test('a long silence on its own does not offer Stop and retry', async ({ page }) => {
    await page.clock.install();
    await withBusyPam(page, {});
    await page.clock.fastForward(10 * 60_000);
    await expect(page.locator('#agentBody .live-meta')).toBeVisible();
    await expect(retry(page)).toHaveCount(0);
    await expect(page.locator('#agentBody').getByRole('button', { name: /Check status/ })).toHaveCount(0);
  });

  test('cancelling the confirmation sends nothing and leaves the button usable', async ({ page }) => {
    const asked = await withBusyPam(page, { looksStuck: { reason: 'exited', since: since() } });
    await retry(page).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText('This interrupts the current run. Unfinished background work may be lost.');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(retry(page)).toBeEnabled();
    expect(asked).toEqual([]);
  });

  test('confirming sends the run it was shown for', async ({ page }) => {
    const asked = await withBusyPam(page, { looksStuck: { reason: 'exited', since: since() } });
    await retry(page).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Stop and retry', exact: true }).click();
    await expect.poll(() => asked.length).toBe(1);
    expect(asked[0]!.path).toMatch(/^\/api\/agents\/[^/]+\/stop-and-retry$/);
    expect(asked[0]!.body).toEqual({ runId: RUN_ID });
  });
});
