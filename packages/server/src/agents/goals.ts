import { existsSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { EventBus } from '../bus.js';
import type { Repositories } from '../db/index.js';
import { READY_FOR_REVIEW } from '../sources/work-source.js';
import {
  GOAL_STATE_LABELS,
  GOAL_TASK_ACTIONS,
  GOAL_TASK_SIZES,
  GOAL_TASK_STATE_LABELS,
  goalClosed,
  goalProgress,
  lastInRepo,
  taskFinished,
  taskSkippable,
  tasksBefore,
  taskWaitsOn,
  type Agent,
  type Goal,
  type GoalNewRepo,
  type GoalTask,
  type GoalTaskSize,
} from '../protocol.js';

/**
 * Refused by a goal action: a plan the office can't run, or a step that
 * doesn't fit where the goal is. Its words call a goal a mission, as people do.
 */
export class GoalError extends Error {
  constructor(message: string, readonly notFound = false) {
    super(message);
    this.name = 'GoalError';
  }
}

/** A task as Pam plans it, before the office has run it. */
export interface PlannedTask {
  title: string;
  /** The repo as Pam named it; the office checks it and keeps its path. */
  repo: string;
  brief: string;
  after: number[];
  size: GoalTaskSize;
}

/** A repo Pam plans to make for the mission, by its name on GitHub, under `owner` or the account the office pushes as. */
export interface PlannedRepo {
  name: string;
  owner: string | null;
}

export interface Plan {
  title: string;
  tasks: PlannedTask[];
  newRepos: PlannedRepo[];
}

const TITLE_MAX = 80;
const BRIEF_MAX = 4000;
/** What GitHub takes as a repo's name, and as an account's or organisation's. */
const REPO_NAME = /^[A-Za-z0-9._-]{1,100}$/;
const OWNER_NAME = /^[A-Za-z0-9-]{1,39}$/;

/**
 * Reads propose_plan's or update_plan's arguments as a plan, refusing one the
 * office can't run: no title, no tasks or more than `maxTasks`, a task with no
 * title, repo or brief, or one waiting on a task that isn't in the plan, on
 * itself, or round in a loop, where none of them could ever start. A repo's
 * tasks run in number order, so one waiting on a later one there is a loop.
 * A new repo needs a name GitHub takes, and a task to work in it.
 */
export function readPlan(args: Record<string, unknown>, maxTasks: number): Plan {
  const title = typeof args.title === 'string' ? args.title.replace(/\s+/g, ' ').trim() : '';
  if (!title) throw new GoalError('Give the mission a title.');
  if (title.length > TITLE_MAX) throw new GoalError(`Keep the mission's title to ${TITLE_MAX} characters.`);
  const raw = args.tasks;
  if (!Array.isArray(raw) || !raw.length) throw new GoalError('List the tasks the mission needs.');
  if (raw.length > maxTasks) throw new GoalError(`A mission has at most ${maxTasks} tasks, and this plan has ${raw.length}. Split it into two missions, or fold tasks together.`);
  const tasks = raw.map((t: unknown, i): PlannedTask => {
    const n = i + 1;
    const task = (t ?? {}) as Record<string, unknown>;
    const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
    const taskTitle = text(task.title).replace(/\s+/g, ' ');
    if (!taskTitle) throw new GoalError(`Task #${n} needs a title.`);
    if (taskTitle.length > TITLE_MAX) throw new GoalError(`Keep task #${n}'s title to ${TITLE_MAX} characters.`);
    const repo = text(task.repo);
    if (!repo) throw new GoalError(`Task #${n} needs a repo, from list_repos.`);
    const brief = text(task.brief);
    if (!brief) throw new GoalError(`Task #${n} needs a brief: what its worker should do.`);
    if (brief.length > BRIEF_MAX) throw new GoalError(`Keep task #${n}'s brief to ${BRIEF_MAX} characters.`);
    const after = task.after ?? [];
    if (!Array.isArray(after) || after.some((d) => !Number.isInteger(d))) throw new GoalError(`Task #${n}'s after must be a list of task numbers.`);
    for (const d of after as number[]) {
      if (d === n) throw new GoalError(`Task #${n} waits on itself, so it could never start.`);
      if (d < 1 || d > raw.length) throw new GoalError(`Task #${n} waits on #${d}, which is not in the plan.`);
    }
    // The card shows each task's rough size, so every task has one.
    const size = task.size == null ? '' : String(task.size).trim().toUpperCase();
    if (!(GOAL_TASK_SIZES as readonly string[]).includes(size)) throw new GoalError(`Task #${n} needs a rough size: S, M or L.`);
    return { title: taskTitle, repo, brief, after: [...new Set(after as number[])].sort((a, b) => a - b), size: size as GoalTaskSize };
  });
  refuseLoop(tasks);
  const newRepos = readNewRepos(args.new_repos);
  for (const r of newRepos) {
    if (!tasks.some((t) => t.repo.toLowerCase() === r.name.toLowerCase())) throw new GoalError(`New repo ${r.name} has no task. Name it as a task's repo, or leave it out of new_repos.`);
  }
  return { title, tasks, newRepos };
}

/** propose_plan's new_repos: each with a name GitHub takes, once. */
function readNewRepos(raw: unknown): PlannedRepo[] {
  if (raw == null) return [];
  if (!Array.isArray(raw)) throw new GoalError('new_repos must be a list of repos to make.');
  const seen = new Set<string>();
  return raw.map((r: unknown): PlannedRepo => {
    const entry = (r ?? {}) as Record<string, unknown>;
    const name = typeof entry.name === 'string' ? entry.name.trim() : '';
    if (!name) throw new GoalError('Each new repo needs a name, such as sitekit-api.');
    if (!REPO_NAME.test(name) || name === '.' || name === '..') throw new GoalError(`GitHub won't take ${name} as a repo's name: use letters, digits, dots, dashes and underscores, such as sitekit-api.`);
    const owner = typeof entry.owner === 'string' && entry.owner.trim() ? entry.owner.trim() : null;
    if (owner !== null && !OWNER_NAME.test(owner)) throw new GoalError(`${owner} isn't a GitHub account or organisation name.`);
    if (seen.has(name.toLowerCase())) throw new GoalError(`New repo ${name} is listed twice.`);
    seen.add(name.toLowerCase());
    return { name, owner };
  });
}

/** Refuses tasks that wait on each other in a loop, with their repos as given: Pam's words, or the office's repos they were found as. */
export function refuseLoop(tasks: ReadonlyArray<Pick<PlannedTask, 'after' | 'repo'>>): void {
  const loop = findLoop(tasks);
  if (loop) throw new GoalError(`Tasks ${andList(loop.map((n) => `#${n}`))} wait on each other in a loop, so none of them could start. Tasks in one repo run in number order, so a task can't wait on a later-numbered one in its own repo.`);
}

/**
 * The tasks in a loop of waiting, by number, or null when every task can start
 * in some order. A task waits on those it names, and on those numbered before
 * it in its repo.
 */
export function findLoop(tasks: ReadonlyArray<Pick<PlannedTask, 'after' | 'repo'>>): number[] | null {
  const left = new Set(tasks.map((_, i) => i + 1));
  let moved = true;
  while (moved) {
    moved = false;
    for (const n of left) {
      const task = tasks[n - 1]!;
      const before = tasks.slice(0, n - 1).some((t, i) => t.repo === task.repo && left.has(i + 1));
      if (!before && task.after.every((d) => !left.has(d))) {
        left.delete(n);
        moved = true;
      }
    }
  }
  return left.size ? [...left] : null;
}

function andList(items: string[]): string {
  return items.length <= 1 ? items[0] ?? '' : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
}

/** What a hire that waits at the door reports back, and asks, before and when a desk frees up. */
export interface QueuedHire {
  /** It was seated. */
  onHired: (agent: Agent) => void;
  /** Asked as it is hired, last just before its worker is briefed: false starts nobody, as when its goal was paused, cancelled or changed. */
  stillWanted: () => boolean;
  /** It was dropped: `why` it could not be seated, or null when it was no longer wanted. */
  onDropped: (why: string | null) => void;
}

/** What the runner needs from the office: hiring through the normal path, its workers, and Pam's chat. */
export interface GoalOffice {
  /**
   * Hires a worker for a task through the normal hire path, its desks and
   * queue: the worker, 'queued' when it waits at the door, which reports back
   * through `queued`, or 'withdrawn' when `stillWanted` said no before the
   * worker was briefed, so nobody was started. Throws why nobody could be hired.
   */
  hire(goal: Goal, task: GoalTask, queued: QueuedHire): Promise<Agent | 'queued' | 'withdrawn'>;
  /** Drops a goal's hires waiting at the door, as it is paused, cancelled or changed; each reports back through onDropped. */
  unqueue(goalId: number): void;
  /** Lets go of a worker whose task a changed plan replaced, or gave to another, as it was being hired. */
  release(agentId: string): void;
  /** A worker at a desk, or null once it has left. */
  worker(id: string): Agent | null;
  /** Says something in Pam's chat, which she is told with the user's next message. */
  tellPam(text: string): void;
  /** Puts a worker that hit an error back to work. */
  resume(agentId: string): Promise<void>;
  /** Judges a worker's PR again, after its merge was refused. */
  recheckPr(agentId: string): void;
  /** Sends a worker's stuck reviewer home and has its work reviewed afresh, through the review queue (issue #92). Throws why not. */
  retryReview(agentId: string): Promise<void>;
  /** Counts a worker's latest commit as reviewed, as a passed review does (issue #92). Throws why not, such as work not yet committed. */
  passReview(agentId: string): Promise<void>;
}

/** What a task whose review stalled or stopped offers, after why. */
const STUCK_NEXT = 'Retry for a new review, or Count it as reviewed to go on without one.';

/** How long the runner gathers what Pam is told, so things that happen together reach her as one message. */
const NOTE_DELAY_MS = 1500;
/** The meta key holding what Pam has yet to be told, so a crash in the gathering moment loses none of it. */
const NOTES_KEY = 'goal_notes';
/** The meta key holding the tasks whose stuck review Pam has retried, `goal:n`, so her one retry each outlasts a restart (issue #92). */
const PAM_RETRIED_KEY = 'goal_pam_retried';

/**
 * Runs the goals Pam plans (issue #72). The plan and every task's state live
 * in the database, set here from what each worker does, never by Pam, so a
 * goal carries on through a compacted chat or a restart. Tasks in one repo run
 * one after another, each branching off the branch of the one before, with no
 * PR of their own; the last one in each repo opens the one PR there, carrying
 * all of it. When a task is done, or that PR merges, what waits on it starts at
 * once. Pam's chat hears only of blockers, failures and a finished goal,
 * gathered into one message.
 */
export class GoalRunner {
  /** Tasks being hired for right now, `goal:n`, so two events at once hire one worker. */
  private readonly starting = new Set<string>();
  private notes: Array<{ goal: string; line: string }> = [];
  private noteTimer: NodeJS.Timeout | null = null;
  /** False once the office closes this account: nothing more starts, and Pam's notes wait in its database. */
  private open = true;
  /** startReady runs under way, which closing waits for, so their writes land in this account's database. */
  private readonly starts = new Set<Promise<string[]>>();

  constructor(
    private readonly store: Repositories,
    private readonly bus: EventBus,
    private readonly office: GoalOffice,
    private readonly limits: () => { maxTasks: number; maxRunning: number },
    private readonly noteDelayMs = NOTE_DELAY_MS,
  ) {}

  /** The goals for the snapshot and the Goals tab: every one but those discarded, newest first, so every plan card finds its goal. */
  list(): Goal[] {
    return this.store.listGoals(['proposed', 'running', 'paused', 'done', 'cancelled']);
  }

  get(id: unknown): Goal {
    const goal = typeof id === 'number' && Number.isInteger(id) ? this.store.getGoal(id) : null;
    if (!goal || goal.state === 'discarded') throw new GoalError(`No mission ${String(id)} is in this office.`, true);
    return goal;
  }

  /** A new plan, waiting for the user's approval. `repos` are the plan's repos as paths, in task order. */
  propose(plan: Plan, repos: string[], warnings: string[], newRepos: GoalNewRepo[] = []): Goal {
    const goal = this.store.insertGoal({
      title: plan.title,
      state: 'proposed',
      warnings,
      newRepos,
      tasks: plan.tasks.map((t, i) => ({ ...t, n: i + 1, repo: repos[i]!, state: 'waiting', reason: null, agentId: null, prUrl: null })),
    });
    this.publish(goal);
    return goal;
  }

  /**
   * A changed plan. Tasks already started keep their number and stay as they
   * were; the rest may change, go, or be added. A goal that was approved goes
   * back to waiting for approval, so nothing the user hasn't seen runs or merges.
   */
  update(id: number, plan: Plan, repos: string[], warnings: string[], newRepos: GoalNewRepo[] = []): Goal {
    const goal = this.get(id);
    if (goalClosed(goal)) throw new GoalError(`Mission ${id} is ${GOAL_STATE_LABELS[goal.state].toLowerCase()}, so its plan can't change. Propose a new one.`);
    const next = plan.tasks.map((t, i): GoalTask => ({ ...t, n: i + 1, repo: repos[i]!, state: 'waiting', reason: null, agentId: null, prUrl: null }));
    for (const old of goal.tasks.filter((t) => t.state !== 'waiting')) {
      const now = next[old.n - 1];
      if (!now || !sameTask(now, old)) throw new GoalError(`Task #${old.n} has started, so it stays as it is: keep it at #${old.n} with the same title, repo, brief and after.`);
      next[old.n - 1] = old;
    }
    // A repo's tasks run in order, each on the one before, so nothing new can come before one that has started.
    for (const started of next.filter((t) => t.state !== 'waiting')) {
      const early = tasksBefore({ tasks: next }, started).find((t) => t.state === 'waiting');
      if (early) throw new GoalError(`Task #${early.n} would run before #${started.n} in ${basename(started.repo)}, which has started. Number it after #${started.n}.`);
    }
    const changed = this.save({ ...goal, title: plan.title, warnings, newRepos, tasks: next, state: 'proposed' });
    this.office.unqueue(goal.id);
    return changed;
  }

  /** A goal the user may approve now: waiting for approval, with room among the missions running. Throws why not. */
  approvable(id: unknown): Goal {
    const goal = this.get(id);
    if (goal.state !== 'proposed') throw new GoalError(`Mission ${goal.id} is ${GOAL_STATE_LABELS[goal.state].toLowerCase()}, not waiting for approval.`);
    const { maxRunning } = this.limits();
    const others = this.store.listGoals(['running', 'paused']).filter((g) => g.id !== goal.id);
    if (others.length >= maxRunning) {
      throw new GoalError(`An office runs at most ${maxRunning} missions at once, and ${andList(others.map((g) => `"${g.title}"`))} ${others.length === 1 ? 'is' : 'are'} still going. Finish or cancel one first.`);
    }
    return goal;
  }

  /** The user approved the plan: it runs, and its first tasks start. Its new repos are made first, so they are on this Mac. */
  approve(id: unknown): Goal {
    const goal = this.approvable(id);
    const missing = goal.newRepos.filter((r) => !existsSync(join(r.path, '.git')));
    if (missing.length) throw new GoalError(`Mission ${goal.id}'s new ${missing.length === 1 ? 'repo' : 'repos'} ${andList(missing.map((r) => r.github))} ${missing.length === 1 ? "isn't" : "aren't"} made yet, so nothing can start.`);
    const running = this.save({ ...goal, state: 'running' });
    void this.startReady(running.id);
    return running;
  }

  /** The user threw a plan away before any of it started. */
  discard(id: unknown): Goal {
    const goal = this.get(id);
    if (goal.state !== 'proposed') throw new GoalError(`Mission ${goal.id} is ${GOAL_STATE_LABELS[goal.state].toLowerCase()}, so it can't be discarded.`);
    if (goal.tasks.some((t) => t.state !== 'waiting')) throw new GoalError(`Mission ${goal.id} has tasks under way. Cancel it instead.`);
    return this.save({ ...goal, state: 'discarded' });
  }

  /** No new task starts and no PR of it merges itself, until it is resumed. Workers on it keep going. */
  pause(id: unknown): Goal {
    const goal = this.get(id);
    if (goal.state !== 'running') throw new GoalError(`Mission ${goal.id} is not running.`);
    const paused = this.save({ ...goal, state: 'paused' });
    this.office.unqueue(goal.id);
    return paused;
  }

  resume(id: unknown): Goal {
    const goal = this.get(id);
    if (goal.state !== 'paused') throw new GoalError(`Mission ${goal.id} is not paused.`);
    const running = this.save({ ...goal, state: 'running' });
    void this.startReady(running.id);
    return running;
  }

  /** Stops the goal for good. Its workers stay at their desks, for the user to finish with or let go. */
  cancel(id: unknown): Goal {
    const goal = this.get(id);
    if (goalClosed(goal)) throw new GoalError(`Mission ${goal.id} is already ${GOAL_STATE_LABELS[goal.state].toLowerCase()}.`);
    const cancelled = this.save({ ...goal, state: 'cancelled' });
    this.office.unqueue(goal.id);
    return cancelled;
  }

  /** Takes a finished or cancelled goal off the Missions tab. It is kept, so Pam's plan cards still draw it. */
  remove(id: unknown): Goal {
    const goal = this.get(id);
    if (goal.state !== 'done' && goal.state !== 'cancelled') throw new GoalError(`Mission ${goal.id} is ${GOAL_STATE_LABELS[goal.state].toLowerCase()}. Only a finished or cancelled mission can be removed.`);
    return this.save({ ...goal, removed: true });
  }

  /**
   * Retry, Skip or Count it as reviewed, from the Goals tab. Retry puts a
   * worker that hit an error back to work, reviews afresh work whose review
   * stalled or stopped, judges a refused PR again, or hires afresh for a task
   * whose worker left; Skip counts the task as finished, so what waits on it
   * starts. Count it as reviewed passes a stuck review's work as a passed
   * review does: a task with no PR of its own is done, and the last in its
   * repo opens its PR.
   */
  async taskAction(id: unknown, n: unknown, action: unknown): Promise<Goal> {
    const goal = this.get(id);
    const task = goal.tasks.find((t) => t.n === n);
    if (!task) throw new GoalError(`Mission ${goal.id} has no task ${String(n)}.`, true);
    if (!(GOAL_TASK_ACTIONS as readonly unknown[]).includes(action)) throw new GoalError('action must be retry, skip or review_passed.');
    if (goalClosed(goal)) throw new GoalError(`Mission ${goal.id} is ${GOAL_STATE_LABELS[goal.state].toLowerCase()}.`);
    // Nothing of a plan the user hasn't approved moves on, a skip that would finish it included.
    if (goal.state === 'proposed') throw new GoalError(`Mission ${goal.id} is waiting for approval. Approve and start it first.`);
    if (action === 'skip') {
      if (taskFinished(task)) throw new GoalError(`Task #${task.n} is already ${GOAL_TASK_STATE_LABELS[task.state].toLowerCase()}.`);
      if (!taskSkippable(goal, task)) throw new GoalError(`Task #${task.n} is the last in ${basename(task.repo)}: its PR carries the work of the tasks before it there. Retry it, or cancel the mission.`);
      const skipped = this.setTask(goal.id, task.n, { state: 'skipped', reason: null });
      await this.afterFinished(skipped);
      return this.store.getGoal(goal.id)!;
    }
    if (action === 'review_passed') {
      const worker = task.agentId ? this.office.worker(task.agentId) : null;
      if (!task.reviewStuck || !worker) throw new GoalError(`Task #${task.n}'s review hasn't stalled or stopped, so there is nothing to count as reviewed.`);
      await this.office.passReview(worker.id);
      return this.store.getGoal(goal.id)!;
    }
    return this.retry(goal, task);
  }

  /**
   * Retry from Pam's retry_task, for a task whose review stalled or stopped
   * only: once a task, so she can't loop on one that keeps getting stuck;
   * after that, and for anything else, the user decides (issue #92).
   */
  async pamRetry(id: unknown, n: unknown): Promise<Goal> {
    const goal = this.get(id);
    const task = goal.tasks.find((t) => t.n === n);
    if (!task) throw new GoalError(`Mission ${goal.id} has no task ${String(n)}.`, true);
    if (!task.reviewStuck) throw new GoalError(`Task #${task.n}'s review hasn't stalled or stopped. retry_task retries only a stuck review; anything else is the user's to retry on the Missions tab.`);
    const key = `${goal.id}:${task.n}`;
    const retried = savedList(this.store.getMeta(PAM_RETRIED_KEY));
    if (retried.includes(key)) throw new GoalError(`You already retried task #${task.n} once, so ask the user what to do next. The Missions tab has its buttons.`);
    const after = await this.taskAction(goal.id, task.n, 'retry');
    this.store.setMeta(PAM_RETRIED_KEY, JSON.stringify([...retried, key]));
    return after;
  }

  private async retry(goal: Goal, task: GoalTask): Promise<Goal> {
    if (task.state !== 'failed' && task.state !== 'needs_you') throw new GoalError(`Task #${task.n} has not failed, so there is nothing to retry.`);
    const worker = task.agentId ? this.office.worker(task.agentId) : null;
    if (worker && task.reviewStuck) {
      // Its review stalled or stopped before it passed: a fresh reviewer takes it from the top.
      await this.office.retryReview(worker.id);
    } else if (worker && (worker.status === 'error' || (worker.status === 'idle' && !worker.sessionLive))) {
      this.setTask(goal.id, task.n, { state: 'working', reason: null });
      await this.office.resume(worker.id);
    } else if (worker && worker.prUrl && worker.status === 'review') {
      // Its merge was refused: the PR is judged afresh, as it stands now.
      this.setTask(goal.id, task.n, { state: 'pr_open', reason: null });
      this.office.recheckPr(worker.id);
    } else if (worker) {
      throw new GoalError(`${worker.name} is waiting on you in their chat. Answer them there.`);
    } else {
      // Its worker left: the task starts over with someone new.
      this.setTask(goal.id, task.n, { state: 'waiting', reason: null, agentId: null, prUrl: null });
      if (goal.state === 'running') await this.startReady(goal.id);
    }
    return this.store.getGoal(goal.id)!;
  }

  /**
   * Hires for every task of a running goal whose tasks it waits on have
   * merged or were skipped, through the normal hire path. Returns what happened, for Pam.
   */
  startReady(id: number): Promise<string[]> {
    if (!this.open) return Promise.resolve([]);
    const run = this.startReadyNow(id);
    this.starts.add(run);
    void run.finally(() => this.starts.delete(run)).catch(() => undefined);
    return run;
  }

  private async startReadyNow(id: number): Promise<string[]> {
    const first = this.store.getGoal(id);
    if (!first || first.state !== 'running') return [];
    const said: string[] = [];
    for (const { n } of first.tasks) {
      // Read afresh for each task: a pause, cancel or change while the last hire was under way stops the rest, as does the office closing.
      const goal = this.store.getGoal(id);
      if (!this.open || !goal || goal.state !== 'running') break;
      const task = goal.tasks.find((t) => t.n === n);
      const key = `${id}:${n}`;
      if (!task || task.state !== 'waiting' || taskWaitsOn(goal, task) || this.starting.has(key)) continue;
      this.starting.add(key);
      try {
        const hired = await this.office.hire(goal, task, {
          onHired: (agent) => void this.hired(id, task, agent),
          stillWanted: () => this.wanted(id, task),
          onDropped: (why) => this.dropped(id, task, why),
        });
        if (hired === 'withdrawn') {
          said.push(`#${n} ${task.title} was not started: the mission was paused, cancelled or changed as its worker was being hired.`);
        } else if (hired === 'queued') {
          if (this.wanted(id, task)) {
            this.setTask(id, n, { state: 'queued' });
            said.push(`#${n} ${task.title} is queued for a free desk.`);
          } else if (this.store.getGoal(id)?.state !== 'running') this.office.unqueue(id);
        } else if (this.hired(id, task, hired)) {
          said.push(`#${n} ${task.title}: ${hired.name} was hired.`);
        } else {
          said.push(`#${n} ${task.title}: ${hired.name} was let go, as the plan changed while they were being hired.`);
        }
      } catch (err) {
        const reason = `No worker could be hired: ${(err as Error).message}`;
        // The user may have skipped it, or paused, cancelled or changed the goal, while the hire was under way: their step stands.
        // One refused as the office closed is tried again when it opens.
        if (this.open && this.wanted(id, task)) {
          this.setTask(id, n, { state: 'failed', reason });
          this.note(goal, `#${n} ${task.title} failed. ${reason}`);
        }
        said.push(`#${n} ${task.title} failed. ${reason}`);
      } finally {
        this.starting.delete(key);
      }
    }
    return said;
  }

  /**
   * Once the office has opened the account and its workers can be hired:
   * marks each goal worker a restart stopped, and nobody picked back up, so
   * its task shows it for Retry; then starts what is ready in every running goal.
   */
  async startAll(): Promise<void> {
    for (const goal of this.store.listGoals(['running', 'paused'])) {
      for (const task of goal.tasks) {
        const worker = task.state === 'working' && task.agentId ? this.office.worker(task.agentId) : null;
        if (!worker || worker.status !== 'idle' || worker.sessionLive) continue;
        const reason = `${worker.name} stopped when the office closed. Retry to start them again.`;
        this.note(this.setTask(goal.id, task.n, { state: 'failed', reason }), `#${task.n} ${task.title}: ${reason}`);
      }
    }
    for (const goal of this.store.listGoals(['running'])) await this.startReady(goal.id);
  }

  /**
   * A worker was started for `task`, as it read when the hire began, the goal
   * still wanting it then: true if it stays on it. A goal paused or cancelled
   * since keeps it, as workers already at work keep going, and one the user
   * skipped since stays skipped, with the worker on it for them to finish
   * with. One whose task a changed plan replaced, or someone else took, is let go.
   */
  private hired(id: number, task: GoalTask, agent: Agent): boolean {
    const now = this.store.getGoal(id)?.tasks.find((t) => t.n === task.n);
    if (!now || !sameTask(now, task) || now.agentId || !['waiting', 'queued', 'skipped'].includes(now.state)) {
      this.office.release(agent.id);
      return false;
    }
    this.setTask(id, task.n, now.state === 'skipped' ? { agentId: agent.id } : { state: 'working', reason: null, agentId: agent.id, prUrl: agent.prUrl });
    return true;
  }

  /**
   * Whether the goal still wants a hire for `task`, as it read when the hire
   * began: the goal runs, and the task is that same one, waiting or queued,
   * with nobody on it. Not after a pause, a cancel, a skip, or a changed plan,
   * which may put another task at its number.
   */
  private wanted(id: number, task: GoalTask): boolean {
    const goal = this.store.getGoal(id);
    const now = goal?.tasks.find((t) => t.n === task.n);
    return goal?.state === 'running' && !!now && sameTask(now, task) && !now.agentId && (now.state === 'waiting' || now.state === 'queued');
  }

  /**
   * A hire that waited at the door was dropped: no longer wanted, so its task
   * waits to start again once the goal runs, or it could not be seated, so it
   * failed with why, for Retry, and Pam hears of it.
   */
  private dropped(id: number, queued: GoalTask, why: string | null): void {
    const { n } = queued;
    const task = this.store.getGoal(id)?.tasks.find((t) => t.n === n);
    if (!task || !sameTask(task, queued) || task.state !== 'queued' || task.agentId) return;
    if (why === null) {
      this.setTask(id, n, { state: 'waiting' });
      return;
    }
    const reason = `No worker could be hired: ${why}`;
    const failed = this.setTask(id, n, { state: 'failed', reason });
    if (!goalClosed(failed)) this.note(failed, `#${n} ${task.title} failed. ${reason}`);
  }

  /** The goal and task a worker is on, from its own goal. */
  private taskOf(agent: Pick<Agent, 'id' | 'goalId'>): { goal: Goal; task: GoalTask } | null {
    if (agent.goalId == null) return null;
    const goal = this.store.getGoal(agent.goalId);
    const task = goal?.tasks.find((t) => t.agentId === agent.id);
    return goal && task ? { goal, task } : null;
  }

  /**
   * Whether a worker's PR merges itself: it is on the last task in its repo of
   * a goal that runs, whose PR carries the goal's work there, and the user
   * hasn't skipped that task. Any other task has no PR to merge.
   */
  autoMerges(agent: Pick<Agent, 'id' | 'goalId'>): boolean {
    const found = this.taskOf(agent);
    return found?.goal.state === 'running' && found.task.state !== 'skipped' && lastInRepo(found.goal, found.task);
  }

  /** Whether a worker's task ends with no PR of its own: it is on a goal, and not the last task in its repo. */
  endsWithoutPr(agent: Pick<Agent, 'id' | 'goalId'>): boolean {
    const found = this.taskOf(agent);
    return !!found && !lastInRepo(found.goal, found.task);
  }

  /**
   * A worker whose task has no PR of its own finished it: its work is on its
   * branch, for the next task in its repo to build on, and what waits on it
   * starts. False when its task is not one of those, or already finished.
   */
  taskDone(agent: Pick<Agent, 'id' | 'goalId'>): boolean {
    const found = this.taskOf(agent);
    if (!found || taskFinished(found.task) || lastInRepo(found.goal, found.task)) return false;
    const saved = this.setTask(found.goal.id, found.task.n, { state: 'done', reason: null });
    void this.afterFinished(saved);
    return true;
  }

  /** The branch a goal worker's task starts from, as branchBefore, or null. */
  startBranch(agent: Pick<Agent, 'id' | 'goalId'>): string | null {
    const found = this.taskOf(agent);
    return found ? this.branchBefore(found.goal, found.task) : null;
  }

  /**
   * The branch a task's work starts from: that of the nearest task before it
   * in its repo that is done, whose branch holds the work of those before it
   * too. Null when none is, so it starts from the repo's base branch.
   */
  branchBefore(goal: Goal, task: Pick<GoalTask, 'n' | 'repo'>): string | null {
    const done = tasksBefore(goal, task).filter((t) => (t.state === 'done' || t.state === 'merged') && t.agentId).at(-1);
    return done ? this.store.getAgent(done.agentId!)?.branch ?? null : null;
  }

  /**
   * Moves a worker's task on from what the worker did: hired and working,
   * needing the user, its PR open, merged, or failed. A merge starts the tasks
   * waiting on it. A task held for a refused merge stays so while its PR rests
   * as it was.
   */
  onWorker(agent: Agent): void {
    const found = this.taskOf(agent);
    if (!found) return;
    const { goal, task } = found;
    if (taskFinished(task)) return;
    // A stuck review holds its task at Needs you while its worker rests; working again, a new review or an error moves it on.
    if (task.reviewStuck && !agent.prUrl && (agent.status === 'idle' || agent.status === 'needs_you')) return;
    let next: Partial<GoalTask>;
    if (agent.status === 'pr_merged') next = { state: 'merged', reason: null, prUrl: agent.prUrl };
    else if (agent.status === 'error') next = { state: 'failed', reason: `${agent.name} hit an error: ${agent.lastError ?? 'it stopped'}` };
    else if (agent.status === 'needs_you') next = { state: 'needs_you', reason: `${agent.name} needs you: ${agent.bubble || 'a question in their chat'}` };
    else if (agent.status === 'review' && task.state === 'needs_you' && task.prUrl === agent.prUrl) return;
    // Marked done is the worker leaving, which onWorkerLeft hears.
    else if (agent.status === 'done') return;
    else if (agent.prUrl && !['working', 'starting', 'fixing_findings'].includes(agent.status)) next = { state: 'pr_open', reason: null, prUrl: agent.prUrl };
    else next = { state: 'working', reason: null, prUrl: agent.prUrl };
    if (next.state === task.state && next.reason === task.reason && (next.prUrl === undefined || next.prUrl === task.prUrl)) return;
    const saved = this.setTask(goal.id, task.n, next);
    if (next.state === 'needs_you' || next.state === 'failed') this.note(saved, `#${task.n} ${task.title}: ${next.reason}`);
    if (next.state === 'merged') void this.afterFinished(saved);
  }

  /** Auto-merge refused a goal PR: its task waits on the user, who hears why once. */
  mergeRefused(agent: Pick<Agent, 'id' | 'goalId'>, reason: string): void {
    const found = this.taskOf(agent);
    if (!found || taskFinished(found.task)) return;
    const { goal, task } = found;
    const why = `Its PR didn't merge itself. ${reason}`;
    if (task.state === 'needs_you' && task.reason === why) return;
    const saved = this.setTask(goal.id, task.n, { state: 'needs_you', reason: why });
    this.note(saved, `#${task.n} ${task.title}: ${why}`);
  }

  /**
   * A worker's review stalled, or stopped or ended before it passed, before
   * its task has a PR (issue #92): the task waits on the user to Retry the
   * review or Count it as reviewed, and Pam hears `why` once.
   */
  reviewStuck(agent: Pick<Agent, 'id' | 'goalId' | 'prUrl'>, why: string): void {
    const found = this.taskOf(agent);
    if (!found || agent.prUrl || taskFinished(found.task) || found.task.prUrl) return;
    const { goal, task } = found;
    const reason = `${why} ${STUCK_NEXT}`;
    if (task.state === 'needs_you' && task.reviewStuck && task.reason === reason) return;
    const saved = this.setTask(goal.id, task.n, { state: 'needs_you', reason, reviewStuck: true });
    const again = savedList(this.store.getMeta(PAM_RETRIED_KEY)).includes(`${goal.id}:${task.n}`) ? ' It was retried once already.' : '';
    if (!goalClosed(saved)) this.note(saved, `#${task.n} ${task.title}: ${reason}${again}`);
  }

  /** A worker was let go or marked done before its task's PR merged. */
  onWorkerLeft(agent: Pick<Agent, 'id' | 'goalId' | 'name'>): void {
    const found = this.taskOf(agent);
    if (!found || taskFinished(found.task)) return;
    const { goal, task } = found;
    const reason = leftReason(agent.name, goal, task);
    const saved = this.setTask(goal.id, task.n, { state: 'failed', reason });
    if (!goalClosed(saved)) this.note(saved, `#${task.n} ${task.title}: ${reason}`);
  }

  /** A task is done, merged or was skipped: what waits on it starts, and a goal with nothing left is done. */
  private async afterFinished(goal: Goal): Promise<void> {
    if (goal.tasks.every(taskFinished) && !goalClosed(goal)) {
      const done = this.save({ ...goal, state: 'done' });
      this.note(done, `Done: all ${done.tasks.length} tasks are finished.`);
      return;
    }
    await this.startReady(goal.id);
  }

  /**
   * Puts every goal back as the database and the workers have it, after a
   * restart: a hire that waited at the door is gone with the queue, and a
   * worker may have merged, failed or left meanwhile. Hires nothing; startAll does.
   */
  restore(): void {
    this.open = true;
    // What Pam had yet to be told when the office stopped, told now, in the account it is about.
    this.notes = savedNotes(this.store.getMeta(NOTES_KEY));
    if (this.notes.length) this.flush();
    for (const goal of this.store.listGoals(['proposed', 'running', 'paused'])) {
      let changed = false;
      const tasks = goal.tasks.map((task): GoalTask => {
        if (taskFinished(task)) return task;
        if (task.state === 'queued' && !task.agentId) {
          changed = true;
          return { ...task, state: 'waiting' };
        }
        if (!task.agentId) return task;
        const worker = this.office.worker(task.agentId);
        if (!worker) {
          changed = true;
          const name = this.store.getAgent(task.agentId)?.name ?? 'Its worker';
          return { ...task, state: 'failed', reason: leftReason(name, goal, task), reviewStuck: undefined };
        }
        if (worker.status === 'pr_merged') {
          changed = true;
          return { ...task, state: 'merged', reason: null, prUrl: worker.prUrl };
        }
        return task;
      });
      // A goal whose last task finished just before the office stopped is done, though nothing else changed.
      const finished = tasks.every(taskFinished) && goal.state !== 'proposed';
      if (!changed && !finished) continue;
      const saved = changed ? this.save({ ...goal, tasks }) : goal;
      if (!finished) continue;
      const done = this.save({ ...saved, state: 'done' });
      this.note(done, `Done: all ${done.tasks.length} tasks are finished.`);
    }
  }

  /** What goal_status says: one goal whole, briefs and all, or every goal still open in short. */
  status(id?: number): string {
    if (id !== undefined) return describeGoal(this.get(id), true);
    const open = this.store.listGoals(['proposed', 'running', 'paused']);
    const recent = this.store.listGoals(['done', 'cancelled'], 3);
    if (!open.length && !recent.length) return 'No missions yet.';
    return [...open, ...recent].map((g) => describeGoal(g, false)).join('\n\n');
  }

  /**
   * What Pam is told, gathered for a moment so things that happen together
   * reach her as one message. Saved as it comes, so once the office has closed
   * this account it waits there, and she is told when the account opens again.
   */
  private note(goal: Goal, line: string): void {
    this.notes.push({ goal: goal.title, line });
    this.store.setMeta(NOTES_KEY, JSON.stringify(this.notes));
    if (this.noteTimer || !this.open) return;
    this.noteTimer = setTimeout(() => this.flush(), this.noteDelayMs);
    this.noteTimer.unref?.();
  }

  /** Tells Pam's chat everything gathered, as one message, by goal. */
  flush(): void {
    if (this.noteTimer) clearTimeout(this.noteTimer);
    this.noteTimer = null;
    const notes = this.notes;
    this.notes = [];
    if (!notes.length) return;
    this.store.setMeta(NOTES_KEY, '[]');
    const goals = [...new Set(notes.map((n) => n.goal))];
    const text = goals
      .map((g) => [`**Mission: ${g}**`, ...notes.filter((n) => n.goal === g).map((n) => `- ${n.line}`)].join('\n'))
      .join('\n\n');
    this.office.tellPam(`${text}\n\nThe Missions tab has the details.`);
  }

  /**
   * For the office closing this account, or switching to another: nothing
   * more starts, and this waits for the starts under way, so all they write
   * lands in this account. What Pam has yet to be told stays saved for when it opens again.
   */
  async stop(): Promise<void> {
    this.open = false;
    if (this.noteTimer) clearTimeout(this.noteTimer);
    this.noteTimer = null;
    await Promise.all(this.starts);
  }

  private setTask(id: number, n: number, patch: Partial<GoalTask>): Goal {
    const goal = this.store.getGoal(id)!;
    // A stuck review holds its task at Needs you: any other move clears it.
    const moved = patch.state !== undefined && patch.reviewStuck === undefined ? { reviewStuck: undefined } : {};
    return this.save({ ...goal, tasks: goal.tasks.map((t) => (t.n === n ? { ...t, ...moved, ...patch } : t)) });
  }

  private save(goal: Goal): Goal {
    const saved = this.store.saveGoal(goal);
    this.publish(saved);
    return saved;
  }

  private publish(goal: Goal): void {
    this.bus.emit({ type: 'goal.updated', goal });
  }
}

/** Whether two tasks are the same work: the same title, repo, brief and tasks waited on. */
function sameTask(a: Omit<PlannedTask, 'size'>, b: Omit<PlannedTask, 'size'>): boolean {
  return a.title === b.title && a.repo === b.repo && a.brief === b.brief && a.after.join() === b.after.join();
}

/** What Pam had yet to be told, as saved; nothing for anything that isn't. */
function savedNotes(raw: string | null): Array<{ goal: string; line: string }> {
  try {
    const parsed: unknown = JSON.parse(raw ?? '[]');
    return Array.isArray(parsed) ? parsed.filter((n): n is { goal: string; line: string } => typeof n?.goal === 'string' && typeof n?.line === 'string') : [];
  } catch {
    return [];
  }
}

/** A list of strings as saved, such as the tasks Pam has retried; nothing for anything that isn't. */
function savedList(raw: string | null): string[] {
  try {
    const parsed: unknown = JSON.parse(raw ?? '[]');
    return Array.isArray(parsed) ? parsed.filter((k): k is string => typeof k === 'string') : [];
  } catch {
    return [];
  }
}

/** A goal in words, for goal_status: its state and progress, then a line per task. With `briefs`, each task's brief too. */
export function describeGoal(goal: Goal, briefs: boolean): string {
  const { finished, total } = goalProgress(goal);
  const lines = [`Mission ${goal.id}: ${goal.title} (${GOAL_STATE_LABELS[goal.state]}, ${finished} of ${total} finished)`];
  for (const w of goal.warnings) lines.push(`Warning: ${w}`);
  if (goal.state === 'proposed') for (const r of goal.newRepos) lines.push(`New repo: ${r.github}, made private on GitHub and at ${r.path} when the user approves.`);
  for (const t of goal.tasks) {
    const parts = [`${t.n}. ${t.title} [${basename(t.repo)}${t.size ? `, ${t.size}` : ''}]: ${GOAL_TASK_STATE_LABELS[t.state]}`];
    if (lastInRepo(goal, t)) parts.push(`Opens the PR in ${basename(t.repo)}.`);
    if (t.reason) parts.push(t.reason);
    const waits = t.state === 'waiting' ? taskWaitsOn(goal, t) : null;
    if (waits) parts.push(`${waits}.`);
    if (t.agentId) parts.push(`Worker ID ${t.agentId}.`);
    if (t.prUrl) parts.push(`PR ${t.prUrl}`);
    lines.push(parts.join(' '));
    if (briefs) lines.push(`   Brief: ${t.brief.replace(/\n+/g, ' ')}`);
  }
  return lines.join('\n');
}

/** Why a task failed when its worker left before it finished: before its part was done, or, for the last task in its repo, before its PR merged. */
function leftReason(name: string, goal: Goal, task: GoalTask): string {
  return lastInRepo(goal, task)
    ? `${name} left before the PR merged. If it did merge, Skip this task; or Retry to hire someone new.`
    : `${name} left before finishing this task. Retry to hire someone new.`;
}

/**
 * What a worker on a goal task is told: its task first, then the goal around
 * it, and how its part ends: with no PR, its work committed for the next task
 * in its repo to build on, or, the last task in its repo, with the one PR that
 * carries the goal's work there.
 */
export function taskBrief(goal: Goal, task: GoalTask): string {
  const others = goal.tasks.map((t) => {
    if (t.n === task.n) return `${t.n}. ${t.title} (${basename(t.repo)}): this one`;
    const waits = t.state === 'waiting' ? taskWaitsOn(goal, t) : null;
    return `${t.n}. ${t.title} (${basename(t.repo)}): ${waits ?? GOAL_TASK_STATE_LABELS[t.state].toLowerCase()}`;
  });
  const repo = basename(task.repo);
  const before = tasksBefore(goal, task).filter((t) => t.state !== 'skipped');
  const builds = before.length
    ? `Your branch starts from the work of ${andList(before.map((t) => `#${t.n}`))} in ${repo}: build on it, and leave it in place.`
    : `You are the first task in ${repo}, so your branch starts from its base branch.${goal.newRepos.some((r) => r.path === task.repo) ? ` ${repo} is new, made for this mission: it has only a README so far.` : ''}`;
  const ending = lastInRepo(goal, task)
    ? `You are the last task in ${repo}, so your branch holds the whole mission's work there. When your part is done, open one PR for the mission against the base branch, titled after the mission, saying what each task in ${repo} did. Once it merges, the tasks that wait on it start.`
    : `Your task has no PR of its own: commit your work on your branch, and do not push it or open a PR. When your part is done and committed, print \`${READY_FOR_REVIEW} <commit sha>\` on its own line. The office has it reviewed if reviews are on, then the next task in ${repo} builds on your branch.`;
  return [
    `${task.title} (mission "${goal.title}", task #${task.n} of ${goal.tasks.length})`,
    '',
    task.brief,
    '',
    '## The mission around it',
    '',
    `Pam planned the mission "${goal.title}" as these tasks, and the user approved the plan:`,
    ...others,
    '',
    `Do your task only; the others are other workers'. To read their briefs and where they stand, call the office goal_status tool. ${builds}`,
    '',
    ending,
  ].join('\n');
}
