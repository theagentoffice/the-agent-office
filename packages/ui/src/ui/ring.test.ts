import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ringOffset } from './ring.js';

describe('the update progress ring', () => {
  it('is empty before the download starts', () => {
    assert.equal(ringOffset(0), 100);
  });

  it('fills as much of the circle as has downloaded', () => {
    assert.equal(ringOffset(0.25), 75);
  });

  it('is full when the download finishes', () => {
    assert.equal(ringOffset(1), 0);
  });

  it('stays within the circle for out-of-range progress', () => {
    assert.equal(ringOffset(-0.5), 100);
    assert.equal(ringOffset(1.7), 0);
    assert.equal(ringOffset(Number.NaN), 100);
  });
});
