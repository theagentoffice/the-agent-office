import assert from 'node:assert/strict';
import test from 'node:test';
import { goalTag, type Goal, type GoalTask } from '@shared';
import { withGoal } from '../state/store.js';
import { goalLine, goalSteps, listedGoals, newRepoLines, savedAboutOpen, setAboutOpen, taskActionLabel, taskActions, taskMeta } from './goals.js';

const task = (n: number, state: GoalTask['state'], more: Partial<GoalTask> = {}): GoalTask => ({
  n, title: `Task ${n}`, repo: '/code/web', brief: 'Do it', after: [], size: null, state, reason: null, agentId: null, prUrl: null, ...more,
});
const goal = (state: Goal['state'], tasks: GoalTask[], id = 1): Goal => ({ id, title: 'Dark mode', state, tasks, warnings: [], newRepos: [], removed: false, createdAt: '', updatedAt: '' });

test('a goal reads as how far it got and how many tasks wait on the user', () => {
  assert.equal(goalLine(goal('running', [task(1, 'merged'), task(2, 'needs_you'), task(3, 'failed'), task(4, 'skipped')])), '2 of 4 finished · 2 need you');
  assert.equal(goalLine(goal('running', [task(1, 'working')])), '0 of 1 finished');
});

test('a goal offers the steps that fit its state', () => {
  assert.deepEqual(goalSteps(goal('proposed', [task(1, 'waiting')])), ['approve', 'discard']);
  // A changed plan with work under way is cancelled, not thrown away.
  assert.deepEqual(goalSteps(goal('proposed', [task(1, 'working')])), ['approve', 'cancel']);
  assert.deepEqual(goalSteps(goal('running', [])), ['pause', 'cancel']);
  assert.deepEqual(goalSteps(goal('paused', [])), ['resume', 'cancel']);
  // A finished or cancelled mission can be taken off the Missions tab, once.
  assert.deepEqual(goalSteps(goal('done', [])), ['remove']);
  assert.deepEqual(goalSteps(goal('cancelled', [])), ['remove']);
  assert.deepEqual(goalSteps({ ...goal('done', []), removed: true }), []);
  assert.deepEqual(goalSteps(goal('discarded', [])), []);
});

test('the Missions tab lists every goal but those the user removed', () => {
  const goals = [goal('running', [], 3), { ...goal('done', [], 2), removed: true }, goal('cancelled', [], 1)];
  assert.deepEqual(listedGoals(goals).map((g) => g.id), [3, 1]);
});

test('a task offers Retry once it failed or its PR did not merge itself, and Skip until it is finished, while the goal is open', () => {
  const g = goal('running', []);
  assert.deepEqual(taskActions(g, task(1, 'failed')), { retry: true, review_passed: false, skip: true });
  assert.deepEqual(taskActions(g, task(1, 'needs_you', { prUrl: 'https://github.com/acme/web/pull/1' })), { retry: true, review_passed: false, skip: true });
  // A worker's own question is answered in its chat.
  assert.deepEqual(taskActions(g, task(1, 'needs_you')), { retry: false, review_passed: false, skip: true });
  assert.deepEqual(taskActions(g, task(1, 'working')), { retry: false, review_passed: false, skip: true });
  assert.deepEqual(taskActions(g, task(1, 'merged')), { retry: false, review_passed: false, skip: false });
  assert.deepEqual(taskActions(goal('cancelled', []), task(1, 'failed')), { retry: false, review_passed: false, skip: false });
  assert.deepEqual(taskActions(goal('paused', []), task(1, 'failed')), { retry: true, review_passed: false, skip: true });
  // A plan nobody approved yet, or a changed one waiting again, offers neither: a skip could finish it unapproved.
  assert.deepEqual(taskActions(goal('proposed', []), task(1, 'waiting')), { retry: false, review_passed: false, skip: false });
  assert.deepEqual(taskActions(goal('proposed', []), task(1, 'failed')), { retry: false, review_passed: false, skip: false });
  // The last task in a repo has no Skip while a task before it there has work for its PR to carry.
  const chain = goal('running', [task(1, 'working'), task(2, 'failed')]);
  assert.deepEqual(taskActions(chain, chain.tasks[1]!), { retry: true, review_passed: false, skip: false });
  assert.deepEqual(taskActions(chain, chain.tasks[0]!), { retry: false, review_passed: false, skip: true });
  const cleared = goal('running', [task(1, 'skipped'), task(2, 'failed')]);
  assert.deepEqual(taskActions(cleared, cleared.tasks[1]!), { retry: true, review_passed: false, skip: true });
  // A task whose review stalled or stopped can be reviewed again, or counted as reviewed (issue #92).
  assert.deepEqual(taskActions(g, task(1, 'needs_you', { reviewStuck: true })), { retry: true, review_passed: true, skip: true });
  assert.deepEqual(taskActions(goal('paused', []), task(1, 'needs_you', { reviewStuck: true })), { retry: true, review_passed: true, skip: true });
  assert.deepEqual(taskActions(goal('cancelled', []), task(1, 'needs_you', { reviewStuck: true })), { retry: false, review_passed: false, skip: false });
  // The last task in a repo whose review stalled has no Skip, but can still be counted as reviewed.
  const last = goal('running', [task(1, 'done'), task(2, 'needs_you', { reviewStuck: true })]);
  assert.deepEqual(taskActions(last, last.tasks[1]!), { retry: true, review_passed: true, skip: false });
  assert.equal(taskActionLabel(task(2, 'needs_you'), 'review_passed'), 'Count task 2, Task 2, as reviewed');
  assert.equal(taskActionLabel(task(2, 'failed'), 'retry'), 'Retry task 2, Task 2');
});

