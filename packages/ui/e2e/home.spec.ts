import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const HOME = process.env.AGENT_OFFICE_E2E_HOME!;
const USER_ID = '3f2b8c1e-5d4a-4b7e-8c9d-1a2b3c4d5e6f';
const STORAGE_KEY = 'sb-hxqmsyucmccdohamoapl-auth-token';
const ALL_DONE = ['views', 'mention', 'space', 'answer', 'diff', 'consult', 'verify', 'second', 'study', 'skill', 'ideas'];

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

const worker = (pam: Row, id: string, name: string, deskIndex: number, extra: Row = {}): Row => ({
  ...pam, id, name, deskIndex, builtInPam: false, spaceId: 'main', ticketKey: `QA-${id}`, ticketSummary: `${name}'s ticket`, status: 'idle', suggestions: [], ...extra,
});

/** Ava at work and Ben, who needs you: the office the tests open unless told otherwise. */
const AVA_AND_BEN = (pam: Row): Row[] => [
  worker(pam, 'ava', 'Ava', 0, { status: 'working', bubble: 'Writing the sign-in form', branch: 'feat/QA-ava' }),
  worker(pam, 'ben', 'Ben', 1, { status: 'needs_you', bubble: 'Which database should I use?' }),
];

interface Opened {
  /** What the browser has saved, such as the view. */
  kept?: Record<string, string>;
  /** The workers beside Pam. */
  workers?: (pam: Row) => Row[];
  /** Leave Pam's first-day card with nothing done or skipped. */
  firstDay?: boolean;
}

// Hiring a worker starts a real coding agent, which the office has no sign-in for here, so the snapshot the page loads
// is given Pam's row copied into the workers.
async function open(page: Page, { kept = {}, workers = AVA_AND_BEN, firstDay = false }: Opened = {}): Promise<void> {
  const user = { id: USER_ID, aud: 'authenticated', role: 'authenticated', email: 'qa@example.com', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' };
  const session = { access_token: 'qa-access', refresh_token: 'qa-refresh', token_type: 'bearer', expires_in: 86400, expires_at: 4102444800, user };
  await page.addInitScript(([key, value, saved]) => {
    if (sessionStorage.getItem('qa-kept')) return;
    sessionStorage.setItem('qa-kept', '1');
    localStorage.setItem(key, value);
    // The left pane starts hidden, as these specs open Hire and Workers themselves.
    sessionStorage.setItem('agent-office.sideHidden', '1');
    for (const [k, v] of Object.entries(saved)) localStorage.setItem(k, v);
  }, [STORAGE_KEY, JSON.stringify(session), { 'agent-office.standup-enabled': 'false', ...kept }] as const);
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
  const fill = (snapshot: { agents: Row[]; onboarding: Row }) => {
    const pam = snapshot.agents.find((a) => a.builtInPam)!;
    snapshot.agents.push(...workers(pam));
    snapshot.onboarding = firstDay
      ? { ...snapshot.onboarding, done: [], skipped: [], tourDismissed: false }
      : { ...snapshot.onboarding, done: ['power', 'code', 'hire'], tourDismissed: true };
    return snapshot;
  };
  await page.route('**/api/state', async (route) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, json: fill((await res.json()) as { agents: Row[]; onboarding: Row }) });
  });
  await page.routeWebSocket('**/ws', (ws) => {
    const server = ws.connectToServer();
    ws.onMessage((message) => server.send(message));
    server.onMessage((message) => {
      const event = JSON.parse(String(message)) as { type: string; snapshot?: { agents: Row[]; onboarding: Row } };
      if (event.type === 'snapshot' && event.snapshot) fill(event.snapshot);
      ws.send(JSON.stringify(event));
    });
  });
  await page.goto('/');
  await expect(page.locator('#signIn')).toBeHidden();
  await expect(page.locator('#startup')).toHaveClass(/done/, { timeout: 30_000 });
}

