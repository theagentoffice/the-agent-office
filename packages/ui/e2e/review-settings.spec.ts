import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const HOME = process.env.AGENT_OFFICE_E2E_HOME!;
const BASE = `http://127.0.0.1:${process.env.AGENT_OFFICE_E2E_PORT}`;
const USER_ID = '3f2b8c1e-5d4a-4b7e-8c9d-1a2b3c4d5e6f';
const STORAGE_KEY = 'sb-hxqmsyucmccdohamoapl-auth-token';

const call = async (method: string, path: string, body?: unknown, token = readFileSync(join(HOME, 'session-token'), 'utf8').trim()) => {
  const response = await fetch(`${BASE}${path}`, {
    method,
    headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), 'x-agent-office-token': token },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json().catch(() => ({}))) as Record<string, unknown> };
};

const settings = async () => (await call('GET', '/api/settings')).body;

test.beforeAll(async () => {
  await call('POST', '/api/account', { userId: USER_ID });
});

test.afterEach(async () => {
  await call('PUT', '/api/settings/review-before-pr', { enabled: true });
  await call('PUT', '/api/settings/reviewer', { runner: 'different', model: '' });
  await call('PUT', '/api/settings/auto-review', { enabled: true });
});

async function signedIn(page: Page): Promise<void> {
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
  await page.goto('/');
  await expect(page.locator('#signIn')).toBeHidden();
}

const openCard = async (page: Page) => {
  await page.getByRole('button', { name: 'Settings' }).first().click();
  await page.getByRole('tab', { name: 'General', exact: true }).click();
  return page.locator('#autoReviewCard');
};

// ASK-275 / e598a2b4 card text: "Every worker's finished work is reviewed first. The worker opens its PR only after the reviewer approves."
// and, when off: "Workers open their PR as soon as the work is done, and only risky PRs get a reviewer."
test.describe('Settings → General → Automatic review → Review before the PR', () => {
  test('is on by default, and Off says workers open their PR as soon as the work is done', async ({ page }) => {
    await signedIn(page);
    const card = await openCard(page);
    const tabs = card.getByRole('tablist', { name: 'Review before the PR' });
    await expect(card).toContainText("Every worker's finished work is reviewed first. The worker opens its PR only after the reviewer approves.");
    await expect(tabs.getByRole('tab', { name: 'On', exact: true })).toHaveAttribute('aria-selected', 'true');
    await tabs.getByRole('tab', { name: 'Off', exact: true }).click();
    await expect(card).toContainText('Workers open their PR as soon as the work is done, and only risky PRs get a reviewer.');
    await expect.poll(async () => (await settings()).reviewBeforePr).toBe(false);
    await page.reload();
    await expect(page.locator('#signIn')).toBeHidden();
    const again = await openCard(page);
    await expect(again.getByRole('tablist', { name: 'Review before the PR' }).getByRole('tab', { name: 'Off', exact: true })).toHaveAttribute('aria-selected', 'true');
  });

  test('is not offered while Automatic review is off', async ({ page }) => {
    await call('PUT', '/api/settings/auto-review', { enabled: false });
    await signedIn(page);
    const card = await openCard(page);
    await expect(card.getByRole('tablist', { name: 'Automatic review' }).getByRole('tab', { name: 'Off', exact: true })).toHaveAttribute('aria-selected', 'true');
    await expect(card.getByRole('tablist', { name: 'Review before the PR' })).toHaveCount(0);
  });
});

// Source comment: "The six places a reviewer can run" — Different from the worker, Same as the worker, and an agent.
// Agents that are off or not ready in Coding agents are greyed out; a model is saved the moment one is picked.
test.describe('Settings → General → Automatic review → Reviewer agent and model', () => {
  test('lists Different from the worker and Same as the worker, which pick no model, and saves the choice', async ({ page }) => {
    await signedIn(page);
    const card = await openCard(page);
    const agent = card.getByLabel('Reviewer agent');
    await expect(agent).toHaveValue('different');
    await expect(agent.locator('option')).toHaveCount(6);
    await expect(agent.locator('option').nth(0)).toHaveText('Different from the worker');
    await expect(agent.locator('option').nth(1)).toHaveText('Same as the worker');
    await expect(card.locator('#reviewerModelLine')).toBeHidden();
    await agent.selectOption('same');
    await expect(card.getByText('Saved.')).toBeVisible();
    await expect.poll(async () => (await settings()).reviewerRunner).toBe('same');
    expect((await settings()).reviewerModel).toBe('');
    await page.reload();
    await expect(page.locator('#signIn')).toBeHidden();
    await expect((await openCard(page)).getByLabel('Reviewer agent')).toHaveValue('same');
  });
});

