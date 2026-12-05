import { expect, test, type Page } from '@playwright/test';

const USER_ID = '3f2b8c1e-5d4a-4b7e-8c9d-1a2b3c4d5e6f';
const STORAGE_KEY = 'sb-hxqmsyucmccdohamoapl-auth-token';
const KEY = 'A'.repeat(43);
const LINK = (id: string) => `https://theagentoffice.app/r/${id}#${KEY}`;

type Said = { role: string; text: string };

// A worker's reply and its tool lines need a signed-in agent CLI, which the office has none of here, so the snapshot the
// page loads is given Pam's chat with these lines, and the office's answer about a bug report is stubbed.
async function withChat(page: Page, said: Said[], bugReport?: (link: string) => { status: number; json: unknown } | Promise<{ status: number; json: unknown }>): Promise<{ viewed: string[]; push: (event: Record<string, unknown>) => void }> {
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
  const give = (snapshot: { agents: Record<string, any>[]; messages: Record<string, unknown>[] }) => {
    const pam = snapshot.agents.find((a) => a.builtInPam)!;
    snapshot.messages = said.map((m, i) => ({ id: 9000 + i, agentId: pam.id, conversationId: pam.conversationId, createdAt: '2026-01-01T00:00:00Z', ...m }));
    return snapshot;
  };
  await page.route('**/api/state', async (route) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, json: give((await res.json()) as Parameters<typeof give>[0]) });
  });
  // The page also takes a snapshot from the socket, which would replace the one above.
  let push: (event: Record<string, unknown>) => void = () => {};
  await page.routeWebSocket('**/ws', (ws) => {
    const server = ws.connectToServer();
    let seq = 0;
    push = (event) => ws.send(JSON.stringify({ ...event, seq }));
    ws.onMessage((message) => server.send(message));
    server.onMessage((message) => {
      const event = JSON.parse(String(message)) as { type: string; seq: number; snapshot?: Parameters<typeof give>[0] };
      seq = event.seq;
      if (event.type === 'snapshot' && event.snapshot) give(event.snapshot);
      ws.send(JSON.stringify(event));
    });
  });
  const viewed: string[] = [];
  await page.route('**/api/bug-reports/view', async (route) => {
    const { link } = route.request().postDataJSON() as { link: string };
    viewed.push(link);
    const answer = (await bugReport?.(link)) ?? { status: 404, json: { error: 'No stub.' } };
    await route.fulfill({ status: answer.status, json: answer.json });
  });
  await page.goto('/');
  await expect(page.locator('#signIn')).toBeHidden();
  await page.getByRole('button', { name: 'Workers', exact: true }).click();
  await page.locator('#workersList .worker-row', { hasText: 'Pam' }).click();
  return { viewed, push: (event) => push(event) };
}

const REPORT = {
  locked: false,
  id: 'abcdefghij012345', url: LINK('abcdefghij012345'), origin: 'https://shop.example.com', mode: 'buffer', signedIn: true, steps: 4,
  items: [{ number: 1, kind: 'pin', path: 'main > button', expected: 'Checkout opens', actual: 'Nothing happens' }, { number: 2, kind: 'note', path: 'body', expected: '', actual: '' }],
  failing: [{ method: 'POST', path: '/api/cart', status: 500, error: null }],
  timeline: ['Opened /cart', 'Clicked Checkout'],
};