const item = (page: Page, id: string) => page.locator(`.home-item[data-item="${id}"]`);
const home = (page: Page) => page.locator('.home:visible');

// ari-home/agent-office#746: Home, with quick actions and a checklist of the office to try.
test.describe('Home', () => {
  test('fills Classic with no chat open, and its button closes a chat to show it', async ({ page }) => {
    await open(page, { kept: { 'agent-office.view': 'classic' } });
    const spot = page.locator('#classicEmpty');
    await expect(spot.getByRole('heading', { name: 'Quick actions' })).toBeVisible();
    // Ava and Ben are two workers of your own already.
    await expect(spot.locator('.home-progress')).toHaveText('1 of 11');
    await expect(page.locator('#homePanel')).toBeHidden();
    await page.locator('#openWorkers').dispatchEvent('click');
    await page.locator('#workersPanel .worker-row', { hasText: 'Ava' }).click();
    await expect(spot).toBeHidden();
    await page.locator('#openHome').click();
    await expect(page.locator('#agentPanel')).toBeHidden();
    await expect(spot.getByRole('heading', { name: 'Quick actions' })).toBeVisible();
  });

  for (const view of ['office', 'cards']) {
    test(`opens over the ${view} view at startup and from its button, and closes from its ✕ or Esc`, async ({ page }) => {
      await open(page, { kept: { 'agent-office.view': view } });
      const panel = page.locator('#homePanel');
      await expect(panel).toBeVisible();
      await page.locator('#closeHome').click();
      await expect(panel).toBeHidden();
      await page.locator('#openHome').click();
      await expect(panel).toBeVisible();
      await expect(panel.getByRole('heading', { name: 'Getting to know the office' })).toBeVisible();
      await page.locator('#closeHome').click();
      await expect(panel).toBeHidden();
      await page.locator('#openHome').click();
      await expect(panel).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(panel).toBeHidden();
    });
  }

  test('steps aside for Messages, and is back when Messages closes', async ({ page }) => {
    await open(page, { kept: { 'agent-office.view': 'cards' } });
    const panel = page.locator('#homePanel');
    // Open from startup.
    await expect(panel).toBeVisible();
    await page.locator('#openMessages').click();
    await expect(page.locator('#messagesPanel')).toBeVisible();
    await expect(panel).toBeHidden();
    await page.locator('#closeMessages').click();
    await expect(panel).toBeVisible();
  });

  test('ticks the skill item for a coding-principles skill, not for any other', async ({ page }) => {
    const skill = (id: string) => call('POST', '/api/skills', { id, name: id, description: `QA ${id}`, scope: 'global' });
    try {
      expect((await skill('accessibility-checks')).status).toBeLessThan(300);
      await open(page, { kept: { 'agent-office.view': 'classic' } });
      await expect(item(page, 'skill')).toBeVisible();
      await expect(item(page, 'skill')).not.toHaveClass(/done/);
      expect((await skill('coding-principles')).status).toBeLessThan(300);
      await page.reload();
      await expect(page.locator('#startup')).toHaveClass(/done/, { timeout: 30_000 });
      await expect(item(page, 'skill')).toHaveClass(/done/);
    } finally {
      for (const id of ['accessibility-checks', 'coding-principles']) await call('DELETE', `/api/skills/${id}?scope=global`);
    }
  });

  test('opens a chat beside it without covering it', async ({ page }) => {
    await open(page, { kept: { 'agent-office.view': 'cards' } });
    await expect(page.locator('#homePanel')).toBeVisible();
    await item(page, 'answer').getByRole('button').click();
    await expect(page.locator('#aName')).toHaveText('Ben');
    const [panel, chat] = await Promise.all([page.locator('#homePanel').boundingBox(), page.locator('#agentPanel').boundingBox()]);
    expect(panel!.x + panel!.width).toBeLessThanOrEqual(chat!.x);
  });

  test('quick actions open Hire on the ask box or the ticket search, and Pam', async ({ page }) => {
    await open(page, { kept: { 'agent-office.view': 'classic' } });
    await home(page).getByRole('button', { name: 'Hire a worker' }).click();
    await expect(page.locator('#ticketPanel')).toBeVisible();
    await expect(page.locator('#ticketPanel .ask-input')).toBeFocused();
    await page.locator('#closeTickets').dispatchEvent('click');
    await home(page).getByRole('button', { name: 'Pick up a ticket' }).click();
    await expect(page.locator('#ticketSearch')).toBeFocused();
    await page.locator('#closeTickets').dispatchEvent('click');
    await home(page).getByRole('button', { name: 'Ask Pam' }).click();
    await expect(page.locator('#aName')).toHaveText('Pam');
    await expect(page.locator('#chatInput')).toBeFocused();
  });

  test('draws the quick actions as matching tiles, an icon above each label, and a greyed one keeps its reason', async ({ page }) => {
    await open(page, { kept: { 'agent-office.view': 'classic' }, workers: () => [] });
    const tiles = home(page).locator('.home-actions .home-tile');
    await expect(tiles).toHaveText(['Hire a worker', 'Open Workers', 'Pick up a ticket', 'Ask Pam']);
    await expect(tiles.locator('svg.home-tile-icon')).toHaveCount(4);
    const looks = await tiles.evaluateAll((all) => all.map((t) => { const s = getComputedStyle(t); return [s.backgroundColor, s.borderTopColor, s.borderTopLeftRadius, s.flexDirection].join('|'); }));
    expect(new Set(looks).size).toBe(1);
    const workers = tiles.nth(1);
    await expect(workers).toBeDisabled();
    await expect(workers).toHaveAttribute('title', 'Nobody hired yet');
  });

  test('each Show me opens its place', async ({ page }) => {
    await open(page, { kept: { 'agent-office.view': 'classic' } });
    const showMe = (id: string) => item(page, id).getByRole('button', { name: /^Show me/ }).click();
    const back = () => page.locator('#openHome').click();

    await showMe('views');
    await expect(page.locator('#views')).toHaveClass(/settings-focus/);
    await expect(page.getByRole('radio', { name: 'Office' })).toBeFocused();

    await showMe('mention');
    await expect(page.locator('#aName')).toHaveText('Ava');
    await expect(page.locator('#chatInput')).toHaveValue('@');
    await expect(page.locator('#atMenu')).toBeVisible();
    await back();

    await showMe('space');
    await expect(page.locator('#spaces .space-name-input')).toBeFocused();
    await page.keyboard.press('Escape');
    await back();

    await showMe('answer');
    await expect(page.locator('#aName')).toHaveText('Ben');
    await back();

    await showMe('diff');
    await expect(page.locator('#aName')).toHaveText('Ava');
    await expect(page.locator('#diffPanel')).toBeVisible();
    await back();

    await showMe('consult');
    await expect(page.locator('#chatInput')).toHaveValue(/Consult helper/);
    await back();
    await showMe('verify');
    await expect(page.locator('#chatInput')).toHaveValue(/Verify helper/);
    await back();

    await showMe('second');
    await expect(page.locator('#ticketPanel .ask-input')).toBeFocused();
    await back();

    await showMe('study');
    await expect(page.locator('#memoryView')).toBeVisible();
    await back();

    await showMe('skill');
    await expect(page.locator('#settingsPanel')).toBeVisible();
    await expect(page.locator('#sLibrary')).toHaveAttribute('aria-selected', 'true');
    await back();

    await showMe('ideas');
    await expect(page.locator('#ideasPanel')).toBeVisible();
  });

  test('ticks the new space item once a space is created from Show me', async ({ page }) => {
    await open(page, { kept: { 'agent-office.view': 'classic' } });
    await expect(item(page, 'space')).not.toHaveClass(/done/);
    await item(page, 'space').getByRole('button', { name: /^Show me/ }).click();
    await page.locator('#spaces .space-name-input').fill('Platform team');
    await page.keyboard.press('Enter');
    await expect(page.locator('#spaces').getByRole('tab', { selected: true })).toContainText('Platform team');
    await page.locator('#openHome').click();
    await expect(item(page, 'space')).toHaveClass(/done/);
  });

  // The office is shared between tests, so a space made in one would tick the item in the next.
  test.afterEach(async () => {
    for (const space of (await call('GET', '/api/state')).body.spaces as { id: string }[]) if (space.id !== 'main') await call('DELETE', `/api/spaces/${space.id}`);
  });

  test('greys out a Show me with nothing to open, and says why', async ({ page }) => {
    await open(page, { kept: { 'agent-office.view': 'classic' }, workers: () => [] });
    for (const id of ['answer', 'diff', 'consult', 'verify']) {
      const button = item(page, id).getByRole('button');
      await expect(button).toBeDisabled();
      const why = { answer: 'Nobody is waiting on you right now', diff: 'No worker has changes to show yet' }[id] ?? 'Hire a worker first';
      await expect(button).toHaveAttribute('title', why);
    }
    for (const id of ['views', 'mention', 'space', 'second', 'study', 'skill', 'ideas']) await expect(item(page, id).getByRole('button')).toBeEnabled();
  });

  test('ticks what the office already sees, and what is done on screen, and keeps it', async ({ page }) => {
    await open(page, {
      kept: { 'agent-office.view': 'classic' },
      workers: (pam) => [...AVA_AND_BEN(pam), worker(pam, 'cal', 'Cal', -1, { helpingId: 'ava', helperMode: 'consult' })],
    });
    await expect(item(page, 'consult')).toHaveClass(/done/);
    await expect(item(page, 'second')).toHaveClass(/done/);
    await expect(item(page, 'verify')).not.toHaveClass(/done/);
    await expect(home(page).locator('.home-progress')).toHaveText('2 of 11');

    await item(page, 'ideas').getByRole('button').click();
    await page.locator('#closeIdeas').click();
    await expect(item(page, 'ideas')).toHaveClass(/done/);
    await expect(home(page).locator('.home-progress')).toHaveText('3 of 11');

    await page.reload();
    await expect(page.locator('#startup')).toHaveClass(/done/, { timeout: 30_000 });
    await expect(item(page, 'ideas')).toHaveClass(/done/);
  });

  test('hides the checklist and shows it again, and takes it away once it has all been ticked', async ({ page }) => {
    await open(page, { kept: { 'agent-office.view': 'classic' } });
    await home(page).getByRole('button', { name: 'Hide checklist' }).click();
    await expect(page.locator('.home-list')).toHaveCount(0);
    await home(page).getByRole('button', { name: 'Show checklist' }).click();
    await expect(page.locator('.home-list:visible')).toHaveCount(3);

    await page.evaluate((done) => localStorage.setItem('agent-office.home', JSON.stringify({ done, hidden: false })), ALL_DONE);
    await page.reload();
    await expect(page.locator('#startup')).toHaveClass(/done/, { timeout: 30_000 });
    await expect(home(page).getByRole('heading', { name: 'Quick actions' })).toBeVisible();
    await expect(home(page).locator('.home-learn')).toHaveCount(0);
    await expect(page.locator('.home-list')).toHaveCount(0);
  });

  test('ticks and unticks an item by its checkbox, and shows the well done, then no checklist, on the last one', async ({ page }) => {
    await open(page, { kept: { 'agent-office.view': 'classic' } });
    const box = (id: string) => item(page, id).getByRole('checkbox');
    // The office may have ticked some already, so count from where it starts.
    const progress = home(page).locator('.home-progress');
    const start = Number.parseInt((await progress.textContent()) ?? '', 10);
    await expect(box('mention')).not.toBeChecked();
    await box('mention').click();
    await expect(box('mention')).toBeChecked();
    await expect(progress).toHaveText(`${start + 1} of 11`);
    await box('mention').click();
    await expect(box('mention')).not.toBeChecked();
    await expect(progress).toHaveText(`${start} of 11`);

    await page.evaluate((done) => localStorage.setItem('agent-office.home', JSON.stringify({ done: done.slice(1), hidden: false })), ALL_DONE);
    await page.reload();
    await expect(page.locator('#startup')).toHaveClass(/done/, { timeout: 30_000 });
    await box(ALL_DONE[0]).click();
    await expect(home(page).locator('.home-well-done')).toBeVisible();
    await expect(home(page).locator('.home-learn')).toHaveCount(0, { timeout: 10_000 });
  });

  test('keeps the checklist out of the way during the first-day setup, behind its Show checklist card', async ({ page }) => {
    await open(page, { kept: { 'agent-office.view': 'classic' }, firstDay: true });
    await expect(home(page).getByRole('heading', { name: 'Quick actions' })).toBeVisible();
    await expect(page.locator('.home-list')).toHaveCount(0);
    await home(page).getByRole('button', { name: 'Show checklist' }).click();
    await expect(home(page).getByRole('heading', { name: 'Getting to know the office' })).toBeVisible();
  });
});