// No coding agent is signed in here, so the page is told which agents are on and what state each is in, and Codex has these models.
const CODEX_MENU = { models: [{ value: 'gpt-6.1', label: 'GPT-6.1' }, { value: 'gpt-6.1-sol', label: 'GPT-6.1 Sol' }], efforts: [] };
const READY = { status: 'ok', error: null, version: '1.0.0' };
type Runners = Record<string, unknown>;

async function withAgentsOn(page: Page, enabled: string[], runners: Runners): Promise<void> {
  const health = (h: { runners: Runners }) => ({ ...h, runners: { ...h.runners, ...runners } });
  const fill = (snapshot: { health: { runners: Runners } }) => ({ ...snapshot, enabledRunners: enabled, health: health(snapshot.health) });
  await page.route('**/api/state', async (route) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, json: fill(await res.json()) });
  });
  await page.routeWebSocket('**/ws', (ws) => {
    const server = ws.connectToServer();
    ws.onMessage((message) => server.send(message));
    server.onMessage((message) => {
      const event = JSON.parse(String(message)) as { type: string; snapshot?: Parameters<typeof fill>[0]; health?: { runners: Runners } };
      if (event.type === 'snapshot' && event.snapshot) event.snapshot = fill(event.snapshot);
      if (event.type === 'health' && event.health) event.health = health(event.health);
      ws.send(JSON.stringify(event));
    });
  });
}

const withReadyAgentsOn = (page: Page) =>
  withAgentsOn(page, ['claude', 'acp', 'copilot', 'codex'], { claude: READY, codex: { ...READY, modelMenu: CODEX_MENU } });

// review-settings.ts: "Agents that are off or not ready in Coding agents are greyed out." Cursor is off, Copilot is on but failing its check,
// Claude Code and Codex are on and ready, so each option is known, not read back from what is drawn.
test('an agent that is off or not ready is greyed out and says so, and the others are not', async ({ page }) => {
  await withAgentsOn(page, ['claude', 'copilot', 'codex'], {
    claude: READY,
    acp: { status: 'ok', error: null, version: '1.0.0' },
    copilot: { status: 'error', error: 'Not signed in', version: null },
    codex: READY,
  });
  await signedIn(page);
  const options = (await openCard(page)).getByLabel('Reviewer agent').locator('option');
  await expect(options).toHaveText(['Different from the worker', 'Same as the worker', 'Claude Code', 'Cursor (off)', 'Copilot (not ready)', 'Codex']);
  const disabled = await options.evaluateAll((nodes) => nodes.map((n) => (n as HTMLOptionElement).disabled));
  expect(disabled).toEqual([false, false, false, true, true, false]);
});

