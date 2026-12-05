import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { awayFor, awayTip } from './stepping-away.js';

const since = '2026-12-04T09:00:00.000Z';
const after = (minutes: number) => Date.parse(since) + minutes * 60_000;

describe('Stepping away’s timer', () => {
  it('counts whole minutes, then hours and minutes', () => {
    assert.equal(awayFor(since, after(0)), '0m');
    assert.equal(awayFor(since, after(0.9)), '0m');
    assert.equal(awayFor(since, after(12)), '12m');
    assert.equal(awayFor(since, after(59)), '59m');
    assert.equal(awayFor(since, after(60)), '1h');
    assert.equal(awayFor(since, after(72)), '1h 12m');
    assert.equal(awayFor(since, after(26 * 60 + 5)), '26h 5m');
  });

  it('shows no time below zero for a start a little ahead of this clock', () => {
    assert.equal(awayFor(since, after(-3)), '0m');
  });

  it('says what it does, how long it has been on, and that the lid can still sleep the Mac', () => {
    assert.match(awayTip(null, after(0)), /^Stepping away: keep this Mac awake.*screen can still turn off.*lid can still put it to sleep\.$/);
    assert.match(awayTip(since, after(72)), /^Stepping away for 1h 12m: this Mac stays awake until you turn this off\..*lid/);
  });
});
