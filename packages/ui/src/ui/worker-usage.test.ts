import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { WorkerUsage } from '@shared';
import type { UsageRow } from './worker-usage.js';
import { EMPTY_USAGE, MEMORY_TAGS, NONE_YET, usageCount, usageLabel, usageSections, usesText } from './worker-usage.js';

const at = '2026-11-05T09:00:00.000Z';
const usage: WorkerUsage = {
  toolkit: [
    { kind: 'skill', itemKey: 'web/create-pr', name: 'create-pr', count: 3, lastUsedAt: at },
    { kind: 'agent', itemKey: 'planner', name: 'Planner', count: 1, lastUsedAt: at },
    { kind: 'mcp', itemKey: 'global/postgres', name: 'postgres', count: 2, lastUsedAt: at },
  ],
  memoriesUsed: [
    { id: 4, repo: '/code/web', lesson: 'Run the migration tests', how: 'brief', usedAt: at },
    { id: 7, repo: '/code/web', lesson: 'Prices are integer cents', how: 'recall', usedAt: at },
  ],
  memoriesAdded: [{ id: 9, repo: '/code/web', lesson: 'Tokens live in the vault', createdAt: at }],
};

describe("the toolbox beside a worker's name", () => {
  it('lists the Toolkit used, the memories used and the memories added, in that order', () => {
    const sections = usageSections(usage);
    assert.deepEqual(sections.map((s) => s.title), ['Toolkit used', 'Memories used', 'Memories added']);
    assert.deepEqual(sections[0]!.rows, [
      { type: 'toolkit', kind: 'skill', itemKey: 'web/create-pr', name: 'create-pr', count: 3 },
      { type: 'toolkit', kind: 'agent', itemKey: 'planner', name: 'Planner', count: 1 },
      { type: 'toolkit', kind: 'mcp', itemKey: 'global/postgres', name: 'postgres', count: 2 },
    ]);
  });

  it('tags each lesson by how the worker came to it', () => {
    const [, used, added] = usageSections(usage);
    const tags = (rows: UsageRow[]) => rows.map((r) => (r.type === 'memory' ? [r.id, r.repo, MEMORY_TAGS[r.how]] : null));
    assert.deepEqual(tags(used!.rows), [[4, '/code/web', 'From briefing'], [7, '/code/web', 'Recalled']]);
    assert.deepEqual(tags(added!.rows), [[9, '/code/web', 'Saved']]);
  });

  it('has three empty sections for a worker that used nothing yet', () => {
    const sections = usageSections(EMPTY_USAGE);
    assert.equal(sections.length, 3);
    assert.ok(sections.every((s) => s.rows.length === 0));
    assert.equal(usageCount(EMPTY_USAGE), 0);
    assert.equal(NONE_YET, 'None yet');
  });

  it('counts every row on its badge', () => {
    assert.equal(usageCount(usage), 6);
    assert.equal(usageCount({ ...EMPTY_USAGE, memoriesAdded: usage.memoriesAdded }), 1);
  });

  it('says how often a Toolkit item was used', () => {
    assert.equal(usesText(1), '1 use');
    assert.equal(usesText(3), '3 uses');
  });

  it('says what the worker used in its label', () => {
    assert.equal(usageLabel('Ada', 6), 'What Ada used: 6 items');
    assert.equal(usageLabel('Ada', 1), 'What Ada used: 1 item');
    assert.equal(usageLabel('Ada', 0), 'What Ada used: nothing yet');
  });
});
