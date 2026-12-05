import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { MemoryActivity } from '@shared';
import { MEMORY_LABEL, MIN_ACTIVE_MS, MemoryIndicator, type Timers } from './memory-indicator.js';

/** A clock that moves only when told to. */
function fakeTimers() {
  let now = 0;
  let next = 0;
  const pending = new Map<number, { at: number; fn: () => void }>();
  const timers: Timers = {
    now: () => now,
    setTimeout: (fn, ms) => {
      pending.set(++next, { at: now + ms, fn });
      return next;
    },
    clearTimeout: (handle) => void pending.delete(handle as number),
  };
  const advance = (ms: number): void => {
    now += ms;
    for (const [id, t] of [...pending].sort((a, b) => a[1].at - b[1].at)) {
      if (t.at > now) continue;
      pending.delete(id);
      t.fn();
    }
  };
  return { timers, advance, pending };
}

function indicator() {
  const clock = fakeTimers();
  const shown: MemoryActivity[] = [];
  const brain = new MemoryIndicator((s) => shown.push(s), clock.timers);
  return { brain, shown, ...clock };
}

describe('the memory brain', () => {
  it('starts idle and lights up the moment a worker reads', () => {
    const { brain, shown } = indicator();
    assert.equal(brain.state, 'idle');
    brain.set('reading');
    assert.equal(brain.state, 'reading');
    assert.deepEqual(shown, ['reading']);
  });

  it('holds a fast read for the minimum time before going back to grey', () => {
    const { brain, shown, advance } = indicator();
    brain.set('reading');
    advance(5);
    brain.set('idle');
    assert.equal(brain.state, 'reading', 'still lit right after a 5ms recall');
    advance(MIN_ACTIVE_MS - 10);
    assert.equal(brain.state, 'reading');
    advance(5);
    assert.equal(brain.state, 'idle');
    assert.deepEqual(shown, ['reading', 'idle']);
  });

  it('goes idle at once after an operation that outlasted the minimum', () => {
    const { brain, shown, advance, pending } = indicator();
    brain.set('saving');
    advance(MIN_ACTIVE_MS + 300);
    brain.set('idle');
    assert.equal(brain.state, 'idle');
    assert.equal(pending.size, 0);
    assert.deepEqual(shown, ['saving', 'idle']);
  });

  it('switches from reading straight to saving, then holds saving before idle', () => {
    const { brain, shown, advance } = indicator();
    brain.set('reading');
    advance(20);
    brain.set('idle');
    advance(20);
    brain.set('saving');
    assert.equal(brain.state, 'saving', 'no grey between the two');
    advance(20);
    brain.set('idle');
    advance(MIN_ACTIVE_MS - 30);
    assert.equal(brain.state, 'saving', 'the hold restarts for the new state');
    advance(10);
    assert.deepEqual(shown, ['reading', 'saving', 'idle']);
  });

  it('does not flicker when a second read starts during the hold', () => {
    const { brain, shown, advance } = indicator();
    brain.set('reading');
    brain.set('idle');
    advance(400);
    brain.set('reading');
    advance(MIN_ACTIVE_MS);
    assert.equal(brain.state, 'reading', 'the pending idle was cancelled');
    brain.set('idle');
    assert.equal(brain.state, 'idle');
    assert.deepEqual(shown, ['reading', 'idle']);
  });

  it('ignores idle when already idle and repeats of the shown state', () => {
    const { brain, shown, pending } = indicator();
    brain.set('idle');
    brain.set('reading');
    brain.set('reading');
    assert.deepEqual(shown, ['reading']);
    assert.equal(pending.size, 0);
  });

  it('has words for every state, so colour is never the only signal', () => {
    assert.deepEqual(MEMORY_LABEL, { idle: 'Memory idle', reading: 'Reading memory', saving: 'Saving memory' });
  });
});
