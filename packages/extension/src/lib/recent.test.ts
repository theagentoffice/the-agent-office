import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { addRecent, liveRecent, openingWords, type RecentReport } from './recent.js';

const NOW = Date.UTC(2026, 10, 23, 12);
const DAY = 86_400_000;
const report = (n: number, daysLeft: number): RecentReport => ({
  link: `https://theagentoffice.app/r/${String(n).padStart(16, '0')}#${'k'.repeat(43)}`,
  password: 'abcd-efgh-jkmn-pqrs',
  site: 'https://shop.example',
  at: NOW - n * 60_000,
  words: `Note ${n}`,
  expiresAt: new Date(NOW + daysLeft * DAY).toISOString(),
});

describe('recent reports', () => {
  it('keeps the newest first and drops reports that have expired', () => {
    const list = addRecent([report(3, 10), report(2, -1), report(1, 29)], report(0, 30), NOW);
    assert.deepEqual(list.map((r) => r.words), ['Note 0', 'Note 1', 'Note 3']);
  });

  it('keeps a report made again only once', () => {
    assert.equal(addRecent([report(0, 30)], { ...report(0, 30), at: NOW + 1 }, NOW).length, 1);
  });

  it('keeps one without a readable expiry for 30 days from when it was made', () => {
    assert.equal(liveRecent([{ ...report(0, 0), expiresAt: '' }], NOW).length, 1);
    assert.equal(liveRecent([{ ...report(0, 0), expiresAt: '' }], NOW + 31 * DAY).length, 0);
  });

  it('names a report by its first note\'s opening words', () => {
    assert.equal(openingWords('Too much\npadding below'), 'Too much padding below');
    assert.equal(openingWords('one two three four five six seven eight nine ten'), 'one two three four five six seven eight…');
    assert.equal(openingWords(''), '');
  });
});
