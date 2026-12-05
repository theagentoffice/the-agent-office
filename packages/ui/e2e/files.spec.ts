import { expect, test, type Page } from '@playwright/test';

const USER_ID = '3f2b8c1e-5d4a-4b7e-8c9d-1a2b3c4d5e6f';
const STORAGE_KEY = 'sb-hxqmsyucmccdohamoapl-auth-token';
const PDF = { path: '/notes/PAM/docs/report.pdf', rel: 'docs/report.pdf', status: 'binary', contents: '', bytes: 5 };

type Snapshot = { agents: Record<string, unknown>[]; messages: Record<string, unknown>[] };

function held(): { ready: Promise<void>; release: () => void } {
  let release!: () => void;
  const ready = new Promise<void>((resolve) => (release = resolve));
  return { ready, release };
}

async function pamNamesAPdf(page: Page, hold: { list?: Promise<void>; read?: Promise<void> }): Promise<{ opened: string[]; reads: string[] }> {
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
    const pam = snapshot.agents.find((a) => a.builtInPam);
    if (pam && !snapshot.messages.some((m) => m.id === 900001)) {
      snapshot.messages.push({ id: 900001, agentId: pam.id, conversationId: 1, role: 'agent', text: 'The report is `docs/report.pdf`.', createdAt: '2026-11-18T00:00:00.000Z' });
    }
    return snapshot;
  };
  await page.route('**/api/state', async (route) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, json: givePam((await res.json()) as Snapshot) });
  });
  await page.routeWebSocket('**/ws', (ws) => {
    const server = ws.connectToServer();
    ws.onMessage((message) => server.send(message));
    server.onMessage((message) => {
      const event = JSON.parse(String(message)) as { type: string; snapshot?: Snapshot };
      if (event.type === 'snapshot' && event.snapshot) givePam(event.snapshot);
      ws.send(JSON.stringify(event));
    });
  });
  const opened: string[] = [];
  const reads: string[] = [];
  await page.route(/\/api\/agents\/[^/]+\/files$/, async (route) => {
    await hold.list;
    await route.fulfill({ json: { paths: ['docs/report.pdf'], truncated: false } }).catch(() => {});
  });
  await page.route(/\/api\/agents\/[^/]+\/file\?/, async (route) => {
    reads.push(new URL(route.request().url()).searchParams.get('path') ?? '');
    await hold.read;
    await route.fulfill({ json: PDF }).catch(() => {});
  });
  await page.route(/\/api\/agents\/[^/]+\/file\/open$/, async (route) => {
    opened.push((route.request().postDataJSON() as { path: string }).path);
    await route.fulfill({ json: { ok: true } });
  });
  await page.goto('/');
  await expect(page.locator('#signIn')).toBeHidden();
  await page.getByRole('button', { name: 'Workers', exact: true }).click();
  await page.locator('#workersList .worker-row', { hasText: 'Pam' }).click();
  return { opened, reads };
}

const pdfLink = (page: Page) => page.locator('#agentBody .file-link', { hasText: 'docs/report.pdf' }).last();

test.describe('A file link in the chat', () => {
  test('opens a PDF in its usual app when the panel is left open', async ({ page }) => {
    const { opened } = await pamNamesAPdf(page, {});
    await pdfLink(page).click();
    await expect.poll(() => opened).toEqual([PDF.path]);
    await expect(page.locator('#diffView .diff-note')).toContainText('Opened report.pdf in its usual app.');
  });

  test('opens nothing when the panel is closed while the file is loading', async ({ page }) => {
    const read = held();
    const { opened, reads } = await pamNamesAPdf(page, { read: read.ready });
    await pdfLink(page).click();
    await expect.poll(() => reads).toEqual(['docs/report.pdf']);
    await page.locator('#closeDiff').click();
    await expect(page.locator('#diffPanel')).toBeHidden();
    read.release();
    await page.waitForTimeout(800);
    expect(opened).toEqual([]);
    await expect(page.locator('#diffPanel')).toBeHidden();
  });

  test('reads and opens nothing when the panel is closed while the file list is loading', async ({ page }) => {
    const list = held();
    const { opened, reads } = await pamNamesAPdf(page, { list: list.ready });
    const listed = page.waitForRequest(/\/api\/agents\/[^/]+\/files$/);
    await pdfLink(page).click();
    await listed;
    await page.locator('#closeDiff').click();
    await expect(page.locator('#diffPanel')).toBeHidden();
    list.release();
    await page.waitForTimeout(800);
    expect(reads).toEqual([]);
    expect(opened).toEqual([]);
    await expect(page.locator('#diffPanel')).toBeHidden();
  });

  test('still shows the tree and opens the file once when closed and reopened while the file list is loading', async ({ page }) => {
    const list = held();
    const { opened } = await pamNamesAPdf(page, { list: list.ready });
    await pdfLink(page).click();
    await page.locator('#closeDiff').click();
    await pdfLink(page).click();
    list.release();
    await expect(page.locator('#diffTree file-tree-container')).toBeVisible();
    await expect.poll(() => opened).toEqual([PDF.path]);
    await page.waitForTimeout(800);
    expect(opened).toEqual([PDF.path]);
  });
});
