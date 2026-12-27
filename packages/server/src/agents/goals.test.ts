import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { EventBus } from '../bus.js';
import { openDb, Repositories } from '../db/index.js';
import type { Agent, AgentStatus, Goal } from '../protocol.js';
import { describeGoal, findLoop, GoalError, GoalRunner, readPlan, taskBrief, type GoalOffice, type Plan, type QueuedHire } from './goals.js';

const tick = () => new Promise((r) => setTimeout(r, 5));

/** A task for readPlan, in Pam's words. */
const task = (title: string, after: number[] = [], repo = 'web') => ({ title, repo, brief: `Do ${title}`, after, size: 'M' });

/**
 * A runner over a real database, with a stand-in office: each hire seats a
 * worker at once, or queues it while `full` until `free` seats it as the
 * office's queue does, and Pam's chat is a list. As the office's hire path
 * does, it asks `stillWanted` just before it starts the worker.
 */
function office(opts: { maxRunning?: number } = {}) {
  const repos = new Repositories(openDb(':memory:'));
  const bus = new EventBus();
  const workers = new Map<string, Agent>();
  const hired: string[] = [];
  const told: string[] = [];
  const resumed: string[] = [];
  const rechecked: string[] = [];
  const released: string[] = [];
  const reviewRetried: string[] = [];
  const passed: string[] = [];
  const queued: Array<{ goalId: number; seat: () => Agent; hire: QueuedHire }> = [];
  const unqueued: number[] = [];
  const events: Goal[] = [];
  bus.subscribe((e) => {
    if (e.type === 'goal.updated') events.push(e.goal);
  });
  let full = false;
  let refuse: string | null = null;
  const seat = (goal: Goal, n: number): Agent => {
    const agent = { id: `a-${goal.id}-${n}`, name: `Worker ${n}`, goalId: goal.id, status: 'working', prUrl: null, bubble: '', lastError: null } as unknown as Agent;
    workers.set(agent.id, agent);
    hired.push(`#${n}`);
    return agent;
  };
  const fake: GoalOffice = {
    hire: async (goal, t, hire) => {
      if (refuse) throw new Error(refuse);
      if (full) {
        queued.push({ goalId: goal.id, seat: () => seat(goal, t.n), hire });
        return 'queued';
      }
      if (!hire.stillWanted()) return 'withdrawn';
      return seat(goal, t.n);
    },
    unqueue: (goalId) => {
      unqueued.push(goalId);
      for (const q of queued.filter((q) => q.goalId === goalId)) {
        queued.splice(queued.indexOf(q), 1);
        q.hire.onDropped(null);
      }
    },
    release: (id) => {
      released.push(id);
      workers.delete(id);
    },
    worker: (id) => workers.get(id) ?? null,
    tellPam: (text) => told.push(text),
    resume: async (id) => void resumed.push(id),
    recheckPr: (id) => void rechecked.push(id),
    // A fresh reviewer takes the work, as the office's review path does.
    retryReview: async (id) => {
      reviewRetried.push(id);
      set(id, 'in_review');
    },
    // A passed review: a task with no PR of its own is done, and the last in its repo goes back to work to open one.
    passReview: async (id) => {
      passed.push(id);
      if (!runner.taskDone(workers.get(id)!)) set(id, 'working');
    },
  };
  const runner = new GoalRunner(repos, bus, fake, () => ({ maxTasks: 6, maxRunning: opts.maxRunning ?? 2 }), 0);
  /** A worker's status changes, with its PR when given, as the office reports it. */
  const set = (id: string, status: AgentStatus, more: Partial<Agent> = {}) => {
    const agent = Object.assign(workers.get(id)!, { status, ...more });
    runner.onWorker(agent);
  };
  const propose = (plan: Plan, warnings: string[] = []) => runner.propose(plan, plan.tasks.map((t) => `/code/${t.repo}`), warnings);
  const states = (id: number) => repos.getGoal(id)!.tasks.map((t) => `#${t.n} ${t.state}`);
  /** A desk frees: the first hire at the door is asked if it is still wanted, then seated, or it fails with `fail`. */
  const free = (fail?: string) => {
    const q = queued.shift()!;
    if (!q.hire.stillWanted()) return q.hire.onDropped(null);
    if (fail) return q.hire.onDropped(fail);
    q.hire.onHired(q.seat());
  };
  /**
   * Holds the hires of task `n` until `finish`, as a slow hire is under way:
   * before the worker is started, then it is asked if still wanted and lands
   * or fails; or, `started`, after, with the worker already briefed.
   */
  const holdHire = (n: number, started = false) => {
    let finish!: (fail?: string) => void;
    const held = new Promise<string | undefined>((resolve) => (finish = resolve));
    const hire = fake.hire;
    fake.hire = async (g, t, q) => {
      if (t.n !== n) return hire(g, t, q);
      if (started) {
        const agent = await hire(g, t, q);
        await held;
        return agent;
      }
      const fail = await held;
      if (fail) throw new Error(fail);
      return hire(g, t, q);
    };
    return (fail?: string) => finish(fail);
  };
  return { repos, bus, runner, workers, hired, told, resumed, rechecked, released, reviewRetried, passed, queued, unqueued, events, set, propose, states, fake, free, holdHire, full: (on: boolean) => (full = on), refuse: (why: string | null) => (refuse = why) };
}

