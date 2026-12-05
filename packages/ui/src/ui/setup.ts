import {
  agentSetup,
  concreteSetup,
  listedModel,
  LOOK_CHOICES,
  nearestModel,
  startingEffort,
  NO_EFFORT_MODELS,
  parentOf,
  PERMISSION_HELP,
  PERMISSION_LEVELS,
  planPick,
  type Agent,
  type AgentStatus,
  type ModelMenu,
  type RunnerMode,
  type SetupChoice,
  type PermissionLevel,
  type RunnerSetup,
  type WorkerLook,
  type WorkerSetup,
} from '@shared';
import { el } from './dom.js';

/**
 * The three dropdowns a worker's setup is chosen with: permission level,
 * model and effort. Shared by the hire cards, the Workers list and Settings,
 * so the same words mean the same thing everywhere.
 *
 * Effort is greyed out for a model that has none, rather than hidden, so the
 * layout does not jump when the model changes. `permission: false` leaves
 * the permission dropdown out, for a worker whose permission is not the user's
 * to pick; `model: false` leaves model and effort out, for Settings' New workers,
 * where each coding agent has its own.
 */
export function setupControls(
  current: WorkerSetup,
  menu: ModelMenu,
  onChange: (setup: WorkerSetup) => void,
  opts: { permission?: boolean; model?: boolean } = {},
): { node: HTMLElement; value: () => WorkerSetup } {
  const wrap = el('div', 'setup');

  const picked = shownChoices(current, menu);
  const permission = select('Permission', PERMISSION_LEVELS, current.permission, PERMISSION_HELP);
  const model = select('Model', picked.model === null ? [{ value: null, label: 'Select a model', disabled: true }, ...menu.models] : menu.models, picked.model);
  const effort = select('Effort', menu.efforts, picked.effort);

  const value = (): WorkerSetup => {
    const m = model.input.value || null;
    return {
      permission: permission.input.value as PermissionLevel,
      model: m,
      effort: m && NO_EFFORT_MODELS.has(m) ? null : effort.input.value || null,
    };
  };
  const sync = (): void => {
    const m = model.input.value;
    effort.input.disabled = NO_EFFORT_MODELS.has(m);
    effort.input.title = effort.input.disabled ? 'This model has no effort setting' : '';
  };
  sync();

  // An agent with no effort levels at all, such as Cursor, whose models carry their own, shows none.
  const shown = [
    ...(opts.permission === false ? [] : [permission]),
    ...(opts.model === false ? [] : [model, ...(menu.efforts.length ? [effort] : [])]),
  ];
  for (const s of shown) {
    s.input.addEventListener('change', () => {
      sync();
      onChange(value());
    });
    // Picking from a dropdown inside a clickable row should not click the row.
    s.node.addEventListener('click', (e) => e.stopPropagation());
    wrap.appendChild(s.node);
  }
  return { node: wrap, value };
}

/** Hair, hat, face and outfit: what a worker wears in the office. Saved on every change. */
export function lookControls(current: WorkerLook, onChange: (patch: Partial<WorkerLook>) => void): HTMLElement {
  const wrap = el('div', 'setup');
  const parts: Array<[keyof WorkerLook, string]> = [
    ['hair', 'Hair'],
    ['hairColor', 'Hair colour'],
    ['hat', 'Hat'],
    ['face', 'Face'],
    ['outfit', 'Outfit'],
    ['shirtColor', 'Shirt colour'],
  ];
  for (const [key, label] of parts) {
    const s = select<string | null>(label, LOOK_CHOICES[key], current[key]);
    // An empty option is "Automatic", which the look stores as null.
    s.input.addEventListener('change', () => onChange({ [key]: s.input.value || null } as Partial<WorkerLook>));
    s.node.addEventListener('click', (e) => e.stopPropagation());
    wrap.appendChild(s.node);
  }
  return wrap;
}