// reviewer-preset comment: "The model a reviewer on an agent starts on: Opus on Claude Code and Cursor, Sol on Codex."
// review-settings.ts: the Reviewer model line is "The model a reviewer on this agent starts on", "saved the moment one is picked".
test.describe('Settings → General → Automatic review → a reviewer on one agent', () => {
  test.beforeEach(async ({ page }) => {
    await withReadyAgentsOn(page);
    await signedIn(page);
  });

  test('picking Claude Code shows its models starting on Opus, which is saved at once, and a later pick is kept after a reload', async ({ page }) => {
    const card = await openCard(page);
    await expect(card.getByLabel('Reviewer agent').locator('option', { hasText: 'Claude Code' })).toBeEnabled();
    await card.getByLabel('Reviewer agent').selectOption('claude');
    const model = card.getByLabel('Reviewer model');
    await expect(card.locator('#reviewerModelLine')).toBeVisible();
    await expect(model).toHaveValue('opus');
    await expect.poll(async () => settings()).toMatchObject({ reviewerRunner: 'claude', reviewerModel: 'opus' });
    await model.selectOption('sonnet');
    await expect(card.getByText('Saved.')).toBeVisible();
    await expect.poll(async () => settings()).toMatchObject({ reviewerRunner: 'claude', reviewerModel: 'sonnet' });
    await page.reload();
    await expect(page.locator('#signIn')).toBeHidden();
    const again = await openCard(page);
    await expect(again.getByLabel('Reviewer agent')).toHaveValue('claude');
    await expect(again.getByLabel('Reviewer model')).toHaveValue('sonnet');
  });

  test('switching to Codex starts on Sol, and switching to Same as the worker hides the model and clears it', async ({ page }) => {
    const card = await openCard(page);
    await card.getByLabel('Reviewer agent').selectOption('codex');
    await expect(card.getByLabel('Reviewer model')).toHaveValue('gpt-6.1-sol');
    await expect(card.getByLabel('Reviewer model').locator('option')).toHaveText(['GPT-6.1', 'GPT-6.1 Sol']);
    await expect.poll(async () => settings()).toMatchObject({ reviewerRunner: 'codex', reviewerModel: 'gpt-6.1-sol' });
    await card.getByLabel('Reviewer agent').selectOption('same');
    await expect(card.locator('#reviewerModelLine')).toBeHidden();
    await expect.poll(async () => settings()).toMatchObject({ reviewerRunner: 'same', reviewerModel: '' });
  });
});

// No ticket or commit states the wording of these refusals. The card says a reviewer runs in one of six places (Different from the
// worker, Same as the worker, or an agent) and that a model is for "a reviewer on this agent". So these check the refusal (400), that its
// message names the field, and that nothing was saved. ari-home answered the QUESTION on the exact wording by choosing to keep these checks and not pin the wording.
test.describe('Review settings API refusals', () => {
  test('Review before the PR refuses anything but true or false, and keeps the setting as it was', async () => {
    await call('PUT', '/api/settings/review-before-pr', { enabled: true });
    for (const body of [{}, { enabled: 'yes' }, { enabled: 1 }, { enabled: null }]) {
      const refused = await call('PUT', '/api/settings/review-before-pr', body);
      expect(refused.status, JSON.stringify(body)).toBe(400);
      expect(String(refused.body.error)).toMatch(/enabled/);
    }
    expect((await settings()).reviewBeforePr).toBe(true);
    expect((await call('PUT', '/api/settings/review-before-pr', { enabled: false })).body).toEqual({ enabled: false });
    expect((await settings()).reviewBeforePr).toBe(false);
  });

  test('the reviewer refuses a place that is not one of the six, a model that is not text, and a model for Different or Same', async () => {
    const refusals: Array<[unknown, RegExp]> = [
      [{}, /runner/],
      [{ runner: 'gpt' }, /runner/],
      [{ runner: 'claude', model: 5 }, /model/],
      [{ runner: 'different', model: 'opus' }, /model/],
      [{ runner: 'same', model: 'opus' }, /model/],
    ];
    for (const [body, mentions] of refusals) {
      const refused = await call('PUT', '/api/settings/reviewer', body);
      expect(refused.status, JSON.stringify(body)).toBe(400);
      expect(String(refused.body.error)).toMatch(mentions);
    }
    expect(await settings()).toMatchObject({ reviewerRunner: 'different', reviewerModel: '' });
  });

  test('a model is kept for a reviewer on one agent, trimmed, and cleared by an empty one', async () => {
    expect(await call('PUT', '/api/settings/reviewer', { runner: 'claude', model: '  opus  ' })).toEqual({ status: 200, body: { runner: 'claude', model: 'opus' } });
    expect(await settings()).toMatchObject({ reviewerRunner: 'claude', reviewerModel: 'opus' });
    await call('PUT', '/api/settings/reviewer', { runner: 'claude' });
    expect(await settings()).toMatchObject({ reviewerRunner: 'claude', reviewerModel: '' });
  });

  test('a wrong session token is refused with 401', async () => {
    expect(await call('PUT', '/api/settings/reviewer', { runner: 'same' }, 'not-the-token')).toEqual({ status: 401, body: { error: 'Bad or missing session token.' } });
  });
});
