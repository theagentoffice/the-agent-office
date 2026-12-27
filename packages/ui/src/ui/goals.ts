/**
 * Goals (issue #72): what Pam plans and the office runs. The Goals tab beside
 * Hire and Workers lists them, and opens one to its tasks, with what each
 * waits on, its worker, PR and blocker. Pam's plan card is drawn here too,
 * from the goal itself as it stands, never from her words.
 */

import {
  BUILT_IN_PAM_ID,
  GOAL_STATE_LABELS,
  GOAL_TASK_STATE_LABELS,
  goalProgress,
  lastInRepo,
  taskDeps,
  taskSkippable,
  taskWaitsOn,
  type Agent,
  type AgentStatus,
  type Goal,
  type GoalTask,
  type GoalStep,
  type GoalTaskAction,
  type Message,
} from '@shared';
import type { Store } from '../state/store.js';
import { api } from '../net/client.js';
import { $, clear, el, iconSvg } from './dom.js';
import { CLASSIC_SIDE_SIZE, CLASSIC_SIDE_SPLIT_SIZE, mountPanelResize } from './panel-resize.js';
import { classicSide } from './classic.js';
import { STATUS_LABELS } from './worker.js';

/** The repo's folder name, as the plan names it. */
const repoName = (path: string): string => path.split('/').filter(Boolean).at(-1) ?? path;

/** "2 of 4 finished", and how many wait on the user. */
export function goalLine(goal: Goal): string {
  const { finished, total, needsYou } = goalProgress(goal);
  return `${finished} of ${total} finished${needsYou ? ` · ${needsYou} need${needsYou === 1 ? 's' : ''} you` : ''}`;
}

/**
 * What one task offers from the Goals tab: Retry once it failed, once its PR
 * didn't merge itself, or once its review stalled or stopped, which may also be
 * counted as reviewed (issue #92); Skip until it is finished, but not the last
 * task in its repo while its PR has earlier work there to carry. None before
 * the plan is approved, or once the goal is over. A worker's own question is
 * answered in its chat instead.
 */
export function taskActions(goal: Goal, task: GoalTask): Record<GoalTaskAction, boolean> {
  // Only an approved goal's tasks move on: a skip could finish a plan nobody approved.
  if (goal.state !== 'running' && goal.state !== 'paused') return { retry: false, review_passed: false, skip: false };
  const stuck = task.state === 'needs_you' && !!task.reviewStuck;
  return { retry: task.state === 'failed' || (task.state === 'needs_you' && !!task.prUrl) || stuck, review_passed: stuck, skip: taskSkippable(goal, task) };
}

const TASK_ACTION_LABELS: Record<GoalTaskAction, string> = { retry: 'Retry', review_passed: 'Count it as reviewed', skip: 'Skip' };

/** What a task's button says to a screen reader: the action, then which task. */
export function taskActionLabel(task: GoalTask, action: GoalTaskAction): string {
  return action === 'review_passed' ? `Count task ${task.n}, ${task.title}, as reviewed` : `${TASK_ACTION_LABELS[action]} task ${task.n}, ${task.title}`;
}

/** The steps a goal offers in the state it is in. */
export function goalSteps(goal: Goal): GoalStep[] {
  switch (goal.state) {
    case 'proposed':
      // A changed plan that already has work under way is cancelled rather than thrown away.
      return goal.tasks.some((t) => t.state !== 'waiting') ? ['approve', 'cancel'] : ['approve', 'discard'];
    case 'running':
      return ['pause', 'cancel'];
    case 'paused':
      return ['resume', 'cancel'];
    case 'done':
    case 'cancelled':
      return goal.removed ? [] : ['remove'];
    default:
      return [];
  }
}

const STEP_LABELS = { approve: 'Approve and start', discard: 'Discard', pause: 'Pause', resume: 'Resume', cancel: 'Cancel mission', remove: 'Remove' } as const;

/** The goals the Missions tab lists: all but those the user removed. */
export function listedGoals(goals: readonly Goal[]): Goal[] {
  return goals.filter((g) => !g.removed);
}

/** A task's line under its title: its repo and size, whether it opens its repo's PR, then what it waits on. */
export function taskMeta(goal: Goal, task: GoalTask): string {
  const waits = task.state === 'waiting' ? taskWaitsOn(goal, task) : null;
  return [repoName(task.repo), task.size, lastInRepo(goal, task) ? 'opens the PR' : null, waits].filter(Boolean).join(' · ');
}

async function step(store: Store, run: () => Promise<unknown>): Promise<void> {
  try {
    await run();
  } catch (err) {
    store.fail('worker', err);
  }
}

