import { expect, test, type Page } from '@playwright/test';

const USER_ID = '3f2b8c1e-5d4a-4b7e-8c9d-1a2b3c4d5e6f';
const STORAGE_KEY = 'sb-hxqmsyucmccdohamoapl-auth-token';

// Whether a worker is mid-turn depends on a real agent CLI, which the office has no sign-in for here, so the snapshot
// the page loads is given Pam in the status asked for, and the page's own setup controls are what the test reads.
async function withStatus(page: Page, status: string): Promise<{ switched: string[] }> {
  // What the office holds for Pam: Claude Code on Opus, which a switch changes, and the agents the page may switch to.
  const held: Record<string, unknown> = { status, runnerMode: 'claude', chosenModel: 'opus', effort: 'high', chatId: null };
  const switched: string[] = [];
  let pushed: ((event: unknown) => void) | undefined;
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
  const givePam = (snapshot: { agents: Record<string, unknown>[]; health?: any; enabledRunners?: string[] }) => {
    for (const agent of snapshot.agents) if (agent.builtInPam) Object.assign(agent, held);
    const ok = { status: 'ok', error: null, version: '1.0.0' };
    snapshot.enabledRunners = ['claude', 'codex'];
    if (snapshot.health) snapshot.health.runners = { ...snapshot.health.runners, claude: ok, codex: ok };
    return snapshot;
  };
  await page.route('**/api/state', async (route) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, json: givePam((await res.json()) as { agents: Record<string, unknown>[] }) });
  });
  // The page also takes a snapshot from the socket, which would replace the one above.
  await page.routeWebSocket('**/ws', (ws) => {
    const server = ws.connectToServer();
    pushed = (event) => ws.send(JSON.stringify(event));
    ws.onMessage((message) => server.send(message));
    server.onMessage((message) => {
      const event = JSON.parse(String(message)) as { type: string; snapshot?: { agents: Record<string, unknown>[] } };
      if (event.type === 'snapshot' && event.snapshot) givePam(event.snapshot);
      ws.send(JSON.stringify(event));
    });
  });
  // The switch is the office's to make: it answers with Codex's own model and effort for the worker, as manager.ts does.
  await page.route('**/api/agents/*/runner', async (route) => {
    const { runnerMode } = route.request().postDataJSON() as { runnerMode: string };
    switched.push(runnerMode);
    Object.assign(held, { runnerMode, chosenModel: 'gpt-6.1-sol', effort: 'medium' });
    await route.fulfill({ json: { ok: true } });
    const pam = givePam(await (await page.request.get('/api/state')).json()).agents.find((a) => a.builtInPam);
    pushed?.({ type: 'agent.updated', agent: pam });
  });
  // Save then sends the model and effort the worker runs on under its new agent (f457b5d5, ASK-319).
  await page.route('**/api/agents/*/setup', (route) => route.fulfill({ json: { ok: true } }));
  await page.goto('/');
  await expect(page.locator('#signIn')).toBeHidden();
  await page.getByRole('button', { name: 'Workers', exact: true }).click();
  await page.locator('#workersList .worker-row', { hasText: 'Pam' }).click();
  await page.getByRole('button', { name: /^Change Pam's model, effort, permission and runner/ }).click();
  return { switched };
}

const dropdown = (page: Page) => page.locator('#agentPanel').getByLabel('Coding agent');

// 0e8d20cd (ASK-122), runners.test.ts: "keeps the current coding agent visible but disabled during a handoff or turn".
test.describe("Coding agent dropdown in a worker's chat settings", () => {
  for (const status of ['starting', 'working']) {
    test(`stays in view on the agent the worker is on, but cannot be changed while it is ${status}`, async ({ page }) => {
      await withStatus(page, status);
      await expect(dropdown(page)).toBeVisible();
      await expect(dropdown(page)).toHaveValue('claude');
      await expect(dropdown(page)).toBeDisabled();
    });
  }

  test('can be changed between turns', async ({ page }) => {
    await withStatus(page, 'idle');
    await expect(dropdown(page)).toBeVisible();
    await expect(dropdown(page)).toHaveValue('claude');
    await expect(dropdown(page)).toBeEnabled();
  });

  // 0e8d20cd: "refresh chat setup when switching coding agents"; the office gives the worker the new agent's model and effort.
  test('switching to Codex redraws the chat settings with Codex\'s model and effort, not Claude Code\'s', async ({ page }) => {
    const { switched } = await withStatus(page, 'idle');
    await expect(page.locator('#aSetup')).toContainText('Model: Opus');
    await dropdown(page).selectOption('codex');
    // f457b5d5 (ASK-319), worker.ts: "Nothing applies until Save, and Cancel puts back what is saved". The pick alone switches nothing.
    await expect(page.locator('#aSetup')).toContainText('Model: Opus');
    expect(switched).toEqual([]);
    await page.locator('#agentPanel').getByRole('button', { name: 'Save', exact: true }).click();
    await expect.poll(() => switched).toEqual(['codex']);
    await expect(dropdown(page)).toHaveValue('codex');
    await expect(page.locator('#aSetup')).not.toContainText('Opus');
    await expect(page.locator('#aSetup')).toContainText('gpt-6.1-sol');
    await expect(page.locator('#aSetup')).toContainText(/Effort: medium/i);
    // The dropdown let go of focus, or the chat would not have redrawn its model controls under it.
    await expect(dropdown(page)).not.toBeFocused();
  });
});
