import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { fakeChrome, settle } from './fake-chrome.js';
import type { Step } from '../../server/src/bug-report-format.js';
import type { WorkerState } from './lib/messages.js';

const fake = fakeChrome();
(globalThis as { chrome?: unknown }).chrome = fake.chrome;
await import('./background.js');

const SHOP = 'http://localhost:5173';
const tab = (id: number, url: string) => fake.tabs.set(id, { id, url, title: 'Shop', active: false, windowId: 1 });

/** What a content script in `tabId` would send, as chrome.runtime.onMessage delivers it. */
async function message(tabId: number | null, msg: unknown): Promise<any> {
  let answer: unknown;
  const sender = tabId === null ? {} : { tab: await fake.chrome.tabs.get(tabId) };
  const done = new Promise((resolve) => fake.chrome.runtime.onMessage.fire(msg, sender, (a: unknown) => resolve((answer = a))));
  await done;
  return answer;
}

function commit(tabId: number, url: string, transitionType = 'link', transitionQualifiers: string[] = []) {
  tab(tabId, url);
  fake.chrome.webNavigation.onCommitted.fire({ frameId: 0, tabId, url, transitionType, transitionQualifiers });
}

const click = (tabId: number, label: string): Promise<unknown> =>
  message(tabId, { type: 'step', step: { kind: 'click', at: Date.now(), url: fake.tabs.get(tabId)!.url, selector: `#${label}`, label } satisfies Step });

const stepsOf = async (tabId: number): Promise<Step[]> => ((fake.chrome.storage.session.data[`log:${tabId}`] as { steps: Step[] }) ?? { steps: [] }).steps;

beforeEach(async () => {
  fake.chrome.storage.session.data = {};
  // Sites are kept without their port.
  fake.chrome.storage.local.data = { sites: ['http://localhost'] };
  fake.tabs.clear();
  fake.attached.clear();
});

describe('the always-on buffer', () => {
  it('keeps every step across two reloads, with no Record pressed', async () => {
    commit(1, `${SHOP}/cart`, 'typed');
    await settle();
    await click(1, 'add');
    commit(1, `${SHOP}/cart`, 'reload');
    await settle();
    await click(1, 'checkout');
    commit(1, `${SHOP}/cart?error=1`, 'reload');
    await settle();
    await click(1, 'retry');

    const steps = await stepsOf(1);
    assert.deepEqual(
      steps.map((s) => (s.kind === 'open' ? `${s.how} ${s.url}` : s.kind === 'click' ? `click ${s.label}` : s.kind)),
      [`typed ${SHOP}/cart`, 'click add', `reload ${SHOP}/cart`, 'click checkout', `reload ${SHOP}/cart?error=1`, 'click retry'],
    );
    const state = (await message(1, { type: 'state' })) as WorkerState;
    assert.equal(state.steps, 6);
    assert.equal(state.recording, null);
  });

  it('records leaving for a sign-in site by its name only, and coming back', async () => {
    commit(2, `${SHOP}/login`, 'typed');
    await settle();
    commit(2, 'https://accounts.google.com/o/oauth2/auth?client_id=1&state=secret');
    await settle();
    commit(2, `${SHOP}/callback?code=abc`, 'link', ['server_redirect']);
    await settle();
    const steps = await stepsOf(2);
    assert.deepEqual(steps.map((s) => s.kind), ['open', 'left', 'returned', 'open']);
    assert.deepEqual(steps[1], { kind: 'left', at: steps[1]!.at, host: 'accounts.google.com' });
    assert.ok(!JSON.stringify(steps).includes('oauth2'), 'nothing from the other site');
    const state = (await message(2, { type: 'state' })) as WorkerState;
    assert.equal(state.signedInHint, true);
  });

  it('ignores steps from a site it is not on for', async () => {
    tab(3, 'https://elsewhere.example/');
    await click(3, 'x');
    assert.deepEqual(await stepsOf(3), []);
  });

  it('drops steps older than five minutes', async () => {
    commit(4, `${SHOP}/`, 'typed');
    await settle();
    await message(4, { type: 'step', step: { kind: 'click', at: Date.now() - 6 * 60_000, url: `${SHOP}/`, selector: '#old', label: 'old' } });
    await click(4, 'new');
    assert.deepEqual((await stepsOf(4)).filter((s) => s.kind === 'click').map((s) => (s as { label: string }).label), ['new']);
  });
});

