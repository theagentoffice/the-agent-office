import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { avatarHash, avatarImg, avatarPalette, avatarSource, defaultAvatar, type AvatarDocument } from './avatar.js';

/** A stand-in for document.createElement('img') that records its error listener. */
function fakeDocument() {
  const listeners = new Map<string, () => void>();
  const img = {
    className: '', width: 0, height: 0, alt: 'unset', decoding: '', referrerPolicy: '', src: '',
    addEventListener(type: string, listener: () => void) { listeners.set(type, listener); },
  };
  const doc: AvatarDocument = { createElement: () => img as unknown as HTMLImageElement };
  return { doc, img, fail: () => listeners.get('error')?.(), listening: () => listeners.has('error') };
}

const UPLOADED = 'https://hxqmsyucmccdohamoapl.supabase.co/storage/v1/object/public/avatars/0123456789abcdef0123456789abcdef.webp?v=1';

describe('default avatar', () => {
  it('draws the same bot for the same username, whatever its case', () => {
    assert.equal(defaultAvatar('pirate_pam'), defaultAvatar('pirate_pam'));
    assert.equal(defaultAvatar('Pirate_Pam'), defaultAvatar('pirate_pam'));
    assert.equal(avatarHash('agent_1'), avatarHash('agent_1'));
  });

  it('varies the colours across usernames', () => {
    const palettes = new Set(Array.from({ length: 40 }, (_, i) => JSON.stringify(avatarPalette(`agent_${i}`))));
    assert.ok(palettes.size >= 10, `only ${palettes.size} palettes for 40 names`);
  });

  it('is a self-contained SVG data URI', () => {
    const uri = defaultAvatar('agent_1');
    assert.match(uri, /^data:image\/svg\+xml,/);
    const svg = decodeURIComponent(uri.slice('data:image/svg+xml,'.length));
    assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 64 64">/);
    assert.match(svg, new RegExp(avatarPalette('agent_1').background));
    assert.doesNotMatch(svg, /href|<script|url\(/);
  });
});

describe('avatarSource', () => {
  it('uses an uploaded https picture', () => {
    assert.equal(avatarSource(UPLOADED, 'pam'), UPLOADED);
  });

  it('falls back to the bot for null, empty, non-https or overlong URLs', () => {
    for (const url of [null, undefined, '', 'http://example.com/a.png', 'javascript:alert(1)', 'data:image/png;base64,AAAA', `https://x.io/${'a'.repeat(500)}`]) {
      assert.equal(avatarSource(url, 'pam'), defaultAvatar('pam'), String(url));
    }
  });
});

describe('avatarImg', () => {
  it('draws the default bot when there is no picture, with no error swap to make', () => {
    const { doc, img, listening } = fakeDocument();
    avatarImg(null, 'pam', 28, doc);
    assert.equal(img.src, defaultAvatar('pam'));
    assert.equal(img.width, 28);
    assert.equal(img.height, 28);
    assert.equal(img.alt, '');
    assert.equal(img.className, 'avatar');
    assert.equal(listening(), false);
  });

  it('swaps a broken upload for the default bot', () => {
    const { doc, img, fail } = fakeDocument();
    avatarImg(UPLOADED, 'pam', 40, doc);
    assert.equal(img.src, UPLOADED);
    assert.equal(img.referrerPolicy, 'no-referrer');
    fail();
    assert.equal(img.src, defaultAvatar('pam'));
  });
});
