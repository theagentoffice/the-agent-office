import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { hideCookies, looksSecret } from './cookies.js';

describe('hiding the page\'s cookies', () => {
  it('leaves ordinary values alone when a cookie is set to true', () => {
    const body = '{"isMultiStep":true,"enabled":true,"hidePoweredBy":false,"designerEnabled":true}';
    assert.equal(hideCookies(body, 'beta=true; theme=dark; visits=1234567890123456789'), body);
  });

  it('hides a session-looking value wherever it stands whole', () => {
    const cookie = 'sid=COOKIE_SECRET_123; theme=dark; jar=s%3Ak9Xq2Lm8Rt7Vb3Nc6Hd1';
    assert.equal(hideCookies('Session cookies: sid=COOKIE_SECRET_123; theme=dark', cookie), 'Session cookies: sid=•••; theme=dark');
    assert.equal(hideCookies('{"sid":"COOKIE_SECRET_123"}', cookie), '{"sid":"•••"}');
    assert.equal(hideCookies('signed s:k9Xq2Lm8Rt7Vb3Nc6Hd1', cookie), 'signed •••', 'decoded too');
    assert.equal(hideCookies('id=XCOOKIE_SECRET_1234', cookie), 'id=XCOOKIE_SECRET_1234', 'not inside a longer value');
  });

  it('counts only long values that aren\'t numbers, flags or words as secrets', () => {
    assert.equal(looksSecret('COOKIE_SECRET_123'), true);
    assert.equal(looksSecret('a8f5f167f44f4964e6c998dee827110c'), true);
    assert.equal(looksSecret('true'), false);
    assert.equal(looksSecret('short-random-1'), false);
    assert.equal(looksSecret('1234567890123456789'), false);
    assert.equal(looksSecret('dark-mode-everywhere'), false);
  });
});
