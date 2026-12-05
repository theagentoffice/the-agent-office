import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { placeTooltip, scrollMovesAnchor, tipAlign, titleIsOnlyName } from './tooltip.js';

const viewport = { width: 1000, height: 800 };
const tip = { width: 100, height: 30 };
const box = (left: number, top: number, width = 40, height = 20) => ({
  left,
  top,
  width,
  height,
  right: left + width,
  bottom: top + height,
});

describe('placeTooltip', () => {
  it('centres the bubble below the anchor by default', () => {
    assert.deepEqual(placeTooltip(box(480, 100), tip, viewport), { left: 450, top: 128, above: false });
  });

  it('flips above when there is no room below', () => {
    assert.deepEqual(placeTooltip(box(480, 760), tip, viewport), { left: 450, top: 722, above: true });
  });

  it('stays below when there is no room above either', () => {
    const short = { width: 1000, height: 60 };
    assert.deepEqual(placeTooltip(box(480, 20), tip, short), { left: 450, top: 48, above: false });
  });

  it('keeps the bubble inside the left edge', () => {
    assert.equal(placeTooltip(box(0, 100), tip, viewport).left, 8);
  });

  it('keeps the bubble inside the right edge', () => {
    assert.equal(placeTooltip(box(980, 100, 20), tip, viewport).left, 892);
  });

  it('lines the bubble up with the right edge of the anchor at end, clear of whatever is to its right', () => {
    assert.deepEqual(placeTooltip(box(480, 760), tip, viewport, 'end'), { left: 420, top: 722, above: true });
  });

  it('keeps a bubble at end inside the left edge', () => {
    assert.equal(placeTooltip(box(10, 100), tip, viewport, 'end').left, 8);
  });

  it('puts the bubble beside the anchor at left, level with it', () => {
    assert.deepEqual(placeTooltip(box(950, 400), tip, viewport, 'left'), { left: 842, top: 395, above: false });
  });

  it('lifts the bubble off the anchor row at up-left', () => {
    assert.deepEqual(placeTooltip(box(950, 400), tip, viewport, 'up-left'), { left: 842, top: 366, above: false });
  });

  it('keeps a bubble at left inside the viewport', () => {
    assert.deepEqual(placeTooltip(box(50, 785, 40, 10), tip, viewport, 'left'), { left: 8, top: 762, above: false });
  });
});

describe('tipAlign', () => {
  it('takes end, left and up-left, and centres anything else', () => {
    assert.equal(tipAlign('end'), 'end');
    assert.equal(tipAlign('left'), 'left');
    assert.equal(tipAlign('up-left'), 'up-left');
    assert.equal(tipAlign('middle'), 'centre');
    assert.equal(tipAlign(null), 'centre');
    assert.equal(tipAlign(undefined), 'centre');
  });
});

describe('titleIsOnlyName', () => {
  const name = (text: string, ariaLabel: string | null = null, ariaLabelledby: string | null = null) =>
    titleIsOnlyName({ text, ariaLabel, ariaLabelledby });

  it('is the name of a button that shows only a symbol', () => {
    assert.equal(name('×'), true);
    assert.equal(name(' 📎 '), true);
    assert.equal(name(''), true);
  });

  it('is not the name of a button with words on it', () => {
    assert.equal(name('Workers'), false);
    assert.equal(name('↓ 3 new'), false);
  });

  it('is not the name of a button with a label of its own', () => {
    assert.equal(name('⚙', 'Settings'), false);
    assert.equal(name('⚙', null, 'gearLabel'), false);
  });

  it('ignores a blank label', () => {
    assert.equal(name('×', '  '), true);
  });
});

describe('scrollMovesAnchor', () => {
  const anchor = {} as Node;
  const box = (inside: boolean) => ({ contains: (other: Node) => inside && other === anchor });

  it('moves the anchor when the box around it scrolls', () => {
    assert.equal(scrollMovesAnchor(box(true), anchor), true);
  });

  it('leaves the anchor alone when another box scrolls, like a chat streaming in', () => {
    assert.equal(scrollMovesAnchor(box(false), anchor), false);
  });

  it('does nothing for a target that cannot contain anything', () => {
    assert.equal(scrollMovesAnchor({}, anchor), false);
    assert.equal(scrollMovesAnchor(null, anchor), false);
  });
});
