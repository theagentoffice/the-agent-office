import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { windowSize } from './window-size.js';

describe('the size the office window opens at', () => {
  it('is 1600 by 950 on a screen with room for it', () => {
    assert.deepEqual(windowSize({ width: 5120, height: 1415 }), { width: 1600, height: 950 });
    assert.deepEqual(windowSize({ width: 1728, height: 1079 }), { width: 1600, height: 950 });
  });

  it('fills a smaller screen rather than going off its edges', () => {
    assert.deepEqual(windowSize({ width: 1440, height: 875 }), { width: 1440, height: 875 });
    assert.deepEqual(windowSize({ width: 1920, height: 900 }), { width: 1600, height: 900 });
  });
});
