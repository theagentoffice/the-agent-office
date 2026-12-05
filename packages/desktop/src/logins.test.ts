import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { forwardedEvent, WorkerLogins } from './logins.js';

describe('forwardedEvent', () => {
  const PAGE = 'http://localhost:5173/login?next=/';

  it("forwards a page's other events as they are, with nothing to mask", () => {
    assert.deepEqual(forwardedEvent({ kind: 'ready' }, PAGE), { message: { kind: 'ready' }, password: null });
  });

  it('forwards a login with the origin of the frame that sent it, never one the page claims, and its password to mask', () => {
    const forward = forwardedEvent({ kind: 'login', username: 'ada', password: 'pw-123456', origin: 'https://evil.test' }, PAGE);
    assert.deepEqual(forward, { message: { kind: 'login', origin: 'http://localhost:5173', username: 'ada', password: 'pw-123456' }, password: 'pw-123456' });
    assert.equal(new URL((forward!.message as { origin: string }).origin).host, 'localhost:5173', 'the Preview bar can draw it');
  });

  it('drops a login it turns down rather than forwarding it as another event', () => {
    for (const message of [
      { kind: 'login', username: 'ada', password: 'abc' },
      { kind: 'login', username: 'ada', password: '' },
      { kind: 'login', username: 'ada', password: 'x'.repeat(10_001) },
      { kind: 'login', username: 7, password: 'pw-123456' },
      { kind: 'login', password: 'pw-123456' },
    ]) {
      assert.equal(forwardedEvent(message, PAGE), null, JSON.stringify(message).slice(0, 80));
    }
    assert.equal(forwardedEvent({ kind: 'login', username: 'ada', password: 'pw-123456' }, 'file:///tmp/login.html'), null);
    assert.equal(forwardedEvent({ kind: 'login', username: 'ada', password: 'pw-123456' }, ''), null);
  });
});

describe('WorkerLogins', () => {
  it("holds back only the save offer of the sign-in a worker typed a saved password into, on that site, once", () => {
    const typed = new WorkerLogins();
    typed.add('a-ada', 'https://a.example.com', 'shared-pass-123');
    assert.equal(typed.take('a-ada', 'https://b.example.com', 'shared-pass-123'), false, 'the user signing in on another site with the same password is offered it');
    assert.equal(typed.take('a-bea', 'https://a.example.com', 'shared-pass-123'), false, 'another worker');
    assert.equal(typed.take('a-ada', 'https://a.example.com', 'other-pass-456'), false);
    assert.equal(typed.take('a-ada', 'https://a.example.com', 'shared-pass-123'), true, "the worker's own sign-in");
    assert.equal(typed.take('a-ada', 'https://a.example.com', 'shared-pass-123'), false, 'a later sign-in by the user there is offered');
  });
});
