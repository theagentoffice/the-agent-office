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

const worker = (pam: Row, id: string, name: string, deskIndex: number, extra: Row = {}): Row => ({
  ...pam, id, name, deskIndex, builtInPam: false, spaceId: 'main', ticketKey: `QA-${id}`, ticketSummary: `${name}'s ticket`, status: 'idle', suggestions: [], ...extra,
});

// Hiring a worker starts a real coding agent, which the office has no sign-in for here, so the snapshot the page loads
// is given Pam's row copied into Ava, at work, and Ben, who needs you, unless `hired` is false. `kept` is what the browser has saved, such as the view.
async function open(page: Page, kept: Record<string, string>, hired = true): Promise<void> {
  const user = { id: USER_ID, aud: 'authenticated', role: 'authenticated', email: 'qa@example.com', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' };
  const session = { access_token: 'qa-access', refresh_token: 'qa-refresh', token_type: 'bearer', expires_in: 86400, expires_at: 4102444800, user };
  await page.addInitScript(([key, value, saved]) => {
    // Only on the first load, so a reload finds what the page saved since.
    if (sessionStorage.getItem('qa-kept')) return;
    sessionStorage.setItem('qa-kept', '1');
    localStorage.setItem(key, value);
    // The left pane starts hidden, as these specs open Hire and Workers themselves, and the right pane too, unless they ask for it.
    sessionStorage.setItem('agent-office.sideHidden', '1');
    if (!saved['qa-tools']) sessionStorage.setItem('agent-office.toolsHidden', '1');
    for (const [k, v] of Object.entries(saved)) localStorage.setItem(k, v);
  }, [STORAGE_KEY, JSON.stringify(session), kept] as const);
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
  const fill = (snapshot: { agents: Row[] }) => {
    const pam = snapshot.agents.find((a) => a.builtInPam)!;
    if (hired) snapshot.agents.push(
      worker(pam, 'ava', 'Ava', 0, { status: 'working', bubble: 'Writing the sign-in form' }),
      worker(pam, 'ben', 'Ben', 1, { status: 'needs_you', bubble: 'Which database should I use?' }),
    );
    return snapshot;
  };
  await page.route('**/api/state', async (route) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, json: fill((await res.json()) as { agents: Row[] }) });
  });
  // The page also takes a snapshot from the socket, which would replace the one above.
  await page.routeWebSocket('**/ws', (ws) => {
    const server = ws.connectToServer();
    ws.onMessage((message) => server.send(message));
    server.onMessage((message) => {
      const event = JSON.parse(String(message)) as { type: string; snapshot?: { agents: Row[] } };
      if (event.type === 'snapshot' && event.snapshot) fill(event.snapshot);
      ws.send(JSON.stringify(event));
    });
  });
  await page.goto('/');
  await expect(page.locator('#signIn')).toBeHidden();
  await started(page);
}

/** Waits for the office to start, then puts away Pam's setup card and the morning recap, which come in over the list. */
async function started(page: Page): Promise<void> {
  await expect(page.locator('#startup')).toHaveClass(/done/, { timeout: 30_000 });
  await page.locator('.guide-skip:visible').first().waitFor({ timeout: 2500 }).catch(() => {});
  // The recap first: it covers the setup card's skip.
  for (const sel of ['.standup-close:visible', '.guide-skip:visible']) {
    const button = page.locator(sel).first();
    if (await button.isVisible()) await button.click();
  }
  await expect(page.locator('#guide')).toBeHidden();
}

const box = async (page: Page, sel: string) => (await page.locator(sel).boundingBox())!;

/** Opens `name`'s chat from Workers, as a person does, then puts Workers away. */
async function chatWith(page: Page, name: string): Promise<void> {
  if (await page.locator('#workersPanel').isHidden()) await page.locator('#openWorkers').dispatchEvent('click');
  await page.locator('#workersPanel .worker-row', { hasText: name }).click();
  await expect(page.locator('#agentPanel')).toBeVisible();
  await page.locator('#closeWorkers').dispatchEvent('click');
  await expect(page.locator('#workersPanel')).toBeHidden();
}

/** Drags the chat's grip, or another `sel`, `by` pixels, to the right for a narrower chat. */
async function dragGrip(page: Page, by: number, sel = '#agentResize'): Promise<void> {
  const grip = await box(page, sel);
  const at = { x: grip.x + grip.width / 2, y: grip.y + grip.height / 2 };
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await page.mouse.move(at.x + by, at.y, { steps: 8 });
  await page.mouse.up();
}