describe('Record', () => {
  it('follows a redirect and a new tab opened from the page, with the debugger on both', async () => {
    commit(10, `${SHOP}/cart`, 'typed');
    await settle();
    await message(null, { type: 'record', on: true, tabId: 10 });
    assert.ok(fake.attached.has(10));
    await click(10, 'checkout');
    commit(10, `${SHOP}/cart?error=1`, 'link', ['client_redirect']);
    await settle();
    fake.chrome.webNavigation.onCreatedNavigationTarget.fire({ sourceTabId: 10, tabId: 11, url: `${SHOP}/help` });
    await settle();
    commit(11, `${SHOP}/help`, 'link');
    await settle();
    await click(11, 'contact');
    assert.ok(fake.attached.has(11), 'the new tab is recorded too');

    const state = (await message(10, { type: 'state' })) as WorkerState;
    assert.deepEqual(state.recording, { steps: 4 });
    assert.ok(fake.sent.some((s) => s.tabId === 10 && (s.message as { steps?: number }).steps === 4), 'the badge hears the count');
    const newTab = (await stepsOf(11)).find((s) => s.kind === 'open');
    assert.equal(newTab?.kind === 'open' && newTab.how, 'new_tab');
    const redirect = (await stepsOf(10)).filter((s) => s.kind === 'open').at(-1);
    assert.equal(redirect?.kind === 'open' && redirect.how, 'redirect');

    await message(null, { type: 'record', on: false });
    assert.equal(fake.attached.size, 0);
  });

  it('takes a recorded tab\'s calls from the debugger, with bodies and no headers', async () => {
    commit(20, `${SHOP}/cart`, 'typed');
    await settle();
    await message(null, { type: 'record', on: true, tabId: 20 });
    // The page hooks' copy of the same call is dropped.
    await message(20, { type: 'step', step: { kind: 'call', at: Date.now(), url: `${SHOP}/cart`, call: { method: 'POST', url: `${SHOP}/api/orders`, status: 500, error: null, mime: '', ms: 1, requestBody: null, responseBody: null, responseSize: 0, binary: false } } });
    const ev = (method: string, params: object) => fake.chrome.debugger.onEvent.fire({ tabId: 20 }, method, params);
    ev('Network.requestWillBeSent', { requestId: 'r1', type: 'Fetch', documentURL: `${SHOP}/cart`, timestamp: 1, request: { method: 'POST', url: `${SHOP}/api/orders`, postData: '{"item":1,"password":"hunter2"}', headers: { cookie: 'sid=1' } } });
    await settle();
    ev('Network.responseReceived', { requestId: 'r1', response: { status: 500, mimeType: 'application/json', headers: { 'set-cookie': 'x' } } });
    ev('Network.loadingFinished', { requestId: 'r1', timestamp: 1.2 });
    await settle();
    const calls = (await stepsOf(20)).filter((s) => s.kind === 'call');
    assert.equal(calls.length, 1);
    const text = JSON.stringify(calls);
    assert.match(text, /"status":500/);
    assert.match(text, /\\"ok\\":false/);
    assert.doesNotMatch(text, /hunter2|cookie|sid=1/);
  });
});

describe('pins and notes', () => {
  it('keeps items across pages in one report, numbered in order', async () => {
    commit(30, `${SHOP}/a`, 'typed');
    await settle();
    const page = { shot: null, viewport: { width: 800, height: 600 }, scroll: { x: 0, y: 0 } };
    const base = { at: Date.now(), title: 'A', note: 'x', page };
    await message(30, { type: 'item', item: { ...base, kind: 'note', number: 1, url: `${SHOP}/a` } });
    commit(30, `${SHOP}/b`);
    await settle();
    // A stale guess of 1 is renumbered.
    await message(30, { type: 'item', item: { ...base, kind: 'note', number: 1, url: `${SHOP}/b` } });
    const state = (await message(30, { type: 'state' })) as WorkerState;
    assert.deepEqual(state.items.map((i) => [i.number, i.url]), [[1, `${SHOP}/a`], [2, `${SHOP}/b`]]);
  });
});

describe('what a page sends, and Report ready', () => {
  it('cuts a page\'s own oversized messages, which skipped the hooks\' limits', async () => {
    commit(40, `${SHOP}/a`, 'typed');
    await settle();
    await message(40, { type: 'step', step: { kind: 'console', at: Date.now(), url: `${SHOP}/a`, level: 'warning', text: 'x'.repeat(50_000) } });
    const call = { method: 'POST', url: `${SHOP}/api`, status: 200, error: null, mime: 'text/plain', ms: 1, requestBody: 'y'.repeat(50_000), responseBody: 'z'.repeat(50_000), responseSize: 50_000, binary: false };
    await message(40, { type: 'step', step: { kind: 'call', at: Date.now(), url: `${SHOP}/a`, call } });
    const [, warned, called] = await stepsOf(40);
    assert.ok(warned?.kind === 'console' && warned.text.length === 2_000);
    assert.ok(called?.kind === 'call' && called.call.requestBody!.length === 20_001 && called.call.responseBody!.length === 20_001, 'cut, with an ellipsis');
  });

  it('takes no automatic screenshots while Report ready shows a link and password, until the panel closes or the page changes', async () => {
    commit(41, `${SHOP}/a`, 'typed');
    await settle();
    await message(41, { type: 'quiet', on: true });
    assert.equal(fake.chrome.storage.session.data['quiet:41'], true);
    await message(41, { type: 'quiet', on: false });
    assert.equal(fake.chrome.storage.session.data['quiet:41'], false);
    await message(41, { type: 'quiet', on: true });
    commit(41, `${SHOP}/b`);
    await settle();
    assert.equal(fake.chrome.storage.session.data['quiet:41'], undefined);
  });

  it('says the report went to Pam only once the office has taken it', async () => {
    const realFetch = globalThis.fetch;
    let taken = true;
    const handed: unknown[] = [];
    globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/reporter/session')) return Response.json({ accessToken: 'token', email: 'qa@example.com' });
      if (url.endsWith('/reporter/reports')) return handed.push(JSON.parse(String(init?.body))), new Response(null, { status: taken ? 200 : 502 });
      return Response.json({ id: 'abcdefgh12345678', expiresAt: '2026-12-24T00:00:00Z' });
    }) as typeof fetch;
    try {
      commit(42, `${SHOP}/a`, 'typed');
      await settle();
      const sent = await message(42, { type: 'create', signedIn: false });
      assert.equal(sent.ok, true);
      assert.equal(sent.sentToPam, true);
      assert.deepEqual(handed, [{ link: sent.link, password: sent.password }]);
      taken = false;
      assert.equal((await message(42, { type: 'create', signedIn: false })).sentToPam, false);
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});
