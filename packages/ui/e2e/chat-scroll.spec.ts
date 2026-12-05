import { expect, test, type Page, type WebSocketRoute } from '@playwright/test';

const USER_ID = '3f2b8c1e-5d4a-4b7e-8c9d-1a2b3c4d5e6f';
const STORAGE_KEY = 'sb-hxqmsyucmccdohamoapl-auth-token';
const OTHER = 'other-worker';
const REPORT = {
  id: 'abcdefghij012345', url: `https://theagentoffice.app/r/abcdefghij012345#${'A'.repeat(43)}`, origin: 'https://shop.example.com', mode: 'buffer', signedIn: true, steps: 4,
  items: [1, 2, 3, 4, 5, 6].map((number) => ({ number, kind: 'pin', path: `main > button:nth-child(${number})`, expected: 'Checkout opens', actual: 'Nothing happens' })),
  failing: [{ method: 'POST', path: '/api/cart', status: 500, error: null }],
  timeline: ['Opened /cart', 'Clicked Checkout'],
};

// A worker's reply needs a signed-in agent CLI, which the office has none of here, so the snapshot the page loads is
// given a long idle chat with Pam, and another worker's reply is streamed in over the socket.
type Chat = { stream: (text: string) => void; reply: (text: string) => void; say: (role: string, text: string) => void; working: () => void; think: (text: string) => void; bubble: (text: string) => void };

async function withLongChat(page: Page): Promise<Chat> {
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
  let pam: Record<string, any> = {};
  const give = (snapshot: { agents: Record<string, any>[]; messages: Record<string, unknown>[] }) => {
    pam = snapshot.agents.find((a) => a.builtInPam)!;
    snapshot.messages = Array.from({ length: 80 }, (_, i) => ({
      id: 9000 + i, agentId: pam.id, conversationId: pam.conversationId, createdAt: '2026-01-01T00:00:00Z',
      role: i % 2 ? 'agent' : 'you', text: `Message ${i}: ${'Plain words to read back through, nothing more. '.repeat(4)}`,
    }));
    // A bug report linked near the start, which the chat shows as a card under the message.
    snapshot.messages[2]!.text += ` ${REPORT.url}`;
    // What a command printed, last, in a box of its own that scrolls.
    snapshot.messages.push({
      id: 9080, agentId: pam.id, conversationId: pam.conversationId, createdAt: '2026-01-01T00:00:00Z',
      role: 'output', text: Array.from({ length: 30 }, (_, i) => `line ${i}`).join('\n'),
    });
    return snapshot;
  };
  await page.route('**/api/agents/*/messages', (route) => route.fulfill({ json: { ok: true } }));
  await page.route('**/api/bug-reports/view', (route) => route.fulfill({ json: REPORT }));
  await page.route('**/api/state', async (route) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, json: give((await res.json()) as Parameters<typeof give>[0]) });
  });
  // The page also takes a snapshot from the socket, which would replace the one above. Events are renumbered so the
  // ones sent from here don't read as a gap.
  let seq = 0;
  let socket: WebSocketRoute | null = null;
  await page.routeWebSocket('**/ws', (ws) => {
    socket = ws;
    const server = ws.connectToServer();
    ws.onMessage((message) => server.send(message));
    server.onMessage((message) => {
      const event = JSON.parse(String(message)) as { type: string; seq: number; snapshot?: Parameters<typeof give>[0] };
      if (event.type === 'snapshot' && event.snapshot) give(event.snapshot);
      seq = event.type === 'snapshot' ? event.seq : seq + 1;
      ws.send(JSON.stringify({ ...event, seq }));
    });
  });
  await page.goto('/');
  await expect(page.locator('#signIn')).toBeHidden();
  await page.getByRole('button', { name: 'Workers', exact: true }).click();
  await page.locator('#workersList .worker-row', { hasText: 'Pam' }).click();
  await expect(page.locator('#agentBody .msg')).toHaveCount(80);
  const send = (event: Record<string, unknown>) => socket!.send(JSON.stringify({ ...event, seq: ++seq }));
  return {
    stream: (text) => send({ type: 'agent.message.delta', agentId: OTHER, text }),
    reply: (text) => send({ type: 'agent.message.delta', agentId: pam.id, text }),
    say: (role, text) => send({ type: 'agent.message', message: { id: 99_000 + seq, agentId: pam.id, conversationId: pam.conversationId, role, text, createdAt: '2026-01-01T00:00:00Z' } }),
    working: () => send({ type: 'agent.updated', agent: { ...pam, status: 'working', bubble: 'Thinking' } }),
    think: (text) => send({ type: 'agent.thought', agentId: pam.id, text }),
    bubble: (text) => send({ type: 'agent.updated', agent: { ...pam, bubble: text } }),
  };
}

