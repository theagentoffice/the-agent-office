import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
import { standupPam, todayDate } from './standup.js';

describe('todayDate', () => {
  it('is the local calendar date, even when UTC has already rolled over', () => {
    const lateEvening = new Date(2026, 9, 14, 23, 30);
    assert.equal(todayDate(lateEvening), '2026-10-14');
  });

  it('is the local calendar date just after local midnight', () => {
    assert.equal(todayDate(new Date(2026, 9, 15, 0, 5)), '2026-10-15');
  });

  it('defaults to now', () => {
    mock.timers.enable({ apis: ['Date'], now: new Date(2026, 0, 1, 23, 59) });
    try {
      assert.equal(todayDate(), '2026-01-01');
    } finally {
      mock.timers.reset();
    }
  });
});

describe('standupPam', () => {
  it('finds Pam among the workers', () => {
    const pam = { id: 'pam', builtInPam: true };
    assert.equal(standupPam([{ id: 'w1', builtInPam: false }, pam]), pam);
  });

  it('is null when Pam is not in the office', () => {
    assert.equal(standupPam([{ id: 'w1', builtInPam: false }]), null);
    assert.equal(standupPam([]), null);
  });
});