function goalButton(store: Store, goal: Goal, action: GoalStep): HTMLButtonElement {
  const button = el('button', `btn small${action === 'approve' ? ' primary' : action === 'cancel' || action === 'discard' ? ' danger' : ''}`, STEP_LABELS[action]);
  button.type = 'button';
  button.dataset.focus = `goal-${goal.id}-${action}`;
  button.addEventListener('click', () => {
    button.disabled = true;
    void step(store, () => api.goalMessage({ type: `goal.${action}`, goalId: goal.id })).finally(() => (button.disabled = false));
  });
  return button;
}

/** A state as a pill, in the colour of the worker status it is most like, so it reads the same as the Workers list. */
function pill(label: string, like: AgentStatus): HTMLElement {
  const p = el('span', 'pill goal-pill', label);
  p.style.setProperty('--st', STATUS_LABELS[like].color);
  p.dataset.status = like;
  return p;
}

const TASK_TONES: Record<GoalTask['state'], AgentStatus> = {
  waiting: 'idle', queued: 'idle', working: 'working', needs_you: 'needs_you', done: 'done', pr_open: 'review', merged: 'pr_merged', failed: 'error', skipped: 'idle',
};
const GOAL_TONES: Record<Goal['state'], AgentStatus> = {
  proposed: 'needs_you', running: 'working', paused: 'idle', done: 'pr_merged', cancelled: 'idle', discarded: 'idle',
};

/** One task in a goal's detail: its state, worker, PR and blocker, and what can be done about it. */
function taskRow(store: Store, goal: Goal, task: GoalTask, agents: Agent[]): HTMLElement {
  const row = el('li', `goal-task${task.state === 'needs_you' || task.state === 'failed' ? ' stuck' : ''}`);
  const head = el('div', 'row');
  head.append(el('b', null, `#${task.n} ${task.title}`), pill(GOAL_TASK_STATE_LABELS[task.state], TASK_TONES[task.state]));
  row.appendChild(head);
  row.appendChild(el('span', 'm', taskMeta(goal, task)));
  const worker = task.agentId ? agents.find((a) => a.id === task.agentId) : undefined;
  if (worker) row.appendChild(el('span', 'm', `Worker: ${worker.name}`));
  if (task.reason) row.appendChild(el('p', 'goal-reason', task.reason));
  const actions = el('div', 'goal-actions');
  if (task.prUrl) {
    const pr = el('a', 'btn small', 'Open PR');
    pr.href = task.prUrl;
    pr.target = '_blank';
    pr.rel = 'noreferrer';
    pr.dataset.focus = `task-${goal.id}-${task.n}-pr`;
    actions.appendChild(pr);
  }
  if (worker) {
    const chat = el('button', 'btn small', 'Open chat');
    chat.type = 'button';
    chat.dataset.focus = `task-${goal.id}-${task.n}-chat`;
    chat.addEventListener('click', () => store.selectAgent(worker.id));
    actions.appendChild(chat);
  }
  const can = taskActions(goal, task);
  for (const action of ['retry', 'review_passed', 'skip'] as GoalTaskAction[]) {
    if (!can[action]) continue;
    const button = el('button', 'btn small', TASK_ACTION_LABELS[action]);
    button.type = 'button';
    button.dataset.focus = `task-${goal.id}-${task.n}-${action}`;
    button.setAttribute('aria-label', taskActionLabel(task, action));
    button.addEventListener('click', () => {
      button.disabled = true;
      void step(store, () => api.goalMessage({ type: 'goal.task.action', goalId: goal.id, n: task.n, action })).finally(() => (button.disabled = false));
    });
    actions.appendChild(button);
  }
  if (actions.childElementCount) row.appendChild(actions);
  return row;
}

/** Warnings about repos whose PRs can never merge themselves, as the plan card and the goal's detail show them. */
/** What a plan waiting for approval makes as it is approved: each new repo, private on GitHub under its owner. */
export function newRepoLines(goal: Goal): string[] {
  if (goal.state !== 'proposed') return [];
  return goal.newRepos.map((r) => {
    const [owner, name] = r.github.split('/');
    return `${name}: private on GitHub under ${owner}, and on this Mac`;
  });
}

function newReposBox(goal: Goal): HTMLElement | null {
  const lines = newRepoLines(goal);
  if (!lines.length) return null;
  const box = el('div', 'goal-new-repos');
  box.setAttribute('role', 'note');
  box.appendChild(el('b', null, lines.length === 1 ? 'Approving makes a new repo' : 'Approving makes new repos'));
  const list = box.appendChild(el('ul'));
  goal.newRepos.forEach((r, i) => {
    const li = list.appendChild(el('li', null, lines[i]!));
    li.title = r.path;
  });
  return box;
}