export function shownChoices(current: Pick<WorkerSetup, 'model' | 'effort'>, menu: ModelMenu): Pick<WorkerSetup, 'model' | 'effort'> {
  const model = current.model && !menu.models.some((choice) => choice.value === listedModel(current.model, menu))
    ? null
    : concreteSetup(current, menu).model;
  return { model, effort: current.effort ?? startingEffort(menu) };
}

export function filledSetup(setup: WorkerSetup, defaults: WorkerSetup, menu: ModelMenu): WorkerSetup {
  return { ...setup, ...concreteSetup({ model: setup.model ?? defaults.model, effort: setup.effort ?? defaults.effort }, menu) };
}

export interface PlanPickState {
  agentId: string;
  key: string;
  setup: WorkerSetup;
}

export function planPickState(
  previous: PlanPickState | null,
  agent: Pick<Agent, 'id' | 'workPlan' | 'chosenModel' | 'effort' | 'permission' | 'workSetup'>,
  menu: ModelMenu,
): PlanPickState | null {
  if (!agent.workPlan) return previous?.agentId === agent.id ? null : previous;
  const key = JSON.stringify([agent.workPlan, agent.workSetup ?? null]);
  if (previous?.agentId === agent.id && previous.key === key) return previous;
  return { agentId: agent.id, key, setup: planPick(agent, menu) };
}

/** "Standard · Sonnet · High effort", for a row too small for the dropdowns. */
export function setupSummary(setup: WorkerSetup, menu: ModelMenu): string {
  const level = PERMISSION_LEVELS.find((p) => p.value === setup.permission)?.label ?? setup.permission;
  const m = setup.model ?? menu.startedOn?.model;
  const model = m ? (menu.models.find((c) => c.value === m)?.label ?? m) : 'Default model';
  const e = m && NO_EFFORT_MODELS.has(m) ? null : (setup.effort ?? menu.startedOn?.effort);
  const effort = e ? `${menu.efforts.find((c) => c.value === e)?.label ?? e} effort` : null;
  return [level, model, effort].filter(Boolean).join(' · ');
}

/**
 * A hire's setup, one labelled line each: permission, then the model it will
 * run on with the effort after it ("Opus 5.5 Medium").
 */
export function setupLines(setup: WorkerSetup, menu: ModelMenu): Array<{ label: string; text: string }> {
  const level = PERMISSION_LEVELS.find((p) => p.value === setup.permission)?.label ?? setup.permission;
  const { model: m, effort: e } = concreteSetup(setup, menu);
  const model = m ? (menu.models.find((c) => c.value === m)?.label ?? m) : "The agent's recommended model";
  const effort = e ? (menu.efforts.find((c) => c.value === e)?.label ?? e) : null;
  return [{ label: 'Permission', text: level }, { label: 'Model', text: effort ? `${model} ${effort}` : model }];
}

/**
 * The office's model and effort lists, named the way this worker's own
 * session names them: "Opus 5.5" rather than "Opus". Until it has started,
 * the office's own names are all there is.
 */
export function workerMenu(office: ModelMenu, own: ModelMenu | null | undefined): ModelMenu {
  const models = office.models.map((c) => {
    const label = own?.models.find((t) => t.value === c.value)?.label;
    return label ? { ...c, label } : c;
  });
  const startedOn = own?.startedOn ?? office.startedOn;
  const same = models.every((c, i) => c === office.models[i]) && startedOn === office.startedOn;
  return same ? office : { ...office, models, ...(startedOn ? { startedOn } : {}) };
}

/**
 * "Model: GPT-6 Sol · Effort: Medium", for the chat header. A worker left on
 * Default reads as what its session runs on. Effort is left off for a model
 * that has none.
 */
