import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { openDb } from './index.js';
import { Repositories } from './repositories.js';

describe('workers worth retrying after a restart', () => {
  function office() {
    const db = openDb(':memory:');
    const hire = (id: string, status: string, errorType: string | null, more: { pam?: boolean; ended?: boolean; fired?: boolean } = {}): void => {
      db.prepare(
        `INSERT INTO agents (id, ticket_key, name, desk_index, status, error_type, repo_path, worktree_path, branch, created_at, ended_at, fired, built_in_pam)
         VALUES (?, ?, ?, 0, ?, ?, '/tmp/r', '/tmp/w', 'b', ?, ?, ?, ?)`,
      ).run(id, id, id, status, errorType, `2026-10-17T00:00:0${id.length}.000Z`, more.ended ? '2026-10-17T01:00:00.000Z' : null, more.fired ? 1 : 0, more.pam ? 1 : 0);
    };
    return { repos: new Repositories(db), hire };
  }

  it('lists errored workers a fresh process can get past', () => {
    const { repos, hire } = office();
    hire('a', 'error', 'process');
    hire('bb', 'error', 'connection');
    hire('ccc', 'error', 'overloaded');
    hire('dddd', 'error', 'rate_limit');

    assert.deepEqual(repos.listRetryableErroredAgents(), ['a', 'bb', 'ccc', 'dddd']);
  });

  it('leaves the ones that would fail again, and anyone not in error', () => {
    const { repos, hire } = office();
    for (const type of ['auth', 'quota', 'cli_missing', 'model_unavailable', 'unknown', null]) hire(`e-${type}`, 'error', type);
    hire('idle', 'idle', 'process');

    assert.deepEqual(repos.listRetryableErroredAgents(), []);
  });

  it('leaves Pam, and workers who left or were let go', () => {
    const { repos, hire } = office();
    hire('pam', 'error', 'process', { pam: true });
    hire('gone', 'error', 'process', { ended: true });
    hire('fired', 'error', 'process', { fired: true });

    assert.deepEqual(repos.listRetryableErroredAgents(), []);
  });

  it('rests reviewers and workers fixing findings, and says what each was doing', () => {
    const { repos, hire } = office();
    hire('a', 'working', null);
    hire('bb', 'reviewing', null);
    hire('ccc', 'fixing_findings', null);
    hire('dddd', 'in_review', null);

    assert.deepEqual(repos.demoteRunningAgentsOnBoot(), [
      { id: 'a', status: 'working' },
      { id: 'bb', status: 'reviewing' },
      { id: 'ccc', status: 'fixing_findings' },
    ]);
    assert.deepEqual(['a', 'bb', 'ccc', 'dddd'].map((id) => repos.getAgent(id)?.status), ['idle', 'idle', 'idle', 'in_review']);
  });
});

describe('Toolkit usage', () => {
  // Noon, so a day either side stays on its own local date whatever the time zone.
  const day = (d: number) => new Date(2026, 10, d, 12, 0, 0);

  it('counts uses per item and local day, and keeps the last one', () => {
    const repos = new Repositories(openDb(':memory:'));
    repos.recordToolkitUse('skill', 'create-pr', day(3));
    repos.recordToolkitUse('skill', 'create-pr', new Date(2026, 10, 5, 9, 0, 0));
    repos.recordToolkitUse('skill', 'create-pr', day(5));
    repos.recordToolkitUse('mcp', 'global/postgres', day(4));
    // The same key as another kind is another item.
    repos.recordToolkitUse('agent', 'create-pr', day(5));

    assert.deepEqual(repos.listToolkitUsage(30, day(5)), [
      { kind: 'agent', itemKey: 'create-pr', count: 1, lastUsedAt: day(5).toISOString() },
      { kind: 'mcp', itemKey: 'global/postgres', count: 1, lastUsedAt: day(4).toISOString() },
      { kind: 'skill', itemKey: 'create-pr', count: 3, lastUsedAt: day(5).toISOString() },
    ]);
  });

  it('counts only the last 30 days, today among them', () => {
    const repos = new Repositories(openDb(':memory:'));
    const now = day(30);
    repos.recordToolkitUse('skill', 'old', new Date(2026, 9, 31, 12));
    repos.recordToolkitUse('skill', 'edge', day(1));
    assert.deepEqual(repos.listToolkitUsage(30, now).map((u) => u.itemKey), ['edge']);
  });

  it('drops the days older than 90 on purge, and keeps the rest', () => {
    const db = openDb(':memory:');
    const repos = new Repositories(db);
    const now = day(30);
    repos.recordToolkitUse('skill', 'create-pr', new Date(2026, 8, 1, 12)); // the 91st day, counting today
    repos.recordToolkitUse('skill', 'create-pr', new Date(2026, 8, 2, 12)); // the 90th
    repos.recordToolkitUse('agent', 'planner', now);
    repos.purgeToolkitUsage(90, now);

    const days = db.prepare('SELECT kind, item_key, day FROM toolkit_usage ORDER BY day').all();
    assert.deepEqual(days, [
      { kind: 'skill', item_key: 'create-pr', day: '2026-09-02' },
      { kind: 'agent', item_key: 'planner', day: '2026-11-30' },
    ]);
  });

  it("forgets an item's uses when it is removed, and nothing else", () => {
    const repos = new Repositories(openDb(':memory:'));
    repos.recordToolkitUse('skill', 'create-pr', day(3));
    repos.recordToolkitUse('skill', 'create-pr', day(4));
    repos.recordToolkitUse('skill', 'web/create-pr', day(4));
    repos.recordToolkitUse('agent', 'create-pr', day(4));
    repos.deleteToolkitUsage('skill', 'create-pr');

    assert.deepEqual(repos.listToolkitUsage(30, day(5)).map((u) => `${u.kind}:${u.itemKey}`), ['agent:create-pr', 'skill:web/create-pr']);
  });

  it('only takes the three kinds', () => {
    const db = openDb(':memory:');
    assert.throws(() => db.prepare("INSERT INTO toolkit_usage VALUES ('plugin', 'x', '2026-11-05', 1, '')").run(), /CHECK constraint/);
  });
});

