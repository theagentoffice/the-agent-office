import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { NORMAL_ICON, SeasonIcon, seasonIconFile, seasonIconHandler, type IconHost, type IconWindow } from './season-icon.js';

const OFFICE = 'http://127.0.0.1:4317/';

/** Icons in /icons: the files that are there, as pictures named after them. */
function host(files: string[], dock: boolean): IconHost<string> & { docked: string[] } {
  const docked: string[] = [];
  return {
    docked,
    load: (path) => (files.some((file) => path === `/icons/${file}`) ? path.replace('/icons/', '') : null),
    dock: dock ? { setIcon: (image) => void docked.push(image) } : undefined,
  };
}

function win(): IconWindow<string> & { icons: string[]; closed: boolean } {
  const icons: string[] = [];
  return { icons, closed: false, isDestroyed() { return this.closed; }, setIcon: (image) => void icons.push(image) };
}

const ALL = [NORMAL_ICON, 'icon-christmas.png'];

describe("a season's icon file", () => {
  it('is the Christmas icon for Christmas', () => {
    assert.equal(seasonIconFile('christmas'), 'icon-christmas.png');
  });

  it('is none for no season, a season without an icon, or anything else', () => {
    assert.equal(seasonIconFile(null), null);
    assert.equal(seasonIconFile('halloween'), null);
    assert.equal(seasonIconFile('newyear'), null);
    assert.equal(seasonIconFile('easter'), null);
    assert.equal(seasonIconFile('toString'), null);
    assert.equal(seasonIconFile(42), null);
  });
});

describe('the Dock on a Mac', () => {
  it("shows Christmas's icon, then the normal one when the season ends", () => {
    const h = host(ALL, true);
    const icon = new SeasonIcon('/icons', h);
    icon.set('christmas', []);
    icon.set('christmas', []);
    icon.set(null, []);
    assert.deepEqual(h.docked, ['icon-christmas.png', NORMAL_ICON]);
  });

  it('is left as the app started outside a season', () => {
    const h = host(ALL, true);
    new SeasonIcon('/icons', h).set(null, []);
    assert.deepEqual(h.docked, []);
  });

  it("goes back to the normal icon for an unknown season, or one whose file is missing", () => {
    const h = host(ALL, true);
    const icon = new SeasonIcon('/icons', h);
    icon.set('christmas', []);
    icon.set('easter', []);
    assert.deepEqual(h.docked, ['icon-christmas.png', NORMAL_ICON]);

    const missing = host([NORMAL_ICON], true);
    new SeasonIcon('/icons', missing).set('christmas', []);
    assert.deepEqual(missing.docked, []);
  });

  it('leaves the windows alone', () => {
    const w = win();
    const icon = new SeasonIcon('/icons', host(ALL, true));
    icon.set('christmas', [w]);
    icon.dress(w);
    assert.deepEqual(w.icons, []);
  });
});

describe('the windows on Linux and Windows', () => {
  it('each show the icon, open windows at once and later ones as they open', () => {
    const icon = new SeasonIcon('/icons', host(ALL, false));
    const open = win();
    const shut = win();
    shut.closed = true;
    icon.set('christmas', [open, shut]);
    const later = win();
    icon.dress(later);
    icon.set(null, [open, later]);
    assert.deepEqual(open.icons, ['icon-christmas.png', NORMAL_ICON]);
    assert.deepEqual(later.icons, ['icon-christmas.png', NORMAL_ICON]);
    assert.deepEqual(shut.icons, []);
  });

  it('leaves a window opened outside a season as it is', () => {
    const icon = new SeasonIcon('/icons', host(ALL, false));
    const w = win();
    icon.dress(w);
    assert.deepEqual(w.icons, []);
  });
});

describe('the season:icon handler', () => {
  const fromOffice = (url: string) => url.startsWith(OFFICE);

  it("takes the office's word", () => {
    const h = host(ALL, true);
    seasonIconHandler(fromOffice, new SeasonIcon('/icons', h), () => [])({ senderFrame: { url: `${OFFICE}?view=office` } }, 'christmas');
    assert.deepEqual(h.docked, ['icon-christmas.png']);
  });

  it('ignores a Preview page, or a call with no page', () => {
    const h = host(ALL, true);
    const handle = seasonIconHandler(fromOffice, new SeasonIcon('/icons', h), () => []);
    handle({ senderFrame: { url: 'http://localhost:5173/' } }, 'christmas');
    handle({ senderFrame: null }, 'christmas');
    assert.deepEqual(h.docked, []);
  });
});