// bug-report-chips.ts: "A bug report ... as the chat shows it under the message (or ticket brief) that linked it: numbered pins, boxes
// and notes with Expected and Actual, the calls that failed, and the timeline folded away."
test.describe('A bug report linked in the chat', () => {
  test('shows an Issue report card, from an older report with Expected and Actual, with its pins, failed calls and a folded timeline', async ({ page }) => {
    const { viewed } = await withChat(page, [{ role: 'you', text: `This broke: ${LINK('abcdefghij012345')}` }], () => ({ status: 200, json: REPORT }));
    const card = page.locator('.report-card');
    await expect(card).toHaveCount(1);
    await expect(card.locator('.report-card-title')).toContainText('Issue report');
    await expect(card.locator('.report-card-meta')).toHaveText('https://shop.example.com · 4 steps, last 5 minutes · tester was signed in');
    await expect(card.getByRole('link', { name: 'Open report' })).toHaveAttribute('href', REPORT.url);
    await expect(card.locator('.report-chip')).toHaveText([
      '1 · Pin · Expected: Checkout opens · Actual: Nothing happens',
      '2 · Page note · something is wrong here',
      'POST /api/cart · 500',
    ]);
    const timeline = card.locator('details.report-card-timeline');
    await expect(timeline.locator('summary')).toHaveText('Timeline (2)');
    await expect(timeline).not.toHaveAttribute('open', '');
    expect(viewed).toEqual([REPORT.url]);
  });

  test('says "Opening the issue report…" while the office fetches it', async ({ page }) => {
    await withChat(page, [{ role: 'you', text: LINK('abcdefghij012345') }], () => ({ status: 200, json: REPORT }));
    // Reloading with the answer held back shows the line the card starts with.
    await page.route('**/api/bug-reports/view', () => new Promise(() => {}));
    await page.reload();
    await page.getByRole('button', { name: 'Workers', exact: true }).click();
    await page.locator('#workersList .worker-row', { hasText: 'Pam' }).click();
    await expect(page.locator('.report-card')).toHaveText('Opening the issue report…');
  });

  test('says "The issue report could not be opened: …" with the reason when the office cannot open it', async ({ page }) => {
    await withChat(page, [{ role: 'you', text: LINK('zyxwvutsrq543210') }], () => ({ status: 400, json: { error: 'That link has expired.' } }));
    const card = page.locator('.report-card');
    await expect(card).toHaveText('The issue report could not be opened: That link has expired.');
    await expect(card).toHaveClass(/failed/);
  });

  test('a report linked twice in one chat is drawn once', async ({ page }) => {
    const { viewed } = await withChat(page, [
      { role: 'you', text: `First: ${LINK('abcdefghij012345')}` },
      { role: 'you', text: `Again: ${LINK('abcdefghij012345')}` },
    ], () => ({ status: 200, json: REPORT }));
    await expect(page.locator('.report-card')).toHaveCount(1);
    await expect(page.locator('.report-card .report-card-title')).toBeVisible();
    expect(viewed).toEqual([REPORT.url]);
  });

  test('asks for a locked report\'s password on its card, says so when it is wrong, and shows the report once it opens', async ({ page }) => {
    await withChat(page, [{ role: 'you', text: LINK('abcdefghij012345') }], () => ({ status: 200, json: { locked: true, id: 'abcdefghij012345', url: LINK('abcdefghij012345') } }));
    const tries: string[] = [];
    await page.route('**/api/bug-reports/unlock', async (route) => {
      const { password } = route.request().postDataJSON() as { password: string };
      tries.push(password);
      await route.fulfill(password === 'abcd-efgh-jkmn-pqrs' ? { json: { ...REPORT, items: [{ number: 1, kind: 'pin', path: '/cart', note: 'Too much padding below' }] } } : { status: 403, json: { error: 'That password doesn\'t open this report.' } });
    });
    const card = page.locator('.report-card');
    await expect(card.locator('.report-card-title')).toHaveText('Issue report, locked');
    await expect(card.getByRole('button', { name: 'Create ticket' })).toHaveCount(0);
    const password = card.getByLabel('The report\'s password');
    await expect(password).toHaveAttribute('type', 'password');
    await password.fill('wrong-wrong');
    await card.getByRole('button', { name: 'Unlock' }).click();
    await expect(card.getByRole('alert')).toHaveText('That password doesn\'t open this report.');
    // The chat redraws whenever anything changes, as while a worker works: the card keeps what was typed and said.
    await password.fill('abcd-efgh');
    await page.locator('#workersList .worker-row', { hasText: 'Pam' }).click();
    await expect(card.getByRole('alert')).toHaveText('That password doesn\'t open this report.');
    await expect(password).toHaveValue('abcd-efgh');
    await password.fill('abcd-efgh-jkmn-pqrs');
    await password.press('Enter');
    await expect(card.locator('.report-chip').first()).toHaveText('1 · Pin · Note: Too much padding below');
    await expect(card.getByRole('button', { name: 'Create ticket' })).toBeVisible();
    expect(tries).toEqual(['wrong-wrong', 'abcd-efgh-jkmn-pqrs']);
  });

  test('a locked report\'s card opens by itself once the office unlocks the report, as when a worker reads the password from its ticket', async ({ page }) => {
    let unlocked = false;
    const { viewed, push } = await withChat(page, [{ role: 'you', text: LINK('abcdefghij012345') }], () => ({ status: 200, json: unlocked ? REPORT : { locked: true, id: 'abcdefghij012345', url: LINK('abcdefghij012345') } }));
    const card = page.locator('.report-card');
    await expect(card.locator('.report-card-title')).toHaveText('Issue report, locked');
    await page.locator('#workersList .worker-row', { hasText: 'Pam' }).click();
    await expect(card.locator('.report-card-title')).toHaveText('Issue report, locked');
    unlocked = true;
    push({ type: 'report.unlocked', url: LINK('abcdefghij012345') });
    await expect(card.locator('.report-card-title')).toHaveText('Issue report');
    await expect(card.getByLabel('The report\'s password')).toHaveCount(0);
    await expect(card.getByRole('button', { name: 'Create ticket' })).toBeVisible();
    expect(viewed).toEqual([REPORT.url, REPORT.url]);
  });

  test('a card still opening when the office unlocks the report opens, though the answer it was waiting for says locked', async ({ page }) => {
    let answerFirst: () => void = () => {};
    const first = new Promise<void>((resolve) => (answerFirst = resolve));
    let asked = 0;
    const { viewed, push } = await withChat(page, [{ role: 'you', text: LINK('abcdefghij012345') }], async () => {
      if (asked++ > 0) return { status: 200, json: REPORT };
      await first;
      return { status: 200, json: { locked: true, id: 'abcdefghij012345', url: LINK('abcdefghij012345') } };
    });
    const card = page.locator('.report-card');
    await expect(card).toHaveText('Opening the issue report…');
    push({ type: 'report.unlocked', url: LINK('abcdefghij012345') });
    await page.waitForTimeout(500);
    answerFirst();
    await expect(card.locator('.report-card-title')).toHaveText('Issue report');
    await expect(card.getByLabel('The report\'s password')).toHaveCount(0);
    await page.locator('#workersList .worker-row', { hasText: 'Pam' }).click();
    await expect(card.locator('.report-card-title')).toHaveText('Issue report');
    expect(viewed).toEqual([REPORT.url, REPORT.url]);
  });

  test('Create ticket with no tracker connected points to Settings → Tickets from', async ({ page }) => {
    await withChat(page, [{ role: 'you', text: LINK('abcdefghij012345') }], () => ({ status: 200, json: REPORT }));
    await page.route('**/api/report-tickets/targets', (route) => route.fulfill({ json: { targets: [], last: null } }));
    await page.route('**/api/report-tickets/draft', () => new Promise(() => {}));
    await page.locator('.report-card').getByRole('button', { name: 'Create ticket' }).click();
    const dialog = page.getByRole('dialog', { name: 'Create ticket' });
    await expect(dialog.getByText('No tracker can take tickets yet.', { exact: false })).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Open Settings → Tickets from' })).toBeVisible();
  });

  test('Create ticket to GitHub Issues says which repo it goes to, with no repo to pick, and files it there', async ({ page }) => {
    await withChat(page, [{ role: 'you', text: LINK('abcdefghij012345') }], () => ({ status: 200, json: REPORT }));
    const github = { id: 'github', name: 'GitHub Issues', projectNoun: 'repo', issueTypes: false, priorities: [], fixed: 'acme/shop, the repo in Settings → Tickets from', last: null };
    await page.route('**/api/report-tickets/targets', (route) => route.fulfill({ json: { targets: [github], last: null } }));
    await page.route('**/api/report-tickets/draft', (route) => route.fulfill({ json: { draft: { title: 'Cart: total shows $0.00', type: 'Bug', labels: [], priority: null, description: 'The total is wrong.' } } }));
    const listed: string[] = [];
    await page.route('**/api/trackers/*/projects**', (route) => (listed.push(route.request().url()), route.fulfill({ json: { projects: [] } })));
    const filed: Record<string, unknown>[] = [];
    await page.route('**/api/report-tickets', (route) => {
      filed.push(route.request().postDataJSON() as Record<string, unknown>);
      return route.fulfill({ json: { tracker: 'github', key: 'acme/shop#7', url: 'https://github.com/acme/shop/issues/7' } });
    });
    await page.locator('.report-card').getByRole('button', { name: 'Create ticket' }).click();
    const dialog = page.getByRole('dialog', { name: 'Create ticket' });
    await expect(dialog.getByText('Goes to acme/shop, the repo in Settings → Tickets from.')).toBeVisible();
    await expect(dialog.getByText('Repo', { exact: true })).toBeHidden();
    await dialog.getByRole('button', { name: 'File ticket' }).click();
    await expect(dialog.getByRole('link', { name: 'acme/shop#7' })).toHaveAttribute('href', 'https://github.com/acme/shop/issues/7');
    expect(filed).toEqual([expect.objectContaining({ tracker: 'github', project: '', title: 'Cart: total shows $0.00' })]);
    expect(listed).toEqual([]);
  });
});