function warningsBox(goal: Goal): HTMLElement | null {
  if (!goal.warnings.length) return null;
  const box = el('div', 'goal-warnings');
  box.setAttribute('role', 'note');
  box.appendChild(el('b', null, "Some PRs won't merge themselves"));
  const list = box.appendChild(el('ul'));
  for (const w of goal.warnings) list.appendChild(el('li', null, w));
  return box;
}

export function mountGoalsPanel(store: Store): void {
  const panel = $<HTMLElement>('goalsPanel');
  const list = $<HTMLElement>('goalsList');
  const open = $<HTMLButtonElement>('openGoals');
  mountPanelResize(panel, $<HTMLElement>('goalsResize'), [CLASSIC_SIDE_SIZE, CLASSIC_SIDE_SPLIT_SIZE], classicSide);
  open.addEventListener('click', () =>
    store.patch({ goalsOpen: !store.state.goalsOpen, ticketPanelOpen: false, workersOpen: false, settingsOpen: false, ideasOpen: false, messagesOpen: false, memoryOpen: false }),
  );
  $('closeGoals').addEventListener('click', () => store.patch({ goalsOpen: false }));

  /** The goal open in the detail, or null for the list. */
  let shown: number | null = null;
  let drawn = '';

  const openGoal = (id: number | null): void => {
    const back = shown;
    shown = id;
    drawn = '';
    draw(store.state);
    // Keyboard users land on the detail's first control, and back on the goal they came from.
    const target = id !== null ? list.querySelector<HTMLElement>('[data-focus="goals-back"]') : list.querySelector<HTMLElement>(`[data-focus="goal-row-${back}"]`);
    target?.focus();
  };

  const draw = (state: typeof store.state): void => {
    const goals = listedGoals(state.goals);
    // The Office view's button, once there is a goal to show; Classic has the tab.
    open.hidden = !goals.length && !state.goalsOpen;
    panel.hidden = !state.goalsOpen;
    if (panel.hidden) {
      drawn = '';
      return;
    }
    const goal = shown !== null ? goals.find((g) => g.id === shown) ?? null : null;
    // A goal removed while open, from here or another window, goes back to the list.
    const gone = shown !== null && !goal;
    if (gone) shown = null;
    const key = JSON.stringify([shown, state.goals, state.agents.map((a) => [a.id, a.name])]);
    if (key === drawn) return;
    drawn = key;
    // A redraw keeps the keyboard where it was.
    const focused = (document.activeElement as HTMLElement | null)?.dataset?.focus;
    clear(list);
    const running = goals.filter((g) => g.state === 'running').length;
    $('goalsSub').textContent = goals.length ? `${goals.length} ${goals.length === 1 ? 'mission' : 'missions'}${running ? `, ${running} running` : ''}` : '';
    if (goal) drawGoal(goal, state.agents);
    else drawList(goals);
    // Keyboard users whose goal was removed here land on New mission, at the top of the list; focus elsewhere stays put.
    const active = document.activeElement;
    const target = gone && (!active || active === document.body || panel.contains(active)) ? 'goals-new' : focused;
    if (target) list.querySelector<HTMLElement>(`[data-focus="${target}"]`)?.focus();
  };

  const drawList = (goals: Goal[]): void => {
    list.appendChild(aboutMissions());
    const start = el('button', 'btn small primary goals-new', 'New mission');
    start.type = 'button';
    start.dataset.focus = 'goals-new';
    start.addEventListener('click', () => askPamForMission(store));
    list.appendChild(start);
    if (!goals.length) {
      list.appendChild(el('p', 'empty goals-empty', 'No missions yet.'));
      return;
    }
    const ul = el('ul', 'goal-list');
    for (const goal of goals) {
      const li = el('li');
      const row = el('button', 'ticket goal-row');
      row.type = 'button';
      row.dataset.focus = `goal-row-${goal.id}`;
      const { finished, total, needsYou } = goalProgress(goal);
      row.setAttribute('aria-label', `${goal.title}, ${GOAL_STATE_LABELS[goal.state]}, ${goalLine(goal)}`);
      const head = el('span', 'row');
      head.append(el('b', null, goal.title), pill(GOAL_STATE_LABELS[goal.state], GOAL_TONES[goal.state]));
      row.appendChild(head);
      const bar = el('span', 'goal-bar');
      bar.setAttribute('aria-hidden', 'true');
      bar.appendChild(el('i')).style.width = `${total ? Math.round((finished / total) * 100) : 0}%`;
      row.appendChild(bar);
      const line = el('span', 'm', `${finished} of ${total} finished`);
      if (needsYou) line.appendChild(el('span', 'goal-needs', `${needsYou} need${needsYou === 1 ? 's' : ''} you`));
      row.appendChild(line);
      row.addEventListener('click', () => openGoal(goal.id));
      li.appendChild(row);
      ul.appendChild(li);
    }
    list.appendChild(ul);
  };

  const drawGoal = (goal: Goal, agents: Agent[]): void => {
    const back = el('button', 'btn small goals-back');
    back.type = 'button';
    back.innerHTML = `${iconSvg('<polyline points="15 18 9 12 15 6"/>')}Back`;
    back.setAttribute('aria-label', 'Back to all missions');
    back.dataset.focus = 'goals-back';
    back.addEventListener('click', () => openGoal(null));
    list.appendChild(back);
    const head = el('div', 'goal-head');
    const title = el('div', 'row');
    title.append(el('h3', null, goal.title), pill(GOAL_STATE_LABELS[goal.state], GOAL_TONES[goal.state]));
    head.appendChild(title);
    head.appendChild(el('span', 'm', goalLine(goal)));
    const steps = el('div', 'goal-actions');
    for (const action of goalSteps(goal)) steps.appendChild(goalButton(store, goal, action));
    if (steps.childElementCount) head.appendChild(steps);
    list.appendChild(head);
    const fresh = newReposBox(goal);
    if (fresh) list.appendChild(fresh);
    const warn = warningsBox(goal);
    if (warn) list.appendChild(warn);
    const tasks = el('ol', 'goal-tasks');
    tasks.setAttribute('aria-label', `Tasks of ${goal.title}`);
    for (const task of goal.tasks) tasks.appendChild(taskRow(store, goal, task, agents));
    list.appendChild(tasks);
  };

  /** Opens the tab on one goal, as the plan card's Open in Goals does. */
  showGoal = (id: number): void => {
    store.patch({ goalsOpen: true, ticketPanelOpen: false, workersOpen: false, settingsOpen: false, ideasOpen: false, messagesOpen: false, memoryOpen: false });
    openGoal(id);
  };

  store.subscribe(draw);
  draw(store.state);
}