describe("one worker's usage", () => {
  async function office() {
    const db = openDb(':memory:');
    const repos = new Repositories(db);
    const hire = (id: string) =>
      db.prepare(
        `INSERT INTO agents (id, ticket_key, name, desk_index, status, repo_path, worktree_path, branch, created_at)
         VALUES (?, ?, ?, 0, 'idle', '', '/tmp/w', '', '2026-11-05T00:00:00.000Z')`,
      ).run(id, id, id);
    hire('ada');
    hire('bea');
    return { db, repos, hire };
  }
  const at = (h: number) => new Date(Date.UTC(2026, 10, 5, h));

  it('counts each item per worker, keeping the first and last use', async () => {
    const { repos } = await office();
    repos.recordWorkerToolkitUse('ada', 'skill', 'create-pr', at(1));
    repos.recordWorkerToolkitUse('ada', 'skill', 'create-pr', at(3));
    repos.recordWorkerToolkitUse('ada', 'mcp', 'global/postgres', at(2));
    repos.recordWorkerToolkitUse('bea', 'agent', 'planner', at(2));
    // A worker the office does not have is left out.
    repos.recordWorkerToolkitUse('gone', 'skill', 'create-pr', at(2));

    assert.deepEqual(repos.listWorkerToolkitUsage('ada'), [
      { kind: 'skill', itemKey: 'create-pr', count: 2, lastUsedAt: at(3).toISOString() },
      { kind: 'mcp', itemKey: 'global/postgres', count: 1, lastUsedAt: at(2).toISOString() },
    ]);
    assert.deepEqual(repos.listWorkerToolkitUsage('bea').map((u) => u.itemKey), ['planner']);
    assert.deepEqual(repos.listWorkerToolkitUsage('gone'), []);
  });

  it("puts together a worker's items and the lessons it read and saved, and no one else's", async () => {
    const { repos } = await office();
    const read = await repos.memory.save('/r', { lesson: 'Read me' }, 'user');
    const mine = await repos.memory.save('/r', { lesson: 'Saved by Ada' }, 'worker', { workerId: 'ada', workerName: 'Ada', ticketKey: 'ada' });
    await repos.memory.save('/r', { lesson: 'Saved by Bea' }, 'worker', { workerId: 'bea', workerName: 'Bea', ticketKey: 'bea' });
    repos.memory.recordUsage([read.id], 'ada', 'ada', 'brief');
    repos.memory.recordUsage([read.id], 'bea', 'bea', 'recall');
    repos.recordWorkerToolkitUse('ada', 'skill', 'create-pr', at(1));

    const usage = repos.workerUsage('ada');
    assert.deepEqual(usage.toolkit.map((t) => t.itemKey), ['create-pr']);
    assert.deepEqual(usage.memoriesUsed.map((m) => [m.id, m.repo, m.lesson, m.how]), [[read.id, '/r', 'Read me', 'brief']]);
    assert.deepEqual(usage.memoriesAdded.map((m) => [m.id, m.lesson]), [[mine.id, 'Saved by Ada']]);
    assert.deepEqual(repos.workerUsage('bea').memoriesUsed.map((m) => m.how), ['recall']);
  });

  it('goes with the worker when it is deleted, and a lesson read with the lesson', async () => {
    const { db, repos } = await office();
    const read = await repos.memory.save('/r', { lesson: 'Read me' }, 'user');
    const other = await repos.memory.save('/r', { lesson: 'And me' }, 'user');
    repos.memory.recordUsage([read.id, other.id], 'ada', 'ada', 'recall');
    repos.memory.recordUsage([read.id], 'bea', 'bea', 'recall');
    repos.recordWorkerToolkitUse('ada', 'skill', 'create-pr');
    repos.recordWorkerToolkitUse('bea', 'skill', 'create-pr');

    repos.memory.delete(other.id);
    assert.deepEqual(repos.workerUsage('ada').memoriesUsed.map((m) => m.id), [read.id]);

    db.prepare("DELETE FROM agents WHERE id = 'ada'").run();
    assert.deepEqual(repos.workerUsage('ada'), { toolkit: [], memoriesUsed: [], memoriesAdded: [] });
    assert.equal(repos.workerUsage('bea').toolkit.length, 1);
    assert.equal(repos.workerUsage('bea').memoriesUsed.length, 1);
  });
});