export function setupLine(agent: Pick<Agent, 'chosenModel' | 'effort' | 'modelMenu' | 'model'>, office: ModelMenu): string {
  const menu = workerMenu(office, agent.modelMenu);
  const name = (choices: SetupChoice[], value: string): string => choices.find((c) => c.value === value)?.label ?? value;
  const startedModel = menu.startedOn?.model;
  const model = agent.chosenModel
    ? name(menu.models, agent.chosenModel)
    : (agent.model ?? (startedModel ? name(menu.models, startedModel) : 'Default'));
  const line = `Model: ${model}`;
  const runsOn = agent.chosenModel ?? startedModel;
  if (runsOn && NO_EFFORT_MODELS.has(runsOn)) return line;
  const effort = agent.effort ?? menu.startedOn?.effort;
  return `${line} · Effort: ${effort ? name(menu.efforts, effort) : 'Default'}`;
}

/** A token count kept short for the chat header: 850, 45.2k, 100k, 1.5m. */
export function formatTokens(n: number): string {
  if (n < 1000) return String(n);
  const thousands = Math.round(n / 100) / 10;
  // 999,950 rounds up to 1000k, which reads better as 1m.
  if (thousands < 1000) return `${thousands}k`;
  return `${Math.round(n / 100_000) / 10}m`;
}

/**
 * A ring after the model and effort, `fraction` of it filled, with
 * "45.2k / 200k (22%) tokens in context" in its tooltip. `full` at 80% or
 * more, when a New chat is about due. Null for a CLI that has not said, which
 * shows nothing at all.
 */
export function contextLine(context: Agent['context']): { title: string; fraction: number; full: boolean } | null {
  if (!context) return null;
  const fraction = Math.min(1, context.used / context.size);
  const full = fraction >= 0.8;
  const about = context.estimated ? '~' : '';
  return {
    title: `${about}${formatTokens(context.used)} / ${formatTokens(context.size)} (${Math.floor(fraction * 100)}%) tokens in context${full ? ' — consider a New chat' : ''}`,
    fraction,
    full,
  };
}

/**
 * Where a worker works, one labelled line each: its worktree, or the repos it
 * reads and the notes folder it writes in until it has one.
 */
export function placeLines(
  agent: Pick<Agent, 'builtInPam' | 'branch' | 'repoPath' | 'worktreePath' | 'kind' | 'extraRepos'>,
): Array<{ label: string; text: string }> {
  if (agent.builtInPam) return [{ label: 'Reception', text: 'never creates a worktree' }];
  if (agent.branch) return [{ label: 'Worktree', text: `${agent.branch} · ${agent.worktreePath}` }];
  const notes = { label: 'Notes', text: agent.worktreePath };
  if (!agent.repoPath) return [notes];
  const repo = `${agent.repoPath} (read only${agent.kind === 'research' ? '' : ', no worktree yet'})`;
  const also = (agent.extraRepos ?? []).map((path) => ({ label: 'Also', text: `${path} (read only)` }));
  return [{ label: 'Repo', text: repo }, ...also, notes];
}

/**
 * Whether a worker's repos can be changed from its panel: hidden once it has
 * a branch, since its worktree and PR come from its repo, and for Pam,
 * reviewers and helpers. `blocked` says why it cannot be changed right now.
 */
export function reposChange(
  agent: Pick<Agent, 'builtInPam' | 'branch' | 'reviewingId' | 'helpingId' | 'status' | 'workPlan'>,
): { show: boolean; blocked: string | null } {
  if (agent.builtInPam || agent.branch || parentOf(agent)) return { show: false, blocked: null };
  if (agent.status === 'working' || agent.status === 'starting') return { show: true, blocked: 'Stop the turn first.' };
  if (agent.workPlan) return { show: true, blocked: 'Approve or decline the plan first, it was written for this repo.' };
  return { show: true, blocked: null };
}

/** What a worker's setup panel holds until Save: its coding agent, setup and repos. */
export interface SetupDraft {
  runner: RunnerMode;
  setup: WorkerSetup;
  repos: { primary: string | null; extra: string[] };
}

export function savedDraft(agent: Pick<Agent, 'runnerMode' | 'permission' | 'chosenModel' | 'effort' | 'repoPath' | 'extraRepos'>): SetupDraft {
  return { runner: agent.runnerMode, setup: agentSetup(agent), repos: { primary: agent.repoPath ?? null, extra: agent.extraRepos ?? [] } };
}

