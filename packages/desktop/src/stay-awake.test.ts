import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { StayAwake, steppingAwayOf, type Blocker } from './stay-awake.js';

function blocker(): Blocker & { calls: string[] } {
  let next = 0;
  const calls: string[] = [];
  return {
    calls,
    start: (type) => (calls.push(`start ${type}`), ++next),
    stop: (id) => void calls.push(`stop ${id}`),
  };
}

describe('keeping the Mac awake', () => {
  it('keeps the Mac awake, not the screen, until told to stop', () => {
    const b = blocker();
    const awake = new StayAwake(b);
    awake.set(true);
    awake.set(false);
    assert.deepEqual(b.calls, ['start prevent-app-suspension', 'stop 1']);
  });

  it('holds one block however often it is told, and stops only one it holds', () => {
    const b = blocker();
    const awake = new StayAwake(b);
    awake.set(false);
    awake.set(true);
    awake.set(true);
    awake.set(false);
    awake.set(false);
    awake.set(true);
    assert.deepEqual(b.calls, ['start prevent-app-suspension', 'stop 1', 'start prevent-app-suspension']);
  });
});

describe("the office server's word", () => {
  it('reads on or off, and nothing else', () => {
    assert.equal(steppingAwayOf({ type: 'stepping.away', on: true }), true);
    assert.equal(steppingAwayOf({ type: 'stepping.away', on: false }), false);
    assert.equal(steppingAwayOf({ type: 'stepping.away', on: 'yes' }), null);
    assert.equal(steppingAwayOf({ type: 'preview.stopped', agentId: 'a' }), null);
    assert.equal(steppingAwayOf(null), null);
  });
});
