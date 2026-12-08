import { expect, test, type Page } from '@playwright/test';

const USER_ID = '3f2b8c1e-5d4a-4b7e-8c9d-1a2b3c4d5e6f';
const STORAGE_KEY = 'sb-hxqmsyucmccdohamoapl-auth-token';
const OWN_PR = 'https://github.com/acme/shop/pull/7';
const MENTIONED_PR = 'https://github.com/acme/shop/pull/8';

// The office sends its own health and runners again after the snapshot, so those are given the same two agents or the page drops Codex.
const giveRunners = (health: { runners: Record<string, any> }) => {
  health.runners.claude = { status: 'ok', error: null, version: 'test' };
  health.runners.codex = { status: 'ok', error: null, version: 'test', modelMenu: {
    models: [{ value: 'gpt-test', label: 'GPT Test' }], efforts: [{ value: 'medium', label: 'Medium' }],
  } };
};

// What a test changes on Quinn, the worker whose PR is her own, before the page loads.
let quinn: Record<string, unknown> = {};

const give = (snapshot: { agents: Record<string, any>[]; enabledRunners: string[]; health: { runners: Record<string, any> } }) => {
  // A worker's PR needs a signed-in agent, which the office has none of here, so the snapshot the page loads is given two
  // workers with no folder of their own, built from Pam's. Their permission and effort are their own, as other tests change Pam's.
  const pam = snapshot.agents.find((a) => a.builtInPam)!;
  const worker = (id: string, name: string, branch: string, prUrl: string, prOwned: boolean) => ({
    ...pam, id, name, builtInPam: false, ticketKey: id, ticketSummary: '', status: 'review', branch, prUrl, prOwned, worktreePath: '', repoPath: '', conversationId: id,
    chatId: 'qa-chat', runnerMode: id === 'qa-owner' ? 'claude' : 'codex', chosenModel: 'opus', permission: 'standard', effort: 'medium', modelMenu: null,
  });
  snapshot.enabledRunners = ['claude', 'codex'];
  giveRunners(snapshot.health);
  snapshot.agents = [...snapshot.agents.filter((a) => !a.id.startsWith('qa-')), { ...worker('qa-owner', 'Quinn', 'qa/own-pr', OWN_PR, true), ...quinn }, worker('qa-mention', 'Riley', 'qa/other', MENTIONED_PR, false)];
  return snapshot;
};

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
  await page.route('**/api/state', async (route) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, json: give((await res.json()) as Parameters<typeof give>[0]) });
  });
  // The page also takes a snapshot from the socket, which would replace the one above.
  await page.routeWebSocket('**/ws', (ws) => {
    const server = ws.connectToServer();
    ws.onMessage((message) => server.send(message));
    server.onMessage((message) => {
      const event = JSON.parse(String(message)) as { type: string; snapshot?: Parameters<typeof give>[0]; health?: { runners: Record<string, any> }; enabledRunners?: string[] };
      if (event.type === 'snapshot' && event.snapshot) give(event.snapshot);
      // A health arrives alone, or with the tickets.
      if (event.health) giveRunners(event.health);
      if (event.type === 'runners') event.enabledRunners = ['claude', 'codex'];
      ws.send(JSON.stringify(event));
    });
  });
  await page.goto('/');
  await expect(page.locator('#signIn')).toBeHidden();
}

// The row is drawn again as the open panel asks for this made-up worker's files, so it is clicked without waiting for it to hold still.
const openWorker = async (page: Page, name: string) => {
  if (!(await page.locator('#workersList').isVisible())) await page.getByRole('button', { name: 'Workers', exact: true }).click();
  await page.locator('#workersList .worker-row', { hasText: name }).dispatchEvent('click');
};

// This is the screen's half only: the page is handed workers with `prOwned` already set. How the office decides a PR is the worker's own
// (its head is the worker's branch, checked on GitHub) needs a real pull request and is not exercised here.
// ca24ce16 (#716): "View PR only shows for a PR the worker owns": "a link mentioned in a reply or on the ticket is not [its PR]."
test.describe('View PR', () => {
  test.beforeEach(async ({ page }) => {
    await signedIn(page);
  });

  test('shows for a worker whose PR is its own, and goes to that PR', async ({ page }) => {
    await openWorker(page, 'Quinn');
    await expect(page.getByRole('link', { name: 'View PR' })).toHaveAttribute('href', OWN_PR);
  });

  test('does not show for a worker whose PR is only a link mentioned in a reply or on the ticket', async ({ page }) => {
    await openWorker(page, 'Riley');
    await expect(page.locator('#agentBody, #agentPanel').first()).toBeVisible();
    await expect(page.getByRole('link', { name: 'View PR' })).toHaveCount(0);
  });
});

