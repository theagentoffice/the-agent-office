import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { frameDurations, videoSize } from './preview-record.js';

describe('the recording’s size', () => {
  it('keeps the page’s own size, made even', () => {
    assert.deepEqual(videoSize(2880, 1800), { width: 2880, height: 1800 });
    assert.deepEqual(videoSize(1281, 721), { width: 1280, height: 720 });
  });

  it('scales a page down, keeping its shape, only past what H.264 takes', () => {
    const tall = videoSize(2000, 6000);
    assert.ok(tall.height <= 4096 && tall.width * tall.height <= 3840 * 2160, `${tall.width}×${tall.height}`);
    assert.ok(Math.abs(tall.width / tall.height - 1 / 3) < 0.01);
    const big = videoSize(5120, 2880);
    assert.ok(big.width <= 4096 && big.width * big.height <= 3840 * 2160, `${big.width}×${big.height}`);
  });
});

describe('frameDurations', () => {
  it('shows each frame until the next was captured, and the last until Stop, in milliseconds', () => {
    assert.deepEqual(frameDurations([100_000, 350_000, 900_000], 1_000_000), [250, 550, 100]);
  });

  it('gives every frame at least a millisecond', () => {
    assert.deepEqual(frameDurations([5_000, 5_000], 5_000), [1, 1]);
    assert.deepEqual(frameDurations([], 1_000), []);
  });
});
