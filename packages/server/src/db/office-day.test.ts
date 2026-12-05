import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { EventBus } from '../bus.js';
import { DEFAULT_LOOK } from '../protocol.js';
import { emitTracking, recordMoment } from '../tracking/emit.js';
import { openDb } from './index.js';
import { Repositories } from './repositories.js';

const DAY = { from: '2026-10-14T07:00:00.000Z', to: '2026-10-15T07:00:00.000Z' };

/** An office whose day record began long before the test day, unless a test moves it. */
function office(): { repos: Repositories; began: string | null; hire: (id: string, name: string, at: string, more?: { ticket?: string; pam?: boolean; look?: object }) => void } {
  const db = openDb(':memory:');
  const repos = new Repositories(db);
  const began = repos.getMeta('office_events_since');
  repos.setMeta('office_events_since', '2026-01-01T00:00:00.000Z');
  const hire = (id: string, name: string, at: string, more: { ticket?: string; pam?: boolean; look?: object } = {}): void => {
    db.prepare(
      `INSERT INTO agents (id, ticket_key, name, desk_index, status, repo_path, worktree_path, branch, created_at, look, built_in_pam)
       VALUES (?, ?, ?, 0, 'working', '/tmp/r', '/tmp/w', 'b', ?, ?, ?)`,
    ).run(id, more.ticket ?? '', name, at, more.look ? JSON.stringify(more.look) : null, more.pam ? 1 : 0);
  };
  return { repos, began, hire };
}

