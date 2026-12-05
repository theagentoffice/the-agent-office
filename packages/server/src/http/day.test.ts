import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { openDb } from '../db/index.js';
import { Repositories } from '../db/repositories.js';
import { decodeDayMoments, encodeDayMoments, type DayMoment } from '../protocol.js';
import { officeDay } from './day.js';

describe('GET /api/day', () => {
  const repos = new Repositories(openDb(':memory:'));
  repos.addOfficeEvent('pr', null, 'Ada', '2026-10-14T18:00:00.000Z');

  it('answers with the day between from and to', () => {
    const answer = officeDay(repos, { from: '2026-10-14T00:00:00-07:00', to: '2026-10-15T00:00:00-07:00' });
    assert.ok('day' in answer);
    assert.equal(answer.day.from, '2026-10-14T07:00:00.000Z');
    assert.deepEqual(answer.day.events.map((e) => e.kind), ['pr']);
  });

  it('turns away a day it can’t read, one that runs backwards, and one longer than a week', () => {
    for (const q of [
      {},
      { from: 'yesterday', to: '2026-10-15T00:00:00Z' },
      { from: '2026-10-15T00:00:00Z', to: '2026-10-14T00:00:00Z' },
      { from: '2026-10-01T00:00:00Z', to: '2026-10-15T00:00:00Z' },
      { from: ['2026-10-14T00:00:00Z'], to: '2026-10-15T00:00:00Z' },
    ]) {
      assert.ok('error' in officeDay(repos, q), JSON.stringify(q));
    }
  });
});

describe('the ev key', () => {
  it('reads back what it writes, oldest first', () => {
    const moments: DayMoment[] = [
      { kind: 'pr', worker: 0, at: 36_000 },
      { kind: 'hire', worker: 15, at: 32_400 },
      { kind: 'done', worker: null, at: 86_399 },
      { kind: 'question', worker: 3, at: 0 },
      { kind: 'approval', worker: 3, at: 60 },
    ];
    const ev = encodeDayMoments(moments);
    assert.match(ev, /^[a-z0-9_.]+$/);
    assert.deepEqual(decodeDayMoments(ev), [...moments].sort((a, b) => a.at - b.at));
  });

  it('leaves out anything malformed', () => {
    assert.deepEqual(decodeDayMoments(null), []);
    assert.deepEqual(decodeDayMoments(''), []);
    assert.deepEqual(decodeDayMoments('x0a.p0.pZ1.p0zzzzz.h0<b>.p01'), [{ kind: 'pr', worker: 0, at: 1 }]);
    // Past two days of seconds.
    assert.deepEqual(decodeDayMoments(`p0${(2 * 86_400 + 1).toString(36)}`), []);
  });
});
