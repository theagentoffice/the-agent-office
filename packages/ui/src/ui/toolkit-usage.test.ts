import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ToolkitUsageInfo } from '@shared';
import { daysAgo, shownByUsage, usageIndex, usageOf, usageText } from './toolkit-usage.js';

const now = new Date(2026, 10, 5, 9, 30);
const use = (count: number, lastUsedAt: Date): ToolkitUsageInfo => ({ kind: 'skill', itemKey: 'create-pr', count, lastUsedAt: lastUsedAt.toISOString() });

describe("a Toolkit item's usage line", () => {
  it('says how often and when it was last used', () => {
    assert.equal(usageText(use(12, new Date(2026, 10, 3, 18)), 30, now), 'Used 12 times in 30 days · Last used 2 days ago');
    assert.equal(usageText(use(1, new Date(2026, 10, 5, 8)), 30, now), 'Used once in 30 days · Last used today');
  });

  it('says when it has not been used', () => {
    assert.equal(usageText(null, 30, now), 'Not used in 30 days');
    assert.equal(usageText(use(0, now), 30, now), 'Not used in 30 days');
  });

  it("counts days by the user's calendar, not 24-hour spans", () => {
    assert.equal(daysAgo(new Date(2026, 10, 4, 23, 50).toISOString(), new Date(2026, 10, 5, 0, 10)), 'yesterday');
    assert.equal(daysAgo(new Date(2026, 10, 5, 0, 5).toISOString(), new Date(2026, 10, 5, 23, 55)), 'today');
    assert.equal(daysAgo(new Date(2026, 9, 7, 12).toISOString(), now), '29 days ago');
  });
});

describe('finding an item in the counts', () => {
  it('keeps kinds apart', () => {
    const index = usageIndex(30, [
      { kind: 'skill', itemKey: 'planner', count: 2, lastUsedAt: now.toISOString() },
      { kind: 'agent', itemKey: 'planner', count: 5, lastUsedAt: now.toISOString() },
    ]);
    assert.equal(usageOf(index, 'agent', 'planner')?.count, 5);
    assert.equal(usageOf(index, 'skill', 'planner')?.count, 2);
    assert.equal(usageOf(index, 'mcp', 'planner'), null);
    assert.equal(index.days, 30);
  });
});

describe("a Toolkit table's rows", () => {
  const items = [
    { name: 'deploy', count: 3 },
    { name: 'Create PR', count: 12 },
    { name: 'audit', count: 0 },
    { name: 'brief', count: 3 },
    { name: 'zap', count: 0 },
  ];
  const show = (sort: 'name' | 'most' | 'least', unusedOnly = false) =>
    shownByUsage(items, { sort, unusedOnly }, (i) => i.count, (i) => i.name).map((i) => i.name);

  it('sort by name, most used or least used, ties by name', () => {
    assert.deepEqual(show('name'), ['audit', 'brief', 'Create PR', 'deploy', 'zap']);
    assert.deepEqual(show('most'), ['Create PR', 'brief', 'deploy', 'audit', 'zap']);
    assert.deepEqual(show('least'), ['audit', 'zap', 'brief', 'deploy', 'Create PR']);
  });

  it('show only the unused ones when asked, still sorted', () => {
    assert.deepEqual(show('name', true), ['audit', 'zap']);
    assert.deepEqual(show('most', true), ['audit', 'zap']);
  });

  it('leave the list they were given alone', () => {
    show('most');
    assert.deepEqual(items.map((i) => i.name), ['deploy', 'Create PR', 'audit', 'brief', 'zap']);
  });
});
