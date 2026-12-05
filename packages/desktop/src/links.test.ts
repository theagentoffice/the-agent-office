import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { classifyLink, linkInArgs } from './links.js';

describe('an agent-office:// link', () => {
  it('is a sign-in coming back, passed on exactly as it came', () => {
    for (const url of ['agent-office://auth/callback?code=abc', 'agent-office://auth/callback', 'agent-office://anything/else#x', 'agent-office://']) {
      assert.deepEqual(classifyLink(url), { kind: 'auth', url });
    }
  });

  it('opens a showcase office by its listing id', () => {
    for (const url of ['agent-office://office/cozy-loft', 'agent-office://office/cozy-loft/', 'agent-office://office/cozy-loft?ref=site', 'agent-office://office/cozy-loft/?a=1#top', 'agent-office://office/cozy-loft#top']) {
      assert.deepEqual(classifyLink(url), { kind: 'office', listingId: 'cozy-loft' }, url);
    }
    assert.deepEqual(classifyLink('agent-office://office/abc'), { kind: 'office', listingId: 'abc' });
    assert.deepEqual(classifyLink(`agent-office://office/${'a'.repeat(64)}`), { kind: 'office', listingId: 'a'.repeat(64) });
    assert.deepEqual(classifyLink('agent-office://office/9lives'), { kind: 'office', listingId: '9lives' });
  });

  it('is nothing when the office part is not a listing id', () => {
    for (const url of [
      'agent-office://office',
      'agent-office://office/',
      'agent-office://office?id=cozy-loft',
      'agent-office://office/ab',
      `agent-office://office/${'a'.repeat(65)}`,
      'agent-office://office/-loft',
      'agent-office://office/Cozy-Loft',
      'agent-office://office/cozy_loft',
      'agent-office://office/cozy%2Floft',
      'agent-office://office/cozy-loft/extra',
      'agent-office://office//cozy-loft',
      'agent-office://office/../auth',
    ]) {
      assert.equal(classifyLink(url), null, url);
    }
  });

  it('treats other hosts that start with office as sign-ins, as before', () => {
    assert.deepEqual(classifyLink('agent-office://offices/cozy-loft'), { kind: 'auth', url: 'agent-office://offices/cozy-loft' });
  });

  it('takes a bug report from the web viewer as the link it was shared as, key and all', () => {
    const key = 'Ab_-'.repeat(10) + 'xyz';
    assert.deepEqual(classifyLink(`agent-office://report/abcdefgh12345678#${key}`), { kind: 'report', url: `https://theagentoffice.app/r/abcdefgh12345678#${key}` });
    for (const url of ['agent-office://report/abcdefgh12345678', 'agent-office://report/short#' + key, `agent-office://report/abcdefgh12345678#${key}x`, 'agent-office://report']) {
      assert.equal(classifyLink(url), null, url);
    }
  });

  it('is nothing for other schemes or non-strings', () => {
    for (const url of ['https://office/cozy-loft', 'agent-office:office/cozy-loft', 'AGENT-OFFICE://office/cozy-loft', '', undefined, null, 42]) {
      assert.equal(classifyLink(url), null, String(url));
    }
  });
});

describe('a command line’s link', () => {
  it('is the first argument that is one', () => {
    assert.deepEqual(linkInArgs(['/app', '--flag', 'agent-office://office/cozy-loft', 'agent-office://auth/callback']), { kind: 'office', listingId: 'cozy-loft' });
    assert.deepEqual(linkInArgs(['/app', 'agent-office://office/x', 'agent-office://auth/callback?code=1']), { kind: 'auth', url: 'agent-office://auth/callback?code=1' });
    assert.equal(linkInArgs(['/app', '--flag']), null);
    assert.equal(linkInArgs([]), null);
  });
});