/**
 * The draft on another coding agent, with its models: the one nearest the
 * model picked, else the agent's default. Back on the saved agent, the saved
 * model and effort come back.
 */
export function draftOnRunner(saved: SetupDraft, draft: SetupDraft, runner: RunnerMode, menu: ModelMenu): SetupDraft {
  if (runner === saved.runner) return { ...draft, runner, setup: { ...saved.setup, permission: draft.setup.permission } };
  const effort = menu.efforts.some((e) => e.value === draft.setup.effort) ? draft.setup.effort : null;
  return { ...draft, runner, setup: { ...draft.setup, ...concreteSetup({ model: nearestModel(draft.setup.model, menu), effort }, menu) } };
}

export type SaveStep = 'runner' | 'setup' | 'repos' | 'resume';

/**
 * What Save does, in order. A new agent starts on its own default, so the
 * setup picked goes after it either way. A worker in error on a new agent
 * or model picks its work back up on it, as Retry does; a new permission or
 * repo alone leaves the Retry to the user.
 */
export function saveSteps(saved: SetupDraft, draft: SetupDraft, status: AgentStatus): SaveStep[] {
  const steps: SaveStep[] = [];
  const newRunner = draft.runner !== saved.runner;
  const newModel = draft.setup.model !== saved.setup.model || draft.setup.effort !== saved.setup.effort;
  if (newRunner) steps.push('runner');
  if (newRunner || newModel || draft.setup.permission !== saved.setup.permission) steps.push('setup');
  if (JSON.stringify(draft.repos) !== JSON.stringify(saved.repos)) steps.push('repos');
  if ((newRunner || newModel) && status === 'error') steps.push('resume');
  return steps;
}

function infoIcon(): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('aria-hidden', 'true');
  const ring = document.createElementNS(ns, 'circle');
  ring.setAttribute('cx', '8');
  ring.setAttribute('cy', '8');
  ring.setAttribute('r', '6.5');
  const mark = document.createElementNS(ns, 'path');
  mark.setAttribute('d', 'M8 7.25v4 M8 4.75v.01');
  svg.append(ring, mark);
  return svg;
}

export function slidersIcon(): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', 'M2.5 4.5h11 M2.5 11.5h11 M5.5 2.5v4 M10.5 9.5v4');
  svg.appendChild(path);
  return svg;
}

function select<T extends string | null>(
  label: string,
  options: ReadonlyArray<{ value: T; label: string; hint?: string; disabled?: boolean }>,
  current: T,
  /** What the choices mean, in a tooltip on an info icon beside the label. */
  help?: string,
): { node: HTMLElement; input: HTMLSelectElement } {
  const node = el('label', 'setup-field');
  const name = el('span', 'setup-label', label);
  if (help) {
    // Focusable, so the tooltip shows from the keyboard too.
    const info = el('span', 'setup-help');
    info.tabIndex = 0;
    info.title = help;
    info.setAttribute('aria-label', `About ${label.toLowerCase()}`);
    info.appendChild(infoIcon());
    // Hovering or clicking the icon should not open the dropdown it labels.
    info.addEventListener('click', (e) => e.preventDefault());
    name.appendChild(info);
  }
  node.appendChild(name);
  const input = el('select', 'dropdown');
  for (const o of options) {
    const opt = el('option', null, o.label);
    opt.value = o.value ?? '';
    if (o.hint) opt.title = o.hint;
    if (o.disabled) opt.disabled = true;
    input.appendChild(opt);
  }
  // A model set by hand in config.json still shows, rather than reading as Default.
  if (current && !options.some((o) => o.value === current)) {
    const opt = el('option', null, current);
    opt.value = current;
    input.appendChild(opt);
  }
  input.value = current ?? '';
  node.appendChild(input);
  return { node, input };
}