const ABOUT_KEY = 'agent-office.missionsAbout';

/** Whether What's a mission? was left open this visit, which holds until a reload even where storage is blocked. */
let aboutChosen: boolean | undefined;

/** Whether What's a mission? is open as a new visit finds it: open, until the user closes it in this browser. */
export function savedAboutOpen(storage?: Pick<Storage, 'getItem'>): boolean {
  try {
    return (storage ?? localStorage).getItem(ABOUT_KEY) !== 'closed';
  } catch {
    return true;
  }
}

export function setAboutOpen(open: boolean, storage?: Pick<Storage, 'setItem'>): void {
  aboutChosen = open;
  try {
    (storage ?? localStorage).setItem(ABOUT_KEY, open ? 'open' : 'closed');
  } catch {
    // Storage blocked: the choice lasts until the page reloads.
  }
}

/** What's a mission?, above the list in plain words: open at first, and the user may fold it away. */
function aboutMissions(): HTMLDetailsElement {
  const about = el('details', 'goals-about');
  about.open = aboutChosen ?? savedAboutOpen();
  const head = el('summary', null, "What's a mission?");
  head.dataset.focus = 'goals-about';
  about.appendChild(head);
  about.appendChild(el('p', null, 'Work bigger than one task, like a feature that needs changes in your app and its API.'));
  const steps = el('ul');
  for (const line of [
    'Tell Pam what you want. She splits it into a few tasks and shows you the plan.',
    'Approve the plan once, and the office hires a worker for each task.',
    "In each repo the tasks run one after another, each building on the last. Different repos' tasks run at the same time.",
    'Each repo ends with one PR, which can merge itself once it passes every safety check.',
    'Pam only comes back to you when something needs you.',
  ]) steps.appendChild(el('li', null, line));
  about.appendChild(steps);
  about.addEventListener('toggle', () => {
    if (about.open !== (aboutChosen ?? savedAboutOpen())) setAboutOpen(about.open);
  });
  return about;
}

/** What New mission types in Pam's chat box, not sent, for the user to finish: it names a mission, so her mission planning is on once it is. */
export const NEW_MISSION_TEXT = 'Plan a mission: ';