describe("a worker's saved slash commands", () => {
  it('reads back what was saved, and an empty list for a worker never told', () => {
    const db = openDb(':memory:');
    db.prepare(
      `INSERT INTO agents (id, ticket_key, name, desk_index, status, repo_path, worktree_path, branch, created_at)
       VALUES ('a', 'ASK-1', 'Ada', 0, 'idle', '', '/tmp/w', '', '2026-10-26T00:00:00.000Z')`,
    ).run();
    const repos = new Repositories(db);
    assert.deepEqual(repos.getAgent('a')?.commands, []);

    const commands = [
      { name: 'review', description: 'Review the diff', hint: null },
      { name: 'loop', description: 'Run on an interval', hint: '[interval] <prompt>' },
    ];
    repos.updateAgent('a', { commands });
    assert.deepEqual(repos.getAgent('a')?.commands, commands);

    db.prepare("UPDATE agents SET commands = 'not json' WHERE id = 'a'").run();
    assert.deepEqual(repos.getAgent('a')?.commands, []);
  });
});

describe("the standup's work, by repo", () => {
  function office() {
    const db = openDb(':memory:');
    const hire = (id: string, ticket: string, repo: string, status: string, created: string): void => {
      db.prepare(
        `INSERT INTO agents (id, ticket_key, ticket_summary, name, desk_index, status, repo_path, worktree_path, branch, created_at)
         VALUES (?, ?, 'Doing it', ?, 0, ?, ?, '/tmp/w', 'b', ?)`,
      ).run(id, ticket, id, status, repo, created);
    };
    return { repos: new Repositories(db), hire };
  }

  it('tags finished work with the repo of the worker that did it, the latest when several did, and none when no worker is on record', () => {
    const { repos, hire } = office();
    hire('first', 'k-1', '/code/old', 'done', '2026-10-17T00:00:01.000Z');
    hire('second', 'k-1', '/code/web', 'done', '2026-10-17T00:00:02.000Z');
    hire('ask', 'k-2', '', 'done', '2026-10-17T00:00:03.000Z');
    for (const key of ['k-1', 'k-2', 'k-3']) repos.addDone({ ticketKey: key, title: key, points: 0, prUrl: null, doneAt: '2026-10-17T05:00:00.000Z' });

    const done = repos.getStandupData('2026-10-17T00:00:00.000Z').done;
    assert.deepEqual(done.map((d) => [d.ticketKey, d.repoPath]).sort(), [['k-1', '/code/web'], ['k-2', null], ['k-3', null]]);
  });

  it('tags finished work with the worker hired before it was done, not one hired on the same ticket afterwards', () => {
    const { repos, hire } = office();
    hire('ada', 'ASK-1', '/code/web', 'done', '2026-10-17T00:00:01.000Z');
    repos.addDone({ ticketKey: 'ASK-1', title: 'ASK-1', points: 0, prUrl: null, doneAt: '2026-10-17T05:00:00.000Z' });
    hire('bo', 'ASK-1', '/code/mobile', 'working', '2026-10-17T06:00:00.000Z');

    assert.deepEqual(repos.getStandupData('2026-10-17T00:00:00.000Z').done.map((d) => d.repoPath), ['/code/web']);
  });

  it('tags work in progress with its worker’s repo', () => {
    const { repos, hire } = office();
    hire('ada', 'k-4', '/code/web', 'working', '2026-10-17T00:00:01.000Z');
    hire('bo', 'k-5', '', 'review', '2026-10-17T00:00:02.000Z');

    assert.deepEqual(repos.getStandupData('2026-10-17T00:00:00.000Z').inProgress.map((i) => [i.name, i.repoPath]), [['ada', '/code/web'], ['bo', null]]);
  });
});