// page-steps.ts: "a run of them reads 'Used the page: 6 steps', and opens to each step, so an end-to-end pass doesn't drown the chat."
test.describe('A worker\'s steps in its page, in the chat', () => {
  const STEPS: Said[] = [
    { role: 'you', text: 'Check the sign-in page' },
    { role: 'tool', text: 'In Preview: Opened /sign-in' },
    { role: 'tool', text: 'mcp__office__preview_snapshot' },
    { role: 'tool', text: 'In Preview: Typed in Email' },
    { role: 'tool', text: 'In Preview: Clicked Sign in' },
    { role: 'agent', text: 'It works.' },
  ];

  test('a run of steps folds to "Used the page: N steps", counting steps and not the page reads between them', async ({ page }) => {
    await withChat(page, STEPS);
    const fold = page.locator('details.page-steps');
    await expect(fold).toHaveCount(1);
    await expect(fold.locator('summary')).toHaveText('Used the page: 3 steps');
    await expect(page.locator('#agentBody').getByText('It works.')).toBeVisible();
    await expect(page.locator('#agentBody').getByText('mcp__office__preview_snapshot')).toHaveCount(0);
  });

  test('opens to each step, and the steps are hidden again when it is closed', async ({ page }) => {
    await withChat(page, STEPS);
    const fold = page.locator('details.page-steps');
    await expect(fold).not.toHaveAttribute('open', '');
    await fold.locator('summary').click();
    await expect(fold.locator('.chip-tool:not(summary)')).toHaveText(['Opened /sign-in', 'Typed in Email', 'Clicked Sign in']);
    await fold.locator('summary').click();
    await expect(fold).not.toHaveAttribute('open', '');
  });

  test('one step reads "Used the page: 1 step"', async ({ page }) => {
    await withChat(page, [{ role: 'tool', text: 'In Preview: Clicked Sign in' }]);
    await expect(page.locator('details.page-steps summary')).toHaveText('Used the page: 1 step');
  });

  test('a run that only read the page stays as it was, with no fold', async ({ page }) => {
    await withChat(page, [{ role: 'tool', text: 'mcp__office__preview_snapshot' }, { role: 'agent', text: 'Looked.' }]);
    await expect(page.locator('#agentBody').getByText('Looked.')).toBeVisible();
    await expect(page.locator('details.page-steps')).toHaveCount(0);
  });
});