/** Opens Pam's chat with NEW_MISSION_TEXT typed in its box, ready for the user to say what the mission is. */
function askPamForMission(store: Store): void {
  store.selectAgent(BUILT_IN_PAM_ID);
  const input = $<HTMLTextAreaElement>('chatInput');
  input.value = NEW_MISSION_TEXT;
  input.focus();
  input.setSelectionRange(NEW_MISSION_TEXT.length, NEW_MISSION_TEXT.length);
  input.dispatchEvent(new Event('input'));
}

/** Opens the Goals tab on a goal; set once the tab is mounted. */
let showGoal: (id: number) => void = () => undefined;

/**
 * Made once per message and kept current from the goal, which the chat's
 * redraws put back in place. Keyed by more than the id, which another
 * account's database hands out again.
 */
const planCards = new Map<string, { card: HTMLElement; draw: () => void }>();
const cardKey = (m: Message): string => `${m.agentId}:${m.id}:${m.createdAt}:${m.goalId}`;

/**
 * Pam's plan card: the numbered tasks, each with its repo, what it waits on
 * and a rough size, the warnings about repos that never merge themselves,
 * and Approve and start, Edit and Discard while the plan waits for approval.
 * Drawn from the goal in the store, so it follows every goal.updated.
 */
export function planCard(store: Store, m: Message & { goalId: number }): HTMLElement {
  const made = planCards.get(cardKey(m));
  if (made) {
    made.draw();
    return made.card;
  }
  const card = el('div', 'report-card plan-card');
  card.setAttribute('role', 'group');
  let drawn = '';
  const draw = (): void => {
    const goal = store.state.goals.find((g) => g.id === m.goalId);
    const key = JSON.stringify(goal ?? null);
    if (key === drawn) return;
    drawn = key;
    const focused = card.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.focus : undefined;
    clear(card);
    if (!goal) {
      card.setAttribute('aria-label', 'A plan that was discarded');
      card.appendChild(el('div', 'report-card-title', m.text));
      card.appendChild(el('p', 'm', 'This plan was discarded.'));
      return;
    }
    card.setAttribute('aria-label', `Plan: ${goal.title}`);
    const head = el('div', 'row');
    head.append(el('div', 'report-card-title', `Plan: ${goal.title}`), pill(GOAL_STATE_LABELS[goal.state], GOAL_TONES[goal.state]));
    card.appendChild(head);
    const tasks = el('ol', 'plan-tasks');
    for (const task of goal.tasks) {
      const li = el('li');
      li.appendChild(el('b', null, task.title));
      const deps = taskDeps(goal, task);
      const meta = [repoName(task.repo), task.size ? `size ${task.size}` : null, lastInRepo(goal, task) ? 'opens the PR' : null, deps.length ? `waits on ${deps.map((n) => `#${n}`).join(', ')}` : null];
      li.appendChild(el('span', 'm', meta.filter(Boolean).join(' · ')));
      if (goal.state !== 'proposed' || task.state !== 'waiting') li.appendChild(el('span', 'm plan-task-state', GOAL_TASK_STATE_LABELS[task.state]));
      tasks.appendChild(li);
    }
    card.appendChild(tasks);
    const fresh = newReposBox(goal);
    if (fresh) card.appendChild(fresh);
    const warn = warningsBox(goal);
    if (warn) card.appendChild(warn);
    const actions = el('div', 'report-ticket-actions');
    if (goal.state === 'proposed') {
      for (const action of goalSteps(goal)) {
        if (action === 'cancel') continue;
        actions.appendChild(goalButton(store, goal, action));
        // Edit sits between the two, and says what to change in Pam's own chat box.
        if (action === 'approve') {
          const edit = el('button', 'btn small', 'Edit');
          edit.type = 'button';
          edit.dataset.focus = `goal-${goal.id}-edit`;
          edit.addEventListener('click', () => {
            const input = document.getElementById('chatInput') as HTMLTextAreaElement | null;
            if (!input) return;
            input.value = `Change the plan for "${goal.title}": `;
            input.dispatchEvent(new Event('input', { bubbles: true }));
            input.focus();
          });
          actions.appendChild(edit);
        }
      }
    } else {
      actions.appendChild(el('span', 'm', goalLine(goal)));
      if (!goal.removed) {
        const see = el('button', 'btn small', 'Open in Missions');
        see.type = 'button';
        see.dataset.focus = `goal-${goal.id}-see`;
        see.addEventListener('click', () => showGoal(goal.id));
        actions.appendChild(see);
      }
    }
    card.appendChild(actions);
    if (focused) card.querySelector<HTMLElement>(`[data-focus="${focused}"]`)?.focus();
  };
  draw();
  planCards.set(cardKey(m), { card, draw });
  // A card out of the chat waits for the chat to put it back, which draws it then.
  store.subscribe(() => card.isConnected && draw());
  return card;
}