test('a task says its repo, size and what it still waits on', () => {
  const g = goal('running', [task(1, 'merged'), task(2, 'working'), task(3, 'waiting', { after: [1, 2], size: 'M' })]);
  // The last task in its repo opens the PR there.
  assert.equal(taskMeta(g, g.tasks[2]!), 'web · M · opens the PR · Waits on #2');
  assert.equal(taskMeta(g, g.tasks[1]!), 'web');
});

test('a worker on a goal is tagged with its goal and task number, and nobody else is', () => {
  const g = goal('running', [task(1, 'working', { agentId: 'a-ada' }), task(2, 'waiting')], 7);
  assert.equal(goalTag({ id: 'a-ada', goalId: 7 }, [g]), 'Mission: Dark mode · #1');
  assert.equal(goalTag({ id: 'a-bob', goalId: 7 }, [g]), null);
  assert.equal(goalTag({ id: 'a-ada' }, [g]), null);
});

test('a goal.updated replaces the goal it is about, puts a new one first, and drops a discarded one', () => {
  const one = goal('running', [], 1);
  const two = goal('proposed', [], 2);
  assert.deepEqual(withGoal([one], two).map((g) => g.id), [2, 1]);
  assert.equal(withGoal([two, one], { ...one, state: 'paused' })[1]!.state, 'paused');
  assert.deepEqual(withGoal([two, one], { ...two, state: 'discarded' }).map((g) => g.id), [1]);
});

test("What's a mission? starts open, and stays as the user leaves it, across a reload", () => {
  const m = new Map<string, string>();
  const storage = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
  assert.equal(savedAboutOpen(storage), true, 'open in a browser that never closed it');
  setAboutOpen(false, storage);
  assert.equal(savedAboutOpen(storage), false);
  setAboutOpen(true, storage);
  assert.equal(savedAboutOpen(storage), true);
  // A browser that refuses storage: open, as at first.
  const blocked = {
    getItem: (): string | null => {
      throw new Error('blocked');
    },
    setItem: (): void => {
      throw new Error('blocked');
    },
  };
  setAboutOpen(false, blocked);
  assert.equal(savedAboutOpen(blocked), true);
});

test('a plan waiting for approval says which repos approving makes, and where; once approved it no longer does', () => {
  const plan = { ...goal('proposed', [task(1, 'waiting', { repo: '/code/sitekit-api' })]), newRepos: [{ github: 'acme/sitekit-api', path: '/code/sitekit-api' }] };
  assert.deepEqual(newRepoLines(plan), ['sitekit-api: private on GitHub under acme, and on this Mac']);
  assert.deepEqual(newRepoLines({ ...plan, state: 'running' }), []);
  assert.deepEqual(newRepoLines(goal('proposed', [task(1, 'waiting')])), []);
});
