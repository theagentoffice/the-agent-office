import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { defaultAvatar, type AvatarDocument } from './avatar.js';
import { mountProfileButton, xpText } from './hud.js';

interface FakeImg {
  className: string;
  width: number;
  height: number;
  alt: string;
  src: string;
}

/** A Settings button that keeps what it was last given, and a document that makes a fresh image each time. */
function fakes() {
  const button = { shown: [] as FakeImg[], replaceChildren(...nodes: FakeImg[]) { this.shown = nodes; } };
  const doc: AvatarDocument = {
    createElement: () => ({ className: '', width: 0, height: 0, alt: 'unset', src: '', addEventListener() {} }) as unknown as HTMLImageElement,
  };
  return { button, doc, events: new EventTarget() };
}

const UPLOADED = 'https://hxqmsyucmccdohamoapl.supabase.co/storage/v1/object/public/avatars/0123456789abcdef0123456789abcdef.webp?v=1';

describe('the Settings button', () => {
  it("shows the user's default bot, filling the button, as decoration beside its label", () => {
    const { button, doc, events } = fakes();
    mountProfileButton(button as unknown as HTMLElement, () => ({ url: null, seed: 'pirate_pam' }), events, doc);
    assert.equal(button.shown.length, 1);
    const [img] = button.shown;
    assert.equal(img?.src, defaultAvatar('pirate_pam'));
    assert.equal(img?.className, 'avatar');
    assert.equal(img?.width, 40);
    assert.equal(img?.height, 40);
    assert.equal(img?.alt, '');
  });

  it('shows an uploaded picture, and draws again when the profile changes', () => {
    const { button, doc, events } = fakes();
    let profile: { url: string | null; seed: string } = { url: UPLOADED, seed: 'pirate_pam' };
    mountProfileButton(button as unknown as HTMLElement, () => profile, events, doc);
    assert.equal(button.shown[0]?.src, UPLOADED);

    // Back to the bot after a reset, then a new username's bot.
    profile = { url: null, seed: 'pirate_pam' };
    events.dispatchEvent(new Event('profile-changed'));
    assert.equal(button.shown[0]?.src, defaultAvatar('pirate_pam'));
    profile = { url: null, seed: 'captain_cy' };
    events.dispatchEvent(new Event('profile-changed'));
    assert.equal(button.shown[0]?.src, defaultAvatar('captain_cy'));
    assert.equal(button.shown.length, 1);
  });

  it('leaves the picture alone for other events', () => {
    const { button, doc, events } = fakes();
    let seed = 'pirate_pam';
    mountProfileButton(button as unknown as HTMLElement, () => ({ url: null, seed }), events, doc);
    seed = 'captain_cy';
    events.dispatchEvent(new Event('competitive-rank'));
    assert.equal(button.shown[0]?.src, defaultAvatar('pirate_pam'));
  });
});

describe('the XP beside the top bar', () => {
  const game = { xp: 12345, xpIntoLevel: 300, xpPerLevel: 1000 };

  it('shows progress through the level while levelling', () => {
    assert.equal(xpText(game, null), '300 / 1000 xp');
  });

  it('shows the total once in a competitive rank', () => {
    assert.equal(xpText(game, 'top_10'), `${(12345).toLocaleString()} xp`);
  });
});
