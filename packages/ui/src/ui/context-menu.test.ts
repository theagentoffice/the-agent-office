import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { menuItems, menuPlace, movedTo, revealLabel, type MenuItem } from './context-menu.js';

const fileItems: MenuItem[] = [
  { label: 'Download', run: () => {} },
  { label: 'Show in Finder', run: () => {} },
];

describe('menuItems', () => {
  it('offers Copy first when text is selected, and copies that text', () => {
    const copied: string[] = [];
    const items = menuItems(fileItems, 'src/a.ts', (text) => copied.push(text));
    assert.deepEqual(items.map((i) => i.label), ['Copy', 'Download', 'Show in Finder']);
    void items[0]!.run();
    assert.deepEqual(copied, ['src/a.ts']);
  });

  it('offers only Copy on selected text that is not a file', () => {
    assert.deepEqual(menuItems([], 'hello', () => {}).map((i) => i.label), ['Copy']);
  });

  it('offers no Copy with nothing, or only space, selected', () => {
    assert.deepEqual(menuItems(fileItems, '', () => {}).map((i) => i.label), ['Download', 'Show in Finder']);
    assert.deepEqual(menuItems([], ' \n', () => {}), []);
  });
});

describe('menuPlace', () => {
  it('opens at the pointer when it fits', () => {
    assert.deepEqual(menuPlace(100, 200, 160, 80, 1000, 800), { left: 100, top: 200 });
  });

  it('moves back in near the right and bottom edges', () => {
    assert.deepEqual(menuPlace(990, 790, 160, 80, 1000, 800), { left: 836, top: 716 });
  });

  it('keeps to the top left in a window too small for it', () => {
    assert.deepEqual(menuPlace(10, 10, 160, 80, 100, 50), { left: 4, top: 4 });
  });
});

describe('movedTo', () => {
  it('goes round with the arrows', () => {
    assert.equal(movedTo('ArrowDown', 0, 3), 1);
    assert.equal(movedTo('ArrowDown', 2, 3), 0);
    assert.equal(movedTo('ArrowUp', 0, 3), 2);
    assert.equal(movedTo('ArrowUp', 2, 3), 1);
  });

  it('jumps to the ends with Home and End, and leaves other keys alone', () => {
    assert.equal(movedTo('Home', 2, 3), 0);
    assert.equal(movedTo('End', 0, 3), 2);
    assert.equal(movedTo('Enter', 0, 3), null);
  });
});

describe('revealLabel', () => {
  it("names each system's file browser", () => {
    assert.equal(revealLabel('MacIntel'), 'Show in Finder');
    assert.equal(revealLabel('Win32'), 'Show in File Explorer');
    assert.equal(revealLabel('Linux x86_64'), 'Show in folder');
  });
});
