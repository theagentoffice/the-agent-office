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

async function open(page: Page, kept: Record<string, string>, hired = true): Promise<void> {
  const user = { id: USER_ID, aud: 'authenticated', role: 'authenticated', email: 'qa@example.com', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' };
  const session = { access_token: 'qa-access', refresh_token: 'qa-refresh', token_type: 'bearer', expires_in: 86400, expires_at: 4102444800, user };
  await page.addInitScript(([key, value, saved]) => {
    if (sessionStorage.getItem('qa-kept')) return;
    sessionStorage.setItem('qa-kept', '1');
    localStorage.setItem(key, value);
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
  const fill = (snapshot: { agents: Row[]; voice?: unknown }) => {
    snapshot.voice = { enabled: true, rewrite: false, model: { status: 'none', received: 0, total: 0, error: null } };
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

async function started(page: Page): Promise<void> {
  await expect(page.locator('#startup')).toHaveClass(/done/, { timeout: 30_000 });
  await page.locator('.guide-skip:visible').first().waitFor({ timeout: 2500 }).catch(() => {});
  for (const sel of ['.standup-close:visible', '.guide-skip:visible']) {
    const button = page.locator(sel).first();
    if (await button.isVisible()) await button.click();
  }
  await expect(page.locator('#guide')).toBeHidden();
}

const box = async (page: Page, sel: string) => (await page.locator(sel).boundingBox())!;

async function chatWith(page: Page, name: string): Promise<void> {
  if (await page.locator('#workersPanel').isHidden()) await page.locator('#openWorkers').dispatchEvent('click');
  await page.locator('#workersPanel .worker-row', { hasText: name }).click();
  await expect(page.locator('#agentPanel')).toBeVisible();
  await page.locator('#closeWorkers').dispatchEvent('click');
  await expect(page.locator('#workersPanel')).toBeHidden();
}

const withDesktopMic = (page: Page) =>
  page.addInitScript(() => {
    const stub: any = new Proxy(function () {}, { get: (_t, k) => (k === 'then' ? undefined : stub), apply: () => Promise.resolve(undefined) });
    (window as any).desktop = new Proxy({}, { get: (_t, k) => (k === 'micAccess' ? async () => 'granted' : k === 'then' ? undefined : stub) });
  });

const micGaps = async (page: Page) => {
  const input = (await page.locator('#agentPanel .pf .voice-field textarea').boundingBox())!;
  const mic = (await page.locator('#agentPanel .pf').getByRole('button', { name: 'Dictate', exact: true }).boundingBox())!;
  return { above: mic.y - input.y, below: input.y + input.height - (mic.y + mic.height), right: input.x + input.width - (mic.x + mic.width) };
};

for (const [look, saved] of [['standard', {}], ['IDE', { 'agent-office.classic': 'dark' }]] as const) {
  test(`the chat box's mic is centred on one line and stays in the corner on many, in the ${look} look`, async ({ page }) => {
    await withDesktopMic(page);
    await open(page, { 'agent-office.view': 'classic', ...saved });
    await chatWith(page, 'Ava');
    await expect(page.locator('#agentPanel .pf').getByRole('button', { name: 'Dictate', exact: true })).toBeVisible();
    const one = await micGaps(page);
    expect(one.above).toBe(one.below);
    await page.locator('#agentPanel .pf .voice-field textarea').fill('a\nb\nc\nd\ne');
    const many = await micGaps(page);
    expect(many.below).toBe(one.below);
    expect(many.right).toBe(one.right);
    expect(many.above).toBeGreaterThan(one.above);
  });
}