type Seen = { tops: number[]; redraws: number; writes: number };

/**
 * Scrolls the chat up 800px with a gesture, which scrolls over many frames as a trackpad does (mouse.wheel lands in one
 * step), while `tick` runs every 50ms. Notes from the first wheel on every position the chat is scrolled to, so a jump
 * back down between frames is caught, every redraw, and every time the page writes where the chat is scrolled.
 */
async function scrollUpWhile(page: Page, tick: () => void): Promise<Seen> {
  const body = page.locator('#agentBody');
  await body.evaluate((el) => {
    const seen: Seen & { on: boolean } = { tops: [], redraws: 0, writes: 0, on: false };
    (window as unknown as { seen: typeof seen }).seen = seen;
    el.addEventListener('wheel', () => {
      if (!seen.on) seen.tops.push(el.scrollTop);
      seen.on = true;
    }, { passive: true });
    el.addEventListener('scroll', () => seen.on && seen.tops.push(el.scrollTop));
    new MutationObserver(() => seen.on && seen.redraws++).observe(el, { childList: true });
    const own = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop')!;
    Object.defineProperty(el, 'scrollTop', {
      get: () => own.get!.call(el),
      set: (top: number) => {
        if (seen.on) seen.writes++;
        own.set!.call(el, top);
      },
    });
  });
  const box = (await body.boundingBox())!;
  const cdp = await page.context().newCDPSession(page);
  const ticking = setInterval(tick, 50);
  try {
    await cdp.send('Input.synthesizeScrollGesture', {
      x: box.x + box.width / 2, y: box.y + box.height / 2, yDistance: 800, speed: 400, gestureSourceType: 'mouse', preventFling: true,
    });
    await page.waitForTimeout(300);
  } finally {
    clearInterval(ticking);
  }
  return page.evaluate(() => (window as unknown as { seen: Seen }).seen);
}