describe('the office’s day record', () => {
  it('keeps who and when, oldest first, with the workers’ names and looks', () => {
    const { repos, hire } = office();
    hire('a-ada', 'Ada', '2026-10-14T15:00:00.000Z', { look: { ...DEFAULT_LOOK, hair: 'bun' } });
    repos.addOfficeEvent('pr', 'a-ada', 'Ada', '2026-10-14T18:00:00.000Z');
    repos.addOfficeEvent('hire', 'a-ada', 'Ada', '2026-10-14T15:00:00.000Z');
    repos.addOfficeEvent('done', 'a-ada', 'Ada', '2026-10-14T19:00:00.000Z');
    // Outside the day, either side.
    repos.addOfficeEvent('pr', 'a-ada', 'Ada', '2026-10-13T18:00:00.000Z');
    repos.addOfficeEvent('pr', 'a-ada', 'Ada', DAY.to);

    const day = repos.getOfficeDay(DAY.from, DAY.to, false);
    assert.deepEqual(
      day.events.map((e) => [e.kind, e.workerId, e.at]),
      [
        ['hire', 'a-ada', '2026-10-14T15:00:00.000Z'],
        ['pr', 'a-ada', '2026-10-14T18:00:00.000Z'],
        ['done', 'a-ada', '2026-10-14T19:00:00.000Z'],
      ],
    );
    assert.deepEqual(day.workers, [{ id: 'a-ada', name: 'Ada', look: { ...DEFAULT_LOOK, hair: 'bun' } }]);
  });

  it('gives ticket titles only when asked for, from the done table', () => {
    const { repos, hire } = office();
    hire('a-bo', 'Bo', '2026-10-14T15:00:00.000Z', { ticket: 'jira:PAY-1' });
    repos.addDone({ ticketKey: 'jira:PAY-1', title: 'Add dark mode', points: 1, prUrl: null, doneAt: '2026-10-14T19:00:00.000Z' });
    repos.addOfficeEvent('done', 'a-bo', 'Bo', '2026-10-14T19:00:00.000Z');
    repos.addOfficeEvent('pr', 'a-bo', 'Bo', '2026-10-14T18:00:00.000Z');

    const without = repos.getOfficeDay(DAY.from, DAY.to, false);
    assert.equal(JSON.stringify(without).includes('dark mode'), false);
    const withTitles = repos.getOfficeDay(DAY.from, DAY.to, true);
    assert.deepEqual(withTitles.events.map((e) => e.title), [undefined, 'Add dark mode']);
  });

  it('falls back to hire and finished-ticket times for days before the record began', () => {
    const { repos, hire } = office();
    repos.setMeta('office_events_since', '2026-10-14T20:00:00.000Z');
    hire('a-cy', 'Cy', '2026-10-14T16:00:00.000Z', { ticket: 'jira:PAY-2' });
    hire('a-pam', 'Pam', '2026-10-14T08:00:00.000Z', { pam: true });
    repos.addDone({ ticketKey: 'jira:PAY-2', title: 'Fix login', points: 1, prUrl: null, doneAt: '2026-10-14T17:00:00.000Z' });
    // A ticket no worker is left for still counts.
    repos.addDone({ ticketKey: 'jira:PAY-3', title: 'Old', points: 1, prUrl: null, doneAt: '2026-10-14T17:30:00.000Z' });
    // After the record began, only the record counts: this is in it, the done row below isn't added twice.
    repos.addOfficeEvent('done', 'a-cy', 'Cy', '2026-10-14T21:00:00.000Z');
    repos.addDone({ ticketKey: 'jira:PAY-4', title: 'New', points: 1, prUrl: null, doneAt: '2026-10-14T21:00:00.000Z' });

    const day = repos.getOfficeDay(DAY.from, DAY.to, false);
    assert.deepEqual(
      day.events.map((e) => [e.kind, e.workerId, e.at]),
      [
        ['hire', 'a-cy', '2026-10-14T16:00:00.000Z'],
        ['done', 'a-cy', '2026-10-14T17:00:00.000Z'],
        ['done', null, '2026-10-14T17:30:00.000Z'],
        ['done', 'a-cy', '2026-10-14T21:00:00.000Z'],
      ],
    );
    assert.deepEqual(day.workers.map((w) => w.name), ['Cy']);
  });

  it('gives a ticket finished with a PR a PR moment too, just before it, for days before the record began', () => {
    const { repos, hire } = office();
    repos.setMeta('office_events_since', '2026-10-14T20:00:00.000Z');
    hire('a-di', 'Di', '2026-10-14T16:00:00.000Z', { ticket: 'jira:PAY-5' });
    repos.addDone({ ticketKey: 'jira:PAY-5', title: 'Add export', points: 1, prUrl: 'https://github.com/o/r/pull/5', doneAt: '2026-10-14T17:00:00.000Z' });
    // No PR, no PR moment.
    repos.addDone({ ticketKey: 'jira:PAY-6', title: 'Spike', points: 1, prUrl: null, doneAt: '2026-10-14T18:00:00.000Z' });
    // After the record began, the record's own PR moment is the only one.
    repos.addOfficeEvent('pr', 'a-di', 'Di', '2026-10-14T20:30:00.000Z');
    repos.addOfficeEvent('done', 'a-di', 'Di', '2026-10-14T21:00:00.000Z');
    repos.addDone({ ticketKey: 'jira:PAY-7', title: 'New', points: 1, prUrl: 'https://github.com/o/r/pull/7', doneAt: '2026-10-14T21:00:00.000Z' });

    const day = repos.getOfficeDay(DAY.from, DAY.to, false);
    assert.deepEqual(
      day.events.map((e) => [e.kind, e.workerId, e.at]),
      [
        ['hire', 'a-di', '2026-10-14T16:00:00.000Z'],
        ['pr', 'a-di', '2026-10-14T17:00:00.000Z'],
        ['done', 'a-di', '2026-10-14T17:00:00.000Z'],
        ['done', null, '2026-10-14T18:00:00.000Z'],
        ['pr', 'a-di', '2026-10-14T20:30:00.000Z'],
        ['done', 'a-di', '2026-10-14T21:00:00.000Z'],
      ],
    );
  });

  it('starts the record when the table is made, so a new office has no fallback to make up', () => {
    const since = office().began;
    assert.ok(since && Math.abs(Date.parse(since) - Date.now()) < 60_000, String(since));
  });
});

describe('emitTracking', () => {
  it('records hires, approvals, permission answers, PRs and finished work as moments, and nothing else', () => {
    const { repos, hire } = office();
    hire('a-di', 'Di', new Date().toISOString());
    const bus = new EventBus();
    for (const name of ['worker_hired', 'plan_approved', 'permission_answered', 'pr_opened', 'work_completed', 'message_sent', 'worker_fired', 'rehire'] as const) {
      emitTracking(bus, repos, { name, workerId: 'a-di' });
    }
    recordMoment(repos, 'question', 'a-di');
    const day = repos.getOfficeDay(new Date(Date.now() - 60_000).toISOString(), new Date(Date.now() + 60_000).toISOString(), false);
    assert.deepEqual(day.events.map((e) => e.kind), ['hire', 'approval', 'approval', 'pr', 'done', 'hire', 'question']);
    assert.deepEqual(new Set(day.events.map((e) => e.workerName)), new Set(['Di']));
  });

  it('leaves Pam out of the day', () => {
    const { repos, hire } = office();
    hire('a-pam', 'Pam', new Date().toISOString(), { pam: true });
    recordMoment(repos, 'approval', 'a-pam');
    const day = repos.getOfficeDay(new Date(Date.now() - 60_000).toISOString(), new Date(Date.now() + 60_000).toISOString(), false);
    assert.deepEqual(day.events, []);
  });
});
