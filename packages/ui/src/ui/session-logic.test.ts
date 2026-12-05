import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { expiresSoon, isEndedSession } from './session-logic.js';

describe('expiresSoon', () => {
  const now = Date.parse('2026-10-16T03:00:00Z');
  const at = (ms: number) => (now + ms) / 1000;
  it('keeps a token with time left', () => assert.equal(expiresSoon(at(10 * 60_000), now), false));
  it('refreshes one about to expire, or already expired', () => {
    assert.equal(expiresSoon(at(30_000), now), true);
    assert.equal(expiresSoon(at(-3600_000), now), true);
  });
  it('refreshes one with no expiry', () => assert.equal(expiresSoon(undefined, now), true));
});

describe('isEndedSession', () => {
  it('knows a session Supabase forgot', () => {
    assert.equal(isEndedSession({ code: 'session_not_found', status: 403 }), true);
    assert.equal(isEndedSession({ code: 'refresh_token_not_found', status: 400 }), true);
  });
  it('does not sign anyone out for a network failure or no error', () => {
    assert.equal(isEndedSession({ status: 0 }), false);
    assert.equal(isEndedSession({ code: 'unexpected_failure', status: 500 }), false);
    assert.equal(isEndedSession(null), false);
  });
});