// ASK-342: when GitHub wouldn't let the office check a worker's PR, Watch PR shows why beside its switch, rather than hiding.
test.describe('Watch PR when GitHub refuses the check', () => {
  const WHY = "ey-org hasn't approved The Agent Office for ari-corp. Ask an owner of ey-org to approve it, or sign in to gh as an account that can read acme/shop.";

  test.afterEach(() => { quinn = {}; });

  test("shows the switch with GitHub's reason, and no View PR yet", async ({ page }) => {
    quinn = { prOwned: false, prCheckError: WHY };
    await signedIn(page);
    await page.locator('#standupPanel').evaluate((panel) => panel.remove());
    await openWorker(page, 'Quinn');
    const row = page.locator('.pr-watch');
    await expect(row).toHaveClass(/failing/);
    await expect(row.getByText('Watch PR', { exact: true })).toBeVisible();
    await expect(row.locator('.pr-watch-line')).toHaveText(`Couldn't check PR #7 on GitHub: ${WHY.replace(/\.$/, '')}`);
    await expect(page.getByRole('link', { name: 'View PR' })).toHaveCount(0);
    if (process.env.SHOT) await page.locator('#agentPanel, #agentBody').first().screenshot({ path: process.env.SHOT });
  });
});

// Preview itself is the desktop app's (its button needs the app's bridge), so only Changes and Files are driven here.
// b5f9ec9c (ASK-276): "Keep Preview, Changes and Files open per worker": "so one worker's Preview does not follow the user to the next."
// The store says the panel is put back "when they are opened again".
test.describe('Changes and Files per worker', () => {
  test.beforeEach(async ({ page }) => {
    await signedIn(page);
  });

  test('a worker\'s Files stay on Files, and Changes on Changes, when they are opened again', async ({ page }) => {
    await openWorker(page, 'Quinn');
    await page.locator('#viewFiles').click();
    await expect(page.locator('#diffTitle')).toHaveText('Files');
    await openWorker(page, 'Riley');
    await expect(page.locator('#diffPanel')).toBeHidden();
    await page.locator('#viewDiff').click();
    await expect(page.locator('#diffTitle')).toHaveText('Changes');
    await openWorker(page, 'Quinn');
    await expect(page.locator('#diffTitle')).toHaveText('Files');
    await openWorker(page, 'Riley');
    await expect(page.locator('#diffTitle')).toHaveText('Changes');
  });
});