// ASK-258: "the chat window jumps when I'm trying to scroll up to see earlier messages, it's jumping even when no new messages"
test.describe('Scrolling up in a worker chat', () => {
  // On a Mac trackpad each redraw wrote back where the chat was a moment before, which the scroll had already left, so the
  // pull back down only shows there. What is checked here is its cause: the chat redrawn for another worker's reply.
  test('is not redrawn, and never moves back down, while another worker streams a reply', async ({ page }) => {
    const { stream } = await withLongChat(page);
    const { tops, redraws, writes } = await scrollUpWhile(page, () => stream('more of another worker’s reply '));
    await page.screenshot({ path: process.env.QA_SHOTS ? `${process.env.QA_SHOTS}/scrolled-up-while-another-streams.png` : undefined });
    expect(tops.at(-1)!).toBeLessThan(tops[0]! - 600);
    expect(tops.slice(1).filter((top, i) => top > tops[i]!)).toEqual([]);
    expect(redraws).toBe(0);
    expect(writes).toBe(0);
  });

  // Its thought replaces the worker with no new message, so the chat is drawn again under you. Being drawn is fine; being
  // put back where it was a moment ago is the pull back down.
  test('is never put back where it was while the open worker thinks', async ({ page }) => {
    const { working, think } = await withLongChat(page);
    working();
    await expect(page.locator('#agentBody .live')).toBeVisible();
    let n = 0;
    const { tops, redraws, writes } = await scrollUpWhile(page, () => think(`Thinking about step ${++n}`));
    expect(redraws).toBeGreaterThan(0);
    expect(tops.at(-1)!).toBeLessThan(tops[0]! - 600);
    expect(tops.slice(1).filter((top, i) => top > tops[i]!)).toEqual([]);
    expect(writes).toBe(0);
  });

  test('still shows New messages for a reply in the chat you scrolled up in', async ({ page }) => {
    const { say } = await withLongChat(page);
    const body = page.locator('#agentBody');
    await body.hover();
    await page.mouse.wheel(0, -600);
    await expect.poll(() => body.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeGreaterThan(400);
    const top = await body.evaluate((el) => el.scrollTop);
    say('agent', 'A new reply from Pam.');
    await expect(page.locator('#newMsgs')).toBeVisible();
    expect(await body.evaluate((el) => el.scrollTop)).toBe(top);
    await page.screenshot({ path: process.env.QA_SHOTS ? `${process.env.QA_SHOTS}/new-messages.png` : undefined });
  });

  // A bug report card above you was drawn as a one-line placeholder at each redraw and filled in after, so the chat moved
  // down under you by the card's height every time the worker changed (Mo's chat, ASK-258).
  test('stays put under you as the worker changes, with a bug report card above', async ({ page }) => {
    const { bubble } = await withLongChat(page);
    const body = page.locator('#agentBody');
    await expect(page.locator('#agentBody .report-card .report-card-head')).toBeVisible();
    await body.evaluate((el) => (el.scrollTop = (el.scrollHeight - el.clientHeight) / 2));
    // The message at the top of the view, and how far it sits from the top, as you see it.
    const shown = () => body.evaluate((el) => {
      const box = el.getBoundingClientRect();
      const first = [...el.querySelectorAll('.msg')].find((m) => m.getBoundingClientRect().bottom > box.top)!;
      return `${first.textContent!.split(':')[0]} at ${Math.round(first.getBoundingClientRect().top - box.top)}`;
    });
    const before = await shown();
    for (let i = 0; i < 4; i++) {
      bubble(`Checking the PR, round ${i}`);
      await page.waitForTimeout(150);
      expect(await shown()).toBe(before);
    }
    await body.evaluate((el) => el.querySelector('.report-card')!.scrollIntoView({ block: 'center' }));
    bubble('Checking the PR once more');
    await page.waitForTimeout(150);
    await page.screenshot({ path: process.env.QA_SHOTS ? `${process.env.QA_SHOTS}/bug-report-card-redrawn.png` : undefined });
  });

  // The office sends workers notes of its own, saved as yours: take screenshots, a Watch PR fix, Pam passing on a message.
  // Only what you send from the chat box takes you to the bottom.
  test('keeps your place while its reply streams and the office sends the worker a note', async ({ page }) => {
    const { reply, say } = await withLongChat(page);
    const body = page.locator('#agentBody');
    reply('Pam starts her reply. ');
    await expect(page.locator('#agentBody .streaming')).toBeVisible();
    await body.hover();
    await page.mouse.wheel(0, -600);
    await expect.poll(() => body.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeGreaterThan(400);
    const top = await body.evaluate((el) => el.scrollTop);
    say('you', 'Take screenshots of your change working before you open the pull request.');
    reply('And her reply carries on. ');
    await expect(page.locator('#agentBody .streaming')).toContainText('carries on');
    await expect(page.locator('#newMsgs')).toBeVisible();
    expect(await body.evaluate((el) => el.scrollTop)).toBe(top);
    await page.screenshot({ path: process.env.QA_SHOTS ? `${process.env.QA_SHOTS}/office-note-keeps-place.png` : undefined });
  });

  test('still goes to the bottom when you send a message from up the chat', async ({ page }) => {
    const { say } = await withLongChat(page);
    const body = page.locator('#agentBody');
    await body.hover();
    await page.mouse.wheel(0, -600);
    await expect.poll(() => body.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeGreaterThan(400);
    await page.locator('#chatInput').fill('One more thing');
    await page.locator('#chatInput').press('Enter');
    say('you', 'One more thing');
    await expect.poll(() => body.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThanOrEqual(1);
    await page.screenshot({ path: process.env.QA_SHOTS ? `${process.env.QA_SHOTS}/sent-goes-to-bottom.png` : undefined });
  });

  test('still follows the reply after you scroll up inside what a command printed', async ({ page }) => {
    const { reply } = await withLongChat(page);
    const body = page.locator('#agentBody');
    const printed = page.locator('#agentBody .out').last();
    await printed.evaluate((el) => (el.scrollTop = el.scrollHeight));
    await printed.hover();
    await page.mouse.wheel(0, -40);
    await expect.poll(() => printed.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeGreaterThan(0);
    expect(await body.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThanOrEqual(1);
    for (let i = 0; i < 5; i++) reply(`More of Pam’s reply, line ${i}. ${'Words. '.repeat(20)}`);
    await expect(page.locator('#agentBody .streaming')).toContainText('line 4');
    await expect.poll(() => body.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThanOrEqual(1);
    await expect(page.locator('#newMsgs')).toBeHidden();
  });
});
