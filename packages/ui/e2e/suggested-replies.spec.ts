import { expect, test, type Page } from '@playwright/test';

const USER_ID = '3f2b8c1e-5d4a-4b7e-8c9d-1a2b3c4d5e6f';
const STORAGE_KEY = 'sb-hxqmsyucmccdohamoapl-auth-token';
const SUGGESTIONS = ['Yes, go ahead', 'Show me the diff'];

// The server sets `suggestions` from a worker's reply, which needs a signed-in agent CLI. The office has none here,
// so the snapshot the page loads is given Pam with two suggestions, and what the page sends back is recorded.
async function withSuggestions(page: Page, suggestions: string[], extra: Record<string, unknown> = {}): Promise<string[]> {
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
  const givePam = (snapshot: { agents: Record<string, unknown>[] }) => {
    for (const agent of snapshot.agents) if (agent.builtInPam) Object.assign(agent, { suggestions, ...extra });
    return snapshot;
  };
  await page.route('**/api/state', async (route) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, json: givePam((await res.json()) as { agents: Record<string, unknown>[] }) });
  });
  // The page also takes a snapshot from the socket, which would replace the one above.
  await page.routeWebSocket('**/ws', (ws) => {
    const server = ws.connectToServer();
    ws.onMessage((message) => server.send(message));
    server.onMessage((message) => {
      const event = JSON.parse(String(message)) as { type: string; snapshot?: { agents: Record<string, unknown>[] } };
      if (event.type === 'snapshot' && event.snapshot) givePam(event.snapshot);
      ws.send(JSON.stringify(event));
    });
  });
  const sent: string[] = [];
  await page.route('**/api/agents/*/messages', async (route) => {
    sent.push((route.request().postDataJSON() as { text: string }).text);
    await route.fulfill({ json: { ok: true } });
  });
  await page.goto('/');
  await expect(page.locator('#signIn')).toBeHidden();
  await page.getByRole('button', { name: 'Workers', exact: true }).click();
  await page.locator('#workersList .worker-row', { hasText: 'Pam' }).click();
  return sent;
}

// release 0.7.7: "up to two show as buttons under its reply ... Click one to send it."
test.describe('Suggested replies in the Mac chat', () => {
  test('show as buttons under the last reply', async ({ page }) => {
    await withSuggestions(page, SUGGESTIONS);
    const buttons = page.locator('.suggestions .suggestion');
    await expect(buttons).toHaveText(SUGGESTIONS);
  });

  test('clicking one sends that text to the worker', async ({ page }) => {
    const sent = await withSuggestions(page, SUGGESTIONS);
    await page.getByRole('button', { name: 'Show me the diff' }).click();
    await expect.poll(() => sent).toEqual(['Show me the diff']);
  });

  // QUESTION: lines keep their buttons. A plain question is a status the worker rests in, and a choices card read out of the reply is not waited on.
  test('show beside a plain question', async ({ page }) => {
    const sent = await withSuggestions(page, SUGGESTIONS, { status: 'needs_you', bubble: 'Which repo is it in?' });
    await expect(page.locator('.suggestions .suggestion')).toHaveText(SUGGESTIONS);
    await page.screenshot({ path: process.env.QA_SHOTS ? `${process.env.QA_SHOTS}/plain-question.png` : undefined });
    await page.getByRole('button', { name: 'Show me the diff' }).click();
    await expect.poll(() => sent).toEqual(['Show me the diff']);
  });

  test('show under a choices card read out of the reply, and a click sends that text', async ({ page }) => {
    const pendingQuestion = {
      id: 'text-question-1-abc',
      title: 'Which repo is it in?',
      questions: [{ key: 'q0', header: null, text: null, multiple: false, otherKey: null, options: [{ value: 'a', label: 'The site', description: null }, { value: 'b', label: 'The app', description: null }] }],
      createdAt: '2026-01-01T00:00:00Z',
    };
    const sent = await withSuggestions(page, SUGGESTIONS, { status: 'needs_you', bubble: 'Which repo is it in?', pendingQuestion });
    await expect(page.locator('.ask.question')).toBeVisible();
    await expect(page.locator('.suggestions .suggestion')).toHaveText(SUGGESTIONS);
    await page.screenshot({ path: process.env.QA_SHOTS ? `${process.env.QA_SHOTS}/choices-question.png` : undefined });
    await page.getByRole('button', { name: 'Show me the diff' }).click();
    await expect.poll(() => sent).toEqual(['Show me the diff']);
  });

  test('hide while a question the runner is waiting on is up', async ({ page }) => {
    const pendingQuestion = { id: 'q-1', title: 'Pick one', questions: [], createdAt: '2026-01-01T00:00:00Z' };
    await withSuggestions(page, SUGGESTIONS, { status: 'needs_you', pendingQuestion });
    await expect(page.locator('.ask.question')).toBeVisible();
    await expect(page.locator('.suggestions')).toHaveCount(0);
  });

  test('none show when the worker has no suggestions', async ({ page }) => {
    await withSuggestions(page, []);
    await expect(page.locator('.suggestions')).toHaveCount(0);
  });
});