test.describe('Switch coding agent', () => {
  test.beforeEach(async ({ page }) => {
    await signedIn(page);
    await page.locator('#standupPanel').evaluate((panel) => panel.remove());
  });

  const panel = (page: Page) => page.locator('#aSetupControls');

  test('changes nothing until Save, and Cancel puts back what is saved', async ({ page }, testInfo) => {
    const sent: string[] = [];
    await page.route('**/api/agents/qa-owner/{runner,setup,repos,resume}', (route) => { sent.push(new URL(route.request().url()).pathname); return route.abort(); });
    await openWorker(page, 'Quinn');
    await page.getByRole('button', { name: /Change Quinn's/ }).click();
    await expect(panel(page).getByRole('button', { name: 'Save' })).toBeDisabled();
    await expect(panel(page).getByRole('button', { name: 'Cancel' })).toBeDisabled();
    await panel(page).locator('select').first().selectOption('codex');
    // The new agent's own models, straight away.
    await expect(panel(page).locator('select').nth(1)).toHaveValue('gpt-test');
    await expect(panel(page).getByRole('button', { name: 'Save' })).toBeEnabled();
    await page.screenshot({ path: testInfo.outputPath('picked.png') });
    await panel(page).getByRole('button', { name: 'Cancel' }).click();
    await expect(panel(page).locator('select').first()).toHaveValue('claude');
    await expect(panel(page).locator('select').nth(1)).toHaveValue('opus');
    await expect(panel(page).getByRole('button', { name: 'Save' })).toBeDisabled();
    expect(sent).toEqual([]);
  });

  test('asks on Save before switching, and keeps the picks when the banner is cancelled', async ({ page }) => {
    let switched = false;
    await page.route('**/api/agents/qa-owner/runner', (route) => { switched = true; return route.abort(); });
    await openWorker(page, 'Quinn');
    await page.getByRole('button', { name: /Change Quinn's/ }).click();
    await panel(page).locator('select').first().selectOption('codex');
    await panel(page).getByRole('button', { name: 'Save' }).click();
    await expect(page.locator('#toasts')).toContainText('Switch Quinn to Codex?');
    await page.locator('#toasts').getByRole('button', { name: 'Cancel' }).click();
    await expect(panel(page).locator('select').first()).toHaveValue('codex');
    expect(switched).toBe(false);
  });

  test('switches the agent, then saves the model picked with it, after the confirmation button is clicked', async ({ page }) => {
    const sent: Array<[string, unknown]> = [];
    await page.route('**/api/agents/qa-owner/{runner,setup}', (route) => {
      sent.push([new URL(route.request().url()).pathname.split('/').pop()!, route.request().postDataJSON()]);
      return route.fulfill({ json: {} });
    });
    await openWorker(page, 'Quinn');
    await page.getByRole('button', { name: /Change Quinn's/ }).click();
    await panel(page).locator('select').first().selectOption('codex');
    expect(sent).toEqual([]);
    await panel(page).getByRole('button', { name: 'Save' }).click();
    await page.getByRole('button', { name: 'Switch to Codex' }).click();
    await expect.poll(() => sent).toEqual([
      ['runner', { runnerMode: 'codex' }],
      ['setup', { permission: 'standard', model: 'gpt-test', effort: 'medium' }],
    ]);
  });

  test('says why a Save failed, and keeps what was picked', async ({ page }) => {
    await page.route('**/api/agents/qa-owner/setup', (route) => route.fulfill({ status: 400, json: { error: 'That model is not offered.' } }));
    await openWorker(page, 'Quinn');
    await page.getByRole('button', { name: /Change Quinn's/ }).click();
    await panel(page).locator('select').nth(1).selectOption('sonnet');
    await panel(page).getByRole('button', { name: 'Save' }).click();
    await expect(panel(page).getByRole('alert')).toHaveText('That model is not offered.');
    await expect(panel(page).locator('select').nth(1)).toHaveValue('sonnet');
    await expect(panel(page).getByRole('button', { name: 'Save' })).toBeEnabled();
  });

  test('shows no model when the previous agent’s model is missing', async ({ page }, testInfo) => {
    await openWorker(page, 'Riley');
    await page.getByRole('button', { name: /Change Riley's/ }).click();
    await expect(page.locator('#aSetupControls select').first()).toHaveValue('codex');
    await expect(page.locator('#aSetupControls select').nth(1)).toHaveValue('');
    await expect(page.locator('#aSetupControls select').nth(1).locator('option').first()).toHaveAttribute('disabled', '');
    await page.screenshot({ path: testInfo.outputPath('blank-model.png') });
  });
});

// ASK-300 (protocol.ts reviewActions): "Automated work whose job waits on the user offers Publish the PR instead [of Open the PR]."
test.describe('Publish the PR', () => {
  const HOLD = 'The checks failed twice, so the job stopped before its PR.';
  const stalled = { status: 'needs_you', prUrl: null, prOwned: false, reviewStopped: true, jobHold: HOLD };

  // Quinn is set before the page loads, so each test boots the office once.
  const openQuinn = async (page: Page, patch: Record<string, unknown>) => {
    quinn = patch;
    await signedIn(page);
    await page.locator('#standupPanel').evaluate((panel) => panel.remove());
    await openWorker(page, 'Quinn');
  };

  test.afterEach(() => { quinn = {}; });

  test('a stalled automated worker shows why its job stopped and Publish the PR, not Open the PR', async ({ page }) => {
    await openQuinn(page, stalled);
    await expect(page.getByText(HOLD)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Publish the PR' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Open the PR' })).toHaveCount(0);
  });

  test('clicking Publish the PR asks the office to publish that worker’s PR', async ({ page }) => {
    let called = 0;
    await page.route('**/api/agents/qa-owner/publish-pr', (route) => { if (route.request().method() === 'POST') called++; return route.fulfill({ json: { ok: true, prUrl: null } }); });
    await openQuinn(page, stalled);
    await page.getByRole('button', { name: 'Publish the PR' }).click();
    await expect.poll(() => called).toBe(1);
  });

  test('a worker that already has its PR shows no Publish the PR', async ({ page }) => {
    await openQuinn(page, { ...stalled, prUrl: OWN_PR, prOwned: true });
    await expect(page.getByText(HOLD)).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Publish the PR' })).toHaveCount(0);
  });

  test('a worker whose job is not held shows no Publish the PR', async ({ page }) => {
    await openQuinn(page, { ...stalled, jobHold: null });
    await expect(page.getByRole('button', { name: 'Open the PR' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Publish the PR' })).toHaveCount(0);
  });
});