describe('readPlan: what propose_plan refuses (issue #72)', () => {
  it('refuses a loop, a 7th task, and tasks that wait on themselves or on one not in the plan', () => {
    assert.throws(() => readPlan({ title: 'Loop', tasks: [task('A', [3]), task('B', [1]), task('C', [2])] }, 6), /Tasks #1, #2 and #3 wait on each other in a loop/);
    assert.throws(() => readPlan({ title: 'Big', tasks: [1, 2, 3, 4, 5, 6, 7].map((n) => task(`T${n}`)) }, 6), /at most 6 tasks, and this plan has 7/);
    assert.throws(() => readPlan({ title: 'Self', tasks: [task('A', [1])] }, 6), /#1 waits on itself/);
    assert.throws(() => readPlan({ title: 'Gone', tasks: [task('A', [4])] }, 6), /#1 waits on #4, which is not in the plan/);
    assert.throws(() => readPlan({ title: '', tasks: [task('A')] }, 6), /Give the mission a title/);
    assert.throws(() => readPlan({ title: 'None', tasks: [] }, 6), /List the tasks/);
    assert.throws(() => readPlan({ title: 'No repo', tasks: [{ title: 'A', brief: 'x' }] }, 6), /#1 needs a repo/);
    assert.throws(() => readPlan({ title: 'Size', tasks: [{ ...task('A'), size: 'XL' }] }, 6), /#1 needs a rough size: S, M or L/);
    // The card shows every task's rough size, so a task without one is refused too.
    assert.throws(() => readPlan({ title: 'Size', tasks: [task('A'), { ...task('B'), size: undefined }] }, 6), /#2 needs a rough size: S, M or L/);
  });

  it('takes six tasks that wait on each other in a line, with their sizes', () => {
    const plan = readPlan({ title: '  Dark   mode ', tasks: [{ ...task('A'), size: 'S' }, { ...task('B', [1, 1]), size: 'l' }, task('C', [2]), task('D', [3]), task('E', [4]), task('F', [5, 1])] }, 6);
    assert.equal(plan.title, 'Dark mode');
    assert.deepEqual(plan.tasks.map((t) => [t.after, t.size]), [[[], 'S'], [[1], 'L'], [[2], 'M'], [[3], 'M'], [[4], 'M'], [[1, 5], 'M']]);
    assert.equal(findLoop(plan.tasks), null);
  });

  it('refuses a task that waits on a later one in its own repo, as tasks there run in number order', () => {
    // Both in web, so #2 runs after #1: #1 waiting on #2 could never start.
    assert.throws(() => readPlan({ title: 'Back', tasks: [task('A', [2]), task('B')] }, 6), /^GoalError: Tasks #1 and #2 wait on each other in a loop, so none of them could start\. Tasks in one repo run in number order, so a task can't wait on a later-numbered one in its own repo\.$/);
    // The same through another repo: web's #1 waits on api's #2, which waits on web's #3, after #1.
    assert.throws(() => readPlan({ title: 'Round', tasks: [task('A', [2]), task('B', [3], 'api'), task('C')] }, 6), /Tasks #1, #2 and #3 wait on each other in a loop/);
    // Waiting on a later task in another repo is fine, and so is naming an earlier one in its own.
    assert.equal(findLoop(readPlan({ title: 'Fine', tasks: [task('A', [2]), task('B', [], 'api'), task('C', [1])] }, 6).tasks), null);
  });

  it('reads the repos a plan makes, each with a name GitHub takes and a task to work in it', () => {
    const plan = readPlan({ title: 'API', tasks: [task('Start', [], 'sitekit-api')], new_repos: [{ name: ' sitekit-api ', owner: 'acme-labs' }] }, 6);
    assert.deepEqual(plan.newRepos, [{ name: 'sitekit-api', owner: 'acme-labs' }]);
    assert.deepEqual(readPlan({ title: 'Old', tasks: [task('A')] }, 6).newRepos, []);
    const refused = (newRepos: unknown) => () => readPlan({ title: 'API', tasks: [task('Start', [], 'sitekit-api')], new_repos: newRepos }, 6);
    assert.throws(refused('sitekit-api'), /new_repos must be a list of repos to make/);
    assert.throws(refused([{}]), /Each new repo needs a name, such as sitekit-api/);
    assert.throws(refused([{ name: 'site kit' }]), /GitHub won't take site kit as a repo's name/);
    assert.throws(refused([{ name: 'sitekit-api', owner: 'acme labs' }]), /acme labs isn't a GitHub account or organisation name/);
    assert.throws(refused([{ name: 'sitekit-api' }, { name: 'SITEKIT-API' }]), /New repo SITEKIT-API is listed twice/);
    assert.throws(refused([{ name: 'sitekit-api' }, { name: 'docs' }]), /New repo docs has no task\. Name it as a task's repo, or leave it out of new_repos\./);
  });
});

describe('GoalRunner', () => {
  it("runs a repo's tasks one after another and other repos' at once, each repo ending in one PR, and finishes the goal with the last merge", async () => {
    const o = office();
    // web runs 1, 2 and then 4, which also waits on api's 3.
    const goal = o.propose(readPlan({ title: 'Dark mode', tasks: [task('Tokens'), task('Settings'), task('API', [], 'api'), task('Docs', [3])] }, 6));
    await tick();
    assert.deepEqual(o.hired, [], 'nothing starts before the user approves');
    o.runner.approve(goal.id);
    await tick();
    assert.deepEqual(o.hired, ['#1', '#3'], 'the first task in each repo');
    assert.deepEqual(o.states(goal.id), ['#1 working', '#2 waiting', '#3 working', '#4 waiting']);
    const w = (n: number) => o.workers.get(`a-${goal.id}-${n}`)!;
    // Only the last task in a repo has a PR, and only that one merges itself.
    assert.deepEqual([w(1), w(3)].map((a) => [o.runner.endsWithoutPr(a), o.runner.autoMerges(a)]), [[true, false], [false, true]]);

    // #1 is done, with no PR: #2 starts on top of it, with nobody asked.
    assert.equal(o.runner.taskDone(w(1)), true);
    await tick();
    assert.deepEqual(o.hired, ['#1', '#3', '#2']);
    assert.equal(o.runner.taskDone(w(3)), false, "api's one task opens its PR instead");
    o.set(`a-${goal.id}-3`, 'review', { prUrl: 'https://github.com/acme/api/pull/3' });
    o.set(`a-${goal.id}-3`, 'pr_merged');
    await tick();
    assert.deepEqual(o.hired, ['#1', '#3', '#2'], '#4 still waits on #2, before it in web');
    o.runner.taskDone(w(2));
    await tick();
    assert.deepEqual(o.hired, ['#1', '#3', '#2', '#4']);
    assert.equal(o.runner.autoMerges(w(4)), true, "web's last task opens web's one PR");
    o.set(`a-${goal.id}-4`, 'pr_merged', { prUrl: 'https://github.com/acme/web/pull/4' });
    await tick();
    assert.deepEqual(o.states(goal.id), ['#1 done', '#2 done', '#3 merged', '#4 merged']);
    assert.equal(o.repos.getGoal(goal.id)!.state, 'done');
    assert.equal(o.told.length, 1);
    assert.match(o.told[0]!, /\*\*Mission: Dark mode\*\*\n- Done: all 4 tasks are finished\./);
    assert.ok(o.events.every((g) => g.id === goal.id), 'every change went out as goal.updated');
  });

  it('keeps the last task in a repo from being skipped while a task before it there has work for its PR, and lets it go once they are all skipped', async () => {
    const o = office();
    const goal = o.propose(readPlan({ title: 'Chain', tasks: [task('A'), task('B')] }, 6));
    o.runner.approve(goal.id);
    await tick();
    await assert.rejects(o.runner.taskAction(goal.id, 2, 'skip'), /^GoalError: Task #2 is the last in web: its PR carries the work of the tasks before it there\. Retry it, or cancel the mission\.$/);
    await o.runner.taskAction(goal.id, 1, 'skip');
    await tick();
    assert.deepEqual(o.states(goal.id), ['#1 skipped', '#2 working'], 'with #1 skipped, #2 starts');
    await o.runner.taskAction(goal.id, 2, 'skip');
    assert.equal(o.repos.getGoal(goal.id)!.state, 'done');
  });

  it("runs a repo's tasks in number order, even while the first of them waits on another repo", async () => {
    const o = office();
    // #1 waits on api's #3, and web's #2 waits behind #1 rather than jumping ahead of it.
    const goal = o.propose(readPlan({ title: 'Order', tasks: [task('A', [3]), task('B'), task('C', [], 'api')] }, 6));
    o.runner.approve(goal.id);
    await tick();
    assert.deepEqual(o.states(goal.id), ['#1 waiting', '#2 waiting', '#3 working']);
    const w = (n: number) => o.workers.get(`a-${goal.id}-${n}`)!;
    o.set(`a-${goal.id}-3`, 'pr_merged', { prUrl: 'https://github.com/acme/api/pull/3' });
    await tick();
    assert.deepEqual(o.states(goal.id), ['#1 working', '#2 waiting', '#3 merged']);
    assert.equal(o.runner.endsWithoutPr(w(1)), true, '#1 is not the last in web');
    o.runner.taskDone(w(1));
    await tick();
    assert.deepEqual(o.hired, ['#3', '#1', '#2']);
    assert.equal(o.runner.autoMerges(w(2)), true, "#2, the highest number in web, opens web's PR");
  });

  it('keeps a changed plan from putting a task before one that has started in the same repo', async () => {
    const o = office();
    // #1 in api waits on docs' #3, so web's #2 starts at once.
    const goal = o.propose(readPlan({ title: 'Order', tasks: [task('A', [3], 'api'), task('B'), task('C', [], 'docs')] }, 6));
    o.runner.approve(goal.id);
    await tick();
    assert.deepEqual(o.states(goal.id), ['#1 waiting', '#2 working', '#3 working']);
    const changed = (tasks: Array<{ repo: string }>) => o.runner.update(goal.id, readPlan({ title: 'Order', tasks }, 6), tasks.map((t) => `/code/${t.repo}`), []);
    // Moved into web, #1 would run before #2, which has started.
    assert.throws(() => changed([task('A', [3]), task('B'), task('C', [], 'docs')]), /^GoalError: Task #1 would run before #2 in web, which has started\. Number it after #2\.$/);
    assert.equal(changed([task('A', [3], 'api'), task('B'), task('C', [], 'docs'), task('D', [3])]).state, 'proposed');
  });

  it('lists a new repo while its plan waits, tells its first worker it has only a README, and starts nothing until it is made', () => {
    const o = office();
    const plan = readPlan({ title: 'API', tasks: [task('Start', [], 'sitekit-api'), task('More', [], 'sitekit-api')], new_repos: [{ name: 'sitekit-api' }] }, 6);
    const goal = o.runner.propose(plan, ['/code/sitekit-api', '/code/sitekit-api'], [], [{ github: 'acme/sitekit-api', path: '/code/sitekit-api' }]);
    assert.match(describeGoal(goal, false), /New repo: acme\/sitekit-api, made private on GitHub and at \/code\/sitekit-api when the user approves\./);
    assert.match(taskBrief(goal, goal.tasks[0]!), /sitekit-api is new, made for this mission: it has only a README so far\./);
    assert.doesNotMatch(taskBrief(goal, goal.tasks[1]!), /only a README/);
    assert.throws(() => o.runner.approve(goal.id), /^GoalError: Mission \d+'s new repo acme\/sitekit-api isn't made yet, so nothing can start\.$/);
    assert.equal(o.repos.getGoal(goal.id)!.state, 'proposed');
    assert.deepEqual(o.hired, []);
  });

  it('puts a task in the queue when every desk is taken, and on its worker once a desk frees', async () => {
    const o = office();
    const goal = o.propose(readPlan({ title: 'Queue', tasks: [task('A')] }, 6));
    o.full(true);
    o.runner.approve(goal.id);
    await tick();
    assert.deepEqual(o.states(goal.id), ['#1 queued']);
    o.free();
    assert.deepEqual(o.states(goal.id), ['#1 working']);
    assert.equal(o.repos.getGoal(goal.id)!.tasks[0]!.agentId, `a-${goal.id}-1`);
  });

  it('takes a queued hire back when its goal is paused, cancelled or changed, and hires again on resume', async () => {
    for (const step of ['pause', 'cancel', 'update'] as const) {
      const o = office();
      const goal = o.propose(readPlan({ title: 'Wait', tasks: [task('A')] }, 6));
      o.full(true);
      o.runner.approve(goal.id);
      await tick();
      if (step === 'pause') o.runner.pause(goal.id);
      if (step === 'cancel') o.runner.cancel(goal.id);
      if (step === 'update') o.runner.update(goal.id, readPlan({ title: 'Wait', tasks: [task('A'), task('B')] }, 6), ['/code/web', '/code/web'], []);
      assert.deepEqual(o.unqueued, [goal.id], step);
      assert.deepEqual(o.queued, [], `${step}: nobody waits at the door for it`);
      assert.equal(o.states(goal.id)[0], '#1 waiting', step);
      assert.deepEqual(o.hired, [], step);
    }
    // Resumed, it queues afresh and is seated once a desk frees.
    const o = office();
    const goal = o.propose(readPlan({ title: 'Back', tasks: [task('A')] }, 6));
    o.full(true);
    o.runner.approve(goal.id);
    await tick();
    o.runner.pause(goal.id);
    o.runner.resume(goal.id);
    await tick();
    assert.deepEqual(o.states(goal.id), ['#1 queued']);
    o.free();
    assert.deepEqual([o.hired, o.states(goal.id)], [['#1'], ['#1 working']]);
  });

  it('seats nobody for a queued task its goal no longer wants when a desk frees, as when the hire outlived a pause', async () => {
    const o = office();
    const goal = o.propose(readPlan({ title: 'Late', tasks: [task('A')] }, 6));
    o.full(true);
    o.runner.approve(goal.id);
    await tick();
    // Paused straight in the database, as if the office's queue had not been told.
    o.repos.saveGoal({ ...o.repos.getGoal(goal.id)!, state: 'paused' });
    o.free();
    assert.deepEqual(o.hired, []);
    assert.deepEqual(o.states(goal.id), ['#1 waiting']);
  });

  it('fails a queued task whose hire failed once a desk freed, and tells Pam why', async () => {
    const o = office();
    const goal = o.propose(readPlan({ title: 'Door', tasks: [task('A')] }, 6));
    o.full(true);
    o.runner.approve(goal.id);
    await tick();
    o.free('Claude Code is not logged in.');
    const [t] = o.repos.getGoal(goal.id)!.tasks;
    assert.deepEqual([t!.state, t!.reason], ['failed', 'No worker could be hired: Claude Code is not logged in.']);
    await tick();
    assert.match(o.told[0]!, /#1 A failed\. No worker could be hired: Claude Code is not logged in\./);
  });

  it('tells Pam once, in one message, what happened together, and nothing more while it stays so', async () => {
    const o = office();
    const goal = o.propose(readPlan({ title: 'Billing', tasks: [task('API', [], 'api'), task('Web')] }, 6));
    o.runner.approve(goal.id);
    await tick();
    o.set(`a-${goal.id}-1`, 'needs_you', { bubble: 'Which currency?' });
    o.set(`a-${goal.id}-2`, 'error', { lastError: 'The CLI crashed' });
    // A poll that changes nothing says nothing again.
    o.runner.onWorker(o.workers.get(`a-${goal.id}-1`)!);
    await tick();
    assert.equal(o.told.length, 1);
    assert.equal(o.told[0], '**Mission: Billing**\n- #1 API: Worker 1 needs you: Which currency?\n- #2 Web: Worker 2 hit an error: The CLI crashed\n\nThe Missions tab has the details.');
    assert.deepEqual(o.states(goal.id), ['#1 needs_you', '#2 failed']);
    // Answered, the task is back at work, and Pam hears nothing of it.
    o.set(`a-${goal.id}-1`, 'working');
    await tick();
    assert.deepEqual(o.states(goal.id), ['#1 working', '#2 failed']);
    assert.equal(o.told.length, 1);
  });

  it('holds a task whose merge was refused at Needs you with the reason, tells Pam once, and counts a merge by hand the same', async () => {
    const o = office();
    const goal = o.propose(readPlan({ title: 'Merge', tasks: [task('A'), task('B', [1], 'api')] }, 6));
    o.runner.approve(goal.id);
    await tick();
    const id = `a-${goal.id}-1`;
    o.set(id, 'review', { prUrl: 'https://github.com/acme/web/pull/1' });
    const why = 'Checks passed, but a person needs to merge: a person requested changes.';
    o.runner.mergeRefused(o.workers.get(id)!, why);
    o.runner.mergeRefused(o.workers.get(id)!, why);
    // The watcher's next poll sees the same resting PR, which stays held.
    o.runner.onWorker(o.workers.get(id)!);
    await tick();
    const held = o.repos.getGoal(goal.id)!.tasks[0]!;
    assert.deepEqual([held.state, held.reason], ['needs_you', `Its PR didn't merge itself. ${why}`]);
    assert.equal(o.told.length, 1);
    // The user merged it on GitHub: the watcher sees it merged, and #2 starts.
    o.set(id, 'pr_merged');
    await tick();
    assert.deepEqual(o.states(goal.id), ['#1 merged', '#2 working']);
  });

  it('runs at most two goals at once, and lets a third start once one finishes', async () => {
    const o = office();
    const [a, b, c] = ['A', 'B', 'C'].map((t) => o.propose(readPlan({ title: t, tasks: [task(t)] }, 6)));
    o.runner.approve(a!.id);
    o.runner.approve(b!.id);
    assert.throws(() => o.runner.approve(c!.id), /at most 2 missions at once, and "B" and "A" are still going/);
    o.runner.cancel(a!.id);
    assert.equal(o.runner.approve(c!.id).state, 'running');
  });

  it('keeps a started task as it was when the plan changes, and has the changed plan approved again', async () => {
    const o = office();
    const goal = o.propose(readPlan({ title: 'Change', tasks: [task('A'), task('B', [1])] }, 6));
    o.runner.approve(goal.id);
    await tick();
    const changed = (tasks: unknown[]) => o.runner.update(goal.id, readPlan({ title: 'Change', tasks }, 6), tasks.map(() => '/code/web'), []);
    assert.throws(() => changed([task('A2'), task('B', [1])]), /Task #1 has started, so it stays as it is/);
    const updated = changed([task('A'), task('B2', [1]), task('C', [2])]);
    assert.equal(updated.state, 'proposed');
    assert.deepEqual(updated.tasks.map((t) => [t.title, t.state, t.agentId]), [['A', 'working', `a-${goal.id}-1`], ['B2', 'waiting', null], ['C', 'waiting', null]]);
    // Nothing more starts, and nothing merges itself, until the change is approved.
    assert.equal(o.runner.autoMerges(o.workers.get(`a-${goal.id}-1`)!), false);
    o.set(`a-${goal.id}-1`, 'pr_merged', { prUrl: 'https://github.com/acme/web/pull/1' });
    await tick();
    assert.deepEqual(o.hired, ['#1']);
    o.runner.approve(goal.id);
    await tick();
    assert.deepEqual(o.hired, ['#1', '#2']);
  });

  it('merges a goal PR itself only while the goal runs: not paused, cancelled, or for a worker on no goal', async () => {
    const o = office();
    const goal = o.propose(readPlan({ title: 'Switch', tasks: [task('A')] }, 6));
    o.runner.approve(goal.id);
    await tick();
    const worker = o.workers.get(`a-${goal.id}-1`)!;
    assert.equal(o.runner.autoMerges(worker), true);
    assert.equal(o.runner.autoMerges({ id: 'a-other', goalId: undefined }), false);
    assert.equal(o.runner.autoMerges({ id: 'a-other', goalId: goal.id }), false, 'a worker the goal never hired');
    o.runner.pause(goal.id);
    assert.equal(o.runner.autoMerges(worker), false);
    o.runner.resume(goal.id);
    assert.equal(o.runner.autoMerges(worker), true);
    o.runner.cancel(goal.id);
    assert.equal(o.runner.autoMerges(worker), false);
  });

  it("stops merging a task's PR itself once the user skips the task", async () => {
    const o = office();
    const goal = o.propose(readPlan({ title: 'Skip', tasks: [task('A'), task('B', [], 'api')] }, 6));
    o.runner.approve(goal.id);
    await tick();
    const worker = o.workers.get(`a-${goal.id}-1`)!;
    o.set(worker.id, 'review', { prUrl: 'https://github.com/acme/web/pull/1' });
    assert.equal(o.runner.autoMerges(worker), true);
    await o.runner.taskAction(goal.id, 1, 'skip');
    assert.equal(o.runner.autoMerges(worker), false);
  });

  it('retries a worker that hit an error, a refused PR, or a task whose worker left; skips a task so what waits on it starts', async () => {
    const o = office();
    const goal = o.propose(readPlan({ title: 'Retry', tasks: [task('A'), task('B', [], 'api'), task('C', [1, 2], 'docs')] }, 6));
    o.runner.approve(goal.id);
    await tick();
    o.set(`a-${goal.id}-1`, 'error', { lastError: 'boom' });
    await o.runner.taskAction(goal.id, 1, 'retry');
    assert.deepEqual(o.resumed, [`a-${goal.id}-1`]);
    o.set(`a-${goal.id}-2`, 'review', { prUrl: 'https://github.com/acme/web/pull/2' });
    o.runner.mergeRefused(o.workers.get(`a-${goal.id}-2`)!, 'no review has approved it.');
    await o.runner.taskAction(goal.id, 2, 'retry');
    assert.deepEqual(o.rechecked, [`a-${goal.id}-2`]);
    assert.deepEqual(o.states(goal.id), ['#1 working', '#2 pr_open', '#3 waiting']);

    o.workers.delete(`a-${goal.id}-1`);
    o.runner.onWorkerLeft({ id: `a-${goal.id}-1`, goalId: goal.id, name: 'Worker 1' });
    assert.match(o.repos.getGoal(goal.id)!.tasks[0]!.reason!, /Worker 1 left before the PR merged/);
    await o.runner.taskAction(goal.id, 1, 'retry');
    assert.deepEqual(o.hired, ['#1', '#2', '#1'], 'someone new is hired for it');

    await assert.rejects(o.runner.taskAction(goal.id, 3, 'retry'), /has not failed/);
    await o.runner.taskAction(goal.id, 1, 'skip');
    await o.runner.taskAction(goal.id, 2, 'skip');
    await tick();
    assert.deepEqual(o.states(goal.id), ['#1 skipped', '#2 skipped', '#3 working']);
    await assert.rejects(o.runner.taskAction(goal.id, 9, 'skip'), (e: GoalError) => e.notFound);
    await assert.rejects(o.runner.taskAction(goal.id, 3, 'redo'), /^GoalError: action must be retry, skip or review_passed\.$/);
  });

  it('holds a task whose review stalled or stopped at Needs you, not Working while its worker rests; Retry reviews it afresh, and Count it as reviewed finishes it (issue #92)', async () => {
    const o = office();
    const goal = o.propose(readPlan({ title: 'Review', tasks: [task('A'), task('B')] }, 6));
    o.runner.approve(goal.id);
    await tick();
    const id = `a-${goal.id}-1`;
    o.set(id, 'in_review');
    assert.deepEqual(o.states(goal.id), ['#1 working', '#2 waiting']);
    await assert.rejects(o.runner.taskAction(goal.id, 1, 'review_passed'), /^GoalError: Task #1's review hasn't stalled or stopped, so there is nothing to count as reviewed\.$/);

    o.runner.reviewStuck(o.workers.get(id)!, "Worker 1's review stalled.");
    o.set(id, 'needs_you', { bubble: 'Review stalled' });
    o.set(id, 'idle');
    const stuck = o.repos.getGoal(goal.id)!.tasks[0]!;
    assert.deepEqual([stuck.state, stuck.reviewStuck, stuck.reason], ['needs_you', true, "Worker 1's review stalled. Retry for a new review, or Count it as reviewed to go on without one."]);
    await tick();
    assert.equal(o.told.filter((t) => t.includes('review stalled')).length, 1, 'Pam hears once');

    await o.runner.taskAction(goal.id, 1, 'retry');
    assert.deepEqual(o.reviewRetried, [id]);
    assert.deepEqual(o.states(goal.id), ['#1 working', '#2 waiting']);
    assert.equal(o.repos.getGoal(goal.id)!.tasks[0]!.reviewStuck, undefined);

    o.runner.reviewStuck(o.workers.get(id)!, "Worker 1's review was ended before it passed.");
    o.set(id, 'idle');
    await o.runner.taskAction(goal.id, 1, 'review_passed');
    await tick();
    assert.deepEqual(o.passed, [id]);
    assert.deepEqual(o.states(goal.id), ['#1 done', '#2 working']);
  });

  it('marks no review stuck for a worker with a PR, and lets the worker working again move its task on (issue #92)', async () => {
    const o = office();
    const goal = o.propose(readPlan({ title: 'Review', tasks: [task('A')] }, 6));
    o.runner.approve(goal.id);
    await tick();
    const id = `a-${goal.id}-1`;
    o.set(id, 'review', { prUrl: 'https://github.com/acme/web/pull/1' });
    o.runner.reviewStuck(o.workers.get(id)!, "Worker 1's review stalled.");
    assert.deepEqual(o.states(goal.id), ['#1 pr_open']);

    o.set(id, 'idle', { prUrl: null });
    o.runner.reviewStuck(o.workers.get(id)!, "Worker 1's review stalled.");
    o.set(id, 'working');
    assert.deepEqual(o.states(goal.id), ['#1 working']);
    assert.equal(o.repos.getGoal(goal.id)!.tasks[0]!.reviewStuck, undefined);
  });

  it('lets Pam retry a task once, then has her ask the user, who still can (issue #92)', async () => {
    const o = office();
    const goal = o.propose(readPlan({ title: 'Review', tasks: [task('A')] }, 6));
    o.runner.approve(goal.id);
    await tick();
    const id = `a-${goal.id}-1`;
    o.runner.reviewStuck(o.workers.get(id)!, "Worker 1's review stalled.");
    await o.runner.pamRetry(goal.id, 1);
    assert.deepEqual(o.reviewRetried, [id]);

    o.runner.reviewStuck(o.workers.get(id)!, "Worker 1's review stalled.");
    await tick();
    assert.match(o.told.at(-1)!, /review stalled\. Retry for a new review, or Count it as reviewed to go on without one\. It was retried once already\./);
    await assert.rejects(o.runner.pamRetry(goal.id, 1), /^GoalError: You already retried task #1 once, so ask the user what to do next\./);
    assert.deepEqual(o.reviewRetried, [id]);
    // Still once after a restart: the office opens again on the same database.
    const again = new GoalRunner(o.repos, o.bus, o.fake, () => ({ maxTasks: 6, maxRunning: 2 }), 0);
    await assert.rejects(again.pamRetry(goal.id, 1), /You already retried task #1 once/);
    await o.runner.taskAction(goal.id, 1, 'retry');
    assert.deepEqual(o.reviewRetried, [id, id]);
  });

  it("refuses Pam's retry for a task whose review isn't stuck, such as a worker's error, and leaves her one retry for its review (issue #92)", async () => {
    const o = office();
    const goal = o.propose(readPlan({ title: 'Review', tasks: [task('A')] }, 6));
    o.runner.approve(goal.id);
    await tick();
    const id = `a-${goal.id}-1`;
    o.set(id, 'error', { lastError: 'boom' });
    await assert.rejects(o.runner.pamRetry(goal.id, 1), /^GoalError: Task #1's review hasn't stalled or stopped\. retry_task retries only a stuck review; anything else is the user's to retry on the Missions tab\.$/);
    await assert.rejects(o.runner.pamRetry(goal.id, 9), (e: GoalError) => e.notFound);
    assert.deepEqual(o.resumed, []);

    o.set(id, 'working');
    o.runner.reviewStuck(o.workers.get(id)!, "Worker 1's review stalled.");
    await o.runner.pamRetry(goal.id, 1);
    assert.deepEqual(o.reviewRetried, [id]);
  });

  it('keeps a task the user skipped while its hire was still under way skipped, whether the hire fails, stops, or had started its worker', async () => {
    for (const outcome of ['fails', 'stops', 'started'] as const) {
      const o = office();
      const goal = o.propose(readPlan({ title: 'Race', tasks: [task('A'), task('B', [1])] }, 6));
      const finish = o.holdHire(1, outcome === 'started');
      o.runner.approve(goal.id);
      await tick();
      await o.runner.taskAction(goal.id, 1, 'skip');
      finish(outcome === 'fails' ? 'Claude Code is not logged in.' : undefined);
      await tick();
      const [a, b] = o.repos.getGoal(goal.id)!.tasks;
      assert.equal(a!.state, 'skipped', outcome);
      // A worker not yet started for it never is; one already at work stays linked to it.
      assert.equal(a!.agentId, outcome === 'started' ? `a-${goal.id}-1` : null, outcome);
      assert.deepEqual(o.hired, outcome === 'started' ? ['#1', '#2'] : ['#2'], outcome);
      assert.equal(b!.state, 'working', outcome);
      assert.doesNotMatch(o.told.join('\n'), /failed/, 'Pam is not told of a failure the user moved past');
    }
  });

  it('starts no worker for a hire the goal stopped wanting before its worker started: paused, cancelled or changed; and starts nothing more', async () => {
    for (const step of ['pause', 'cancel', 'update'] as const) {
      const o = office();
      // #1 and #2 are both ready; #1's hire is slow.
      const goal = o.propose(readPlan({ title: 'Held', tasks: [task('A'), task('B', [], 'api')] }, 6));
      const finish = o.holdHire(1);
      o.runner.approve(goal.id);
      await tick();
      if (step === 'pause') o.runner.pause(goal.id);
      if (step === 'cancel') o.runner.cancel(goal.id);
      // A changed plan puts another task at #1, which nobody has approved.
      if (step === 'update') o.runner.update(goal.id, readPlan({ title: 'Held', tasks: [task('A2'), task('B', [], 'api')] }, 6), ['/code/web', '/code/api'], []);
      finish();
      await tick();
      assert.deepEqual(o.hired, [], `${step}: nobody is started, for #1 or #2`);
      assert.deepEqual(o.released, [], step);
      const [a] = o.repos.getGoal(goal.id)!.tasks;
      assert.deepEqual([a!.title, a!.state, a!.agentId], [step === 'update' ? 'A2' : 'A', 'waiting', null], step);
    }
  });

  it('keeps on its task a worker already started when the goal was paused or cancelled, and lets go of one whose task a changed plan replaced', async () => {
    for (const step of ['pause', 'cancel', 'update'] as const) {
      const o = office();
      const goal = o.propose(readPlan({ title: 'Late', tasks: [task('A'), task('B', [1])] }, 6));
      const finish = o.holdHire(1, true);
      o.runner.approve(goal.id);
      await tick();
      if (step === 'pause') o.runner.pause(goal.id);
      if (step === 'cancel') o.runner.cancel(goal.id);
      if (step === 'update') o.runner.update(goal.id, readPlan({ title: 'Late', tasks: [task('A2'), task('B', [1])] }, 6), ['/code/web', '/code/web'], []);
      finish();
      await tick();
      const [a] = o.repos.getGoal(goal.id)!.tasks;
      if (step === 'update') {
        assert.deepEqual(o.released, [`a-${goal.id}-1`], 'its task is gone from the plan');
        assert.deepEqual([a!.title, a!.state, a!.agentId], ['A2', 'waiting', null]);
      } else {
        assert.deepEqual(o.released, [], `${step}: workers already at work keep going`);
        assert.deepEqual([a!.state, a!.agentId], ['working', `a-${goal.id}-1`], step);
      }
    }
  });

  it('marks nothing failed, and tells Pam nothing, when a hire fails after its goal was paused', async () => {
    const o = office();
    const goal = o.propose(readPlan({ title: 'Quiet', tasks: [task('A')] }, 6));
    const finish = o.holdHire(1);
    o.runner.approve(goal.id);
    await tick();
    o.runner.pause(goal.id);
    finish('Claude Code is not logged in.');
    await tick();
    o.runner.flush();
    assert.deepEqual(o.states(goal.id), ['#1 waiting']);
    assert.deepEqual(o.told, []);
  });

  it('starts nobody from the queue for a goal paused as its hire is being seated, and the task waits again', async () => {
    const o = office();
    const goal = o.propose(readPlan({ title: 'Door', tasks: [task('A')] }, 6));
    o.full(true);
    o.runner.approve(goal.id);
    await tick();
    // The office has taken it from the queue, so Pause finds nothing there to drop, and asks again before starting the worker.
    const q = o.queued.shift()!;
    assert.equal(q.hire.stillWanted(), true);
    o.runner.pause(goal.id);
    assert.equal(q.hire.stillWanted(), false);
    q.hire.onDropped(null);
    assert.deepEqual(o.states(goal.id), ['#1 waiting']);
    assert.deepEqual(o.hired, []);
  });

  it('fails a task no worker could be hired for, and says why', async () => {
    const o = office();
    const goal = o.propose(readPlan({ title: 'Full', tasks: [task('A')] }, 6));
    o.refuse('Default is full.');
    o.runner.approve(goal.id);
    await tick();
    const [t] = o.repos.getGoal(goal.id)!.tasks;
    assert.deepEqual([t!.state, t!.reason], ['failed', 'No worker could be hired: Default is full.']);
    assert.match(o.told[0]!, /#1 A failed\. No worker could be hired: Default is full\./);
  });

  it('carries on after a restart with each task as its worker left it, then starts what became ready', async () => {
    const o = office();
    const goal = o.propose(readPlan({ title: 'Restart', tasks: [task('A', [], 'api'), task('B', [], 'mobile'), task('C', [1]), task('D', [], 'docs')] }, 6));
    o.runner.approve(goal.id);
    await tick();
    // #4 is a hire that waited at the door, which a restart forgets.
    const saved = o.repos.getGoal(goal.id)!;
    o.repos.saveGoal({ ...saved, tasks: saved.tasks.map((t) => (t.n === 4 ? { ...t, state: 'queued', agentId: null } : t)) });

    // While the office was closed: #1's PR merged, and #2's worker was let go.
    const workers = new Map(o.workers);
    workers.set(`a-${goal.id}-1`, { ...workers.get(`a-${goal.id}-1`)!, status: 'pr_merged', prUrl: 'https://github.com/acme/web/pull/1' });
    workers.delete(`a-${goal.id}-2`);
    o.repos.insertAgent({ id: `a-${goal.id}-2`, name: 'Worker 2', builtInPam: false, ticketKey: 'ASK-2', ticketSummary: '', deskIndex: 0, spaceId: 'main', status: 'idle', bubble: '', activity: 'idle', repoPath: null, worktreePath: '/tmp', branch: null, baseBranch: null, chatId: null, prUrl: null, runnerMode: 'acp', model: null, adopted: false, kind: 'ask', workPlan: null, permission: 'standard', chosenModel: null, effort: null, look: { hair: 'crop', hat: 'none', face: 'none', outfit: 'tee', shirtColor: null, hairColor: null }, persona: null, instructions: null, pendingPermission: null, pendingQuestion: null, suggestions: [], grants: [], conversationId: 0, conversations: [], queuedMessages: 0, waitingMessages: [], sessionLive: false, runningSince: null, lastError: null, createdAt: '2026-12-12T00:00:00Z', endedAt: null });
    const hired: string[] = [];
    const restarted = new GoalRunner(o.repos, new EventBus(), {
      ...o.fake,
      worker: (id) => workers.get(id) ?? null,
      hire: async (g, t) => (hired.push(`#${t.n}`), { id: `b-${t.n}`, name: 'New', goalId: g.id, status: 'working', prUrl: null } as unknown as Agent),
    }, () => ({ maxTasks: 6, maxRunning: 2 }), 0);
    restarted.restore();
    assert.deepEqual(o.states(goal.id), ['#1 merged', '#2 failed', '#3 waiting', '#4 waiting']);
    assert.match(o.repos.getGoal(goal.id)!.tasks[1]!.reason!, /^Worker 2 left before the PR merged/);
    assert.deepEqual(hired, [], 'nothing is hired until the account is open');
    await restarted.startAll();
    assert.deepEqual(hired, ['#3', '#4']);
    assert.deepEqual(o.states(goal.id), ['#1 merged', '#2 failed', '#3 working', '#4 working']);
  });

  it('finishes, after a restart, a goal whose last task was saved finished just before the office stopped', () => {
    const o = office();
    const goal = o.propose(readPlan({ title: 'Last', tasks: [task('A')] }, 6));
    // Saved as running with its one task merged, as a crash between the two saves leaves it.
    o.repos.saveGoal({ ...goal, state: 'running', tasks: goal.tasks.map((t) => ({ ...t, state: 'merged' })) });
    const told: string[] = [];
    const restarted = new GoalRunner(o.repos, new EventBus(), { ...o.fake, tellPam: (text) => void told.push(text) }, () => ({ maxTasks: 6, maxRunning: 2 }), 0);
    restarted.restore();
    restarted.flush();
    assert.equal(o.repos.getGoal(goal.id)!.state, 'done');
    assert.match(told.join('\n'), /\*\*Mission: Last\*\*\n- Done: all 1 tasks are finished\./);
  });

  it('keeps what Pam had yet to be told through a restart, and tells her once the office is back', async () => {
    const o = office();
    // A delay the office never waits out: it stops first.
    const told: string[] = [];
    const before = new GoalRunner(o.repos, new EventBus(), { ...o.fake, tellPam: (text) => void told.push(text) }, () => ({ maxTasks: 6, maxRunning: 2 }), 60_000);
    const goal = before.propose(readPlan({ title: 'Crash', tasks: [task('A')] }, 6), ['/code/web'], []);
    o.refuse('Default is full.');
    before.approve(goal.id);
    await tick();
    assert.equal(told.length, 0, 'still gathering when the office stopped');
    const after = new GoalRunner(o.repos, new EventBus(), { ...o.fake, tellPam: (text) => void told.push(text) }, () => ({ maxTasks: 6, maxRunning: 2 }), 0);
    after.restore();
    assert.equal(told.length, 1);
    assert.match(told[0]!, /\*\*Mission: Crash\*\*\n- #1 A failed\. No worker could be hired: Default is full\./);
    // Told once: another restart says nothing again.
    new GoalRunner(o.repos, new EventBus(), { ...o.fake, tellPam: (text) => void told.push(text) }, () => ({ maxTasks: 6, maxRunning: 2 }), 0).restore();
    assert.equal(told.length, 1);
    await before.stop();
  });

  it('lists every goal the office has, past any small cap, so an old plan card still finds its goal', () => {
    const o = office();
    for (let i = 1; i <= 35; i++) o.propose(readPlan({ title: `G${i}`, tasks: [task('A')] }, 6));
    assert.equal(o.runner.list().length, 35);
  });

  it('refuses Skip and Retry on a plan nobody has approved, so it can never finish unapproved', async () => {
    const o = office();
    const goal = o.propose(readPlan({ title: 'Unapproved', tasks: [task('A')] }, 6));
    await assert.rejects(o.runner.taskAction(goal.id, 1, 'skip'), /^GoalError: Mission \d+ is waiting for approval\. Approve and start it first\.$/);
    await assert.rejects(o.runner.taskAction(goal.id, 1, 'retry'), /waiting for approval/);
    assert.equal(o.repos.getGoal(goal.id)!.state, 'proposed');
    assert.deepEqual(o.states(goal.id), ['#1 waiting']);
  });

  it('marks a goal worker a restart stopped, and nobody picked back up, so its task says so, and Retry starts it again', async () => {
    const o = office();
    const goal = o.propose(readPlan({ title: 'Stopped', tasks: [task('A'), task('B', [], 'api')] }, 6));
    o.runner.approve(goal.id);
    await tick();
    // #1's worker was cut off by the restart and not resumed; #2's ended its turn, and its session is still there.
    Object.assign(o.workers.get(`a-${goal.id}-1`)!, { status: 'idle', sessionLive: false });
    Object.assign(o.workers.get(`a-${goal.id}-2`)!, { status: 'idle', sessionLive: true });
    await o.runner.startAll();
    o.runner.flush();
    const [a, b] = o.repos.getGoal(goal.id)!.tasks;
    assert.deepEqual([a!.state, a!.reason], ['failed', 'Worker 1 stopped when the office closed. Retry to start them again.']);
    assert.equal(b!.state, 'working');
    assert.match(o.told[0]!, /#1 A: Worker 1 stopped when the office closed/);
    await o.runner.taskAction(goal.id, 1, 'retry');
    assert.deepEqual(o.resumed, [`a-${goal.id}-1`]);
    assert.equal(o.states(goal.id)[0], '#1 working');
  });

  it('starts nothing once the office closes the account, waits for the start under way, and keeps Pam\'s notes for when it opens again', async () => {
    const o = office();
    // #1 and #2 are both ready; #1's hire is under way as the office closes, and is refused for it.
    const goal = o.propose(readPlan({ title: 'Closing', tasks: [task('A'), task('B', [], 'api')] }, 6));
    const finish = o.holdHire(1);
    o.runner.approve(goal.id);
    await tick();
    let stopped = false;
    const stopping = o.runner.stop().then(() => (stopped = true));
    await tick();
    assert.equal(stopped, false, 'it waits for the start under way');
    finish('The office is closing this account. Try again in a moment.');
    await stopping;
    assert.deepEqual(o.states(goal.id), ['#1 waiting', '#2 waiting'], 'refused for the closing, not failed');
    assert.deepEqual(o.hired, [], '#2 never starts');
    assert.equal(await o.runner.startReady(goal.id).then((said) => said.length), 0);

  });

  it("keeps what happens once the office has closed the account for Pam, and tells her when it opens again", async () => {
    const o = office();
    const goal = o.propose(readPlan({ title: 'Later', tasks: [task('A')] }, 6));
    o.runner.approve(goal.id);
    await tick();
    await o.runner.stop();
    // Its worker hit an error as it was being stopped.
    o.set(`a-${goal.id}-1`, 'error', { lastError: 'boom' });
    await tick();
    assert.deepEqual(o.told, [], 'nothing is said while the account is closed');
    new GoalRunner(o.repos, new EventBus(), o.fake, () => ({ maxTasks: 6, maxRunning: 2 }), 0).restore();
    assert.equal(o.told.length, 1);
    assert.match(o.told[0]!, /\*\*Mission: Later\*\*\n- #1 A: Worker 1 hit an error: boom/);
  });

  it('describes a goal for goal_status, and briefs a task with the goal around it', async () => {
    const o = office();
    const goal = o.propose(readPlan({ title: 'Docs', tasks: [{ ...task('API'), size: 'S' }, task('Site', [1])] }, 6), ['web has no CI checks, so its PR needs a person to merge it.']);
    const status = o.runner.status(goal.id);
    assert.match(status, /^Mission \d+: Docs \(Waiting for approval, 0 of 2 finished\)/);
    assert.match(status, /Warning: web has no CI checks/);
    assert.match(status, /1\. API \[web, S\]: Waiting\n {3}Brief: Do API/);
    assert.match(status, /2\. Site \[web, M\]: Waiting Opens the PR in web\. Waits on #1\./);
    assert.match(o.runner.status(), /Mission \d+: Docs/);
    assert.throws(() => o.runner.status(999), /No mission 999/);
    const brief = taskBrief(goal, goal.tasks[1]!);
    assert.match(brief, /^Site \(mission "Docs", task #2 of 2\)\n\nDo Site/);
    assert.match(brief, /1\. API \(web\): waiting\n2\. Site \(web\): this one/);
    assert.match(brief, /goal_status/);
    // The last task in a repo builds on the ones before it and opens the one PR; any other has none of its own.
    assert.match(brief, /Your branch starts from the work of #1 in web: build on it/);
    assert.match(brief, /You are the last task in web, so your branch holds the whole mission's work there\. When your part is done, open one PR for the mission/);
    const first = taskBrief(goal, goal.tasks[0]!);
    assert.match(first, /You are the first task in web, so your branch starts from its base branch\./);
    assert.match(first, /Your task has no PR of its own: commit your work on your branch, and do not push it or open a PR\. When your part is done and committed, print `READY_FOR_REVIEW: <commit sha>` on its own line\./);
    assert.doesNotMatch(first, /open one PR/);
  });

  it('discards a plan nobody approved, and refuses the steps that do not fit where a goal is', () => {
    const o = office();
    const goal = o.propose(readPlan({ title: 'Nope', tasks: [task('A')] }, 6));
    assert.throws(() => o.runner.pause(goal.id), /not running/);
    assert.throws(() => o.runner.resume(goal.id), /not paused/);
    assert.equal(o.runner.discard(goal.id).state, 'discarded');
    assert.throws(() => o.runner.get(goal.id), (e: GoalError) => e.notFound);
    assert.deepEqual(o.runner.list(), []);
    assert.throws(() => o.runner.approve('1'), /No mission 1/);
  });

  it('removes a finished or cancelled mission from the Missions tab, keeping it for Pam\'s plan cards, and refuses one still going', async () => {
    const o = office();
    const waiting = o.propose(readPlan({ title: 'Waiting', tasks: [task('A')] }, 6));
    assert.throws(() => o.runner.remove(waiting.id), /^GoalError: Mission \d+ is waiting for approval\. Only a finished or cancelled mission can be removed\.$/);
    const running = o.runner.approve(o.propose(readPlan({ title: 'Running', tasks: [task('B')] }, 6)).id);
    await tick();
    assert.throws(() => o.runner.remove(running.id), /is running\. Only a finished/);
    o.runner.pause(running.id);
    assert.throws(() => o.runner.remove(running.id), /is paused\. Only a finished/);
    o.runner.cancel(running.id);
    const removed = o.runner.remove(running.id);
    assert.equal(removed.removed, true);
    assert.equal(o.events.at(-1)?.removed, true);
    // Still sent to the app, so the plan card that drew it keeps drawing.
    assert.equal(o.runner.list().find((g) => g.id === running.id)?.removed, true);

    const done = o.runner.approve(o.propose(readPlan({ title: 'Done', tasks: [task('C')] }, 6)).id);
    await tick();
    await o.runner.taskAction(done.id, 1, 'skip');
    assert.equal(o.repos.getGoal(done.id)!.state, 'done');
    assert.equal(o.runner.remove(done.id).removed, true);
  });
});