// ari-home/agent-office#730: the Classic view, the chat of the worker picked in Workers.
test.describe('Classic view', () => {
  test('has no list of its own, and with no chat open offers Open Workers to pick someone', async ({ page }) => {
    await open(page, { 'agent-office.view': 'classic' });
    await expect(page.locator('#sidebar')).toHaveCount(0);
    await expect(page.locator('#agentPanel')).toBeHidden();
    const spot = page.locator('#classicEmpty');
    await expect(spot.getByRole('heading', { name: 'Quick actions' })).toBeVisible();
    // Home fills the view from the left edge, as the chat does.
    expect((await box(page, '#classicEmpty')).x).toBeLessThanOrEqual(12);
    await spot.getByRole('button', { name: 'Open Workers' }).click();
    await expect(page.locator('#workersPanel')).toBeVisible();
    await page.locator('#workersPanel .worker-row', { hasText: 'Ben' }).click();
    await expect(page.locator('#agentPanel')).toBeVisible();
    await expect(spot).toBeHidden();
    await page.locator('#closeAgent').click();
    await expect(page.locator('#agentPanel')).toBeHidden();
    await expect(spot).toBeVisible();
    await chatWith(page, 'Ben');
    await page.keyboard.press('Escape');
    await expect(page.locator('#agentPanel')).toBeHidden();
  });

  test('with nobody hired besides Pam, greys out Open Workers and says why', async ({ page }) => {
    await open(page, { 'agent-office.view': 'classic' }, false);
    const spot = page.locator('#classicEmpty');
    const workers = spot.getByRole('button', { name: 'Open Workers' });
    await expect(workers).toBeDisabled();
    await expect(workers).toHaveAttribute('title', 'Nobody hired yet');
    await spot.getByRole('button', { name: 'Hire a worker' }).click();
    await expect(page.locator('#ticketPanel')).toBeVisible();
  });

  test('opens Hire, Workers and Messages beside the chat rather than under it', async ({ page }) => {
    await open(page, { 'agent-office.view': 'classic' });
    await chatWith(page, 'Ava');
    for (const [button, panel] of [['#openTickets', '#ticketPanel'], ['#openWorkers', '#workersPanel'], ['#openMessages', '#messagesPanel']]) {
      await page.locator(button).dispatchEvent('click');
      await expect(page.locator(panel)).toBeVisible();
      await expect(async () => {
        const [opened, chat] = await Promise.all([box(page, panel), box(page, '#agentPanel')]);
        expect(opened.x + opened.width).toBeLessThanOrEqual(chat.x);
      }).toPass();
    }
  });

  test('has Hire and Workers as tabs of one left pane, which the title bar toggle hides and brings back', async ({ page }) => {
    await open(page, { 'agent-office.view': 'classic' });
    await expect(page.locator('.hud #openWorkers')).toBeHidden();
    await expect(page.locator('#sideToggle')).toBeVisible();
    await page.locator('#sideToggle').click();
    await expect(page.locator('#workersPanel')).toBeVisible();
    await page.locator('#workersPanel .side-tabs .tab', { hasText: 'Hire' }).click();
    await expect(page.locator('#ticketPanel')).toBeVisible();
    await expect(page.locator('#workersPanel')).toBeHidden();
    // Hidden, and shown again on the tab it had.
    await page.locator('#sideToggle').click();
    await expect(page.locator('#ticketPanel')).toBeHidden();
    await page.locator('#sideToggle').click();
    await expect(page.locator('#ticketPanel')).toBeVisible();
  });

  test('opens the left pane by itself on Classic until the person hides it', async ({ page }) => {
    await open(page, { 'agent-office.view': 'classic' });
    await page.evaluate(() => sessionStorage.removeItem('agent-office.sideHidden'));
    await page.reload();
    await started(page);
    await expect(page.locator('#workersPanel')).toBeVisible();
    await page.locator('#sideToggle').click();
    await page.reload();
    await started(page);
    await expect(page.locator('#workersPanel')).toBeHidden();
  });

  test('lets the left pane go in to 200px, disappears past that, and stays hidden when let go there', async ({ page }) => {
    await open(page, { 'agent-office.view': 'classic' });
    await page.locator('#sideToggle').click();
    await expect(page.locator('#workersPanel')).toBeVisible();
    const grip = await box(page, '#homeResize');
    const at = { x: grip.x + grip.width / 2, y: grip.y + grip.height / 2 };
    const left = (await box(page, '#workersPanel')).x;
    await page.mouse.move(at.x, at.y);
    await page.mouse.down();
    await page.mouse.move(left + 262, at.y, { steps: 6 });
    expect(Math.abs((await box(page, '#workersPanel')).width - 250)).toBeLessThanOrEqual(8);
    await page.mouse.move(left + 132, at.y, { steps: 6 });
    await expect(page.locator('#workersPanel')).toBeHidden();
    // Dragged back out before it lets go, it is there again.
    await page.mouse.move(left + 262, at.y, { steps: 6 });
    await expect(page.locator('#workersPanel')).toBeVisible();
    await page.mouse.move(left + 132, at.y, { steps: 6 });
    await page.mouse.up();
    await expect(page.locator('#workersPanel')).toBeHidden();
    await expect(page.locator('#sideToggle')).toHaveAttribute('aria-pressed', 'false');
  });

  test('keeps Filter and Sort two equal halves under the search at 200px, with Title Z–A picked', async ({ page }) => {
    await open(page, { 'agent-office.view': 'classic', classicSideWidth: '200' });
    await page.locator('#sideToggle').click();
    await page.locator('#workersPanel .side-tabs .tab', { hasText: 'Hire' }).click();
    await expect(page.locator('#ticketPanel')).toBeVisible();
    await page.locator('#ticketSort summary').click();
    await page.locator('#sortPop').getByText('Title', { exact: true }).click();
    await page.locator('#sortPop').getByText('Z–A').click();
    await expect(page.locator('#sortName')).toHaveText('Title Z–A');
    await expect(page.locator('#sortName')).toBeVisible();
    await page.locator('#ticketSort').evaluate((menu: HTMLDetailsElement) => { menu.open = false; });
    const [area, search, filter, sort] = await Promise.all(['#ticketList', '#ticketSearch', '#ticketFilter summary', '#ticketSort summary'].map((sel) => box(page, sel)));
    expect(filter.y).toBeGreaterThanOrEqual(search.y + search.height);
    expect(Math.abs(filter.width - sort.width)).toBeLessThanOrEqual(1);
    expect(filter.x).toBeGreaterThanOrEqual(area.x);
    expect(sort.x + sort.width).toBeLessThanOrEqual(area.x + area.width);
    // Each menu opens inside the pane: Filter from its left edge, Sort from its right.
    for (const id of ['ticketFilter', 'ticketSort']) {
      await page.locator(`#${id} summary`).click();
      const pop = await box(page, `#${id} .filter-pop`);
      const pane = await box(page, '#ticketPanel');
      expect(pop.x).toBeGreaterThanOrEqual(pane.x - 1);
      expect(pop.x + pop.width).toBeLessThanOrEqual(pane.x + pane.width + 1);
      await page.locator(`#${id} summary`).click();
    }
  });

  test('shows Home at the chat\'s width, with its grip, and keeps the left pane open beside it', async ({ page }) => {
    await open(page, { 'agent-office.view': 'classic' });
    await page.locator('#sideToggle').click();
    await page.locator('#workersPanel .worker-row', { hasText: 'Ava' }).click();
    await expect(page.locator('#agentPanel')).toBeVisible();
    const chat = await box(page, '#agentPanel');
    await page.locator('#openHome').click();
    await expect(page.locator('#classicEmpty')).toBeVisible();
    await expect(page.locator('#workersPanel')).toBeVisible();
    const home = await box(page, '#classicEmpty');
    expect(Math.abs(home.width - chat.width)).toBeLessThanOrEqual(1);
    expect(Math.abs(home.x - chat.x)).toBeLessThanOrEqual(1);
    // Widened from its grip, it is the width the chat takes next.
    await dragGrip(page, -150, '#homeResize');
    const wider = await box(page, '#classicEmpty');
    expect(wider.width).toBeGreaterThan(home.width + 140);
    await page.locator('#workersPanel .worker-row', { hasText: 'Ava' }).click();
    await expect(page.locator('#agentPanel')).toBeVisible();
    expect(Math.abs((await box(page, '#agentPanel')).width - wider.width)).toBeLessThanOrEqual(1);
  });

  test('sizes the left pane and Home against each other from the grip between them, as the chat does', async ({ page }) => {
    await open(page, { 'agent-office.view': 'classic' });
    await page.locator('#sideToggle').click();
    await page.locator('#openHome').click();
    await expect(page.locator('#classicEmpty')).toBeVisible();
    const [pane, home] = [await box(page, '#workersPanel'), await box(page, '#classicEmpty')];
    await dragGrip(page, -100, '#homeResize');
    const [narrower, wider] = [await box(page, '#workersPanel'), await box(page, '#classicEmpty')];
    expect(narrower.width).toBeLessThan(pane.width - 90);
    expect(Math.abs(narrower.width + wider.width - (pane.width + home.width))).toBeLessThanOrEqual(2);
  });

  test('lets the middle pane take the room of the left pane when it is hidden, and gives it back when shown', async ({ page }) => {
    await open(page, { 'agent-office.view': 'classic' });
    await page.locator('#sideToggle').click();
    await page.locator('#workersPanel .worker-row', { hasText: 'Ava' }).click();
    // A width of its own, dragged, which the pane being hidden must not hold it to.
    await dragGrip(page, 100, '#agentResize');
    const beside = await box(page, '#agentPanel');
    await page.locator('#sideToggle').click();
    await expect(page.locator('#workersPanel')).toBeHidden();
    await expect(async () => {
      const full = await box(page, '#agentPanel');
      expect(full.x).toBeLessThanOrEqual(13);
    }).toPass();
    await page.locator('#sideToggle').click();
    await expect(async () => expect(Math.abs((await box(page, '#agentPanel')).width - beside.width)).toBeLessThanOrEqual(1)).toPass();
    // Home does the same.
    await page.locator('#openHome').click();
    await page.locator('#sideToggle').click();
    await expect(async () => expect((await box(page, '#classicEmpty')).x).toBeLessThanOrEqual(13)).toPass();
  });

  test('brings the left pane back when the middle pane\'s edge is dragged right with it hidden', async ({ page }) => {
    await open(page, { 'agent-office.view': 'classic' });
    await page.locator('#sideToggle').click();
    await page.locator('#sideToggle').click();
    await expect(page.locator('#workersPanel')).toBeHidden();
    await dragGrip(page, 150, '#homeResize');
    await expect(page.locator('#workersPanel')).toBeVisible();
  });

  test('leaves Hire and Workers alone when the chat\'s grip is dragged on the Cards view', async ({ page }) => {
    await open(page, { 'agent-office.view': 'cards' });
    await page.locator('#openWorkers').click();
    await page.locator('#workersPanel .worker-row', { hasText: 'Ava' }).click();
    await expect(page.locator('#agentPanel')).toBeVisible();
    const pane = await box(page, '#workersPanel');
    // Dragged in over the overlay, past where the pane would hide on Classic.
    await dragGrip(page, -(await box(page, '#agentResize')).x + pane.x + 100);
    await expect(page.locator('#workersPanel')).toBeVisible();
    // With nothing open on the left, dragging right does not open it either.
    await page.locator('#closeWorkers').dispatchEvent('click');
    await dragGrip(page, 200);
    await expect(page.locator('#workersPanel')).toBeHidden();
    await expect(page.locator('#ticketPanel')).toBeHidden();
  });

  test('in a narrow window, keeps Workers over the chat, under Files opened after it, back on top once Files closes, and Esc closes whichever is on top (ASK-121)', async ({ page }) => {
    await page.setViewportSize({ width: 700, height: 900 });
    await open(page, { 'agent-office.view': 'classic' });
    await chatWith(page, 'Ava');
    const row = page.locator('#workersPanel .worker-row', { hasText: 'Ben' });
    const clickable = (sel: string) => page.locator(sel).first().click({ trial: true, timeout: 2000 });
    const covered = (sel: string) => expect(page.locator(sel).first().click({ trial: true, timeout: 1000 })).rejects.toThrow();

    await page.locator('#openWorkers').dispatchEvent('click');
    await row.click({ trial: true, timeout: 2000 });
    await covered('#viewFiles');

    await page.locator('#viewFiles').dispatchEvent('click');
    await expect(page.locator('#diffPanel')).toBeVisible();
    await clickable('#closeDiff');
    await covered('#workersPanel .worker-row');
    await page.locator('#closeDiff').click();
    await expect(page.locator('#workersPanel')).toBeVisible();
    await row.click({ trial: true, timeout: 2000 });

    await page.locator('#closeWorkers').dispatchEvent('click');
    await page.locator('#viewFiles').click();
    await page.locator('#openWorkers').dispatchEvent('click');
    await row.click({ trial: true, timeout: 2000 });
    await page.locator('#closeWorkers').dispatchEvent('click');
    await clickable('#closeDiff');

    await page.locator('#openWorkers').dispatchEvent('click');
    await page.keyboard.press('Escape');
    await expect(page.locator('#workersPanel')).toBeHidden();
    await expect(page.locator('#diffPanel')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('#diffPanel')).toBeHidden();

    await page.locator('#openWorkers').dispatchEvent('click');
    await page.locator('#viewFiles').dispatchEvent('click');
    await page.keyboard.press('Escape');
    await expect(page.locator('#diffPanel')).toBeHidden();
    await expect(page.locator('#workersPanel')).toBeVisible();
    await row.click({ trial: true, timeout: 2000 });
  });

  test('resizes the chat from its grip, which brings the left pane out, keeps it, and fills again dragged back', async ({ page }) => {
    await open(page, { 'agent-office.view': 'classic' });
    await chatWith(page, 'Ava');
    const filling = await box(page, '#agentPanel');
    // With no list beside it, the chat fills the view from the left edge.
    expect(filling.x).toBeLessThanOrEqual(12);
    await dragGrip(page, 400);
    const dragged = await box(page, '#agentPanel');
    expect(Math.abs(dragged.width - (filling.width - 400))).toBeLessThanOrEqual(1);
    const kept = () => page.evaluate(() => [localStorage.getItem('classicChatWidth'), localStorage.getItem('chatPanelWidth')]);
    expect(await kept()).toEqual([String(Math.round(dragged.width)), null]);

    await page.reload();
    await started(page);
    // The left pane opens by itself beside it, and holds it to the width dragged.
    await page.locator('#workersPanel .worker-row', { hasText: 'Ava' }).click();
    expect(Math.abs((await box(page, '#agentPanel')).width - dragged.width)).toBeLessThanOrEqual(1);

    // To the left edge, the left pane is squeezed out and the chat fills again, forgetting the width.
    await dragGrip(page, -1000);
    expect(await kept()).toEqual([null, null]);
    await expect(page.locator('#workersPanel')).toBeHidden();
    await expect(async () => expect(Math.abs((await box(page, '#agentPanel')).width - filling.width)).toBeLessThanOrEqual(1)).toPass();
  });

  // ASK-297: the width dragged beside Files or Changes lasts, and a double-click on the grip takes it back to half.
  // Issue #54: hidden from the title bar and shown again, the right pane opens at the width it had.
  // ASK-307: they open right of the chat, and Workers on the left keeps its width.
  for (const style of ['standard', 'dark']) {
    test(`opens Files right of the chat, leaving Workers its width, with a grip between them kept when it is hidden and shown again (${style})`, async ({ page }) => {
      // Wide enough that the chat's half of the room is over its 400px.
      await page.setViewportSize({ width: 1800, height: 1000 });
      await open(page, { 'agent-office.view': 'classic', 'agent-office.classic': style, classicSplitWidth: '800' });
      await page.locator('#openWorkers').dispatchEvent('click');
      await page.locator('#workersPanel .worker-row', { hasText: 'Ava' }).click();
      await expect(page.locator('#agentPanel')).toBeVisible();
      await dragGrip(page, 100);
      const workers = await box(page, '#workersPanel');
      const own = await box(page, '#agentPanel');
      const split = () => page.evaluate(() => localStorage.getItem('classicSplitWidth'));
      /** Workers as wide as before, then the chat, then Files out to the right edge, the chat with `chat` of the room right of Workers, or 400px. */
      const laidOut = (chat: (room: number) => number) => expect(async () => {
        const [w, c, d, app] = await Promise.all([box(page, '#workersPanel'), box(page, '#agentPanel'), box(page, '#diffPanel'), box(page, '#app')]);
        expect(Math.abs(w.width - workers.width)).toBeLessThanOrEqual(1);
        expect(c.x).toBeGreaterThanOrEqual(w.x + w.width - 1);
        expect(d.x).toBeGreaterThanOrEqual(c.x + c.width - 1);
        expect(app.x + app.width - (d.x + d.width)).toBeLessThanOrEqual(12);
        expect(Math.abs(c.width - Math.max(400, chat(c.width + d.width)))).toBeLessThanOrEqual(2);
      }).toPass();

      await page.locator('#viewFiles').click();
      await expect(page.locator('#diffPanel')).toBeVisible();
      expect(await split(), 'a width kept before this was dropped').toBeNull();
      await laidOut((room) => room * 0.5);

      // The grip is on the chat's right edge now, so to the right is wider.
      await dragGrip(page, 150);
      const dragged = await box(page, '#agentPanel');
      expect(await split()).toBe(String(Math.round(dragged.width)));
      await laidOut(() => dragged.width);
      await page.locator('#agentResize').dblclick();
      expect(await split()).toBeNull();
      await laidOut((room) => room * 0.5);

      // ASK-351: closed, the right pane's tiles take its place, and the chat keeps the width dragged beside it.
      await dragGrip(page, 150);
      const held = await box(page, '#agentPanel');
      const files = await box(page, '#diffPanel');
      await page.locator('#closeDiff').click();
      await expect(page.locator('#diffPanel')).toBeHidden();
      await expect(page.locator('#toolsPanel')).toBeVisible();
      expect(await split()).toBe(String(Math.round(held.width)));
      await expect(async () => {
        const [c, t] = await Promise.all([box(page, '#agentPanel'), box(page, '#toolsPanel')]);
        expect(Math.abs(c.x - held.x) + Math.abs(c.width - held.width)).toBeLessThanOrEqual(2);
        expect(Math.abs(t.x - files.x) + Math.abs(t.width - files.width)).toBeLessThanOrEqual(2);
      }).toPass();
      // Hidden from the title bar, the chat has its own width back, and keeps the one dragged beside the pane for when it opens again.
      await page.locator('#toolsToggle').click();
      await expect(page.locator('#toolsPanel')).toBeHidden();
      expect(await split()).toBe(String(Math.round(held.width)));
      await expect(async () => {
        const [w, c] = await Promise.all([box(page, '#workersPanel'), box(page, '#agentPanel')]);
        expect(Math.abs(w.width - workers.width)).toBeLessThanOrEqual(1);
        expect(Math.abs(c.x - own.x) + Math.abs(c.width - own.width)).toBeLessThanOrEqual(2);
      }).toPass();
      await page.locator('#toolsToggle').click();
      await expect(page.locator('#toolsPanel')).toBeVisible();
      await expect(async () => {
        const [c, t] = await Promise.all([box(page, '#agentPanel'), box(page, '#toolsPanel')]);
        expect(Math.abs(c.x - held.x) + Math.abs(c.width - held.width)).toBeLessThanOrEqual(2);
        expect(Math.abs(t.x - files.x) + Math.abs(t.width - files.width)).toBeLessThanOrEqual(2);
      }).toPass();
      await page.locator('#viewFiles').click();
      await expect(page.locator('#diffPanel')).toBeVisible();
      await laidOut(() => held.width);
    });
  }

  // ASK-316: Workers on the left has a grip beside Files too, which takes its room from the chat and is kept apart.
  for (const style of ['standard', 'dark']) {
    test(`resizes Workers beside Files out of the chat, leaving Files put, and keeps it for the next (${style})`, async ({ page }) => {
      await page.setViewportSize({ width: 1800, height: 1000 });
      await open(page, { 'agent-office.view': 'classic', 'agent-office.classic': style });
      await page.locator('#openWorkers').dispatchEvent('click');
      await page.locator('#workersPanel .worker-row', { hasText: 'Ava' }).click();
      await expect(page.locator('#agentPanel')).toBeVisible();
      const own = await box(page, '#workersPanel');
      await page.locator('#viewFiles').click();
      await expect(page.locator('#diffPanel')).toBeVisible();
      await expect(page.locator('#workersResize')).toBeVisible();
      const diff = await box(page, '#diffPanel');
      const chat = await box(page, '#agentPanel');
      const kept = () => page.evaluate(() => localStorage.getItem('classicSideSplitWidth'));
      /** Workers `width` wide, the chat right of it out to Files, and Files where it was. */
      const laidOut = (width: number) => expect(async () => {
        const [w, c, d] = await Promise.all([box(page, '#workersPanel'), box(page, '#agentPanel'), box(page, '#diffPanel')]);
        expect(Math.abs(w.width - width)).toBeLessThanOrEqual(1);
        expect(c.x).toBeGreaterThanOrEqual(w.x + w.width - 1);
        expect(Math.abs(c.x + c.width - (chat.x + chat.width))).toBeLessThanOrEqual(1);
        expect(Math.abs(d.x - diff.x) + Math.abs(d.width - diff.width)).toBeLessThanOrEqual(2);
      }).toPass();

      // The pane is 400px at most, so it goes in, and the chat takes the room.
      await dragGrip(page, -100, '#workersResize');
      await laidOut(own.width - 100);
      expect(Math.abs(Number(await kept()) - (own.width - 100))).toBeLessThanOrEqual(1);

      await page.locator('#workersResize').dblclick();
      expect(await kept()).toBeNull();
      await laidOut(own.width);

      await dragGrip(page, -100, '#workersResize');
      await laidOut(own.width - 100);
      // Closed, the right pane's tiles keep Workers at that width (ASK-351); hidden, Workers goes up to the chat at its own width again.
      await page.locator('#closeDiff').click();
      await expect(page.locator('#diffPanel')).toBeHidden();
      await expect(page.locator('#toolsPanel')).toBeVisible();
      await expect(page.locator('#workersResize')).toBeVisible();
      await expect(async () => expect(Math.abs((await box(page, '#workersPanel')).width - (own.width - 100))).toBeLessThanOrEqual(1)).toPass();
      await page.locator('#toolsToggle').click();
      await expect(page.locator('#toolsPanel')).toBeHidden();
      await expect(page.locator('#workersResize')).toBeHidden();
      await expect(async () => expect(Math.abs((await box(page, '#workersPanel')).width - own.width)).toBeLessThanOrEqual(1)).toPass();

      await page.reload();
      await started(page);
      await page.locator('#openWorkers').dispatchEvent('click');
      await page.locator('#workersPanel .worker-row', { hasText: 'Ava' }).click();
      await page.locator('#viewFiles').click();
      await expect(page.locator('#diffPanel')).toBeVisible();
      await expect(async () => expect(Math.abs((await box(page, '#workersPanel')).width - (own.width - 100))).toBeLessThanOrEqual(1)).toPass();
    });
  }

  // ASK-351: a right pane that stays open beside the chat, its tiles in the place of the tools they open.
  test('keeps a right pane of tiles beside the chat, which open their tool in its place, at the same width, and come back once it closes', async ({ page }) => {
    await page.setViewportSize({ width: 1600, height: 1000 });
    await open(page, { 'agent-office.view': 'classic', 'qa-tools': '1' });
    const tools = page.locator('#toolsPanel');
    await expect(page.locator('#classicEmpty')).toBeVisible();
    await expect(tools).toBeHidden();
    await expect(page.locator('#toolsToggle')).toBeHidden();
    await chatWith(page, 'Ava');
    await expect(tools).toBeVisible();
    await expect(page.locator('#toolsToggle')).toHaveAttribute('aria-pressed', 'true');
    const tile = (name: string) => tools.locator('.tools-tile', { hasText: name });
    await expect(tile('Preview')).toBeDisabled();
    await expect(tile('Preview')).toContainText('Preview runs in the desktop app');
    const [chat, pane] = [await box(page, '#agentPanel'), await box(page, '#toolsPanel')];
    expect(pane.x).toBeGreaterThanOrEqual(chat.x + chat.width - 1);

    await tile('Files').click();
    await expect(page.locator('#diffPanel')).toBeVisible();
    await expect(tools).toBeHidden();
    const sameWidth = (sel: string) => expect(async () => {
      const [c, p] = await Promise.all([box(page, '#agentPanel'), box(page, sel)]);
      expect(Math.abs(c.x - chat.x) + Math.abs(c.width - chat.width)).toBeLessThanOrEqual(2);
      expect(Math.abs(p.x - pane.x) + Math.abs(p.width - pane.width)).toBeLessThanOrEqual(2);
    }).toPass();
    await sameWidth('#diffPanel');
    await page.locator('#closeDiff').click();
    await expect(tools).toBeVisible();
    await sameWidth('#toolsPanel');
  });

  test('hides the right pane from its toggle until the next launch, or a tool opened from the chat, and when dragged closed', async ({ page }) => {
    await page.setViewportSize({ width: 1600, height: 1000 });
    await open(page, { 'agent-office.view': 'classic', 'qa-tools': '1' });
    const tools = page.locator('#toolsPanel');
    await chatWith(page, 'Ava');
    await expect(tools).toBeVisible();
    await page.locator('#toolsToggle').click();
    await expect(tools).toBeHidden();
    await expect(page.locator('#toolsToggle')).toHaveAttribute('aria-pressed', 'false');
    await page.reload();
    await started(page);
    await chatWith(page, 'Ava');
    await expect(tools).toBeHidden();

    // The chat's own Files button brings it back with Files open, and closing Files leaves the tiles.
    await page.locator('#viewFiles').click();
    await expect(page.locator('#diffPanel')).toBeVisible();
    await page.locator('#closeDiff').click();
    await expect(tools).toBeVisible();

    // Dragged across past its narrowest, it hides, and stays hidden when let go there.
    const pane = await box(page, '#toolsPanel');
    const grip = await box(page, '#agentResize');
    const at = { x: grip.x + grip.width / 2, y: grip.y + grip.height / 2 };
    await page.mouse.move(at.x, at.y);
    await page.mouse.down();
    await page.mouse.move(at.x + pane.width - 300, at.y, { steps: 8 });
    await expect(tools).toHaveCSS('visibility', 'hidden');
    await page.mouse.up();
    await expect(tools).toBeHidden();
    await expect(page.locator('#toolsToggle')).toHaveAttribute('aria-pressed', 'false');
    await page.locator('#toolsToggle').click();
    await expect(tools).toBeVisible();
    // Shown again, it has the width it had before the drag, not the narrow one it was let go at.
    await expect(async () => {
      const t = await box(page, '#toolsPanel');
      expect(Math.abs(t.x - pane.x) + Math.abs(t.width - pane.width)).toBeLessThanOrEqual(2);
    }).toPass();
  });

  for (const style of ['standard', 'dark']) {
    test(`puts the right pane's toggle as high, and as far in from its edge, as the left pane's (${style})`, async ({ page }) => {
      await open(page, { 'agent-office.view': 'classic', 'agent-office.classic': style, 'qa-tools': '1' });
      await chatWith(page, 'Ava');
      await expect(page.locator('#toolsToggle')).toBeVisible();
      const [left, right, app] = await Promise.all([box(page, '#sideToggle'), box(page, '#toolsToggle'), box(page, '#app')]);
      expect(Math.abs(right.y - left.y)).toBeLessThanOrEqual(0.5);
      expect(Math.abs(app.x + app.width - (right.x + right.width) - (left.x - app.x))).toBeLessThanOrEqual(0.5);
      // Clear of the HUD's buttons beside it.
      const settings = await box(page, '#openSettings');
      expect(settings.x + settings.width).toBeLessThanOrEqual(right.x);
    });
  }

  test('leaves the right pane closed, and still, where Workers at the wider width kept for it beside a tool would leave no room', async ({ page }) => {
    await page.setViewportSize({ width: 1200, height: 900 });
    await open(page, { 'agent-office.view': 'classic', 'qa-tools': '1', classicSideWidth: '200', classicSideSplitWidth: '400' });
    const tools = page.locator('#toolsPanel');
    /** How often the pane shows or hides in a second, which a pane taking away its own room would do over and over. */
    const flips = () => page.evaluate(() => new Promise<number>((done) => {
      let count = 0;
      const watch = new MutationObserver(() => count++);
      watch.observe(document.getElementById('toolsPanel')!, { attributes: true, attributeFilter: ['hidden'] });
      setTimeout(() => (watch.disconnect(), done(count)), 1000);
    }));
    await page.locator('#openWorkers').dispatchEvent('click');
    await page.locator('#workersPanel .worker-row', { hasText: 'Ava' }).click();
    await expect(page.locator('#agentPanel')).toBeVisible();
    // Beside the chat alone Workers is 200px, which leaves room, but beside the pane it would be 400px, which does not.
    expect(await flips()).toBe(0);
    await expect(tools).toBeHidden();
    expect(Math.abs((await box(page, '#workersPanel')).width - 200)).toBeLessThanOrEqual(1);
    // With room for Workers at 400px, it opens, and stays.
    await page.setViewportSize({ width: 1400, height: 900 });
    await expect(tools).toBeVisible();
    expect(await flips()).toBe(0);
    await expect(tools).toBeVisible();
    expect(Math.abs((await box(page, '#workersPanel')).width - 400)).toBeLessThanOrEqual(1);
  });

  test('with no room for Files and the chat beside Workers, opens Files over the chat until it closes', async ({ page }) => {
    await page.setViewportSize({ width: 1100, height: 900 });
    await open(page, { 'agent-office.view': 'classic' });
    await page.locator('#openWorkers').dispatchEvent('click');
    await page.locator('#workersPanel .worker-row', { hasText: 'Ava' }).click();
    await expect(page.locator('#agentPanel')).toBeVisible();
    const workers = await box(page, '#workersPanel');
    await page.locator('#viewFiles').click();
    await expect(page.locator('#diffPanel')).toBeVisible();
    await expect(async () => {
      const [w, c, d] = await Promise.all([box(page, '#workersPanel'), box(page, '#agentPanel'), box(page, '#diffPanel')]);
      expect(Math.abs(w.width - workers.width)).toBeLessThanOrEqual(1);
      expect(Math.abs(d.x - (w.x + w.width + 12))).toBeLessThanOrEqual(1);
      expect(c.x).toBeGreaterThanOrEqual(d.x - 1);
      expect(c.x + c.width).toBeLessThanOrEqual(d.x + d.width + 1);
    }).toPass();
    await expect(page.locator('#closeDiff').click({ trial: true, timeout: 2000 })).resolves.toBeUndefined();
    await page.locator('#closeDiff').click();
    await expect(page.locator('#diffPanel')).toBeHidden();
    await page.locator('#agentResize').click({ trial: true, timeout: 2000 });
  });

  // ari-home/agent-office#747: Hire, Workers, Messages and the ideas keep their width once the chat closes, and have a grip of their own then.
  test('keeps the width Workers had beside the chat once it closes, with the grip between it and Home', async ({ page }) => {
    await open(page, { 'agent-office.view': 'classic' });
    const workers = page.locator('#workersPanel');
    const kept = () => page.evaluate(() => localStorage.getItem('classicSideWidth'));
    await page.locator('#openWorkers').dispatchEvent('click');
    await page.locator('#workersPanel .worker-row', { hasText: 'Ava' }).click();
    await expect(workers).toBeVisible();
    await expect(page.locator('#workersResize')).toBeHidden();
    await dragGrip(page, -150);
    const beside = await box(page, '#workersPanel');
    expect(beside.width).toBeLessThan(260);

    await page.locator('#closeAgent').click();
    await expect(page.locator('#agentPanel')).toBeHidden();
    await expect(page.locator('#homeResize')).toBeVisible();
    await expect(async () => expect(Math.abs((await box(page, '#workersPanel')).width - beside.width)).toBeLessThanOrEqual(1)).toPass();
    expect(Math.abs(Number(await kept()) - beside.width)).toBeLessThanOrEqual(1);

    // Home's grip moves the line between it and Workers, as the chat's did.
    await dragGrip(page, 50, '#homeResize');
    const dragged = Math.round(beside.width + 50);
    await expect(async () => expect(Math.abs((await box(page, '#workersPanel')).width - dragged)).toBeLessThanOrEqual(1)).toPass();
  });

  test('covers the Workers grip with Settings', async ({ page }) => {
    await open(page, { 'agent-office.view': 'classic' });
    await page.locator('#openWorkers').dispatchEvent('click');
    const grip = await box(page, '#homeResize');
    await page.locator('#openSettings').click();
    await expect(page.locator('#settingsPanel')).toBeVisible();
    const top = await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest('.panel-resize')?.id ?? null, [grip.x + grip.width / 2, grip.y + grip.height / 2]);
    expect(top).toBeNull();
  });

  test('draws the app in the IDE style while the Classic view shows it', async ({ page }) => {
    await open(page, { 'agent-office.view': 'classic', 'agent-office.classic': 'ide' });
    const html = page.locator('html');
    await expect(html).toHaveAttribute('data-classic', 'ide');
    // The bottom bar is not filled blue: the page's own colour, with a line along its top.
    const bar = await page.evaluate(() => {
      const s = getComputedStyle(document.getElementById('app')!, '::before');
      return { fill: s.backgroundColor, line: s.borderTopWidth };
    });
    expect(bar.fill).not.toBe('rgb(0, 122, 204)');
    expect(bar.line).toBe('1px');
    await page.getByRole('radio', { name: 'Cards' }).click();
    await expect(html).not.toHaveAttribute('data-classic', 'ide');
    // The open chat covers the view switch outside Classic, so back by the shortcut, with focus off the switch.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press('v');
    await expect(html).toHaveAttribute('data-classic', 'ide');
  });

  test('picks Standard, Dark or Light from the menu over Classic, and keeps it for the next visit', async ({ page }) => {
    await open(page, { 'agent-office.view': 'cards' });
    const html = page.locator('html');
    const menu = page.getByRole('menu', { name: 'Classic style' });
    await expect(menu).toBeHidden();
    await page.getByRole('radio', { name: 'Classic' }).hover();
    await expect(menu).toBeVisible();
    await expect(menu.getByRole('menuitemradio', { name: 'Standard' })).toHaveAttribute('aria-checked', 'true');

    await menu.getByRole('menuitemradio', { name: 'Light' }).click();
    await expect(page.locator('#app')).toHaveAttribute('data-view', 'classic');
    await expect(html).toHaveAttribute('data-classic', 'ide');
    await expect(html).toHaveAttribute('data-theme', 'light');
    const panel = () => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--panel').trim());
    expect(await panel()).toBe('#ffffff');

    await page.getByRole('radio', { name: 'Classic' }).hover();
    await menu.getByRole('menuitemradio', { name: 'Dark' }).click();
    await expect(html).toHaveAttribute('data-theme', 'dark');
    expect(await panel()).toBe('#1e1e1e');
    await page.reload();
    await expect(html).toHaveAttribute('data-theme', 'dark');
    await page.getByRole('radio', { name: 'Classic' }).hover();
    await expect(menu.getByRole('menuitemradio', { name: 'Dark' })).toHaveAttribute('aria-checked', 'true');

    await menu.getByRole('menuitemradio', { name: 'Standard' }).click();
    await expect(html).not.toHaveAttribute('data-classic', 'ide');
    await expect(html).not.toHaveAttribute('data-theme', /./);
  });
});
