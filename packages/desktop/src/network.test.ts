import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isLocalPage } from './local-page.js';
import { MASK, maskCall, maskText, watchNetwork, type NetworkCall } from './network.js';

function fakeDebugger() {
  let listener: (event: unknown, method: string, params: Record<string, unknown>) => void = () => {};
  const asked: Array<{ command: string; requestId?: string }> = [];
  const bodies = new Map<string, (body: { body: string; base64Encoded: boolean }) => void>();
  return {
    asked,
    emit: (method: string, params: Record<string, unknown>) => listener(null, method, params),
    answer: (requestId: string, body: string) => bodies.get(requestId)?.({ body, base64Encoded: false }),
    dbg: {
      attach: () => {},
      on: (_name: 'message', fn: typeof listener) => {
        listener = fn;
      },
      sendCommand: (command: string, params?: { requestId?: string }) => {
        asked.push({ command, requestId: params?.requestId });
        if (command === 'Network.getResponseBody') return new Promise((resolve) => bodies.set(params!.requestId!, resolve));
        return Promise.resolve({});
      },
    },
  };
}

const call = (requestId: string, documentURL: string, url: string, postData: string) => ({
  requestId,
  documentURL,
  type: 'Fetch',
  timestamp: 1,
  request: { method: 'POST', url, postData, hasPostData: true },
});

describe('watchNetwork', () => {
  it('never records a call an outside page started, even when the page is back on this Mac before it finishes', async () => {
    const fake = fakeDebugger();
    const recorded: NetworkCall[] = [];
    watchNetwork(fake.dbg as never, 'p', (c) => recorded.push(c), (documentUrl) => isLocalPage(documentUrl, []));

    fake.emit('Network.requestWillBeSent', call('login', 'https://login.example.com/signin', 'https://login.example.com/api/session', '{"password":"hunter2"}'));
    fake.emit('Network.responseReceived', { requestId: 'login', response: { status: 200, mimeType: 'application/json' } });
    fake.emit('Network.loadingFinished', { requestId: 'login', timestamp: 2 });
    fake.emit('Network.requestWillBeSent', call('app', 'http://localhost:3000/callback', 'http://localhost:3000/api/me', '{}'));
    fake.emit('Network.responseReceived', { requestId: 'app', response: { status: 200, mimeType: 'application/json' } });
    fake.emit('Network.loadingFinished', { requestId: 'app', timestamp: 2 });
    fake.answer('login', '{"token":"secret"}');
    fake.answer('app', '{"name":"doge"}');
    await new Promise((r) => setImmediate(r));

    assert.deepEqual(recorded.map((c) => c.url), ['http://localhost:3000/api/me']);
    assert.ok(!fake.asked.some((a) => a.requestId === 'login'), 'the outside call’s bodies are never fetched');
  });

  it('says how many calls are on their way until each has been handed over', async () => {
    const fake = fakeDebugger();
    const recorded: NetworkCall[] = [];
    const busy = watchNetwork(fake.dbg as never, 'p', (c) => recorded.push(c))!;
    fake.emit('Network.requestWillBeSent', call('a', 'http://localhost:3000/', 'http://localhost:3000/api/me', '{}'));
    assert.equal(busy(), 1);
    fake.emit('Network.loadingFinished', { requestId: 'a', timestamp: 2 });
    await new Promise((r) => setImmediate(r));
    assert.equal(busy(), 1, 'still fetching its body');
    fake.answer('a', '{}');
    await new Promise((r) => setImmediate(r));
    assert.equal(busy(), 0);
    assert.equal(recorded.length, 1);
  });

  it('hands over a call the page left behind by moving on, as a login does, once it has been quiet a while', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const fake = fakeDebugger();
    const recorded: NetworkCall[] = [];
    const busy = watchNetwork(fake.dbg as never, 'p', (c) => recorded.push(c))!;
    fake.emit('Network.requestWillBeSent', call('login', 'http://localhost:3000/login', 'http://localhost:3000/api/session', '{"email":"ada@example.com"}'));
    fake.emit('Network.responseReceived', { requestId: 'login', timestamp: 1.25, response: { status: 200, mimeType: 'application/json' } });
    // No loadingFinished: the page went on to /orders.
    t.mock.timers.tick(1_999);
    assert.equal(recorded.length, 0);
    fake.emit('Network.dataReceived', { requestId: 'login' });
    t.mock.timers.tick(1_999);
    assert.equal(recorded.length, 0, 'news of it starts the wait again');
    t.mock.timers.tick(1);
    fake.answer('login', '');
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(recorded.map((c) => [c.method, c.status, c.ms, c.requestBody]), [['POST', 200, 250, '{"email":"ada@example.com"}']]);
    assert.equal(busy(), 0);
  });

  it('is null when something else holds the debugger', () => {
    const fake = fakeDebugger();
    const held = { ...fake.dbg, attach: () => { throw new Error('Another debugger is already attached'); } };
    assert.equal(watchNetwork(held as never, 'p', () => {}), null);
  });
});

describe('maskCall', () => {
  const secret = 'hunter2 correct/horse';
  const made: NetworkCall = {
    id: 'p-1', method: 'POST', url: `http://localhost:3000/api/session?p=${encodeURIComponent(secret)}`, status: 200, error: null, mime: 'application/json', ms: 3,
    requestBody: `password=${encodeURIComponent(secret).replace(/%20/g, '+')}&json=${JSON.stringify({ p: secret })}`, responseBody: `{"echo":"${secret}"}`, responseSize: 30, binary: false,
  };

  it('masks a typed value in the address and both bodies, as sent, JSON-escaped or URL-encoded', () => {
    const masked = maskCall(made, [secret]);
    for (const text of [masked.url, masked.requestBody!, masked.responseBody!]) {
      assert.ok(text.includes(MASK), text);
      assert.ok(!text.includes('hunter2'), text);
    }
  });

  it('leaves a call alone with nothing typed, or only values too short to mask safely', () => {
    assert.equal(maskCall(made, []), made);
    assert.equal(maskText('id=abc', ['abc']), 'id=abc');
  });
});
