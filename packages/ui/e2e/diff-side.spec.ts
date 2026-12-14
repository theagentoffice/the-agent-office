import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const HOME = process.env.AGENT_OFFICE_E2E_HOME!;
const USER_ID = '3f2b8c1e-5d4a-4b7e-8c9d-1a2b3c4d5e6f';
const STORAGE_KEY = 'sb-hxqmsyucmccdohamoapl-auth-token';
const LONG = 'packages/ui/src/features/extremely-long-directory-name/another-very-long-folder/ComponentWithAVeryLongFileNameThatKeepsGoing.test.tsx';
const many = Array.from({ length: 40 }, (_, i) => `src/module-${i}/index.ts`);
const files = [LONG, ...many].map((path) => ({ path, status: 'modified', added: 3, removed: 1, bytes: 10 }));
type Row = Record<string, unknown>;

test.beforeAll(async () => {
  await fetch(`http://127.0.0.1:${process.env.AGENT_OFFICE_E2E_PORT}/api/account`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-agent-office-token': readFileSync(join(HOME, 'session-token'), 'utf8').trim() },
    body: JSON.stringify({ userId: USER_ID }),
  });
});

// Hiring starts a real coding agent, which the office has no sign-in for here, so the snapshot gets Ava, a copy
// of Pam's row with a branch, and her diff and folder are 41 made-up files, the first with a long path.
async function open(page: Page, kept: Record<string, string>): Promise<void> {
  const user = { id: USER_ID, aud: 'authenticated', role: 'authenticated', email: 'qa@example.com', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' };
  const session = { access_token: 'qa-access', refresh_token: 'qa-refresh', token_type: 'bearer', expires_in: 86400, expires_at: 4102444800, user };
  await page.addInitScript(([key, value, saved]) => {
    if (sessionStorage.getItem('qa-kept')) return;
    sessionStorage.setItem('qa-kept', '1');
    localStorage.setItem(key, value);
    // The left pane starts hidden, as these specs open Hire and Workers themselves.
    sessionStorage.setItem('agent-office.sideHidden', '1');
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
  await page.route(/\/api\/agents\/[^/]+\/diff\/count$/, (r) => r.fulfill({ json: { files: files.length, fingerprint: 'x' } }));
  await page.route(/\/api\/agents\/[^/]+\/diff(\?.*)?$/, (r) => r.fulfill({ json: { patch: '', files, tooLarge: false, fingerprint: 'x' } }));
  await page.route(/\/api\/agents\/[^/]+\/files$/, (r) => r.fulfill({ json: { paths: files.map((f) => f.path), truncated: false } }));
  const fill = (snapshot: { agents: Row[] }) => {
    const pam = snapshot.agents.find((a) => a.builtInPam)!;
    snapshot.agents.push({ ...pam, id: 'ava', name: 'Ava', deskIndex: 0, builtInPam: false, spaceId: 'main', ticketKey: 'QA-ava', ticketSummary: "Ava's ticket", status: 'idle', suggestions: [], branch: 'feat/sign-in' });
    return snapshot;
  };
  await page.route('**/api/state', async (route) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, json: fill((await res.json()) as { agents: Row[] }) });
  });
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
  await started(page);
}

/** Waits for the office to start, then puts away Pam's setup card and the morning recap. */
async function started(page: Page) {
  await expect(page.locator('#startup')).toHaveClass(/done/, { timeout: 30_000 });
  await page.locator('.guide-skip:visible').first().waitFor({ timeout: 2500 }).catch(() => {});
  for (const sel of ['.standup-close:visible', '.guide-skip:visible']) {
    const button = page.locator(sel).first();
    if (await button.isVisible()) await button.click();
  }
}

/** Opens Ava's chat from Workers, puts Workers away, and opens Changes. */
async function changes(page: Page) {
  if (await page.locator('#workersPanel').isHidden()) await page.locator('#openWorkers').dispatchEvent('click');
  await page.locator('#workersPanel .worker-row', { hasText: 'Ava' }).click();
  await page.locator('#closeWorkers').dispatchEvent('click');
  await page.locator('#viewDiff').click();
  await expect(page.locator('#diffFiles .diff-file')).toHaveCount(files.length);
}
const side = (page: Page) => page.locator('#diffSide').evaluate((n) => Math.round(n.getBoundingClientRect().width));
/** Drags the file list's grip `dx` pixels, to the right for wider. */
async function drag(page: Page, dx: number) {
  const grip = (await page.locator('#diffSideResize').boundingBox())!;
  const at = { x: grip.x + grip.width / 2, y: grip.y + grip.height / 2 };
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await page.mouse.move(at.x + dx, at.y, { steps: 6 });
  await page.mouse.up();
}

// ASK-310: the list of changed files and the Files tree beside a diff share one width, dragged from their right edge.
test('resizes the file list beside a diff, keeps it, resets it on a double-click, and wraps a long path in its tip', async ({ page }) => {
  // Wide enough that half the diff panel, the most the list can take, is past the 360px dragged to below.
  await page.setViewportSize({ width: 1600, height: 900 });
  await open(page, { 'agent-office.view': 'classic' });
  await changes(page);
  expect(await side(page)).toBe(260);
  expect(await page.locator('#diffFiles').evaluate((n) => n.scrollHeight > n.clientHeight), 'a long list scrolls').toBe(true);
  await drag(page, 100);
  expect(await side(page)).toBe(360);
  await drag(page, -400);
  expect(await side(page), 'no narrower than 200px').toBe(200);
  await drag(page, 120);
  expect(await side(page)).toBe(320);

  await page.reload();
  await started(page);
  await changes(page);
  expect(await side(page), 'kept after a reload').toBe(320);
  await page.locator('#diffSideResize').dblclick();
  expect(await side(page)).toBe(260);
  await drag(page, 3000);
  const body = (await page.locator('.diff-body').boundingBox())!;
  expect(await side(page), 'half the panel at most').toBeLessThanOrEqual(Math.ceil(body.width / 2));
  await page.locator('#diffSideResize').dblclick();

  await page.locator('#viewFiles').click();
  await expect(page.locator('#diffTree')).toBeVisible();
  expect(await side(page), 'the tree has the same width').toBe(260);
  await drag(page, 120);
  expect(await side(page)).toBe(380);
  await page.locator('#diffSideResize').dblclick();

  await page.locator('#viewDiff').click();
  await expect(page.locator('#diffFiles .diff-file')).toHaveCount(files.length);
  await page.locator('#diffFiles .diff-file-open').first().hover();
  const tip = page.locator('.tip:visible');
  await expect(tip).toBeVisible();
  const fit = await tip.evaluate((n) => {
    const r = n.getBoundingClientRect();
    return { over: n.scrollWidth - n.clientWidth, inside: r.left >= 0 && r.right <= innerWidth };
  });
  expect(fit).toEqual({ over: 0, inside: true });

  // Narrow, the list goes over the diff, as before, with no grip.
  await page.setViewportSize({ width: 600, height: 900 });
  await expect(page.locator('#diffSideResize')).toBeHidden();
});