// ASK-303 (home-logic.ts welcomeLine): "an invitation while nobody is hired, then how many are at their desks."
test.describe('Home welcome', () => {
  test('shows the logo and Welcome to your office, inviting a first hire when nobody is hired', async ({ page }) => {
    await open(page, { kept: { 'agent-office.view': 'classic' }, workers: () => [] });
    const welcome = home(page).locator('.home-welcome');
    await expect(welcome.locator('img.home-logo')).toBeVisible();
    await expect(welcome.getByRole('heading', { name: 'Welcome to your office' })).toBeVisible();
    await expect(welcome.locator('.home-welcome-line')).toHaveText('Hire your first worker to get started');
  });

  test('says 1 worker at their desk with one worker', async ({ page }) => {
    await open(page, { kept: { 'agent-office.view': 'classic' }, workers: (pam) => [worker(pam, 'ava', 'Ava', 0)] });
    await expect(home(page).locator('.home-welcome-line')).toHaveText('1 worker at their desk');
  });

  test('says how many workers are at their desks with several', async ({ page }) => {
    await open(page, { kept: { 'agent-office.view': 'classic' } });
    await expect(home(page).locator('.home-welcome-line')).toHaveText('2 workers at their desks');
  });
});

// ASK-323: Pick your view, and Show Home on startup.
test.describe('Home view picker', () => {
  const card = (page: Page, view: string) => page.locator(`#homePanel .home-view[data-view="${view}"]`);

  test('marks the current view, and Try it switches view with Home still open', async ({ page }) => {
    await open(page, { kept: { 'agent-office.view': 'office' } });
    await expect(card(page, 'office')).toHaveClass(/current/);
    await expect(card(page, 'office')).toContainText('Current view');
    await card(page, 'cards').getByRole('button', { name: 'Try the Cards view' }).click();
    await expect(page.locator('#app')).toHaveAttribute('data-view', 'cards');
    await expect(card(page, 'cards')).toHaveClass(/current/);
    await expect(card(page, 'office').getByRole('button', { name: 'Try the Office view' })).toBeVisible();
    await card(page, 'classic').getByRole('button').click();
    await expect(page.locator('#app')).toHaveAttribute('data-view', 'classic');
    const spot = page.locator('#classicEmpty');
    await expect(spot.locator('.home-view.current')).toHaveAttribute('data-view', 'classic');
    // Classic shows Home whenever no chat is open, so it has no startup box.
    await expect(spot.getByRole('checkbox', { name: 'Show Home on startup' })).toHaveCount(0);
    // From Classic, Home opens in the view tried.
    await spot.getByRole('button', { name: 'Try the Office view' }).click();
    await expect(page.locator('#app')).toHaveAttribute('data-view', 'office');
    await expect(page.locator('#homePanel')).toBeVisible();
  });

  test('Try Classic closes an open chat so Home shows', async ({ page }) => {
    await open(page, { kept: { 'agent-office.view': 'cards' } });
    await item(page, 'answer').getByRole('button').click();
    await expect(page.locator('#agentPanel')).toBeVisible();
    await card(page, 'classic').getByRole('button').click();
    await expect(page.locator('#agentPanel')).toBeHidden();
    await expect(page.locator('#classicEmpty')).toBeVisible();
  });

  test('stays closed at startup once Show Home on startup is unticked, and opens again once ticked', async ({ page }) => {
    await open(page, { kept: { 'agent-office.view': 'cards' } });
    const box = page.locator('#homePanel').getByRole('checkbox', { name: 'Show Home on startup' });
    await expect(box).toBeChecked();
    await box.uncheck();
    await page.reload();
    await expect(page.locator('#startup')).toHaveClass(/done/, { timeout: 30_000 });
    await expect(page.locator('#homePanel')).toBeHidden();
    await page.locator('#openHome').click();
    await expect(box).not.toBeChecked();
    await box.check();
    await page.reload();
    await expect(page.locator('#startup')).toHaveClass(/done/, { timeout: 30_000 });
    await expect(page.locator('#homePanel')).toBeVisible();
  });

  test('says Auto mode is on between Pick your view and Quick actions, and Open Settings goes to it', async ({ page }) => {
    await open(page, { kept: { 'agent-office.view': 'cards' } });
    const panel = page.locator('#homePanel');
    const auto = panel.getByRole('region', { name: 'Auto mode' });
    await expect(auto).toContainText('Auto mode is on: every worker goes ahead without asking, including installs, git push and deletes. You can turn it off in Settings.');
    const order = await panel.locator('.home-head, .home-auto-mode').evaluateAll((els) => els.map((e) => e.className));
    expect(order.slice(0, 3)).toEqual(['home-head', 'home-auto-mode', 'home-head']);
    await auto.getByRole('button', { name: 'Open Settings' }).click();
    const setting = page.locator('#permissionsCard');
    await expect(setting).toBeVisible();
    await expect(setting).toHaveClass(/settings-focus/);
    await expect(setting).toContainText('Auto mode');
  });

  test('hides the Auto mode card while it is off, and for good after Got it', async ({ page }) => {
    await open(page, { kept: { 'agent-office.view': 'cards' } });
    const auto = page.locator('#homePanel').getByRole('region', { name: 'Auto mode' });
    await expect(auto).toBeVisible();
    try {
      await call('PUT', '/api/settings/auto-approve', { enabled: false });
      await page.reload();
      await expect(page.locator('#startup')).toHaveClass(/done/, { timeout: 30_000 });
      await expect(page.locator('#homePanel')).toBeVisible();
      await expect(auto).toHaveCount(0);
    } finally {
      await call('PUT', '/api/settings/auto-approve', { enabled: true });
    }
    await page.reload();
    await expect(auto).toBeVisible();
    await auto.getByRole('button', { name: 'Got it' }).click();
    await expect(auto).toHaveCount(0);
    await page.reload();
    await expect(page.locator('#startup')).toHaveClass(/done/, { timeout: 30_000 });
    await expect(page.locator('#homePanel')).toBeVisible();
    await expect(auto).toHaveCount(0);
  });

  test('sits centered and 880px wide over the room, and narrower beside an open chat', async ({ page }) => {
    await open(page, { kept: { 'agent-office.view': 'office' } });
    const box = (await page.locator('#homePanel').boundingBox())!;
    const width = page.viewportSize()!.width;
    expect(box.width).toBe(880);
    expect(Math.abs(box.x - (width - box.x - box.width))).toBeLessThanOrEqual(1);
    await item(page, 'answer').getByRole('button').click();
    const [panel, chat] = await Promise.all([page.locator('#homePanel').boundingBox(), page.locator('#agentPanel').boundingBox()]);
    expect(panel!.x + panel!.width).toBeLessThanOrEqual(chat!.x);
  });
});
