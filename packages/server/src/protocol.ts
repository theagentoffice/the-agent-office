/**
 * Wire types shared by the server and the browser.
 *
 * Types-only plus pure constants, no Node imports: the ui package aliases
 * `@shared` straight at this file, so anything with a runtime dependency on
 * Node would break the Vite build.
 */

import type { PreviewCall } from './preview-calls.js';

export const DEFAULT_PORT = 4317;
/** Where `npm run dev` serves the page, in front of the office on DEFAULT_PORT. */
export const DEV_UI_PORT = 4316;
export const STREAM_LOG_LIMIT = 2000;
export const BUILT_IN_PAM_ID = 'built-in-pam';
/** Pam's bubble while something the office posted for her waits unread in her chat (issue #602). */
export const PAM_NOTE_BUBBLE = 'Left you a note';

/** The office's Supabase project: sign-in, usage, feedback, and the GitHub sign-in exchange. The key is the public one. */
export const SUPABASE_URL = 'https://hxqmsyucmccdohamoapl.supabase.co';
export const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_HyfyiCgurstcgpkzADqXsA_y6uk9M-e';

/**
 * Worker states, driving both the panel and the 3D worker.
 *
 * - `starting`         walking to desk, session not yet open
 * - `working`          actively doing work
 * - `needs_you`        blocked on a permission or question
 * - `idle`             parked, no turn running
 * - `review`           PR ready for review (waiting for human)
 * - `awaiting_review`  finished work, waiting for a reviewer to be assigned
 * - `in_review`        a reviewer is actively checking this worker's work
 * - `fixing_findings`  addressing findings from the reviewer
 * - `reviewing`        this agent is a reviewer, actively reviewing another worker
 * - `pr_merged`        the PR watcher saw the worker's PR merged
 * - `done`             work completed and approved
 * - `error`            something went wrong
 */
export type AgentStatus =
  | 'starting'
  | 'working'
  | 'needs_you'
  | 'idle'
  | 'review'
  | 'awaiting_review'
  | 'in_review'
  | 'fixing_findings'
  | 'reviewing'
  | 'pr_merged'
  | 'done'
  | 'error';

/** How the id of a question read out of an agent's reply starts. */
export const TEXT_QUESTION = 'text-question-';

/**
 * Whether a question was read out of an agent's reply rather than asked by
 * its runner. The agent ended its turn on it, so nothing is waiting on the
 * answer: it has to be sent to the agent as a message.
 */
export function isTextQuestion(request: Pick<QuestionRequest, 'id'>): boolean {
  return request.id.startsWith(TEXT_QUESTION);
}

/**
 * Whether a status means a turn is running. A reviewer at `reviewing` and a
 * worker at `fixing_findings` are as mid-turn as one at `working`, and can
 * stall the same way.
 */
export function isMidTurn(status: AgentStatus): boolean {
  return status === 'starting' || status === 'working' || status === 'reviewing' || status === 'fixing_findings';
}

/**
 * 'tool' names what a worker did; 'output' is what the tool printed back.
 * Separate roles because they read differently — one is a line of prose, the
 * other is terminal output and has to keep its line breaks.
 *
 * 'brief' is what the office opens a session with: the ticket, the worktree
 * and the house rules. The agent needs all of it and the user wrote none of it, so
 * it stays in the transcript but is never drawn in the chat.
 */
export type MessageRole = 'you' | 'agent' | 'tool' | 'output' | 'brief';

/**
 * How the chat line of a step a worker took in its app in Preview starts
 * (issue #640), such as "In Preview: Clicked Sign in". The Mac's chat folds
 * a run of them into one row.
 */
export const PAGE_STEP = 'In Preview: ';

/** Which of the two `AgentRunner` implementations a session is using. */
export type RunnerMode = 'claude' | 'acp' | 'copilot' | 'codex' | 'print';

/**
 * How the note a runner switch leaves at the top of the new chat begins: the
 * old agent's own handoff, or a recap of the old chat when it could not write one.
 */
export const HANDOFF_HEADINGS = ['Handoff from ', 'Recap of the last chat with '] as const;

/** Whether a brief is a switch's handoff, which the chat shows rather than hides. */
export function isHandoffNote(message: Pick<Message, 'role' | 'text'>): boolean {
  return message.role === 'brief' && HANDOFF_HEADINGS.some((h) => message.text.startsWith(h));
}

/** What the user calls the CLI behind a runner mode. */
export function runnerLabel(mode: RunnerMode): string {
  switch (mode) {
    case 'acp':
      return 'Cursor';
    case 'claude':
      return 'Claude Code';
    case 'copilot':
      return 'Copilot';
    case 'codex':
      return 'Codex';
    case 'print':
      return 'print mode';
  }
}

/** The runner the user picks in Settings. Print mode stays a fallback, not a choice. */
export type RunnerChoice = 'claude' | 'acp' | 'copilot' | 'codex';

/** The coding agents the office can run, in the order they are offered. */
export const RUNNER_CHOICES: readonly RunnerChoice[] = ['claude', 'acp', 'copilot', 'codex'];

/** Where reviewers run: a coding agent, or one picked against the worker's. */
export type ReviewerRunner = 'different' | 'same' | RunnerChoice;

export const REVIEWER_RUNNERS: readonly ReviewerRunner[] = ['different', 'same', ...RUNNER_CHOICES];

/**
 * The model a reviewer on an agent starts on: Opus 5.5 on Claude Code, Opus
 * on Cursor (its first Opus once it has said its models), Sol on Codex and
 * Grok on Copilot. Null when the agent's models have none.
 */
export function reviewerPreset(runner: RunnerMode, menu: ModelMenu | null): string | null {
  if (runner === 'acp' || runner === 'print') return menu ? nearestModel('opus', menu) : 'opus';
  if (runner === 'codex') {
    if (!menu) return 'gpt-6.1-sol';
    return menu.models.find((m) => m.value === 'gpt-6.1-sol')?.value
      ?? menu.models.find((m) => m.value && `${m.value} ${m.label}`.toLowerCase().includes('sol'))?.value
      ?? null;
  }
  if (runner === 'copilot') {
    return menu?.models.find((m) => m.value && `${m.value} ${m.label}`.toLowerCase().includes('grok'))?.value ?? null;
  }
  return OPUS_5_5;
}

/** The terminal command that signs in each coding agent. */
export const SIGN_IN: Record<RunnerChoice, string> = {
  claude: 'claude auth login',
  acp: 'agent login',
  copilot: 'npx @github/copilot login',
  codex: 'npx @openai/codex login',
};

/** Whether one coding agent is installed and signed in, from its last check. */
export interface RunnerHealth {
  status: 'ok' | 'error' | 'checking';
  error: string | null;
  /** What its CLI reported for `--version`, once it answered. */
  version: string | null;
  /** Its models and efforts, once a check of it while on has asked; null until then. */
  modelMenu?: ModelMenu | null;
}

/** The agents a new hire can go to: turned on in Settings, and ready. In the usual order. */
export function hireableRunners(enabled: readonly RunnerChoice[], runners: Record<RunnerChoice, RunnerHealth>): RunnerChoice[] {
  return RUNNER_CHOICES.filter((id) => enabled.includes(id) && runners[id]?.status === 'ok');
}

/**
 * What an agent is doing right now, from its latest event. The office floor
 * decides where the worker stands from this.
 *
 * - `idle`      no turn is running
 * - `thinking`  reasoning between steps
 * - `typing`    writing its reply, or working in the repo: reading, searching,
 *               editing, running local commands
 * - `git`       git and the git host: commits, pushes, PRs
 * - `cloud`     cloud and infrastructure CLIs and services
 * - `tickets`   reading or updating tracker issues and 8090 work orders
 * - `research`  the web, docs and specs: anything looked up outside the repo
 */
export type Activity = 'idle' | 'thinking' | 'typing' | 'git' | 'cloud' | 'tickets' | 'research';

/**
 * What a worker was hired for. Decides the brief it gets, whether 8090 hears
 * about it, and what finishing looks like.
 *
 * - `ticket`   an 8090 work order; moves to In Progress and In Review
 * - `ask`      something the user typed; its own worktree, nothing told to 8090
 * - `research` findings rather than a change; may have no repo at all
 */
export type AgentKind = 'ticket' | 'ask' | 'research';

/**
 * How much a worker may do without asking. `ask` raises a hand for every
 * edit and command, standing approvals included; `standard` edits its own
 * worktree freely and asks for the rest; `auto` approves everything itself.
 */
export type PermissionLevel = 'ask' | 'standard' | 'auto';

export const PERMISSION_LEVELS: ReadonlyArray<{ value: PermissionLevel; label: string; hint: string }> = [
  { value: 'ask', label: 'Ask first', hint: 'Asks before every edit, read and command, even ones you always allow.' },
  {
    value: 'standard',
    label: 'Standard',
    hint: 'Edits and reads its own folder, and runs what you have allowed. Asks before installs, pushes, network calls, deleting and anything outside its folder.',
  },
  {
    value: 'auto',
    label: 'Full auto',
    hint: 'Approves everything itself. Still asks before publishing an artifact, posting to Slack or using a tool you set to ask first.',
  },
];

/** All three levels, one paragraph each, for the info tooltip beside a Permission dropdown. */
export const PERMISSION_HELP = PERMISSION_LEVELS.map((p) => `${p.label}: ${p.hint}`).join('\n\n');

/**
 * Opus 5.5 by its full id. `opus` became Opus 5.6, whose prompts and outputs
 * Anthropic keeps on API and business accounts unless the organization is
 * eligible for zero data retention with it, so every Opus pick from before
 * stays here and 5.6 is a choice (ASK-386).
 */
export const OPUS_5_5 = 'claude-opus-5-5';

/**
 * What Opus 5.6 keeps, for anyone: the office cannot tell a business account
 * from a Pro or Max plan, and the rule binds only the former.
 */
export const OPUS_NEWEST_HINT =
  'Newest Opus. On Claude API and business accounts, Anthropic keeps prompts and outputs for at least 30 days unless your organization is eligible for zero data retention with it. Claude Free, Pro, Max and Ultra plans are unchanged. Details: claude.com/changelog/claude-opus-5-6-data-retention';

/**
 * Claude Code model aliases, which always point at the newest of each family,
 * and Opus 5.5, listed before `opus` so a family match lands on it. Null is
 * Claude Code's default.
 */
export const MODEL_CHOICES: ReadonlyArray<{ value: string | null; label: string; hint: string }> = [
  { value: 'fable', label: 'Fable', hint: 'Hardest and longest-running tasks' },
  { value: OPUS_5_5, label: 'Opus 5.5', hint: 'Everyday complex tasks' },
  { value: 'opus', label: 'Opus (newest)', hint: OPUS_NEWEST_HINT },
  { value: 'sonnet', label: 'Sonnet', hint: 'Routine tasks, faster' },
  { value: 'haiku', label: 'Haiku', hint: 'Quick, simple tasks. No effort setting' },
];

export const EFFORT_CHOICES: ReadonlyArray<{ value: string | null; label: string }> = [
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
  { value: 'xhigh', label: 'Extra high' },
  { value: 'max', label: 'Max' },
];

export interface SetupChoice {
  value: string | null;
  label: string;
  hint?: string;
}

/** The models and efforts the selected runner offers. Null values are the runner's own default. */
export interface ModelMenu {
  models: SetupChoice[];
  efforts: SetupChoice[];
  startedOn?: { model?: string; effort?: string };
}

export const CLAUDE_MODEL_MENU: ModelMenu = { models: [...MODEL_CHOICES], efforts: [...EFFORT_CHOICES] };

/** Models with no effort setting; Claude Code rejects one for them. */
export const NO_EFFORT_MODELS: ReadonlySet<string> = new Set(['haiku']);

export function concreteSetup(setup: Pick<WorkerSetup, 'model' | 'effort'>, menu: ModelMenu): Pick<WorkerSetup, 'model' | 'effort'> {
  const model = listedModel(setup.model, menu) ?? menu.startedOn?.model ?? menu.models.find((m) => m.value)?.value ?? null;
  if (model && NO_EFFORT_MODELS.has(model)) return { model, effort: null };
  return { model, effort: setup.effort ?? startingEffort(menu) };
}

export function startingEffort(menu: ModelMenu): string | null {
  const levels = menu.efforts.flatMap((e) => (e.value ? [e.value] : []));
  return menu.startedOn?.effort ?? (levels.includes('medium') ? 'medium' : levels[0]) ?? null;
}

/** What the start-work box starts picked on, on the Mac and the phone: the plan's recommendation, else what the worker runs on. */
export function planPick(agent: Pick<Agent, 'chosenModel' | 'effort' | 'permission' | 'workSetup'>, menu: ModelMenu): WorkerSetup {
  const current = concreteSetup({ model: agent.chosenModel, effort: agent.effort }, menu);
  return {
    permission: agent.workSetup?.permission ?? agent.permission,
    model: agent.workSetup?.model ?? current.model,
    effort: agent.workSetup?.effort ?? agent.effort ?? current.effort ?? startingEffort(menu),
  };
}

/**
 * What a worker wears in the office. Colours still come from the worker's
 * id; these are the shapes on top, picked from the Workers list.
 */
export interface WorkerLook {
  hair: 'crop' | 'bun' | 'mohawk' | 'shoulder';
  hat: 'none' | 'cap' | 'headphones' | 'headset' | 'wizard' | 'crown';
  face: 'none' | 'beard';
  outfit: 'tee' | 'hoodie' | 'tie' | 'labcoat' | 'cardigan';
  /** A colour from the office palette, or null to pick one from the worker's id. */
  shirtColor: string | null;
  hairColor: string | null;
}

export const DEFAULT_LOOK: WorkerLook = {
  hair: 'crop',
  hat: 'none',
  face: 'none',
  outfit: 'tee',
  shirtColor: null,
  hairColor: null,
};

export const LOOK_CHOICES: { [K in keyof WorkerLook]: ReadonlyArray<{ value: WorkerLook[K]; label: string }> } = {
  hair: [
    { value: 'crop', label: 'Crop' },
    { value: 'bun', label: 'Top bun' },
    { value: 'mohawk', label: 'Mohawk' },
    { value: 'shoulder', label: 'Shoulder-length' },
  ],
  hat: [
    { value: 'none', label: 'None' },
    { value: 'cap', label: 'Cap' },
    { value: 'headphones', label: 'Headphones' },
    { value: 'headset', label: 'Phone headset' },
    { value: 'wizard', label: 'Wizard hat' },
    { value: 'crown', label: 'Crown' },
  ],
  face: [
    { value: 'none', label: 'None' },
    { value: 'beard', label: 'Beard' },
  ],
  outfit: [
    { value: 'tee', label: 'T-shirt' },
    { value: 'hoodie', label: 'Hoodie' },
    { value: 'tie', label: 'Shirt and tie' },
    { value: 'labcoat', label: 'Lab coat' },
    { value: 'cardigan', label: 'Cardigan and blouse' },
  ],
  // The office's own palette (scene/boxkit.ts), so a chosen colour sits
  // among the automatic ones rather than standing out from them.
  shirtColor: [
    { value: null, label: 'Automatic' },
    { value: '#4f7fe0', label: 'Blue' },
    { value: '#2f8f9a', label: 'Teal' },
    { value: '#3e9a5c', label: 'Green' },
    { value: '#e0c040', label: 'Yellow' },
    { value: '#d98a3d', label: 'Orange' },
    { value: '#c8553d', label: 'Red' },
    { value: '#b8476e', label: 'Pink' },
    { value: '#7a5cc4', label: 'Purple' },
  ],
  hairColor: [
    { value: null, label: 'Automatic' },
    { value: '#1c1c1c', label: 'Black' },
    { value: '#2a1d14', label: 'Dark brown' },
    { value: '#5a3a28', label: 'Chestnut' },
    { value: '#8a5a3b', label: 'Brown' },
    { value: '#b0442a', label: 'Auburn' },
    { value: '#c9a15a', label: 'Blond' },
  ],
};

/** A stored or sent look with anything unknown put back to the default, part by part. */
export function cleanLook(raw: unknown): WorkerLook {
  const given = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const pick = <K extends keyof WorkerLook>(key: K): WorkerLook[K] =>
    LOOK_CHOICES[key].find((c) => c.value === given[key])?.value ?? DEFAULT_LOOK[key];
  return {
    hair: pick('hair'),
    hat: pick('hat'),
    face: pick('face'),
    outfit: pick('outfit'),
    shirtColor: pick('shirtColor'),
    hairColor: pick('hairColor'),
  };
}

/**
 * A kind of worker: its setup, its look, its own instructions, and the name
 * its hires go by ("Frontend Engineer - Ada"). Copied onto a worker at hire, so editing a
 * persona later changes only new hires.
 */
export interface Persona extends WorkerSetup {
  id: string;
  /** Workers hired with it are named "<name> - <first name>", e.g. "Frontend Engineer - Ada". */
  name: string;
  look: WorkerLook;
  /** Added to the worker's brief as its role. Empty for none. */
  instructions: string;
  /** When the tools should call it as a helper; the first sentence of the instructions when empty. */
  description?: string;
}

/** The longest a persona's description may be. */
export const PERSONA_DESCRIPTION_MAX = 300;

/** First names for workers, given out in order: the first one nobody at a desk has. */
export const WORKER_NAMES: readonly string[] = [
  'Ada', 'Bo', 'Cy', 'Dee', 'Eve', 'Finn', 'Gus', 'Hana',
  'Ivo', 'Jun', 'Kai', 'Lu', 'Mo', 'Nia', 'Oz', 'Pia',
  'Rex', 'Sol', 'Tov', 'Ula', 'Vik', 'Wren', 'Xan', 'Yan', 'Zia',
];

/** The longest a worker's name may be, typed or given. */
export const WORKER_NAME_MAX = 24;

/**
 * The name a new hire gets when nobody types one: "Frontend Engineer - Ada"
 * with a persona, "Ada" without. The first name is a random one from the pool
 * that nobody at a desk has, whatever their persona, so "Ada" is never
 * ambiguous. Shared so the hire panel can show the name before the hire.
 */
export function autoWorkerName(
  persona: string | null,
  taken: Iterable<string>,
  random: () => number = Math.random,
): string {
  const used = new Set([...taken].map((n) => (n.split(' - ').pop() ?? n).toLowerCase()));
  const free = WORKER_NAMES.filter((n) => !used.has(n.toLowerCase()));
  const first = free[Math.floor(random() * free.length)] ?? `Worker ${used.size + 1}`;
  return persona ? `${persona} - ${first}` : first;
}

/** Room for " - Wren" after it within a worker's 24 characters. */
export const PERSONA_NAME_MAX = 17;

/**
 * Where an idea is on the Idea board. Ideas move left to right: `shaping`
 * while a Planner talks it through and drafts it, `ready` once the user marks the
 * draft good, `ticket` once it is a ticket in the tracker.
 */
export type IdeaLane = 'inbox' | 'shaping' | 'ready' | 'ticket';

export const IDEA_LANES: ReadonlyArray<{ value: IdeaLane; label: string }> = [
  { value: 'inbox', label: 'Inbox' },
  { value: 'shaping', label: 'Shaping' },
  { value: 'ready', label: 'Ready' },
  { value: 'ticket', label: 'Ticketed' },
];

/** The ticket an idea will become, in the team's template. */
export interface TicketDraft {
  title: string;
  type: string;
  labels: string[];
  priority: string | null;
  description: string;
}

/**
 * How a shaping Planner's first message opens, which the Ideas board's thread
 * leaves out as the brief it is. It stops short of who the idea is talked
 * through with, so briefs saved before that wording changed still match.
 */
export const SHAPING_BRIEF_OPENING = 'Talk this idea from the Idea board through';

/** The team rule: every ticket made from the board says it was drafted with AI. */
export const TICKET_FOOTER = '_Drafted with AI assistance (The Agent Office); reviewed by the reporter._';

/**
 * A first draft in the team's template (after RPT-8278: Summary, Scope,
 * Acceptance criteria, the footer), filled from the idea's own words.
 */
export function draftTemplate(title: string, notes: string): TicketDraft {
  return {
    title,
    type: 'User Story',
    labels: [],
    priority: null,
    description: [
      '## Summary',
      '',
      notes.trim() || 'What to build and why, with routes, related tickets and PRs.',
      '',
      '## Scope',
      '',
      '* **<Part>:** what it does.',
      '',
      '## Acceptance criteria',
      '',
      '* A statement someone can test.',
      '',
      TICKET_FOOTER,
    ].join('\n'),
  };
}

/** An issue type a project offers for a new ticket (sub-task types left out). */
export interface IssueType {
  id: string;
  name: string;
}

/** Where the last idea became a ticket, so the next one starts there. */
export interface TicketTarget {
  /** A Jira project key or a Linear team key. */
  project: string | null;
  issueType: string | null;
}

/** Something to build, kept on this machine until it becomes a tracker ticket. */
export interface Idea {
  id: number;
  title: string;
  notes: string;
  lane: IdeaLane;
  archived: boolean;
  /**
   * The repos it belongs to, if whoever wrote it knows. A Planner shaping it
   * works in the first and reads the rest, and draws only on these.
   */
  repos: string[];
  /** Files that explain it, such as a PRD or screenshots, handed to its Planner. */
  attachments: Attachment[];
  draft: TicketDraft | null;
  /** The worker shaping it, while one is. It stays after a draft, until the idea is marked Ready. */
  plannerId: string | null;
  /** The worker hired on its ticket, if one was; null until then, and again once that worker is gone. */
  workerId: string | null;
  /** The tracker the ticket was made in, once it is one. */
  ticketSource: TrackerId | null;
  ticketKey: string | null;
  ticketUrl: string | null;
  /** When its ticket was found closed; null while the ticket is open. A closed idea leaves the Ticketed lane. */
  ticketClosedAt: string | null;
  /** The Slack thread it was sent from (issue #546), if it was. */
  slackUrl: string | null;
  createdAt: string;
  updatedAt: string;
}

/** A new idea for the board. Only the title is needed. */
export interface NewIdea {
  title: string;
  notes?: string;
  repos?: string[];
  attachments?: AttachmentUpload[];
}

/** What the user can change on an idea by hand. Lanes past Ready are set by the office. */
export interface IdeaUpdate {
  title?: string;
  notes?: string;
  /** Saving a draft is how an idea gets to Ready; send `lane: 'ready'` with it. */
  draft?: TicketDraft | null;
  lane?: 'inbox' | 'ready';
  archived?: boolean;
  /** The whole list, in order: the first is the one a Planner works in. */
  repos?: string[];
  /** Files to add to the ones it has. */
  attachments?: AttachmentUpload[];
  /** Files to take off it, by their saved name (`Attachment.file`). */
  removeAttachments?: string[];
}

/**
 * How the office talks about what workers do. `plain` says each step in
 * everyday words for people who do not read code; the exact commands stay
 * one click away. One choice for the whole office, made in Settings.
 */
export type MessageStyle = 'technical' | 'plain';

/** A worker's own setup, in the shape personas, Settings and the controls use. */
export function agentSetup(a: Pick<Agent, 'permission' | 'chosenModel' | 'effort'>): WorkerSetup {
  return { permission: a.permission, model: a.chosenModel, effort: a.effort };
}

/** A setup in the shape a worker record stores it. */
export function asAgentSetup(s: WorkerSetup): Pick<Agent, 'permission' | 'chosenModel' | 'effort'> {
  return { permission: s.permission, chosenModel: s.model, effort: s.effort };
}

/** What a worker runs as. Chosen at hire, changeable any time after. */
export interface WorkerSetup {
  permission: PermissionLevel;
  /** A Claude Code model alias or id; null for Claude Code's default. */
  model: string | null;
  /** Null for the model's default effort. */
  effort: string | null;
}

/** The model and effort a new hire on one coding agent starts on. */
export type RunnerSetup = Pick<WorkerSetup, 'model' | 'effort'>;

/** What a plan recommends: a model and effort (a null model when it named none the agent offers), and a permission level. */
export interface WorkSetup extends RunnerSetup {
  permission?: PermissionLevel;
  /** The path of the repo its `REPO:` line picked, one of the worker's extra repos; left out to stay in its own. */
  repo?: string;
}

/** A worker's ask to move its worktree to one of its extra repos, waiting on the user's Approve or Decline. */
export interface RepoSwitch {
  /** The extra repo's path. */
  repo: string;
  reason: string | null;
}

/** Each coding agent's model and effort for new hires. */
export type RunnerDefaults = Record<RunnerChoice, RunnerSetup>;

/**
 * How full a worker's context gets, as a percent of the window, before it is
 * compacted. Null leaves it to the coding agent. An agent missing from
 * `perRunner` follows `percent`.
 */
export interface AutoCompact {
  percent: number | null;
  perRunner?: Partial<Record<RunnerChoice, number | null>>;
}

export const AUTO_COMPACT_DEFAULT = 65;
export const AUTO_COMPACT_MIN = 30;
export const AUTO_COMPACT_MAX = 90;

/** The percent a worker on this runner compacts at, or null for the agent's own default. Print mode is Cursor. */
export function compactPercent(settings: AutoCompact, mode: RunnerMode): number | null {
  const own = settings.perRunner?.[mode === 'print' ? 'acp' : mode];
  return own === undefined ? settings.percent : own;
}

/** The issue trackers the office can take tickets from. One is active at a time. */
export type TrackerId = 'jira' | 'linear' | 'github';

export interface TrackerInfo {
  id: TrackerId;
  name: string;
  /** False: shown in the picker, faded, but not pickable yet. */
  available: boolean;
  /** What the tracker calls a group of tickets. */
  projectNoun: string;
  /** Whether a new ticket picks an issue type. Linear has none. */
  issueTypes: boolean;
  /** Priority names a draft can carry, highest first. */
  priorities: string[];
}

/** Every tracker, in picker order. */
export const TRACKERS: ReadonlyArray<TrackerInfo> = [
  { id: 'jira', name: 'Jira', available: true, projectNoun: 'project', issueTypes: true, priorities: ['Highest', 'High', 'Medium', 'Low', 'Lowest'] },
  { id: 'linear', name: 'Linear', available: true, projectNoun: 'team', issueTypes: false, priorities: ['Urgent', 'High', 'Medium', 'Low'] },
  { id: 'github', name: 'GitHub Issues', available: true, projectNoun: 'repo', issueTypes: false, priorities: [] },
];

export function trackerInfo(id: TrackerId): TrackerInfo {
  return TRACKERS.find((t) => t.id === id) ?? (TRACKERS[0] as TrackerInfo);
}

export function trackerName(id: TrackerId): string {
  return TRACKERS.find((t) => t.id === id)?.name ?? id;
}

export type SourceId = TrackerId | '8090';

export function ticketId(source: SourceId, key: string): string {
  return `${source}:${key}`;
}

export function splitTicketId(id: string): { source: SourceId; key: string } | null {
  const m = /^(jira|linear|github|8090):(.+)$/.exec(id);
  return m ? { source: m[1] as SourceId, key: m[2] as string } : null;
}

export function displayKey(id: string): string {
  return splitTicketId(id)?.key ?? id;
}

const ticketNumber = (key: string): number => Number(/(\d+)\D*$/.exec(key)?.[1] ?? -1);

/** Highest ticket number first, compared as numbers; ties fall back to the key so the order is stable. */
export function newestFirst<T extends Pick<Ticket, 'key'>>(tickets: T[]): T[] {
  return [...tickets].sort((a, b) => ticketNumber(b.key) - ticketNumber(a.key) || a.key.localeCompare(b.key));
}

/** The order of Hire's Tickets list, and Home's, picked under Sort. Each space keeps its own. */
export type TicketSort = 'newest' | 'oldest' | 'title' | 'title-desc' | 'status' | 'status-desc';

/** What Sort's first section picks the tickets by. */
export const TICKET_SORT_FIELDS: ReadonlyArray<{ id: 'date' | 'title' | 'status'; label: string }> = [
  { id: 'date', label: 'Date' },
  { id: 'title', label: 'Title' },
  { id: 'status', label: 'Status' },
];

/** Every order: `label` names it on the Sort button, `field` is its section-one pick and `direction` its section-two pick. The default, newest, is first. */
export const TICKET_SORTS: ReadonlyArray<{ value: TicketSort; label: string; field: 'date' | 'title' | 'status'; direction: string }> = [
  { value: 'newest', label: 'Newest', field: 'date', direction: 'Newest first' },
  { value: 'oldest', label: 'Oldest', field: 'date', direction: 'Oldest first' },
  { value: 'title', label: 'Title A–Z', field: 'title', direction: 'A–Z' },
  { value: 'title-desc', label: 'Title Z–A', field: 'title', direction: 'Z–A' },
  { value: 'status', label: 'Status A–Z', field: 'status', direction: 'A–Z' },
  { value: 'status-desc', label: 'Status Z–A', field: 'status', direction: 'Z–A' },
];

const byText = (a: string, b: string): number => a.localeCompare(b, undefined, { sensitivity: 'base' });

/** Tickets in the picked order; ties stay newest first, and tickets with no status go last. */
export function sortTickets<T extends Pick<Ticket, 'key' | 'summary' | 'status'>>(tickets: T[], sort: TicketSort): T[] {
  const newest = newestFirst(tickets);
  if (sort === 'oldest') return newest.sort((a, b) => ticketNumber(a.key) - ticketNumber(b.key));
  if (sort === 'title') return newest.sort((a, b) => byText(a.summary, b.summary));
  if (sort === 'title-desc') return newest.sort((a, b) => byText(b.summary, a.summary));
  if (sort === 'status') return newest.sort((a, b) => Number(!a.status) - Number(!b.status) || byText(a.status ?? '', b.status ?? ''));
  if (sort === 'status-desc') return newest.sort((a, b) => Number(!a.status) - Number(!b.status) || byText(b.status ?? '', a.status ?? ''));
  return newest;
}

/** A ticket key as it can go in a folder or branch name: GitHub's owner/repo#12 becomes owner-repo-12. */
export function pathKey(key: string): string {
  return key.replace(/[/#]/g, '-');
}

/** What a ticket key belongs to: ENG for ENG-12, owner/repo for owner/repo#12. */
export function projectOf(key: string): string {
  const github = /^(.+)#\d+$/.exec(key);
  return github ? github[1]! : (key.split('-')[0] ?? key);
}

export interface Ticket {
  key: string;
  source: SourceId;
  summary: string;
  description: string | null;
  type: string | null;
  status: string | null;
  phase: string | null;
  points: number | null;
  url: string | null;
  assignees: string[];
  /** Whether the signed-in tracker account is among the assignees, when known. */
  assignedToMe: boolean | null;
  /** Resolved from the repo mapping, or null when the hire dialog must ask. */
  repo: string | null;
  fetchedAt: string;
}

export interface TicketQuery {
  text: string;
  mine: boolean;
  unassigned: boolean;
  source?: SourceId;
}

export function fitsAssignment(ticket: Pick<Ticket, 'assignees' | 'assignedToMe'>, query: Omit<TicketQuery, 'text'>): boolean {
  if (!query.mine && !query.unassigned) return true;
  if (!ticket.assignees.length) return query.unassigned;
  return query.mine && ticket.assignedToMe !== false;
}

export interface PermissionRequest {
  id: string;
  /** Short label for the panel, e.g. "Run npm install zod". */
  title: string;
  detail: string | null;
  options: Array<{ id: string; label: string; kind: 'allow' | 'deny' }>;
  /**
   * What a standing approval for this request would cover, or null when the
   * request must reach the user however many times it is made. A null rule also
   * means no existing grant can match it, so the two follow from one check.
   */
  rule: { key: string; label: string } | null;
  /**
   * What "Yes, this session" would cover for the worker that asked, until it
   * is fired, finishes or the office restarts. Wider than `rule`, and null
   * for anything that has to be asked about every time.
   */
  sessionRule?: { key: string; label: string } | null;
  /** What it asks to do, in plain words; `title` keeps the exact command. */
  plain?: string;
  /**
   * Only reads files or runs a read-only command inside the worker's own
   * folders. A research worker goes ahead with these without asking.
   */
  readOnly?: boolean;
  alwaysAsks?: boolean;
  createdAt: string;
}

export interface QuestionRequest {
  id: string;
  title: string;
  questions: Array<{
    key: string;
    header: string | null;
    text: string | null;
    multiple: boolean;
    options: Array<{ value: string; label: string; description: string | null }>;
    otherKey: string | null;
  }>;
  createdAt: string;
}

export type QuestionAnswers = Record<string, { picks: string[]; other?: string }>;

/**
 * One conversation with a worker. A new one gives the agent a fresh Cursor
 * session, so it remembers nothing of the last — which is the point of
 * starting one — while the old transcript stays here to be reopened.
 */
/** Tokens in a chat's context, `used`, out of the model's window, `size`. */
export interface ContextUsage {
  used: number;
  size: number;
  /** Counted by the office from what was said, for a CLI that reports nothing. */
  estimated?: boolean;
}

export interface Conversation {
  id: number;
  /** The Cursor session to resume. Null until the agent has actually run. */
  chatId: string | null;
  /** Taken from the first thing the user said in it. */
  title: string;
  messageCount: number;
  createdAt: string;
}

/**
 * A standing approval, shared by every worker: one program, or one kind of
 * file work. The office answers a request it covers itself rather than
 * raising a hand again.
 *
 * Deliberately held here and not sent to the CLI as `allow_always`: the CLI
 * writes those into ~/.cursor/cli-config.json, which would also cover every
 * Cursor session on the machine, with nowhere in the office to take it back.
 */
export interface Grant {
  id: number;
  /** One program of a request's rule key, or the whole key for file work. */
  key: string;
  /** What it covers, in the user's words, e.g. "rg" or "editing files here". */
  label: string;
  createdAt: string;
}

/** A command a worker's session takes typed as `/name`, as its CLI reports it. */
export interface SlashCommand {
  /** Without the slash, e.g. `review`. */
  name: string;
  description: string;
  /** What to type after it, when it takes input. */
  hint: string | null;
}

/** A helper agent a worker's CLI started and is still waiting on. */
/**
 * Where an agent a worker's CLI started has got to. 'unknown' is what the
 * office says when the CLI stopped reporting on it without an outcome: the
 * turn ended or the CLI went away. It is never read as success.
 */
export type HelperState = 'running' | 'completed' | 'failed' | 'cancelled' | 'unknown';

export interface BackgroundAgent {
  name: string;
  /** What it was asked to do, as the CLI reports it. */
  task: string;
  /** ISO time it started. */
  since: string;
  /** Left out by older servers, which only listed running ones. */
  state?: HelperState;
}

/** Whether it is known to be running. One from an older server, with no state, was. */
export function helperRunning(h: BackgroundAgent): boolean {
  return (h.state ?? 'running') === 'running';
}

/** A shell command a worker's CLI has running while it says nothing, as `ps` sees it. */
export interface BackgroundCommand {
  /** As it would have been typed, e.g. `sleep 120`. */
  command: string;
  /** ISO time it started. */
  since: string;
  /** Its CPU use with everything under it, in percent. */
  cpu: number;
}

/**
 * Why a busy worker looks stuck, from the office's checks on its CLI.
 *
 * - exited: its CLI process is confirmed gone.
 * - no_answer: its CLI is running and has answered no check for a while.
 * - silent: its CLI cannot be asked whether it is answering, nothing has been heard from it for a long while, and it has no step, background agent or command running.
 */
export interface LooksStuck {
  reason: 'exited' | 'no_answer' | 'silent';
  /** ISO time it started: the check that found it gone, the first check it did not answer, or the last thing heard. */
  since: string;
}

/**
 * "Waiting on 2 background agents": the desk bubble and panel heading of a
 * worker whose CLI is known to be holding its turn for its helpers.
 */
export function waitingOnAgents(count: number): string {
  return `Waiting on ${count} background agent${count === 1 ? '' : 's'}`;
}

/** "2 background agents running": the same, when all that is known is that they are running. */
export function agentsRunning(count: number): string {
  return `${count} background agent${count === 1 ? '' : 's'} running`;
}

/** "1 background agent with unknown status": ones its CLI stopped reporting on without an outcome. */
export function agentsUnknown(count: number): string {
  return `${count} background agent${count === 1 ? '' : 's'} with unknown status`;
}

/* ---------- inter-worker messaging ---------- */

/**
 * A structured finding from a reviewer: a specific issue at a location.
 * Severity helps the worker prioritize.
 */
export interface Finding {
  file: string;
  line?: number;
  severity: 'error' | 'warning' | 'info';
  message: string;
}

/** One line of a reviewer's checklist: a ticket requirement and whether the work covers it. */
export interface RequirementCheck {
  requirement: string;
  status: 'met' | 'partly_met' | 'missing';
  /** The file or test that covers it, or what is still missing. */
  evidence?: string;
}

/**
 * What a reviewer decided:
 * - `approved`           nothing to fix; the review ends and the work moves on
 * - `changes_requested`  the worker fixes the findings and asks for a re-check
 * - `needs_user`         a judgment call; the review ends and the user decides
 */
export type ReviewOutcome = 'approved' | 'changes_requested' | 'needs_user';

/**
 * A message from one worker to another, delivered through the office.
 * The office labels it with the sender and shows it in both chats.
 */
export interface InterWorkerMessage {
  /** The type of inter-worker message. */
  kind: 'findings' | 'ready_for_recheck' | 'tell_pam' | 'handoff' | 'helper_done';
  /** The worker who sent it. */
  fromId: string;
  fromName: string;
  /** The worker who receives it. */
  toId: string;
  toName: string;
  /** For findings messages. */
  findings?: Finding[];
  /** For findings messages: the reviewer's per-requirement checklist. */
  requirements?: RequirementCheck[];
  outcome?: ReviewOutcome;
  /** Free-form note or message text. */
  note?: string;
  /** Attached file names, copied into recipient's uploads. */
  files?: string[];
  createdAt: string;
}

/**
 * An @-mention in a message, tied to a specific worker ID.
 */
export interface AtMention {
  /** The worker being mentioned. */
  workerId: string;
  workerName: string;
  /** Position in the message text where the mention starts. */
  start: number;
  /** Position in the message text where the mention ends. */
  end: number;
}

/** Default limits for inter-worker messaging. */
export const INTER_WORKER_LIMITS = {
  /** Max review rounds before handing to the user. */
  maxReviewRounds: 2,
  /** Max messages per worker per minute. */
  rateLimit: 10,
  /** Max file size for handoffs (same as user uploads). */
  maxFileSize: 10 * 1024 * 1024,
} as const;

export interface Agent {
  id: string;
  /** The office's permanent secretary: protected, limit-exempt, and never given a worktree. */
  builtInPam: boolean;
  permission: PermissionLevel;
  /**
   * The model picked for this worker, as a Claude Code alias or id; null for
   * Claude Code's default. `model` further down is what the session reports
   * it is actually running, for display.
   */
  chosenModel: string | null;
  effort: string | null;
  look: WorkerLook;
  /** The persona it was hired as, by name at the time; null for none. */
  persona: string | null;
  /** The repo whose agent it was hired as, shown as a badge on its name tag; null for one of the user's own personas or none. */
  personaRepo?: string | null;
  /** The persona's instructions, copied at hire; added to every brief. */
  instructions: string | null;
  ticketKey: string;
  ticketSummary: string;
  name: string;
  /** Unique among the live workers of its space; -1 for Pam, reviewers and helpers. */
  deskIndex: number;
  /** The space it sits in. A reviewer's or helper's is its worker's, and Pam is in every space. */
  spaceId: string;
  status: AgentStatus;
  /** Derived from the latest tool event, e.g. "Editing ReportPanel.tsx". */
  bubble: string;
  /** The bubble in plain words, when it shows a tool step; null when `bubble` already is plain. */
  bubblePlain?: string | null;
  /** In memory only: after a restart nothing is running, so it starts `idle`. */
  activity: Activity;
  /** Null on a research job with no repo behind it. */
  repoPath: string | null;
  /** Other repos the worker reads beside `repoPath`, never changing them. Dropped from its runner once it has a branch. */
  extraRepos?: string[];
  /** Where the agent runs: a worktree, or a notes folder for repo-less research. */
  worktreePath: string;
  branch: string | null;
  baseBranch: string | null;
  chatId: string | null;
  prUrl: string | null;
  runnerMode: RunnerMode;
  model: string | null;
  /**
   * The slash commands its session offers, its skills among them. The last
   * list a session reported is saved, so it stands in until a new one does.
   */
  commands?: SlashCommand[];
  /**
   * The models and efforts its own session offers, with full names such as
   * "Opus 5.5" and what Default comes to as each Default's hint; in memory
   * only, null until a session reports them.
   */
  modelMenu?: ModelMenu | null;
  /**
   * Agents its CLI started and has not heard an outcome for, running or of
   * unknown state; in memory only.
   */
  backgroundAgents?: BackgroundAgent[];
  /**
   * Its CLI is known to hold the turn open for those agents, and it has said
   * nothing of its own since the last one started or finished; in memory
   * only. An agent running is not on its own proof that the worker waits on it.
   */
  waitingOnAgents?: boolean;
  /**
   * The turn in flight, from when it started until it ends; in memory only.
   * Stop and retry names it, so a request that arrives after the turn is over
   * does nothing to the one after it.
   */
  run?: { id: string; startedAt: string } | null;
  /**
   * Shell commands its CLI has running while it has been silent a while, with
   * no step of its own running; in memory only. Commands sent to the
   * background report as finished, and the wait on them sends nothing.
   */
  backgroundCommands?: BackgroundCommand[];
  /**
   * What the office's checks on its CLI found wrong mid-turn, and since when;
   * in memory only. The panel offers Stop and retry only while this is set.
   * Anything heard from the worker, or the turn ending, clears it.
   */
  looksStuck?: LooksStuck | null;
  /** The tail of what it is thinking, while it thinks; in memory only, null when there is none. */
  thought?: string | null;
  /**
   * How full the open chat's context is, as its CLI last reported. Saved on
   * the conversation; null until a report, and for CLIs that send none.
   */
  context?: ContextUsage | null;
  /**
   * Seated from a worktree that already existed, rather than from a hire.
   * No agent process has ever run in it, so its worktree is never cleaned up
   * automatically: it is probably the user's own work in progress.
   */
  adopted: boolean;
  /**
   * Switched to another agent, whose new chat has not been given the work
   * order yet. Its first turn gets the brief, as an adopted worker's does.
   */
  needsBrief?: boolean;
  /**
   * Its PR is its own: the PR's head is the worker's branch, or the office
   * opened it for the worker. A link in a reply or on the ticket is not proof,
   * so View PR waits for this.
   */
  prOwned?: boolean;
  /**
   * Why the office couldn't check the PR is its own, as GitHub answered, such
   * as no account here being able to read the repo. Shown beside Watch PR,
   * whose switch checks again. Null once it is checked, or for a new PR.
   */
  prCheckError?: string | null;
  /** Hired with Discuss, and its plan not yet approved. Auto mode never starts it. */
  discuss?: boolean;
  /**
   * Its plans start without a click, whatever the office's mode: the job
   * that hired it, such as a bug sent from Slack (issue #574), already
   * authorised the work. Watch PR turns on for it when it opens its PR.
   */
  autoStart?: boolean;
  /** Hired to learn lessons from this many of its repo's last merged PRs (issue #602), with read_past_reviews. */
  prStudy?: number;
  /**
   * The goal it works a task of (issue #72). Its plans start without a click and
   * Watch PR turns on for its PR, as the user approved the goal's plan, and its PR
   * merges itself under every guard rail while the goal runs.
   */
  goalId?: number;
  kind: AgentKind;
  workPlan: string | null;
  workSetup?: WorkSetup | null;
  /** Its ask to move to another of its repos, until the user answers; in memory only. */
  repoSwitch?: RepoSwitch | null;
  pendingPermission: PermissionRequest | null;
  pendingQuestion: QuestionRequest | null;
  /** The `${env:}` names its last API check had no saved value for; the chat asks for them. */
  missingSecrets?: string[];
  /** Next messages its last reply offered, shown as buttons that send them. Empty once anything else happens. */
  suggestions: string[];
  /** The office's standing approvals, listed in the panel so they can be taken back. */
  grants: Grant[];
  /** What the user said yes to for this session, named as on the buttons. Cleared when the worker leaves. */
  sessionGrants?: string[];
  /** Which conversation the panel is showing, and which the agent is in. */
  conversationId: number;
  /** Newest first, for the History menu. */
  conversations: Conversation[];
  /** Messages typed while the agent was mid-turn, sent when the turn ends. */
  queuedMessages: number;
  /** Those that the user typed, shown above the input with Send now and Remove. Each goes into the chat once it is sent. */
  waitingMessages: WaitingMessage[];
  /** Whether those can join the turn in flight (Send now), or only start the next one once it stops (Stop and send). */
  canSteer?: boolean;
  sessionLive: boolean;
  closing?: boolean;
  /**
   * When the tool now running started, or null if none is.
   *
   * The CLI reports a long command as one 'in progress' and then nothing at
   * all until it finishes, so without a clock on it the panel is
   * indistinguishable from a dead one.
   */
  runningSince: string | null;
  /** Set when status is 'error', shown next to the Retry button. */
  lastError: string | null;
  /** The classified error type, for showing appropriate recovery actions. */
  errorType?: ErrorType | null;
  /** The suggested recovery action for the error. */
  errorAction?: ErrorAction | null;
  createdAt: string;
  endedAt: string | null;
  /** The reviewer assigned to review this worker's work, if any. */
  reviewerId?: string | null;
  /** The worker this reviewer is reviewing, if this is a reviewer. */
  reviewingId?: string | null;
  /** How many review rounds have happened (for the cap). */
  reviewRounds?: number;
  /** The worker this helper was hired by, if this is a helper (issue #638). */
  helpingId?: string | null;
  helperMode?: HelperMode | null;
  /** A split helper's part of the work, as its lead put it, such as "API · services/orders". */
  helperOwns?: string | null;
  /** The commit a reviewer last approved (issue #654). Auto-merge merges only that commit. */
  approvedSha?: string | null;
  /**
   * Its review stopped before it had a PR (ASK-284): the round cap, the
   * reviewer handing it to the user, or a review that could not start. Cleared once
   * it has a PR or a new reviewer.
   */
  reviewStopped?: boolean;
  /**
   * Why its automated job waits on the user (ASK-300), such as a check that could
   * not run or work never handed over; only while it does.
   */
  jobHold?: string | null;
  /** Whether the user asked to have this worker's PR watched, and how its checks are going. */
  prWatch?: PrWatchStatus;
}

/**
 * What a worker hired a helper for: to build a part of the work in its own
 * worktree, to check the work so far, or to talk an approach through.
 */
export type HelperMode = 'split' | 'verify' | 'consult';

export const HELPER_MODES: readonly HelperMode[] = ['split', 'verify', 'consult'];

/** At most this many helpers work for one lead at a time. */
export const MAX_HELPERS = 3;

/** How many messages a lead and its helper may send each other before the user is asked. Split work needs more coordination. */
export function helperMessageCap(mode: HelperMode): number {
  return mode === 'split' ? 60 : 20;
}

/**
 * Who a worker belongs with: the worker it reviews, or the lead it helps.
 * It is listed under them, stands at their desk and moves with them.
 */
export function parentOf(agent: Pick<Agent, 'reviewingId' | 'helpingId'>): string | null {
  return agent.reviewingId ?? agent.helpingId ?? null;
}

/** The order of the Workers list, on the Mac and the phone. One choice for the whole office, picked in the Workers panel. */
export type WorkersSort = 'oldest' | 'newest' | 'needs_you';

export const WORKERS_SORTS: ReadonlyArray<{ value: WorkersSort; label: string }> = [
  { value: 'oldest', label: 'Oldest first' },
  { value: 'newest', label: 'Newest first' },
  { value: 'needs_you', label: 'Needs you first' },
];

/** Whether a worker is waiting on the user: for an answer, an approval, or anything else. */
export function needsYou(agent: Pick<Agent, 'status' | 'pendingPermission' | 'pendingQuestion'>): boolean {
  return agent.status === 'needs_you' || !!agent.pendingPermission || !!agent.pendingQuestion;
}

/**
 * Workers in the Workers list's order: Pam first, then by when they were
 * hired. Needs you first puts those waiting on the user ahead, oldest first within
 * each. Reviewers and helpers are nested under their worker afterwards.
 */
export function sortWorkers<T extends Pick<Agent, 'builtInPam' | 'createdAt' | 'status' | 'pendingPermission' | 'pendingQuestion'>>(agents: readonly T[], sort: WorkersSort): T[] {
  const hired = (a: T, b: T): number => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0);
  return [...agents].sort((a, b) => {
    if (a.builtInPam !== b.builtInPam) return a.builtInPam ? -1 : 1;
    if (sort === 'newest') return hired(b, a);
    if (sort === 'needs_you' && needsYou(a) !== needsYou(b)) return needsYou(a) ? -1 : 1;
    return hired(a, b);
  });
}

/**
 * A worker's PR watch, turned on from its chat panel. Only `on` is saved;
 * the rest is in memory, so a restart shows no check until the next one.
 */
export interface PrWatchStatus {
  on: boolean;
  /** A check of the PR is in flight. */
  checking: boolean;
  /** When the last check finished, ISO. */
  lastCheckedAt: string | null;
  /**
   * What the last check found: nothing, what it sent the worker, or that
   * GitHub couldn't be reached, with GitHub's message and how many checks in
   * a row have failed.
   */
  lastResult: { kind: 'clear' } | { kind: 'found'; what: string } | { kind: 'error'; message: string; failures: number } | null;
}

/**
 * Whether a worker's PR could be its own: an Ask worker or a reviewer that
 * linked a PR has no branch of its own, or is reviewing someone else's. The
 * same rule as the server's ownsPr.
 */
const mayOwnPr = (agent: Agent): boolean => !!agent.prUrl && !!agent.branch && !agent.reviewingId && !agent.builtInPam;

/**
 * Whether a worker's panel offers Watch PR: once the office has checked the
 * PR is on its branch, while it is on, so it can still be turned off, or when
 * GitHub wouldn't let it check, so the switch can say why and try again.
 */
export function canWatchPr(agent: Agent): boolean {
  return mayOwnPr(agent) && (!!agent.prOwned || !!agent.prWatch?.on || !!agent.prCheckError);
}

/** Mark done is for a PR that is up or merged, not one still waiting for or in review. */
export const offersMarkDone = (agent: Pick<Agent, 'builtInPam' | 'status'>): boolean =>
  !agent.builtInPam && (agent.status === 'review' || agent.status === 'pr_merged');

const PR_STATUSES: readonly AgentStatus[] = ['review', 'pr_merged', 'awaiting_review', 'in_review'];

/** View PR is for the worker's own PR, checked against its branch: a link mentioned in a reply or on the ticket is not one. */
export const viewPrUrl = (agent: Agent): string | null =>
  mayOwnPr(agent) && agent.prOwned && PR_STATUSES.includes(agent.status) ? agent.prUrl : null;

/**
 * Which review buttons a worker's panel shows: End review from either side of
 * a review, naming the reviewer on the worker's side, or else Request review
 * on finished work with a branch, PR or not. Work whose review stopped before
 * its PR also offers them at Needs you, with Open the PR beside it. Automated
 * work whose job waits on the user offers Publish the PR instead (ASK-300), which
 * the office does rather than the worker.
 */
export function reviewActions(
  agent: Agent,
  agents: readonly Agent[],
  reviewEnabled: boolean,
): { endReviewerId: string | null; reviewerName: string | null; canRequest: boolean; canOpenPr: boolean; canPublish: boolean } {
  // A reviewer that already left has nothing left to end.
  const reviewer = agent.reviewerId ? agents.find((a) => a.id === agent.reviewerId) : undefined;
  const endReviewerId = agent.reviewingId ? agent.id : reviewer?.id ?? null;
  const reviewerName = reviewer?.name ?? null;
  const finished = agent.status === 'review' || agent.status === 'idle';
  const stopped = !!agent.reviewStopped && !agent.prUrl && (finished || agent.status === 'needs_you');
  // A helper's work is reviewed with its lead's, once merged.
  const own = !endReviewerId && !agent.builtInPam && !agent.helpingId && !!agent.branch;
  const canRequest = own && (finished || stopped) && reviewEnabled;
  const canPublish = own && !!agent.jobHold && agent.status === 'needs_you' && !agent.prUrl;
  const canOpenPr = own && stopped && !canPublish;
  return { endReviewerId, reviewerName, canRequest, canOpenPr, canPublish };
}

/** "PR #123", or "the PR" for a link without a number. */
function prName(prUrl: string | null): string {
  const n = /\/pull\/(\d+)/.exec(prUrl ?? '')?.[1];
  return n ? `PR #${n}` : 'the PR';
}

/** "just now" under a minute, then "N min ago". */
function ago(at: number, now: number): string {
  const minutes = Math.floor((now - at) / 60_000);
  return minutes < 1 ? 'just now' : `${minutes} min ago`;
}

/** Checks in a row that fail before a PR watch says it is broken. */
export const PR_WATCH_FAILING = 3;

/** Whether a worker's PR watch has failed enough checks in a row to show as broken, or, while off, GitHub wouldn't let the PR be checked. */
export function prWatchFailing(agent: Pick<Agent, 'prWatch' | 'prCheckError'>): boolean {
  if (!agent.prWatch?.on) return !!agent.prCheckError;
  const result = agent.prWatch.lastResult;
  return result?.kind === 'error' && result.failures >= PR_WATCH_FAILING;
}

/**
 * The line beside the Watch PR toggle. While it is off, only why GitHub
 * wouldn't let the office check the PR, else null. While on, says what
 * is being checked while a check runs, and when the last one was and what it
 * found between them. Once checks keep failing, it says so first.
 */
export function prWatchLine(agent: Agent, now: number): string | null {
  const watch = agent.prWatch;
  const pr = prName(agent.prUrl);
  if (!watch?.on) return agent.prCheckError ? `Couldn't check ${pr} on GitHub: ${agent.prCheckError.replace(/\.$/, '')}` : null;
  const result = watch.lastResult;
  const reason = result?.kind === 'error' ? result.message.replace(/\.$/, '') : '';
  if (result?.kind === 'error' && prWatchFailing(agent)) {
    return `Unable to watch ${pr}: ${reason} · failed ${result.failures} checks in a row, still retrying`;
  }
  if (watch.checking) return `Checking ${pr} for comments, conflicts and failed checks…`;
  if (!watch.lastCheckedAt) return `Watching ${pr} · waiting for the first check`;
  const found = result?.kind === 'found' ? `found ${result.what}` : result?.kind === 'error' ? `couldn't reach GitHub: ${reason}` : 'nothing new';
  return `Watching ${pr} · last checked ${ago(new Date(watch.lastCheckedAt).getTime(), now)} · ${found}`;
}

/**
 * Error types that can occur during agent execution.
 * Used to show appropriate recovery actions in the UI.
 */
export type ErrorType =
  | 'auth'           // Authentication required
  | 'quota'          // Out of usage credits / quota exhausted
  | 'rate_limit'     // Rate limited, retry later
  | 'overloaded'     // Service temporarily overloaded
  | 'model_unavailable' // The selected model is not available
  | 'connection'     // Network or connection error
  | 'cli_missing'    // CLI not installed
  | 'process'        // Process exited unexpectedly
  | 'worktree_gone'  // The worker's folder was deleted
  | 'context_too_long' // The conversation no longer fits the model
  | 'permission_denied' // The system refused a file or command
  | 'mcp_start'      // One of the user's MCP servers did not start
  | 'protocol'       // The runner sent something the office could not read
  | 'tool_unfinished' // Claude ended the turn with a tool it started still open
  | 'cancelled'      // The user stopped it: never counted as an error
  | 'unknown';       // Unclassified error

/**
 * Suggested recovery actions for an error.
 */
export type ErrorAction =
  | 'sign_in'        // User needs to sign in
  | 'switch_model'   // Try a different model
  | 'switch_runner'  // Try a different runner
  | 'retry'          // Retry the operation
  | 'wait'           // Wait and retry later
  | 'install';       // Install the CLI

export interface Attachment {
  name: string;
  mimeType: string;
  size: number;
  file: string;
}

/** A message the user typed mid-turn that has not reached the worker yet, so is not in the chat. */
export interface WaitingMessage {
  id: number;
  text: string;
  attachments: Attachment[];
  /** When it was typed. The chat records when it was sent. */
  createdAt: string;
}

export interface AttachmentUpload {
  name: string;
  mimeType: string;
  data: string;
}

/** A repo's saved check_api secrets, as the office gives them out: names only, never values (issue #599). */
export interface SecretNames {
  /** False without the desktop app, which locks them; `reason` says so. */
  available: boolean;
  reason?: string;
  names: string[];
}

export interface SavedLogins {
  available: boolean;
  reason?: string;
  logins: Array<{ origin: string; username: string }>;
}

export interface OfficeLogins {
  available: boolean;
  reason?: string;
  logins: Array<{ repo: string; origin: string; username: string }>;
}

/** One check on an API receipt; its bodies are masked and cut. */
export interface ApiReceiptCheck {
  name: string;
  method: string;
  path: string;
  expectStatus: number | null;
  passed: boolean;
  /** Why it failed; null when it passed. */
  reason: string | null;
  /** Null when nothing was sent. */
  call: Omit<PreviewCall, 'id'> | null;
  /** The `${env:}` names it needed that nothing filled in. */
  missing: string[];
}

/** A check_api run, drawn as a card in the Mac's chat (issue #599); `text` carries the same receipt for the phone. */
export interface ApiReceipt {
  /** Its number in the worker's chat: #1, #2… */
  number: number;
  baseUrl: string;
  note: string | null;
  checks: ApiReceiptCheck[];
}

export interface Message {
  id: number;
  agentId: string;
  conversationId: number;
  role: MessageRole;
  text: string;
  /** A tool step said in plain words, for Plain mode; `text` keeps the exact command. */
  plain?: string;
  attachments?: Attachment[];
  receipt?: ApiReceipt;
  /** Pam's draft of a ticket from an issue report (issue #687). */
  ticket?: ReportTicketCard;
  /** Pam's draft of feedback for the public repo (issue #822). */
  feedback?: FeedbackDraft;
  /** Pam's plan for a goal (issue #72), drawn as a card from the goal itself as it stands. */
  goalId?: number;
  createdAt: string;
}

/* ---------- goals (issue #72) ---------- */

/**
 * A goal's plan: proposed until the user approves it (and again once it
 * changes), then running, paused or done, or cancelled or discarded.
 */
export type GoalState = 'proposed' | 'running' | 'paused' | 'done' | 'cancelled' | 'discarded';
/**
 * Where a task stands, set by the office from what happened, never by Pam:
 * waiting on its tasks or a start, queued at the door, working, needing the
 * user, done with its work on its branch, its PR open, merged, failed, or
 * skipped by the user. Only the last task in each repo has a PR, which
 * carries the work of the tasks before it there; the others end done.
 */
export type GoalTaskState = 'waiting' | 'queued' | 'working' | 'needs_you' | 'done' | 'pr_open' | 'merged' | 'failed' | 'skipped';
export const GOAL_TASK_SIZES = ['S', 'M', 'L'] as const;
export type GoalTaskSize = (typeof GOAL_TASK_SIZES)[number];

export interface GoalTask {
  /** Its number in the plan, from 1. */
  n: number;
  title: string;
  /** The repo it works in, as a path on this Mac. */
  repo: string;
  /** What the worker is told to do. */
  brief: string;
  /** The tasks in other repos that must be finished before it starts, by number. Those before it in its own repo always are. */
  after: number[];
  /** A rough size, for the plan card. */
  size: GoalTaskSize | null;
  state: GoalTaskState;
  /** Why it needs the user or failed, in plain words. */
  reason: string | null;
  /** The worker on it, once hired. */
  agentId: string | null;
  prUrl: string | null;
}

/** A repo a goal makes as the user approves its plan: private on GitHub, with only a README, and on this Mac. */
export interface GoalNewRepo {
  /** owner/name on GitHub. */
  github: string;
  /** Where it goes on this Mac: the repo its tasks name. */
  path: string;
}

export interface Goal {
  id: number;
  title: string;
  state: GoalState;
  tasks: GoalTask[];
  /** Repos whose PRs can never merge themselves, found when the plan was proposed. */
  warnings: string[];
  /** Repos the plan makes when it is approved, before its tasks start. */
  newRepos: GoalNewRepo[];
  /** Taken off the Missions tab by the user once finished or cancelled (ASK-383); still drawn on Pam's plan cards. */
  removed: boolean;
  createdAt: string;
  updatedAt: string;
}

/** What the user does to one task from the Goals tab: hire again, or move on without it. */
export type GoalTaskAction = 'retry' | 'skip';

/** What the user does to a whole goal, from Pam's plan card or the Goals tab. */
export type GoalStep = 'approve' | 'discard' | 'pause' | 'resume' | 'cancel' | 'remove';
export const GOAL_STEPS: readonly GoalStep[] = ['approve', 'discard', 'pause', 'resume', 'cancel', 'remove'];

/**
 * What the app sends to act on a goal (issue #72), to POST /api/goals/message:
 * goal.approve, goal.discard, goal.pause, goal.resume, goal.cancel or
 * goal.remove for the whole goal, or goal.task.action to Retry or Skip one of its tasks. The office
 * answers with the goal as it now is, and goal.updated tells every window.
 */
export type GoalClientMessage =
  | { type: `goal.${GoalStep}`; goalId: number }
  | { type: 'goal.task.action'; goalId: number; n: number; action: GoalTaskAction };

/** A goal no longer moving on, kept for the Goals tab. */
export function goalClosed(goal: Pick<Goal, 'state'>): boolean {
  return goal.state === 'done' || goal.state === 'cancelled' || goal.state === 'discarded';
}

/** A task that counts as finished for the tasks waiting on it: done, its PR merged, or skipped. */
export function taskFinished(task: Pick<GoalTask, 'state'>): boolean {
  return task.state === 'done' || task.state === 'merged' || task.state === 'skipped';
}

/**
 * The tasks that run before `task` in its repo, by number. Tasks in one repo
 * run one after another in number order, each on top of the branch of the one
 * before (issue #72); a plan that would have one wait on a later one there is
 * refused as a loop.
 */
export function tasksBefore<T extends Pick<GoalTask, 'n' | 'repo'>>(goal: { tasks: readonly T[] }, task: Pick<GoalTask, 'n' | 'repo'>): T[] {
  return goal.tasks.filter((t) => t.repo === task.repo && t.n < task.n).sort((a, b) => a.n - b.n);
}

/** Whether a task is the last in its repo: the one whose PR carries the goal's work there. */
export function lastInRepo(goal: { tasks: readonly Pick<GoalTask, 'n' | 'repo'>[] }, task: Pick<GoalTask, 'n' | 'repo'>): boolean {
  return !goal.tasks.some((t) => t.repo === task.repo && t.n > task.n);
}

/** Every task that must be finished before `task` starts, by number: those it names, and those before it in its repo. */
export function taskDeps(goal: { tasks: readonly Pick<GoalTask, 'n' | 'repo'>[] }, task: Pick<GoalTask, 'n' | 'repo' | 'after'>): number[] {
  return [...new Set([...task.after, ...tasksBefore(goal, task).map((t) => t.n)])].sort((a, b) => a - b);
}

/**
 * Whether the user may skip a task: not finished, and not the last in its
 * repo while a task before it there has work for its PR to carry.
 */
export function taskSkippable(goal: Pick<Goal, 'tasks'>, task: GoalTask): boolean {
  if (taskFinished(task)) return false;
  return !lastInRepo(goal, task) || tasksBefore(goal, task).every((t) => t.state === 'skipped');
}

/** How far a goal has got, and how many of its tasks wait on the user. */
export function goalProgress(goal: Pick<Goal, 'tasks'>): { finished: number; total: number; needsYou: number } {
  return {
    finished: goal.tasks.filter(taskFinished).length,
    total: goal.tasks.length,
    needsYou: goal.tasks.filter((t) => t.state === 'needs_you' || t.state === 'failed').length,
  };
}

export const GOAL_STATE_LABELS: Record<GoalState, string> = {
  proposed: 'Waiting for approval',
  running: 'Running',
  paused: 'Paused',
  done: 'Done',
  cancelled: 'Cancelled',
  discarded: 'Discarded',
};

export const GOAL_TASK_STATE_LABELS: Record<GoalTaskState, string> = {
  waiting: 'Waiting',
  queued: 'Queued for a desk',
  working: 'Working',
  needs_you: 'Needs you',
  done: 'Done',
  pr_open: 'PR open',
  merged: 'Merged',
  failed: 'Failed',
  skipped: 'Skipped',
};

/** What a waiting task waits on: "Waits on #1 and #2", or null when nothing holds it. */
export function taskWaitsOn(goal: Pick<Goal, 'tasks'>, task: Pick<GoalTask, 'n' | 'repo' | 'after'>): string | null {
  const open = taskDeps(goal, task).filter((n) => !goal.tasks.some((t) => t.n === n && taskFinished(t)));
  if (!open.length) return null;
  const refs = open.map((n) => `#${n}`);
  return `Waits on ${refs.length === 1 ? refs[0] : `${refs.slice(0, -1).join(', ')} and ${refs.at(-1)}`}`;
}

/** The tag on a goal worker's nameplate and Workers row: "Mission: Dark mode · #2", as people call goals. Null for any other worker. */
export function goalTag(agent: Pick<Agent, 'id' | 'goalId'>, goals: readonly Goal[]): string | null {
  if (agent.goalId == null) return null;
  const goal = goals.find((g) => g.id === agent.goalId);
  const task = goal?.tasks.find((t) => t.agentId === agent.id);
  return goal && task ? `Mission: ${goal.title} · #${task.n}` : null;
}

/**
 * Feedback Pam drafted when the app couldn't help, drawn as a card in her chat
 * that the user edits and opens on GitHub to post from their own account. The
 * office fills in the version, agent and macOS, which the card shows too.
 */
export interface FeedbackDraft {
  kind: 'bug' | 'feature';
  title: string;
  /** The form's two required boxes. A bug: what happened. A feature: the problem it solves. */
  problem: string;
  /** A bug: what the user expected. A feature: how they want it to work. */
  wanted: string;
  /** Null when the office was started outside the desktop app. */
  version: string | null;
  runner: string;
  macos: string | null;
}

/** How the Classic view looks: in the office's own colours, or like a code editor. The phone follows it too. */
export const CLASSIC_STYLES = ['standard', 'ide'] as const;
export type ClassicStyle = (typeof CLASSIC_STYLES)[number];

const SAID_MAX = 60;

/** Each worker's last words in `messages`: the first line of their latest message, without its markdown, cut at 60 characters. */
export function lastSaid(messages: readonly Pick<Message, 'role' | 'agentId' | 'text'>[]): Map<string, string> {
  const said = new Map<string, string>();
  for (const m of messages) {
    if (m.role !== 'agent') continue;
    const line = m.text
      .split('\n')
      .map((l) => l.replace(/^[#>*\-\s]+|\*\*/g, '').trim())
      .find(Boolean);
    if (line) said.set(m.agentId, line.length > SAID_MAX ? `${line.slice(0, SAID_MAX - 1).trimEnd()}…` : line);
  }
  return said;
}

/** What a worker's card says they are up to: their last words while idle, else their bubble. */
export function cardLine(agent: Pick<Agent, 'status'>, said: string, bubble: string): string {
  return (agent.status === 'idle' && said) || bubble;
}

export interface DoneEntry {
  ticketKey: string;
  title: string;
  points: number;
  prUrl: string | null;
  doneAt: string;
}

/** The signed-in progress snapshot stored in Supabase. Counts are lifetime totals. */
export interface ProgressSnapshot {
  xp: number;
  level: number;
  streak: number;
  workersHired: number;
  completedWork: number;
  completedPrs: number;
}

export interface GameState extends ProgressSnapshot {
  xpIntoLevel: number;
  xpPerLevel: number;
  streakLastDay: string | null;
  doneThisWeek: number;
}

/**
 * Product and progress events. Every value worth grouping by is its own
 * field. Message text, ticket titles, paths, prompts and logs never get a field.
 */
export const TRACKING_EVENTS = [
  'app_installed',
  'app_opened',
  'sign_in_completed',
  'tracker_connected',
  'worker_hired',
  'plan_approved',
  'plan_declined',
  'worker_started',
  'message_sent',
  'permission_answered',
  'work_completed',
  'xp_awarded',
  'worker_fired',
  'worker_errored',
  'resume',
  'limit_reached',
  'quit_with_workers_running',
  'idea_created',
  'idea_shaped',
  'idea_ticketed',
  'office_style_changed',
  'message_style_changed',
  'attachment_sent',
  'ide_opened',
  'rehire',
  'update_checked',
  'update_installed',
  'feedback_sent',
  'pr_opened',
  'tracker_disconnected',
  'remote_paired',
  'remote_unpaired',
  'remote_push_subscribed',
  'error_shown',
  'ui_crashed',
  'app_crashed',
  'server_unreachable',
  'space_created',
  'space_deleted',
  'worker_moved',
  'space_switched',
  'pam_intro_sent',
  'pam_chat_opened',
  'pam_first_message',
  'pr_study_offered',
  'pr_study_started',
  'pr_study_finished',
  // A user's Stop, or automation stopping a worker: tracked on its own, never as worker_errored.
  'worker_stopped',
  // Bug report links from the Chrome extension (issue #607). Created and web
  // views are counted by the bug-report Edge Function, since testers need no account.
  'report_opened_in_office',
  'report_picked_up',
  'replay_reproduced',
  'replay_fix_passed',
  // A worker using its own app in Preview (issue #640): its first step since the office started, each step, and saved values typed in.
  'preview_drive_started',
  'preview_drive_step',
  'preview_login_filled',
  'preview_paired',
  'preview_backend_network',
  'helper_hired',
  'helper_cap_reached',
  'helper_finished',
  'helper_merge_conflict',
  // The first-day guide (ASK-375): each step the first time it is done or
  // skipped, and the guide sent away with the step it was on. Never in a replay.
  'onboarding_step',
  'onboarding_dismissed',
] as const;

export type TrackingName = (typeof TRACKING_EVENTS)[number];

export const TRACKING_RUNNERS = ['claude', 'acp', 'copilot', 'codex', 'print'] as const;
export type TrackingRunner = (typeof TRACKING_RUNNERS)[number];

export const TRACKING_KINDS = ['ticket', 'ask', 'research'] as const;
export type TrackingKind = (typeof TRACKING_KINDS)[number];

export const TRACKING_SOURCES = ['jira', 'linear', 'github', '8090', 'none'] as const;
export type TrackingSource = (typeof TRACKING_SOURCES)[number];

export const TRACKING_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'] as const;
/** Runner-provided effort ids are vocabulary values, not user-authored text. */
export type TrackingEffort = string;

export const TRACKING_RESULTS = [
  'in_progress', 'plan_declined', 'fired', 'error', 'done',
  'allowed', 'denied', 'always', 'session', 'success', 'failure',
  'skipped',
] as const;
export type TrackingResult = (typeof TRACKING_RESULTS)[number];

/** Short labels for feature choices. Custom persona names stay off this list. */
export const TRACKING_CHOICES = [
  'office', 'future', 'garage', 'scranton', 'imperial', 'cyberpunk', 'mono', 'cards', 'classic',
  'technical', 'plain',
  'current', 'available', 'installed', 'error',
  'with_logs', 'without_logs',
  'cursor', 'vscode', 'jetbrains',
  // The process an app_crashed came from.
  'main', 'server',
  // The screen a ui_crashed happened on.
  'startup', 'worker', 'tickets', 'settings', 'ideas', 'inbox',
  // How a space_switched came about: the strip's menu, a shortcut, a toast, or opening a worker in another space.
  'menu', 'shortcut', 'toast',
  // Where a bug report was picked up, and whether its replay showed the bug.
  'chat', 'ticket', 'pam', 'reproduced', 'not_reproduced',
  // What a helper was hired for.
  'split', 'verify', 'consult',
  // A first-day step, the same values as QuestId.
  'power', 'code', 'hire',
] as const;
export type TrackingChoice = (typeof TRACKING_CHOICES)[number];

/** Where a message or a decision came from. Null is the desktop. */
export const TRACKING_ORIGINS = ['desktop', 'phone', 'slack'] as const;
export type TrackingOrigin = (typeof TRACKING_ORIGINS)[number];

/** A worker error's category, the same values as ErrorType. */
export const TRACKING_ERROR_TYPES = [
  'auth', 'quota', 'rate_limit', 'overloaded', 'model_unavailable', 'connection', 'cli_missing', 'process', 'unknown',
  'worktree_gone', 'context_too_long', 'permission_denied', 'mcp_start', 'protocol', 'cancelled', 'tool_unfinished',
] as const satisfies readonly ErrorType[];

/** Where an error the user saw came from: the code on an error toast. The text stays on the machine. */
export const TRACKING_ERROR_CODES = [
  'hire', 'ticket_start', 'ticket_move', 'tickets', 'worker', 'message', 'mcp', 'worktree', 'skills',
  'ideas', 'runners', 'repos', 'onboarding', 'settings', 'offices', 'readout', 'connect', 'sign_in', 'spaces',
] as const;
export type TrackingErrorCode = (typeof TRACKING_ERROR_CODES)[number];

export const TRACKING_ERRORS = [...TRACKING_ERROR_TYPES, ...TRACKING_ERROR_CODES] as const;
export type TrackingError = (typeof TRACKING_ERRORS)[number];

/** When an error happened: opening the session, mid-turn, resuming, starting an MCP server, making the worktree, a preview or a tool. */
export const TRACKING_PHASES = ['start', 'turn', 'resume', 'mcp_start', 'worktree', 'preview', 'tool'] as const;
export type TrackingPhase = (typeof TRACKING_PHASES)[number];

/** The longest error signature: the first line of the scrubbed error. */
export const TRACKING_SIGNATURE_MAX = 160;
/** The only words a signature may keep a slash in; anything else with one could be a path. */
const TRACKING_SIGNATURE_SLASHES = /\b(?:I\/O|N\/A|and\/or)\b/gi;

/**
 * A scrubbed error signature, or null when it could still hold something
 * personal: a path, an address, an email or a line break. The scrubber
 * removes those first; this is the last check before anything is sent.
 */
export function trackingSignature(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const signature = value.trim();
  if (!signature || signature.length > TRACKING_SIGNATURE_MAX) return null;
  if (/[\u0000-\u001f\u007f@\\]|:\/\//.test(signature)) return null;
  return signature.replace(TRACKING_SIGNATURE_SLASHES, '').includes('/') ? null : signature;
}

export interface ErrorSignature {
  /** The first line with secrets, paths, addresses, ids and names swapped for placeholders. */
  template: string;
  /** 8 hex characters of the template's hash. */
  fingerprint: string;
}

/** The words a signature keeps a slash in, as trackingSignature allows. */
const SIGNATURE_SLASH_WORD = /^(?:I\/O|N\/A|and\/or)$/i;
/** Last parts that make a dotted name a file, not a host: index.test.ts stays, db.staging.example does not. */
const FILE_ENDINGS = new Set([
  'js', 'mjs', 'cjs', 'ts', 'mts', 'cts', 'tsx', 'jsx', 'json', 'md', 'toml', 'yaml', 'yml', 'env', 'lock', 'txt', 'css', 'scss',
  'html', 'py', 'rb', 'go', 'rs', 'sh', 'swift', 'java', 'kt', 'sql', 'xml', 'svg', 'png', 'jpg', 'jpeg', 'gif', 'webp', 'log',
  'zip', 'gz', 'tar', 'plist', 'map', 'wasm', 'node',
]);
/** Endings that make even a two-part name a host: acme.dev, db.internal. */
const HOST_ENDINGS = new Set([
  'com', 'net', 'org', 'io', 'dev', 'app', 'ai', 'co', 'sh', 'cloud', 'internal', 'local', 'lan', 'corp', 'test', 'example',
  'localhost', 'me', 'us', 'uk', 'de', 'xyz',
]);

/** A lowercase dotted name as a host: three parts or more unless it ends like a file, two parts when it ends like a domain. */
function dottedName(match: string): string {
  const parts = match.replace(/:\d+$/, '').split('.');
  const last = parts.at(-1)!;
  if (parts.length >= 3 ? !FILE_ENDINGS.has(last) : HOST_ENDINGS.has(last)) return '<host>';
  return match;
}

/**
 * Applied in order, after secrets and names are gone. Quoted text goes first,
 * as it usually holds a path or a value, then anything with :// or @, then
 * paths, then IPs and hosts, ids and long numbers.
 */
const SIGNATURE_SCRUB: Array<[RegExp, string | ((match: string) => string)]> = [
  // A quote opens after a space or punctuation, never inside a word or right
  // after a placeholder: acme's, with acme already <name>, is <name>'s.
  [/(?<![A-Za-z0-9>])(['"`])(?:(?!\1).)*\1(?![A-Za-z0-9])/g, '<text>'],
  [/[“‘][^”’]*[”’]/g, '<text>'],
  // A quote the first line cut off before it closed.
  [/(?<![A-Za-z0-9>])['"`“‘][^'"`”’]*$/, '<text>'],
  [/\b[a-z][a-z0-9+.-]*:\/\/[^\s<>]+/gi, '<url>'],
  [/[\w.+-]+@[\w-]+(?:\.[\w-]+)+(?::\S*)?/g, '<email>'],
  [/\S*@\S*/g, '<text>'],
  [/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<id>'],
  [/\b[A-Za-z]:\\\S*/g, '<path>'],
  // A known name already swapped for <name> can sit inside a path; the path still goes as one.
  // The colon or full stop after a path stays: `open /x/.env: EACCES` is `open <path>: EACCES`.
  [/(?:[^\s<>()[\]{},;]|<name>)*\/(?:[^\s<>()[\]{},;]|<name>)*/g, (m) => (SIGNATURE_SLASH_WORD.test(m) ? m : `<path>${/[:.]+$/.exec(m)?.[0] ?? ''}`)],
  // A path with spaces in it, such as /Users/x/The Agent Office.app/main.js,
  // comes out as pieces with its words between: up to three words between two
  // pieces go with them, so no folder name is left in the open.
  [/<path>(?:(?:\s+[^\s<>/]+){0,3}\s+<path>)+/g, '<path>'],
  [/\\/g, ''],
  [/\b\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?\b/g, '<host>'],
  [/\[[0-9a-f:]+\](?::\d+)?/gi, '<host>'],
  // IPv6 without brackets, such as fe80::1: a :: or four groups.
  [/(?<![\w:.])(?=[0-9a-f:]*::|(?:[0-9a-f]{1,4}:){3,}[0-9a-f])[0-9a-f]{0,4}(?::[0-9a-f]{0,4}){2,7}(?:%[\w.]+)?(?![\w:])/gi, '<host>'],
  [/(?<![\w.<-])(?:(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?|<name>)\.)+(?:[a-z][a-z0-9-]*[a-z0-9]|<name>)(?::\d+)?(?![\w.-])/g, dottedName],
  // Whatever a lookup or connection failed on is a host, even with no dot.
  [/\b(ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH)\s+(?!<)[^\s,;()]+/g, '$1 <host>'],
  [/\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,}\b/gi, '<id>'],
  [/\b(?=[\w-]*\d)(?=[\w-]*[A-Za-z])[A-Za-z0-9_-]{20,}\b/g, '<id>'],
  [/\d{4,}/g, '<n>'],
];

const SIGNATURE_ANSI = /\u001b\[[0-9;?]*[A-Za-z]/g;

/**
 * The names the office knows a worker by, as they can turn up in an error:
 * the repo folder, the worktree folder, the branch and its last part, the
 * worker's name, and the ticket key with its project and owner/repo parts.
 */
export function knownNames(worker: {
  repoPath?: string | null;
  worktreePath?: string | null;
  branch?: string | null;
  name?: string | null;
  ticketKey?: string | null;
}): string[] {
  const names: string[] = [];
  for (const path of [worker.repoPath, worker.worktreePath]) {
    const folder = path?.split(/[\\/]/).filter(Boolean).pop();
    if (folder) names.push(folder);
  }
  if (worker.branch) names.push(worker.branch, worker.branch.split('/').pop()!);
  if (worker.name) names.push(worker.name);
  if (worker.ticketKey) {
    const key = displayKey(worker.ticketKey);
    const project = projectOf(key);
    names.push(key, pathKey(key), project, ...project.split('/'));
  }
  return names;
}

/** 8 hex characters of FNV-1a over the template, the same in the server and the window. */
export function errorFingerprint(template: string): string {
  let hash = 0x811c9dc5;
  for (const byte of new TextEncoder().encode(template)) hash = Math.imul(hash ^ byte, 0x01000193) >>> 0;
  return hash.toString(16).padStart(8, '0');
}

/**
 * A raw error turned into a template that is safe to send, and its
 * fingerprint. Saved and filled-in secrets go first, exactly, as sent,
 * JSON-escaped and URL-encoded, the way check_api's receipts mask them; then
 * anything SECRET_PATTERNS recognises, as strip-secrets does; then the known
 * names; then every path, address, email, host, id, long number and quoted
 * value. Only the first line is kept, at most TRACKING_SIGNATURE_MAX long.
 */
export function errorSignature(raw: string, known: { names?: readonly string[]; secrets?: readonly string[] } = {}): ErrorSignature {
  let text = raw;
  const forms = (known.secrets ?? []).filter((s) => s.length >= 4).flatMap((s) => [s, JSON.stringify(s).slice(1, -1), encodeURIComponent(s)]);
  for (const form of [...new Set(forms)].sort((a, b) => b.length - a.length)) text = text.split(form).join('<secret>');
  for (const { pattern } of SECRET_PATTERNS) text = text.replace(new RegExp(pattern, 'gi'), (m) => (m.length < 16 ? m : '<secret>'));
  text = text.replace(SIGNATURE_ANSI, '');
  text = text.split('\n').map((line) => line.trim()).find(Boolean) ?? '';
  const names = [...new Set((known.names ?? []).map((n) => n.trim()).filter((n) => n.length >= 2))].sort((a, b) => b.length - a.length);
  for (const name of names) {
    text = text.replace(new RegExp(`(?<![A-Za-z0-9])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9])`, 'gi'), '<name>');
  }
  for (const [pattern, swap] of SIGNATURE_SCRUB) text = text.replace(pattern, swap as string);
  text = text.replace(/\s+/g, ' ').trim();
  const template = text.length <= TRACKING_SIGNATURE_MAX
    ? text
    : `${text.slice(0, TRACKING_SIGNATURE_MAX - 1).replace(/<[a-z]*$/, '').trimEnd()}…`;
  return { template, fingerprint: errorFingerprint(template) };
}

/** How many tickets the board lists, bucketed so the number says little about the user's work. */
export const TRACKING_TICKET_BUCKETS = ['0', '1-5', '6-20', '21+'] as const;
export type TrackingTicketBucket = (typeof TRACKING_TICKET_BUCKETS)[number];

export function ticketBucket(count: number): TrackingTicketBucket {
  if (count <= 0) return '0';
  if (count <= 5) return '1-5';
  if (count <= 20) return '6-20';
  return '21+';
}

export const BUILTIN_PERSONAS = ['frontend-engineer', 'backend-engineer', 'hacker', 'planner', 'qa'] as const;

export const TRACKING_PLATFORMS = ['mac', 'windows', 'linux', 'other'] as const;
export type TrackingPlatform = (typeof TRACKING_PLATFORMS)[number];

/** One stored row. Null means this event has nothing to say for that column. */
export interface TrackingFact {
  id: string;
  workerId: string | null;
  name: TrackingName;
  occurredAt: string;
  runner: TrackingRunner | null;
  workerKind: TrackingKind | null;
  source: TrackingSource | null;
  permission: PermissionLevel | null;
  model: string | null;
  effort: TrackingEffort | null;
  persona: string | null;
  result: TrackingResult | null;
  choice: TrackingChoice | null;
  count: number;
  hasPr: boolean | null;
  origin: TrackingOrigin | null;
  error: TrackingError | null;
  /** The app_opened snapshot: connected trackers, paired phones, the board's ticket count and how many spaces the office has. */
  trackers: Exclude<TrackingSource, 'none'>[] | null;
  phones: number | null;
  tickets: TrackingTicketBucket | null;
  spaces: number | null;
  /** A worker error's scrubbed first line, when Share error details is on. */
  signature: string | null;
  /** 8 hex characters of the signature's hash, so the same error groups even with details off. */
  fingerprint: string | null;
  phase: TrackingPhase | null;
  /** The runner CLI's version, such as 2.1.3. */
  runnerVersion: string | null;
  osVersion: string | null;
  /** The exit code, signal, JSON-RPC code or HTTP status the error carried. */
  errorCode: string | null;
  /** An app_crashed's top stack frames, function names only, at most 3. */
  frames: string[] | null;
}

const TRACKING_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const TRACKING_SETUP_VALUE = /^[a-z0-9][a-z0-9._:/+-]{0,79}$/i;
const TRACKING_WORKER = /^[a-z0-9-]{1,40}$/;
const TRACKING_FINGERPRINT = /^[0-9a-f]{8}$/;
const TRACKING_VERSION = /^[0-9A-Za-z._+-]{1,32}$/;
const TRACKING_ERROR_CODE = /^(?:-?\d{1,6}|SIG[A-Z]{2,8})$/;
/** A function name from a stack frame, such as AgentManager.fail or Object.<anonymous>; never a path. */
export const TRACKING_FRAME = /^[A-Za-z_$][\w$]{0,59}(?:\.(?:<anonymous>|[A-Za-z_$][\w$]{0,59})){0,3}$/;

function trackingFrames(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const frames = value.filter((f): f is string => typeof f === 'string' && TRACKING_FRAME.test(f)).slice(0, 3);
  return frames.length ? frames : null;
}

function matching(pattern: RegExp, value: unknown): string | null {
  return typeof value === 'string' && pattern.test(value) ? value : null;
}

function oneOf<T extends string>(values: readonly T[], value: unknown): T | null {
  return typeof value === 'string' && (values as readonly string[]).includes(value) ? value as T : null;
}

/**
 * Keeps an event that matches the vocabulary and drops everything else,
 * including any message, title, path or log a caller tried to attach.
 */
export function sanitizeTrackingFact(raw: unknown): TrackingFact | null {
  if (!raw || typeof raw !== 'object') return null;
  const given = raw as Record<string, unknown>;
  const name = oneOf(TRACKING_EVENTS, given.name);
  const id = typeof given.id === 'string' && TRACKING_UUID.test(given.id) ? given.id.toLowerCase() : null;
  const occurredAt = typeof given.occurredAt === 'string' ? new Date(given.occurredAt) : null;
  if (!name || !id || !occurredAt || Number.isNaN(occurredAt.getTime())) return null;
  const count = typeof given.count === 'number' && Number.isInteger(given.count) && given.count >= 1 && given.count <= 1000
    ? given.count
    : 1;
  const persona = oneOf(BUILTIN_PERSONAS, given.persona) ?? (given.persona ? 'custom' : null);
  return {
    id,
    workerId: typeof given.workerId === 'string' && TRACKING_WORKER.test(given.workerId) ? given.workerId : null,
    name,
    occurredAt: occurredAt.toISOString(),
    runner: oneOf(TRACKING_RUNNERS, given.runner),
    workerKind: oneOf(TRACKING_KINDS, given.workerKind),
    source: oneOf(TRACKING_SOURCES, given.source),
    permission: oneOf(['ask', 'standard', 'auto'] as const, given.permission),
    model: typeof given.model === 'string' && TRACKING_SETUP_VALUE.test(given.model) ? given.model.toLowerCase() : null,
    effort: typeof given.effort === 'string' && TRACKING_SETUP_VALUE.test(given.effort)
      ? given.effort.toLowerCase() as TrackingEffort
      : null,
    persona: persona === 'custom' || persona ? persona : null,
    result: oneOf(TRACKING_RESULTS, given.result),
    choice: oneOf(TRACKING_CHOICES, given.choice),
    count,
    hasPr: typeof given.hasPr === 'boolean' ? given.hasPr : null,
    origin: oneOf(TRACKING_ORIGINS, given.origin),
    error: oneOf(TRACKING_ERRORS, given.error),
    trackers: Array.isArray(given.trackers)
      ? TRACKING_SOURCES.filter((s): s is Exclude<TrackingSource, 'none'> => s !== 'none' && (given.trackers as unknown[]).includes(s))
      : null,
    phones: typeof given.phones === 'number' && Number.isInteger(given.phones) && given.phones >= 0 && given.phones <= 100 ? given.phones : null,
    tickets: oneOf(TRACKING_TICKET_BUCKETS, given.tickets),
    spaces: typeof given.spaces === 'number' && Number.isInteger(given.spaces) && given.spaces >= 1 && given.spaces <= 100 ? given.spaces : null,
    signature: trackingSignature(given.signature),
    fingerprint: matching(TRACKING_FINGERPRINT, given.fingerprint),
    phase: oneOf(TRACKING_PHASES, given.phase),
    runnerVersion: matching(TRACKING_VERSION, given.runnerVersion),
    osVersion: matching(TRACKING_VERSION, given.osVersion),
    errorCode: matching(TRACKING_ERROR_CODE, given.errorCode),
    frames: trackingFrames(given.frames),
  };
}

export interface Health {
  /** Whether the last 8090 poll succeeded. */
  factory: 'ok' | 'error' | 'unconfigured' | 'connecting' | 'disabled';
  factoryError: string | null;
  factoryLastPoll: string | null;
  /** The selected tracker and whether its last poll succeeded. */
  tracker: TrackerHealth;
  /** Health for every supported tracker; connected trackers can all feed the board. */
  trackers: Record<TrackerId, TrackerHealth>;
  /** Whether each coding agent's CLI is installed and signed in. */
  runners: Record<RunnerChoice, RunnerHealth>;
  /** The models of the default agent for new hires. */
  modelMenu: ModelMenu;
}

export type SourceStatus = 'ok' | 'error' | 'unconfigured' | 'connecting' | 'disabled';

export const SOURCES: readonly SourceId[] = ['jira', 'linear', 'github', '8090'];

export function sourceStatus(health: Pick<Health, 'factory' | 'trackers'>, source: SourceId): SourceStatus {
  if (source === '8090') return health.factory;
  return health.trackers[source].status;
}

export function connectedSources(health: Pick<Health, 'factory' | 'trackers'>): SourceId[] {
  const live = (status: string) => status === 'ok' || status === 'error' || status === 'connecting';
  return SOURCES.filter((s) => live(sourceStatus(health, s)));
}

/** Picked in the hire panel's Source filter for a repo that keeps no tickets: the board shows none. */
export const NO_SOURCE = 'none';
export type PickedSource = SourceId | typeof NO_SOURCE;

/** The connected tracker the board shows: the one picked, else the one chosen in Settings, else the first. NO_SOURCE if that was picked. */
export function boardSource(health: Pick<Health, 'factory' | 'tracker' | 'trackers'>, picked: PickedSource | null): PickedSource | null {
  if (picked === NO_SOURCE) return NO_SOURCE;
  const connected = connectedSources(health);
  if (picked && connected.includes(picked)) return picked;
  return connected.includes(health.tracker.id) ? health.tracker.id : (connected[0] ?? null);
}

export interface TrackerHealth {
  id: TrackerId;
  status: SourceStatus;
  error: string | null;
  lastPoll: string | null;
}

export interface Limits {
  maxConcurrentAgents: number;
  deskCount: number;
  /** Max concurrent reviewers (don't take desks, but still use usage). */
  maxConcurrentReviewers: number;
  /** Whether automatic review is enabled. */
  reviewEnabled: boolean;
}

/** A reviewer waiting in line for a slot. */
export interface QueuedReviewer {
  /** The worker being reviewed. */
  workerId: string;
  workerName: string;
  /** When the review was requested. */
  queuedAt: string;
}

/** A repo the office knows how to open a worktree in. */
/**
 * What was typed as "another repo": a path on disk, or a repo elsewhere that
 * can be cloned — with where the clone would land, and whether it already has.
 */
export type RepoLookup =
  | { kind: 'path' }
  | { kind: 'remote'; name: string; target: string; alreadyCloned: boolean };

export interface RepoChoice {
  /** The directory name, which is how the user refers to it. */
  name: string;
  path: string;
  baseBranch: string;
  isDefault: boolean;
}

/** One GitHub account's hold on a repo: who it is and whether it can read the repo. */
export interface GitHubAccountCheck {
  /** Null when the login could not be read. */
  login: string | null;
  /** Null when GitHub could not be asked, as in an outage or a used-up rate limit: unknown, not refused. */
  access: boolean | null;
}

/** Who touches a repo on GitHub, for Settings → Repos. GitHub Issues, a ticket source, has no part in it. */
export interface RepoGitHubAccounts {
  name: string;
  path: string;
  /** owner/repo, or null when origin is not on GitHub. */
  github: string | null;
  /** The account workers push and open PRs as, with how git picks it; null without a GitHub remote. */
  workers: (GitHubAccountCheck & { access: boolean; via: 'gh' | 'ssh'; alias: string | null }) | null;
  /**
   * The account the PR watcher reads PR comments, checks and conflicts as:
   * the first of the connected one and those `gh` is signed in as that can
   * read the repo, else the first tried. Null when there is none here, or
   * without a GitHub remote.
   */
  watcher: (GitHubAccountCheck & { via: 'connected' | 'gh'; orgBlocked?: OrgBlocked }) | null;
}

/** A connected account the repo's organisation keeps out, as it has not approved The Agent Office (OAuth App access restrictions). */
export interface OrgBlocked {
  org: string;
  login: string;
}

/* ---------- remote control (issue #420) ---------- */

/** Where the phone app lives. */
export const REMOTE_URL = 'https://theagentoffice.app/remote';

/** The phone app on the App Store. */
export const IPHONE_APP_URL = 'https://apps.apple.com/us/app/the-agent-office/id6838154629';

/**
 * The office's link to the relay: turned off, waiting for a session token
 * from the signed-in window, connecting, connected over a websocket,
 * long-polling because websockets are blocked, or turned away because
 * another Mac is set up for remote control on this account.
 */
export type RemoteLink = 'off' | 'signed_out' | 'connecting' | 'online' | 'polling' | 'conflict';

/** An approved phone, as Settings lists it. */
export interface RemoteDeviceView {
  id: string;
  name: string;
  /** The short code the phone showed when it asked, from its public key. */
  code: string;
  approvedAt: string;
  lastSeen: string | null;
}

/** A phone asking to be approved, for the Allow / Deny prompt. */
export interface RemotePendingDevice {
  id: string;
  name: string;
  code: string;
}

export interface RemoteSettings {
  enabled: boolean;
  link: RemoteLink;
  devices: RemoteDeviceView[];
  pending: RemotePendingDevice[];
}

/* ---------- Slack (issue #546) ---------- */

export interface SlackSettings {
  /** The linked workspaces and the owner's Slack display name in each. */
  workspaces: Array<{ id: string; team: string; name: string; needsRelink: boolean; scope: SlackScope }>;
  defaultId: string | null;
  repos: Array<{ repoPath: string; workspaceId: string }>;
  /** Linked before posting in channels: Add to Slack again to list the owner's channels. */
  needsRelink: boolean;
  autoPr: boolean;
}

export const NO_SLACK = 'none';

export type SlackScope = 'all' | 'picked';

/** A Slack channel the owner is in, which the chat box offers after # (issue #564). */
export interface SlackChannel {
  id: string;
  name: string;
  private: boolean;
  team: string;
}

/**
 * What Post in Slack would send for a worker with a PR ready (issue #574):
 * the workspace covering its repo, the channels there, the one used last for
 * the repo, and the exact words and pictures, which the owner approves first.
 */
export interface SlackPostDraft {
  team: string;
  channels: SlackChannel[];
  channel: string | null;
  text: string;
  attachments: Attachment[];
  /** Whether the bot may share the pictures; a link from before `files:write` posts the words alone. */
  canShare: boolean;
}

/**
 * What Post to Slack on the morning standup would send to one linked
 * workspace: only the finished and in-progress work in the repos it covers,
 * the channels there, and the one used last for those repos. `text` is empty
 * when the workspace has nothing to share, and `problem` says why it cannot
 * be posted to.
 */
export interface SlackStandupDraft {
  team: string;
  teamName: string;
  channels: SlackChannel[];
  channel: string | null;
  text: string;
  /** The repos the text is about, handed back with the post so the office can remember the channel for them. */
  repos: string[];
  problem: string | null;
}

/** One workspace's message, as the owner approved and maybe edited it. */
export interface SlackStandupPost {
  team: string;
  channel: string;
  text: string;
  repos: string[];
}

/** Where one workspace's message went, or why it did not. */
export interface SlackStandupResult {
  team: string;
  ok: boolean;
  message: string;
}

/* ---------- spaces (issue #521) ---------- */

/**
 * A named group of workers with sixteen desks of its own, which the office
 * switches between. It has no link to repos: the user decides who goes where.
 */
export interface Space {
  id: string;
  name: string;
  /** Its office style, as the UI saves one (`office`, `mono`, `user:<id>`…); null for the office's saved style. */
  style: string | null;
  sort: number;
  /** What Hire was last set to here, on the Mac or the phone; missing for the defaults, and from an older office. */
  hire?: SpaceHire;
}

/**
 * A space's last hire settings (issue #531), saved on every change. A field
 * left out is the default; one saved that no longer exists, such as a removed
 * agent, falls back to the default where it is read.
 */
export interface SpaceHire {
  filterSource?: PickedSource;
  filterStatuses?: string[];
  /** GitHub repos by owner/name, read only while GitHub is the source. */
  filterRepos?: string[];
  filterMine?: boolean;
  filterUnassigned?: boolean;
  /** Missing for newest first. */
  ticketSort?: TicketSort;
  /** Not its model or effort, which are each card's own and start from Settings (ASK-226). */
  runner?: string;
  /** The repo a written ask, or a ticket with no repo of its own, was last hired in, by path. */
  repo?: string;
  /** The repos read beside it, picked on the Mac; they go with `repo`. */
  extraRepos?: string[];
}

/** A change to a space's hire settings: a field set, or null to clear it back to the default. */
export type SpaceHirePatch = { [K in keyof SpaceHire]?: SpaceHire[K] | null };

/** Longer than any filter or pick the office makes, so a typo rather than a choice. */
const HIRE_PICK_MAX = 100;
/** A repo's path can run longer than a pick. */
const HIRE_PATH_MAX = 1000;
/** GitHub's longest owner/name: a 39-character owner and a 100-character name. */
const GITHUB_REPO_MAX = 140;

/** A change to a space's hire settings, cleaned: a field of the wrong kind is dropped, and null, false or empty clears it. */
export function spaceHirePatch(given: Record<string, unknown>): SpaceHirePatch {
  const patch: SpaceHirePatch = {};
  if (given.filterSource === null || given.filterSource === NO_SOURCE || SOURCES.includes(given.filterSource as SourceId)) patch.filterSource = given.filterSource as PickedSource | null;
  if (given.filterStatuses === null || Array.isArray(given.filterStatuses)) {
    const statuses = ((given.filterStatuses ?? []) as unknown[]).filter((s): s is string => typeof s === 'string' && s.length <= HIRE_PICK_MAX);
    patch.filterStatuses = statuses.length ? [...new Set(statuses)] : null;
  }
  if (given.filterRepos === null || Array.isArray(given.filterRepos)) {
    const repos = ((given.filterRepos ?? []) as unknown[]).filter((r): r is string => typeof r === 'string' && !!r && r.length <= GITHUB_REPO_MAX);
    patch.filterRepos = repos.length ? [...new Set(repos)] : null;
  }
  for (const key of ['filterMine', 'filterUnassigned'] as const) {
    const v = given[key];
    if (v === null || typeof v === 'boolean') patch[key] = v || null;
  }
  // Newest first is the default, so it clears.
  const sort = TICKET_SORTS.find((s) => s.value === given.ticketSort)?.value;
  if (given.ticketSort === null || sort) patch.ticketSort = sort === 'newest' ? null : sort;
  if (given.runner === null || (typeof given.runner === 'string' && given.runner.length <= HIRE_PICK_MAX)) patch.runner = given.runner || null;
  if (given.repo === null || (typeof given.repo === 'string' && given.repo.length <= HIRE_PATH_MAX)) patch.repo = given.repo || null;
  if (given.extraRepos === null || Array.isArray(given.extraRepos)) {
    const extras = ((given.extraRepos ?? []) as unknown[]).filter((p): p is string => typeof p === 'string' && !!p && p.length <= HIRE_PATH_MAX);
    patch.extraRepos = extras.length ? [...new Set(extras)] : null;
  }
  return patch;
}

/**
 * A space's hire settings with a cleaned change over them; null for the
 * defaults. The repos read beside one go with it.
 */
export function mergeSpaceHire(saved: SpaceHire | undefined, patch: SpaceHirePatch): SpaceHire | null {
  const next: Record<string, unknown> = { ...saved, ...patch };
  if ('repo' in patch && patch.repo !== saved?.repo && !('extraRepos' in patch)) delete next.extraRepos;
  for (const [key, value] of Object.entries(next)) if (value === null || value === undefined) delete next[key];
  return Object.keys(next).length ? (next as SpaceHire) : null;
}

/** The space every office starts with, which holds everyone until another is added. It cannot be deleted. */
export const MAIN_SPACE_ID = 'main';
export const SPACE_NAME_MAX = 30;
/** As many as Cmd+1–9 can reach. */
export const MAX_SPACES = 9;

export interface Snapshot {
  seq: number;
  tickets: Ticket[];
  agents: Agent[];
  /** In the order the space strip shows them. */
  spaces: Space[];
  messages: Message[];
  done: DoneEntry[];
  game: GameState;
  health: Health;
  limits: Limits;
  /** Hires waiting for a free desk, in queue order. */
  queue: Array<{ ticketKey: string; summary: string }>;
  /** Reviewers waiting for a slot, in queue order. */
  reviewQueue: QueuedReviewer[];
  /** Goals (issue #72), newest first: running and proposed ones, and the latest finished. Missing from an older server. */
  goals?: Goal[];
  /** What a new hire starts as, so the hire cards can show it. */
  workerDefaults: WorkerSetup;
  personas: Persona[];
  /** The agents of the repos in the library, as of their last Sync, less the hidden ones. */
  repoPersonas: RepoPersona[];
  runner: RunnerChoice;
  /** The coding agents turned on in Settings; new hires only go to these. */
  enabledRunners: RunnerChoice[];
  /** Each coding agent's model and effort for new hires. */
  runnerDefaults: RunnerDefaults;
  autoCompact: AutoCompact;
  /** Auto mode, so the hire cards and start-work card hide a permission level it overrides. */
  autoApprove: boolean;
  /** Every idea, archived ones included. */
  ideas: Idea[];
  /** Completed and fired workers, newest first. No longer on the floor. */
  previous: Agent[];
  messageStyle: MessageStyle;
  workersSort: WorkersSort;
  /** When Stepping away was turned on, keeping the Mac awake; null while it is off. Missing from an older server. */
  steppingAway?: string | null;
  ticketTarget: TicketTarget;
  onboarding: Onboarding;
  /** The phone remote control: the relay link, approved phones, and any asking to be. */
  remote: RemoteSettings;
  slack: SlackSettings;
  /** Voice input: whether it's on, and the speech model. */
  voice: VoiceSettings;
}

/* ---------- voice input (issue #329) ---------- */

/** The speech model voice input transcribes with. It is downloaded once per Mac and shared by every account. */
export interface VoiceModel {
  status: 'none' | 'downloading' | 'ready';
  /** While it downloads: the bytes so far, and of the whole model, 0 until that is known. */
  received: number;
  total: number;
  /** Why the last download failed, until the next one starts. */
  error: string | null;
}

/** Voice input: the account's switches, and the Mac's model. */
export interface VoiceSettings {
  /** Hold the dictation key, or click the mic, to dictate into a composer. */
  enabled: boolean;
  /** Clean the transcript up with the coding agent's cheapest model. */
  rewrite: boolean;
  model: VoiceModel;
}

/** `PUT /api/settings/voice`: the switches to change. */
export type VoiceSettingsUpdate = Partial<Pick<VoiceSettings, 'enabled' | 'rewrite'>>;

/** `POST /api/voice/transcribe?clip=<id>`, with 16 kHz mono float32 samples as the body. */
export interface VoiceTranscript {
  raw: string;
}

/** `POST /api/voice/rewrite`: the transcript cleaned up, or null to keep the raw one. */
export interface VoiceRewrite {
  cleaned: string | null;
}

/** What the transcriber takes: mono samples at this rate. */
export const VOICE_SAMPLE_RATE = 16_000;
/** A held clip shorter than this was an accident, and is dropped. */
export const VOICE_MIN_SECONDS = 0.5;
/** Recording stops by itself after this long. */
export const VOICE_MAX_SECONDS = 120;

/* ---------- generated offices (issue #157) ---------- */

export * from './office-contract.js';
import type { DesignerLogEntry, OfficeBrief, OfficeDetails, OfficeGeneration, OfficeManifest, OfficeSummary } from './office-contract.js';

/** `GET /api/offices/:id`. */
export interface OfficeRecord {
  summary: OfficeSummary;
  manifest: OfficeManifest;
  /** The answers it was made from; null for an installed office. */
  brief: OfficeBrief | null;
}

/** `POST /api/offices/details`: suggest every field from the prompt, or just `field`, keeping the rest of `current`. */
export interface SuggestDetailsRequest {
  prompt: string;
  style?: OfficeDetails['style'];
  runner?: RunnerChoice;
  current?: OfficeDetails;
  field?: 'theme' | 'scene' | 'people' | 'decor' | 'notes';
}

/**
 * `POST /api/offices/generate`: build an office from a brief on a worker. With
 * `officeId` and `instruction`, it edits that office ("make it night") instead.
 */
export interface GenerateOfficeRequest {
  brief: OfficeBrief;
  runner?: RunnerChoice;
  officeId?: string;
  instruction?: string;
  /** The designer's model and effort; omitted for the defaults in Settings. */
  model?: string | null;
  effort?: string | null;
}

/** `POST /api/offices/install`: save a published office downloaded from the showcase. */
export interface InstallOfficeRequest {
  listingId: string;
  creator: string;
  manifest: unknown;
}

/* ---------- what the office can do, for Pam (issue #407) ---------- */

export * from './capabilities.js';

/* ---------- the Preview tab's network calls (ASK-225) ---------- */

export * from './preview-calls.js';

/* ---------- issue report links (issues #607 and #687) ---------- */

export { findReportLinks, type ReportLink } from './bug-report-format.js';

/** An issue report as the chat shows it under the message that linked it: no screenshots, which stay in the web viewer. */
export interface BugReportView {
  locked: false;
  id: string;
  url: string;
  origin: string | null;
  mode: 'buffer' | 'record';
  signedIn: boolean;
  steps: number;
  /** Each item's note; an older report's have Expected and Actual instead. */
  items: Array<{ number: number; kind: 'pin' | 'box' | 'note'; path: string; note: string; expected?: string; actual?: string }>;
  failing: Array<{ method: string; path: string; status: number | null; error: string | null }>;
  timeline: string[];
}

/** A report locked with a password the user hasn't entered on this computer yet. */
export interface LockedBugReport {
  locked: true;
  id: string;
  url: string;
}

/** A connected tracker a ticket made from a report can go to, and where the last one went (issue #687). */
export interface ReportTicketTarget {
  id: SourceId;
  name: string;
  projectNoun: string;
  issueTypes: boolean;
  priorities: string[];
  /**
   * Where every ticket goes when QA has nothing to pick, said in the dialog:
   * GitHub Issues' repo from Settings → Tickets from, or 8090's project. Null
   * for Jira and Linear, where QA picks the project or team.
   */
  fixed: string | null;
  /** The project or team picked last time, offered first. */
  last: { project: string; issueType: string | null } | null;
}

export interface ReportTicketTargets {
  targets: ReportTicketTarget[];
  /** The tracker picked last time, when it is still connected. */
  last: SourceId | null;
}

/** A ticket filed from a report. */
export interface FiledReportTicket {
  tracker: SourceId;
  key: string;
  /** Null when the tracker didn't say where it is. */
  url: string | null;
}

/** Pam's draft of a ticket from a report, drawn as a card in her chat with a File ticket button; filed once the user presses it. */
export interface ReportTicketCard {
  link: string;
  draft: TicketDraft;
  filed: FiledReportTicket | null;
}

/* ---------- server -> browser ---------- */

export type ServerEvent =
  | { type: 'snapshot'; seq: number; snapshot: Snapshot }
  | { type: 'ticket.list'; seq: number; tickets: Ticket[]; health: Health }
  | { type: 'agent.created'; seq: number; agent: Agent }
  /** `run` is the turn in flight after the change; left out by older servers. */
  | { type: 'agent.status'; seq: number; agentId: string; status: AgentStatus; lastError: string | null; errorType?: ErrorType | null; errorAction?: ErrorAction | null; run?: Agent['run'] }
  | { type: 'agent.bubble'; seq: number; agentId: string; bubble: string; plain: string | null }
  /** Its own event because it changes with nearly every tool call. */
  | { type: 'agent.activity'; seq: number; agentId: string; activity: Activity }
  /** A worker started or finished reading or saving Office Memory, for the brain by its name. */
  | { type: 'agent.memory'; seq: number; agentId: string; memory: MemoryActivity }
  | { type: 'agent.message.delta'; seq: number; agentId: string; text: string }
  /** What a worker is thinking, at most about once a second while it thinks; null once the thought is over. */
  | { type: 'agent.thought'; seq: number; agentId: string; text: string | null }
  | { type: 'agent.message'; seq: number; message: Message }
  /**
   * The whole transcript for one agent, replacing whatever the browser holds.
   * Sent when the open conversation changes, since the panel then has to show
   * a different set of messages rather than one more.
   */
  | { type: 'agent.messages'; seq: number; agentId: string; conversationId: number; messages: Message[] }
  | { type: 'agent.stream'; seq: number; agentId: string; lines: string[] }
  | { type: 'agent.permission'; seq: number; agentId: string; request: PermissionRequest | null }
  | { type: 'agent.question'; seq: number; agentId: string; request: QuestionRequest | null }
  | { type: 'agent.removed'; seq: number; agentId: string }
  /** A worker who left the floor, kept in the Previous tab with their chats. */
  | { type: 'agent.ended'; seq: number; agent: Agent }
  | { type: 'idea.updated'; seq: number; idea: Idea }
  | { type: 'agent.updated'; seq: number; agent: Agent }
  /** A space was added, renamed, restyled, reordered or deleted: the whole list, in order. */
  | { type: 'spaces.updated'; seq: number; spaces: Space[] }
  | { type: 'game.update'; seq: number; game: GameState; done: DoneEntry[] }
  | { type: 'onboarding'; seq: number; onboarding: Onboarding }
  | { type: 'tracking'; seq: number; fact: TrackingFact; progress: ProgressSnapshot }
  | { type: 'queue.update'; seq: number; queue: Array<{ ticketKey: string; summary: string }> }
  /** A goal was proposed, changed, approved or moved on (issue #72): the whole goal, replacing what the browser holds. */
  | { type: 'goal.updated'; seq: number; goal: Goal }
  | { type: 'health'; seq: number; health: Health }
  /** A coding agent was turned on or off, or the default for new hires changed. */
  | { type: 'runners'; seq: number; runner: RunnerChoice; enabledRunners: RunnerChoice[]; runnerDefaults: RunnerDefaults; workerDefaults: WorkerSetup; autoCompact: AutoCompact }
  | { type: 'toast'; seq: number; toast: Toast }
  /** The remote control's link, devices or approval requests changed. */
  | { type: 'remote'; seq: number; remote: RemoteSettings }
  /** The relay link needs a fresh session token; the signed-in window sends one. */
  | { type: 'remote.token'; seq: number }
  /** Slack was linked or unlinked, or its settings changed. */
  | { type: 'slack'; seq: number; slack: SlackSettings }
  /** The saved generated offices or a generation changed: the whole lists, replacing what the browser holds. */
  | { type: 'offices.updated'; seq: number; offices: OfficeSummary[]; generations: OfficeGeneration[] }
  /** A designer's log grew: the entries from `from` on, replacing what the browser holds from there. */
  | { type: 'offices.log'; seq: number; id: string; from: number; entries: DesignerLogEntry[] }
  /** Voice input was switched, or the speech model moved on: downloaded a little more, finished, failed or was deleted. */
  | { type: 'voice'; seq: number; voice: VoiceSettings }
  /** Stepping away was turned on, with when, or off with null: from this Mac or a phone. */
  | { type: 'steppingAway'; seq: number; since: string | null }
  /** A worker used a Toolkit item, counted once per turn. Stays on this Mac. */
  | { type: 'toolkit.used'; seq: number; kind: ToolkitKind; itemKey: string }
  /** What a worker drew on changed: a Toolkit item it used, or a lesson it read or saved. Stays on this Mac. */
  | { type: 'worker.usage.changed'; seq: number; workerId: string }
  /** Pam opened a screen for the user: a capability's id, as open_screen took it. */
  | { type: 'ui.open'; seq: number; target: string }
  /** Pam switched the office to a space with switch_space: the app shows it. */
  | { type: 'ui.space'; seq: number; spaceId: string }
  /** Pam changed a setting with set_setting, by its capability id: Settings, if open, draws it again. */
  | { type: 'settings.changed'; seq: number; id: string }
  | { type: 'report.unlocked'; seq: number; url: string }
  /** A worker's app, run for the Preview tab, started, printed its address, failed or stopped. */
  | { type: 'preview'; seq: number; agentId: string; preview: PreviewState }
  | { type: 'preview.open'; seq: number; agentId: string };

/** A worker's app as the Preview tab runs it (packages/server/src/preview.ts). */
export interface PreviewState {
  status: 'stopped' | 'starting' | 'running' | 'error';
  /** The local address the app printed, once it has. */
  url: string | null;
  /** What was run, like "npm run dev". */
  command: string | null;
  error: string | null;
  /** The worker whose app this one runs against, kept between starts, and how that app is doing. */
  backend?: { agentId: string; url: string | null; status: PreviewState['status']; error: string | null };
  /** The workers whose apps run against this one, as their backend. */
  servingFor?: string[];
  /** The app was already running from the worker's folder on its port, started outside the office, so Stop leaves it running. */
  outside?: boolean;
  /** Why the app is not on the port it was meant to use, such as another app having it. */
  note?: string;
  /** A page opened at its address, local or remote, with nothing run by the office. */
  address?: boolean;
  /** The pull request run from a temporary copy of its head commit (packages/server/src/preview-pr.ts). */
  pr?: PreviewPr;
  partition?: string;
}

export interface PreviewPr {
  /** owner/repo, lower-cased. */
  repo: string;
  number: number;
  /** Its head commit. */
  sha: string;
}

export interface PreviewApp {
  folder: string;
  scripts: string[];
}

export interface PreviewChoice {
  folder: string;
  script: string;
}

export interface PreviewApps {
  apps: PreviewApp[];
  chosen: PreviewChoice | null;
  /** The port set in the Preview tab for each app folder of the repo. */
  ports: Record<string, number>;
  /** The port .agent-office/preview.json names, for an app with none set. */
  defaultPort: number | null;
}

export interface Toast {
  id: string;
  text: string;
  kind: 'info' | 'needs_you' | 'done' | 'error' | 'levelup';
  agentId: string | null;
  /** On an error toast: where it came from, for counting. */
  code?: TrackingErrorCode;
}

/**
 * `Omit` collapses a union into its common keys, which would erase every
 * event's payload. This distributes over the union instead.
 */
export type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** A ServerEvent before the bus stamps it with a sequence number. */
export type UnstampedServerEvent = DistributiveOmit<ServerEvent, 'seq'>;

/* ---------- browser -> server ---------- */

export interface HireRequest {
  /** An 8090 work order key. Omitted for an ad-hoc job. */
  ticketKey?: string;
  /**
   * A free-form job, for work that has no work order behind it. Mutually
   * exclusive with `ticketKey`; the server assigns the worker an `ASK-n` key.
   */
  task?: string;
  /** Defaults to 'ticket' with a key, 'ask' with a task. */
  kind?: AgentKind;
  /**
   * Any git repo on disk, not only a configured one. Omit it on a research
   * job to work with no repo at all; omit it anywhere else to get the default.
   */
  repo?: string;
  /**
   * More repos the worker may read, but never change, beside `repo`, which it
   * needs. A shaping Planner gets an idea's other repos this way. Any kind of
   * job can have them; they are read only until it has a branch.
   */
  extraRepos?: string[];
  baseBranch?: string;
  note?: string;
  /**
   * A persona id, or a repo agent's from `repoPersonaId`, which needs its repo
   * as the hire's. Its setup and look apply unless the fields below say otherwise.
   */
  persona?: string;
  /** What to call the worker. Omitted or blank for the automatic name. */
  name?: string;
  /** Each falls back to the persona, then to the defaults in Settings. */
  permission?: PermissionLevel;
  model?: string | null;
  effort?: string | null;
  /** Files for the job, which the worker gets with its first prompt. */
  attachments?: AttachmentUpload[];
  /** The engine for this one worker; omitted for the runner in Settings. */
  runner?: RunnerChoice;
  /**
   * Talk the job through before any work: the worker asks its questions
   * first, and its plan waits for Start work even in auto mode.
   */
  discuss?: boolean;
  /** The space to seat it in; omitted for the space the user last viewed. */
  spaceId?: string;
  /** A study of this many of the repo's last merged PRs (issue #602): the worker gets read_past_reviews. */
  prStudy?: number;
}

export interface PermissionAnswer {
  requestId: string;
  allow: boolean;
  /**
   * 'always' also records the request's rule, so the office answers the next
   * matching request itself. Ignored on a request with no rule.
   * 'session' does the same for this worker only, and only in memory, using
   * the request's sessionRule.
   */
  scope?: 'once' | 'session' | 'always';
}

export interface QuestionAnswer {
  requestId: string;
  answers: QuestionAnswers | null;
}

/**
 * What Check status found on a quiet worker. Only ever a report: checking
 * never stops, prompts or fails the worker, whatever it finds.
 *
 * - helpers_running: agents its CLI started are running.
 * - responding: its CLI answered just now. That is not proof of progress.
 * - no_answer: its CLI is running and did not answer in time. It may be busy.
 * - exited: its CLI process is confirmed gone.
 * - unknown: the check itself failed, e.g. permission denied.
 * - unsupported: its runner gives no way to check.
 * - idle: it is not in the middle of a turn.
 */
export interface StatusCheck {
  verdict: 'helpers_running' | 'responding' | 'no_answer' | 'exited' | 'unknown' | 'unsupported' | 'idle';
  /** Written to be shown to the user as is. */
  text: string;
}

export const EDITORS = ['cursor', 'vscode', 'jetbrains'] as const;
export type Editor = (typeof EDITORS)[number];

/** XP awards, kept in one place so they stay easy to tune. */
export const XP = {
  hire: 20,
  answer: 10,
  done: 100,
  perPoint: 20,
  firstDoneToday: 50,
  referral: 50,
  /** Awarded to the inviter when someone signs up with their invite link. */
  invite: 100,
  /** Sharing a day's timelapse: once per day's clip. */
  shareDay: 100,
} as const;

/**
 * The first day: the three things a worker needs before it can start, in the
 * order they are needed. A coding agent signed in, code to work in, and a
 * first task (a ticket, or one described by hand) handed to a worker. Each is
 * a quest that pays its XP once, the moment the office sees it done.
 *
 * Steps from earlier versions of the first day stay in the database under
 * their old ids; they are no longer read.
 */
export type QuestId = 'power' | 'code' | 'hire';

export const QUESTS: ReadonlyArray<{ id: QuestId; title: string; xp: number }> = [
  { id: 'power', title: 'Sign in to your coding agent', xp: 100 },
  { id: 'code', title: 'Add your code', xp: 100 },
  { id: 'hire', title: 'Pick your first task', xp: 150 },
];

/** One-time hints shown where a feature is first relevant. */
export type HintId = 'at_mention' | 'repo_agents' | 'first_reviewer' | 'recovery_action' | 'empty_toolkit';

export interface Onboarding {
  done: QuestId[];
  /** Skipped by "I don't use a tracker": counted as finished, without the XP. */
  skipped: QuestId[];
  /** The guide was sent away; the quests carry on in the quest log. */
  tourDismissed: boolean;
  /** When set, the guide is replaying from this step without paying XP again. */
  tourReplay: QuestId | null;
  /** One-time hints the user has seen, never shown again. */
  seenHints: HintId[];
}

export const XP_FIRST_LEVEL = 500;
export const XP_LEVEL_STEP = 250;

export function xpToNext(level: number): number {
  return XP_FIRST_LEVEL + XP_LEVEL_STEP * (level - 1);
}

export function xpForLevel(level: number): number {
  const steps = level - 1;
  return XP_FIRST_LEVEL * steps + (XP_LEVEL_STEP * steps * (steps - 1)) / 2;
}

export function levelForXp(xp: number): number {
  let level = 1;
  while (xpForLevel(level + 1) <= xp) level++;
  return level;
}

/** Career ranks are earned locally by level. The seven names above these are competitive. */
export const LEVEL_RANKS: readonly string[] = [
  'Unpaid Intern',
  'Coffee Runner',
  'Junior Dev',
  'Ticket Wrangler',
  'Stand-up Survivor',
  'Merge Conflict Tamer',
  'Senior Dev',
  '10x Engineer',
  'Tech Lead',
  'Architect',
  'Principal Wizard',
  'Eng Manager',
];

/** Kept as the public level-rank list for callers written before competitive ranks existed. */
export const RANKS = LEVEL_RANKS;

export const COMPETITIVE_RANKS = [
  { id: 'top_25', name: 'Director of Vibes', label: 'Top 25%', badgeIndex: 12 },
  { id: 'top_10', name: 'VP of Shipping', label: 'Top 10%', badgeIndex: 13 },
  { id: 'top_5', name: 'CTO', label: 'Top 5%', badgeIndex: 14 },
  { id: 'top_1', name: 'CEO', label: 'Top 1%', badgeIndex: 15 },
  { id: 'third', name: 'Board Member', label: '#3', badgeIndex: 16 },
  { id: 'second', name: 'Office Overlord', label: '#2', badgeIndex: 17 },
  { id: 'first', name: 'The Singularity', label: '#1', badgeIndex: 18 },
] as const;

export type CompetitiveRankId = (typeof COMPETITIVE_RANKS)[number]['id'];
export const COMPETITIVE_MIN_PLAYERS = 20;

export function competitiveRank(id: CompetitiveRankId) {
  return COMPETITIVE_RANKS.find((rank) => rank.id === id) as (typeof COMPETITIVE_RANKS)[number];
}

/** The rank for a frozen leaderboard position; null means the player's level rank applies. */
export function competitiveRankForPosition(position: number, population: number): CompetitiveRankId | null {
  if (population < COMPETITIVE_MIN_PLAYERS || position < 1 || position > population) return null;
  if (position === 1) return 'first';
  if (position === 2) return 'second';
  if (position === 3) return 'third';
  if (position * 100 <= population) return 'top_1';
  if (position * 20 <= population) return 'top_5';
  if (position * 10 <= population) return 'top_10';
  if (position * 4 <= population) return 'top_25';
  return null;
}

/**
 * A competitive rank only counts for players who have reached the last level rank, Eng Manager.
 * Weekly rows carry a level from weekly XP, so for them the database's lifetime-XP check stands.
 */
export function earnedCompetitiveRank(level: number, rank: CompetitiveRankId | null, period: 'all_time' | 'this_week'): CompetitiveRankId | null {
  return period === 'this_week' || level >= LEVEL_RANKS.length ? rank : null;
}

/** All nineteen original names, in badge-art order. */
export const ALL_RANK_NAMES: readonly string[] = [
  ...LEVEL_RANKS,
  'Director of Vibes',
  'VP of Shipping',
  'CTO',
  'CEO',
  'Board Member',
  'Office Overlord',
  'The Singularity',
];

export function rankIndex(level: number): number {
  return Math.min(Math.max(level, 1), LEVEL_RANKS.length) - 1;
}

export function rankName(level: number): string {
  return LEVEL_RANKS[rankIndex(level)] as string;
}

export interface TrackerProjectSetting {
  key: string;
  /** Repo path for this project's tickets, or null to pick one at hire time. */
  repo: string | null;
}

/** One tracker's settings, in the shape every tracker shares. */
export interface TrackerSettings {
  id: TrackerId;
  enabled: boolean;
  connected: boolean;
  /** Who the browser sign-in goes through, e.g. Atlassian. */
  signInWith: string;
  /** Shown under the site once connected, e.g. why some issues may be missing. */
  connectedNote?: string;
  /** True when hire and Mark done set labels rather than move the issue between statuses. */
  statusesAreLabels?: boolean;
  /** What the tracker calls a group of tickets: project for Jira, team for Linear. */
  projectNoun: string;
  /** e.g. https://acme.atlassian.net, once a connection has resolved it. */
  site: string | null;
  projects: TrackerProjectSetting[];
  /** The name of the tracker's own query language, or null if it has none. */
  queryLanguage: string | null;
  /** Null means the query is built from the projects. */
  query: string | null;
  defaultQuery: string | null;
  inProgressStatuses: string[];
  reviewStatuses: string[];
}

export type TrackerSettingsUpdate = Partial<
  Pick<TrackerSettings, 'enabled' | 'projects' | 'query' | 'inProgressStatuses' | 'reviewStatuses'>
>;

export interface TrackerProject {
  key: string;
  name: string;
}

/** 8090 through its organization connection: the address from 8090's Settings > MCP Server, then a project. */
export interface FactorySettings {
  enabled: boolean;
  connected: boolean;
  mcpUrl: string | null;
  project: { id: string; name: string } | null;
}

export interface Settings {
  /** Who a worker runs as. `auto` in config is reported as the runner it resolves to. */
  /** The IDE the worker panel's Open in IDE button launches. */
  editor: Editor;
  /** The coding agents turned on, and the default for new hires among them. */
  runner: RunnerChoice;
  enabledRunners: RunnerChoice[];
  /** Each coding agent's model and effort for new hires. */
  runnerDefaults: RunnerDefaults;
  autoCompact: AutoCompact;
  /** Auto mode: every request is approved without asking. */
  autoApprove: boolean;
  /** The agent reviewers run on, and its model; an empty model lets the office pick. */
  reviewerRunner: ReviewerRunner;
  reviewerModel: string;
  /** Every PR a worker opens ends with "Created by The Agent Office". */
  prFooter: boolean;
  /** Each PR a worker opens is watched from the start, without the Watch PR switch. */
  autoWatch: boolean;
  /** What a new hire starts as, unless the hire says otherwise. */
  workerDefaults: WorkerSetup;
  personas: Persona[];
  messageStyle: MessageStyle;
  workersSort: WorkersSort;
  /** The tracker tickets come from, and its settings when it is one the office supports. */
  tracker: { active: TrackerId; settings: TrackerSettings | null };
  factory: FactorySettings;
  /** `cloneInto` is the folder new clones go to, as it resolves now. */
  repos: { roots: string[]; cloneInto: string };
  remote: RemoteSettings;
  figma: FigmaSettings;
  voice: VoiceSettings;
  workerInstructions: WorkerInstructions;
}

/** The texts every worker starts from, editable in Settings. */
export const WORKER_INSTRUCTIONS = ['houseRules', 'discuss', 'start'] as const;
export type WorkerInstructionId = (typeof WORKER_INSTRUCTIONS)[number];

export interface WorkerInstruction {
  /** What workers get now: the user's own text, or the default while they have none. House rules are one per line. */
  text: string;
  default: string;
  /** The tags the text may use, filled in for each hire. */
  tags: string[];
}

export type WorkerInstructions = Record<WorkerInstructionId, WorkerInstruction>;

/** A Figma account added from a personal access token. The token stays on the server. */
export interface FigmaAccountInfo {
  id: string;
  email: string;
  handle: string;
  /** Figma turned the token down; a new one has to replace it. */
  expired: boolean;
}

/** The Figma accounts workers use: the default, and the repos that use another or none. */
export interface FigmaSettings {
  accounts: FigmaAccountInfo[];
  defaultId: string | null;
  /** `accountId` is an account's id, or NO_FIGMA for no Figma in that repo. */
  repos: Array<{ repoPath: string; accountId: string }>;
}

/** A repo set to this uses no Figma account, whatever the default. */
export const NO_FIGMA = 'none';

/** The permissions in Figma's token form, as it labels them, with the scope each grants. */
export const FIGMA_PERMISSIONS = {
  fileContent: { label: 'File content', level: 'Read-only', scope: 'file_content:read' },
  comments: { label: 'Comments', level: 'Write', scope: 'file_comments:write' },
  currentUser: { label: 'Current user', level: 'Read-only', scope: 'current_user:read' },
} as const;

/* ---------- user messages (inbox) ---------- */

export type MessageSenderType = 'system' | 'admin' | 'user';

/** A message in the user's inbox. */
export interface UserMessage {
  id: string;
  title: string;
  body: string;
  isRead: boolean;
  senderType: MessageSenderType;
  /** For user-to-user messages, the sender's user ID. */
  senderId: string | null;
  /** For user-to-user messages, the sender's username. */
  senderUsername: string | null;
  /** For share messages, the share ID. */
  shareId: string | null;
  createdAt: string;
}

/* ---------- sharing agents and skills ---------- */

/** What can be shared between users. */
export type SharePackageType = 'agent' | 'skill';

/** A shared package's data, as stored in shared_packages.package_data. */
export interface SharePackageData {
  /** The persona or skill name. */
  name: string;
  /** For agents: the persona's full definition. */
  persona?: Persona;
  /** For skills: the skill's ID, description and instructions. */
  skill?: {
    id: string;
    name: string;
    description: string;
    instructions: string;
    /** File names included (for "contains code" warning). */
    files: string[];
  };
}

/** Preview of a shared package before downloading. */
export interface SharePreview {
  shareId: string;
  packageType: SharePackageType;
  packageData: SharePackageData;
  /** Secrets that were stripped before sharing. */
  strippedSecrets: string[];
  /** The sender's username. */
  senderUsername: string;
  expiresAt: string;
  /** When the recipient downloaded it, if they have. */
  downloadedAt: string | null;
}

/** A user the recipient has blocked from sharing. */
export interface BlockedSender {
  userId: string;
  username: string;
  blockedAt: string;
}

/** Result of looking up a user by username. */
export interface UserLookup {
  userId: string;
  username: string;
}

/**
 * Secret patterns for stripping from shared content.
 * Used by both server (strip-secrets.ts) and client (share.ts preview).
 * Pattern is a string that will be used to create a RegExp with 'gi' flags.
 */
export const SECRET_PATTERNS: ReadonlyArray<{ pattern: string; kind: string }> = [
  // API keys (various formats)
  { pattern: '\\b(sk|pk|api|key|token)[-_]?[a-z0-9]{20,}', kind: 'API key' },
  { pattern: '\\b[a-zA-Z0-9]{32,64}\\b', kind: 'API key or token' },

  // Bearer/Auth tokens
  { pattern: 'bearer\\s+[a-zA-Z0-9._~+/=-]+', kind: 'Bearer token' },
  { pattern: 'authorization:\\s*[^\\s\\n]+', kind: 'Authorization header' },

  // Common service keys
  { pattern: 'ghp_[a-zA-Z0-9]{36}', kind: 'GitHub PAT' },
  { pattern: 'gho_[a-zA-Z0-9]{36}', kind: 'GitHub OAuth token' },
  { pattern: 'github_pat_[a-zA-Z0-9_]{22,}', kind: 'GitHub PAT' },
  { pattern: 'sk-[a-zA-Z0-9]{32,}', kind: 'OpenAI/Anthropic key' },
  { pattern: 'xox[baprs]-[a-zA-Z0-9-]+', kind: 'Slack token' },
  { pattern: 'AKIA[A-Z0-9]{16}', kind: 'AWS access key' },
  { pattern: '[a-zA-Z0-9/+=]{40}(?=\\s|$|")', kind: 'AWS secret key' },
  { pattern: 'SG\\.[a-zA-Z0-9_-]+\\.[a-zA-Z0-9_-]+', kind: 'SendGrid key' },
  { pattern: 'sq0csp-[a-zA-Z0-9_-]+', kind: 'Square OAuth secret' },
  { pattern: 'AIza[a-zA-Z0-9_-]{35}', kind: 'Google API key' },

  // Connection strings
  { pattern: 'postgres(ql)?:\\/\\/[^\\s"\']+', kind: 'PostgreSQL connection string' },
  { pattern: 'mysql:\\/\\/[^\\s"\']+', kind: 'MySQL connection string' },
  { pattern: 'mongodb(\\+srv)?:\\/\\/[^\\s"\']+', kind: 'MongoDB connection string' },
  { pattern: 'redis:\\/\\/[^\\s"\']+', kind: 'Redis connection string' },

  // Environment variable assignments with secrets
  { pattern: '\\b(PASSWORD|SECRET|TOKEN|KEY|CREDENTIAL)s?=\\S+', kind: 'Environment variable' },

  // Private keys
  { pattern: '-----BEGIN\\s+(RSA\\s+)?PRIVATE\\s+KEY-----[\\s\\S]*?-----END\\s+(RSA\\s+)?PRIVATE\\s+KEY-----', kind: 'Private key' },

  // JWT tokens (three base64 segments)
  { pattern: 'eyJ[a-zA-Z0-9_-]*\\.eyJ[a-zA-Z0-9_-]*\\.[a-zA-Z0-9_-]*', kind: 'JWT token' },
];

/* ---------- perks ---------- */

/**
 * A category for perks: skins change the office look, items are furniture, and
 * a seasonal perk decorates whichever skin is already showing, for a window of
 * dates, and then takes itself off again.
 */
export type PerkCategory = 'skin' | 'item' | 'seasonal';

/** A perk that can be unlocked at a certain level. */
export interface Perk {
  id: string;
  name: string;
  category: PerkCategory;
  unlockLevel: number;
  description?: string;
}

/** Which perks a user has enabled. Maps perk id to whether it's on. */
export interface UserPerkState {
  enabledPerks: string[];
}

/** The default perks available from the start. */
export const DEFAULT_PERKS: readonly Perk[] = [
  // Skins (office styles) — all unlocked at level 0
  { id: 'retro', name: 'Retro', category: 'skin', unlockLevel: 0, description: 'The classic office look' },
  { id: 'future', name: 'Future', category: 'skin', unlockLevel: 0, description: 'A sleek, modern workspace' },
  { id: 'garage', name: 'Garage', category: 'skin', unlockLevel: 0, description: 'Startup vibes in a converted garage' },
  { id: 'scranton', name: 'Scranton', category: 'skin', unlockLevel: 0, description: 'A familiar paper company office' },
  { id: 'imperial', name: 'Imperial', category: 'skin', unlockLevel: 5, description: 'A grand executive suite' },
  { id: 'cyberpunk', name: 'Cyberpunk', category: 'skin', unlockLevel: 0, description: 'A neon loft in a rainy city at night' },
  { id: 'mono', name: 'Manga', category: 'skin', unlockLevel: 0, description: 'The classic office, and the whole app, as a black and white manga' },
  // Items — decorative furniture
  { id: 'coffee_machine', name: 'Coffee Machine', category: 'item', unlockLevel: 0, description: 'Keeps the team caffeinated' },
  { id: 'game_console', name: 'Game Console', category: 'item', unlockLevel: 0, description: 'For well-deserved breaks' },
  { id: 'vending_machine', name: 'Vending Machine', category: 'item', unlockLevel: 3, description: 'Snacks on demand' },
  { id: 'sofa', name: 'Sofa', category: 'item', unlockLevel: 4, description: 'A comfy spot for thinking' },
  { id: 'pinball', name: 'Pinball Machine', category: 'item', unlockLevel: 6, description: 'Classic arcade fun' },
  // Seasonal — on by itself inside its window, and listed here so it shows up
  // among the cosmetics while it is running.
  { id: 'halloween', name: 'Halloween', category: 'seasonal', unlockLevel: 0, description: 'Jack-o’-lanterns, cobwebs and costumes over your office' },
  { id: 'thanksgiving', name: 'Thanksgiving', category: 'seasonal', unlockLevel: 0, description: 'Autumn leaves, a cornucopia and costumes over your office' },
  { id: 'christmas', name: 'Christmas', category: 'seasonal', unlockLevel: 0, description: 'A tree, stockings, snow and costumes over your office' },
  { id: 'newyear', name: 'New Year', category: 'seasonal', unlockLevel: 0, description: 'Streamers, balloons, a mirror ball and party hats over your office' },
];

/* ---------- Skills Library ---------- */

/** Where a skill lives: in the library (global or repo) or in a tool. */
export type SkillScope = 'global' | 'repo' | 'tool';

/** Status of a skill's link to a specific tool. */
export type SkillLinkStatus =
  | 'linked'      // ✓ properly linked
  | 'conflict'    // ⚠ tool has a different skill with the same name
  | 'missing'     // – not linked
  | 'from_repo'   // 🔒 committed in repo, read-only
  | 'via_repo'    // committed in another tool's folder that this tool also reads
  | 'copied';     // Tool doesn't follow symlinks, so copied instead

/** A skill in the library (wire format). */
export interface SkillInfo {
  id: string;
  name: string;
  description: string;
  scope: SkillScope;
  repo: string | null;
  files: string[];
  fromRepo: boolean;
  required: boolean;
  onlyWhenAsked: boolean;
  modifiedAt: string;
}

/**
 * A skill's name, which is also its folder: lowercase letters, numbers and
 * single hyphens. Cursor and Copilot skip a skill whose name breaks this.
 */
export const SKILL_NAME_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const SKILL_NAME_MAX = 64;

/** Why a skill name will not do, or null when it is fine. */
export function skillNameProblem(name: string): string | null {
  if (!name) return 'Give the skill a name.';
  if (name.length > SKILL_NAME_MAX) return `Keep the name to ${SKILL_NAME_MAX} characters.`;
  if (!SKILL_NAME_PATTERN.test(name)) return 'Use lowercase letters, numbers and single hyphens, like draft-ticket.';
  return null;
}

/** A skill found in a GitHub repo, offered for import into General skills or a repo's. */
export interface SkillImportFound {
  /** Its folder name, which becomes its name in the library. */
  id: string;
  description: string;
  /** Its folder in the repo, e.g. `skills/create-pr`. */
  path: string;
  /** The library already has a skill of this name there; importing it replaces that one. */
  exists: boolean;
  /** Why it can't be imported there, or null when it can. */
  problem: string | null;
}

/** What a GitHub link holds: the repo, as `owner/name`, and the skills found in it. */
export interface SkillImportScan {
  source: string;
  skills: SkillImportFound[];
}

/** The skills an import added, and the ones it replaced. */
export interface SkillImportResult {
  added: string[];
  replaced: string[];
}

/** A skill's row in the sync matrix: a repo skill can share its id with a global one, or one in another repo. */
export function skillMatrixKey(skill: Pick<SkillInfo, 'id' | 'scope' | 'repo'>): string {
  return skill.scope === 'repo' && skill.repo ? `${skill.repo}/${skill.id}` : skill.id;
}

/** Status of a skill in the sync matrix: one cell per skill × tool. */
export interface SkillToolStatusInfo {
  skillId: string;
  toolId: string;
  status: SkillLinkStatus;
  error: string | null;
  /** For a committed skill, the repo folder the tool gets it from, e.g. `.agents/skills`. */
  via: string | null;
  /** Where the tool's link or copy is, or would be, e.g. `~/.agents/skills/create-pr`. */
  targetPath: string;
}

/** Tool info for the sync matrix. */
export interface ToolInfo {
  id: string;
  name: string;
  installed: boolean;
}

/** The full sync matrix sent to the browser. */
export interface SyncMatrixInfo {
  skills: SkillInfo[];
  tools: ToolInfo[];
  status: Record<string, Record<string, SkillToolStatusInfo>>;
  discovered: DiscoveredSkillInfo[];
  lastSyncedAt: string | null;
  outOfDate: boolean;
  /** Paths of the repos added to the library's sidebar. */
  libraryRepos: string[];
}

/** A skill found in a tool but not in the library. */
export interface DiscoveredSkillInfo {
  id: string;
  name: string;
  description: string;
  toolId: string;
}

/** Summary of a sync operation. */
export interface SyncSummaryInfo {
  updated: Array<{ id: string; name: string; action: 'added' | 'updated' | 'removed' }>;
  repos: Array<{ name: string; total: number; added: number; updated: number }>;
  syncedAt: string;
}

/** Health issues with the skills library. */
export interface SkillsHealthInfo {
  brokenLinks: Array<{ skillId: string; toolId: string }>;
  conflicts: Array<{ skillId: string; toolId: string }>;
  invalidFrontmatter: Array<{ skillId: string; error: string }>;
  missingTools: string[];
}

/* ---------- Repo agents ---------- */

/**
 * How a tool gets a repo agent: it reads the agent's file itself, the office
 * wrote its own format on Sync, the repo has another file for it, or Sync has
 * not written it yet.
 */
export type RepoAgentToolStatus = 'native' | 'converted' | 'from_repo' | 'not_synced';

export interface RepoAgentToolInfo {
  toolId: string;
  status: RepoAgentToolStatus;
  /** The file the tool reads, relative to the repo. */
  file: string;
  /** What the agent file sets that this tool's copy could not carry. */
  skipped: string[];
}

/**
 * How a tool gets one of the user's personas as a general agent, from its own
 * agents folder in his home: written there, turned off, not written yet, or
 * left out because a file of his own already has that name.
 */
export type GeneralAgentToolStatus = 'written' | 'off' | 'not_written' | 'taken';

export interface GeneralAgentToolInfo {
  toolId: string;
  status: GeneralAgentToolStatus;
  /** The file the tool reads, e.g. `~/.claude/agents/planner.md`. */
  file: string;
  /** What the persona sets that this tool's file could not carry. */
  skipped: string[];
}

/** A persona as a general agent: the name the tools call it by, and each tool's file. */
export interface GeneralAgentInfo {
  personaId: string;
  /** The name in the files, e.g. `backend-engineer`. */
  agentName: string;
  /** The description the files carry: the persona's own, or the first sentence of its instructions. */
  description: string;
  tools: GeneralAgentToolInfo[];
}

/**
 * An agent defined in one of a repo's agents folders (`.claude/agents`,
 * `.cursor/agents`, `.codex/agents`, `.github/agents`), as of its last Sync.
 */
export interface RepoAgentInfo {
  /** The file's name less its ending, e.g. `.md` or `.toml`. */
  id: string;
  repo: string;
  /** Its name in words, e.g. "Terraform Reviewer". */
  title: string;
  description: string;
  /** The model the file names, as written; null for none. */
  model: string | null;
  /** The file it was read from, relative to the repo, e.g. `.claude/agents/terraform-reviewer.md`. */
  file: string;
  /** The repo's files for the same agent in later folders, which Sync did not read. */
  alsoIn: string[];
  /** The whole file, as of the last Sync. */
  content: string;
  /** Hidden from the Hire panel; the repo is left alone. */
  hidden: boolean;
  /** New or changed by the last Sync. */
  updated: boolean;
  tools: RepoAgentToolInfo[];
}

export interface RepoAgentsInfo {
  agents: RepoAgentInfo[];
  /** When the repo's agents were last read, or null if never. */
  syncedAt: string | null;
  /** Whether its agent files have changed since. */
  outOfDate: boolean;
}

/** One repo's agents after a Sync, for the summary line. */
export interface RepoAgentsSyncInfo {
  name: string;
  total: number;
  added: number;
  updated: number;
  removed: number;
}

/**
 * A repo agent offered in the Hire panel for work in its repo. `name` is
 * short enough to name a worker by; `title` is the agent's own name in full.
 */
export interface RepoPersona extends Persona {
  repo: string;
  repoPath: string;
  title: string;
  description: string;
  /** The model its file names, as written; the hire maps it to the nearest the runner offers. */
  agentModel: string | null;
  /** Its file, relative to the repo. */
  file: string;
}

/** A repo agent's persona id: `repo:<repo>/<agent>`. */
export function repoPersonaId(repo: string, agentId: string): string {
  return `repo:${repo}/${agentId}`;
}

export function isRepoPersonaId(id: string | undefined): boolean {
  return !!id?.startsWith('repo:');
}

const MODEL_FAMILIES = ['fable', 'opus', 'sonnet', 'haiku'] as const;

/**
 * The model in `menu` nearest to one an agent file names: the same one, else
 * one of the same family (`claude-opus-4-5` finds `opus`), else one whose id
 * starts the same way. Null, the runner's default, when nothing is close or
 * the file says `inherit`.
 */
export function nearestModel(wanted: string | null, menu: ModelMenu): string | null {
  const w = wanted?.trim().toLowerCase();
  if (!w || w === 'inherit') return null;
  const offered = menu.models.filter((m): m is SetupChoice & { value: string } => !!m.value);
  const exact = offered.find((m) => m.value.toLowerCase() === w);
  if (exact) return exact.value;
  const family = MODEL_FAMILIES.find((f) => w.includes(f));
  if (family) return offered.find((m) => `${m.value} ${m.label}`.toLowerCase().includes(family))?.value ?? null;
  return offered.find((m) => m.value.toLowerCase().startsWith(w) || w.startsWith(m.value.toLowerCase()))?.value ?? null;
}

/**
 * A saved model as `menu` lists it. One of the office's own names (`opus`,
 * `claude-opus-5-5`) that the menu does not list, such as on Cursor, is its
 * nearest of the same family; anything else stays as it is.
 */
export function listedModel(model: string | null, menu: ModelMenu): string | null {
  if (!model || !MODEL_CHOICES.some((c) => c.value === model) || menu.models.some((m) => m.value === model)) return model;
  return nearestModel(model, menu) ?? model;
}

/* ---------- MCP servers from the user's tools ---------- */

/**
 * What kind of server it is, which decides whether workers can share it: one
 * the office starts from its command, a remote one whose key is in the
 * config, or a remote one signed in inside the tool, which stays there.
 */
export type McpServerKind = 'local' | 'key' | 'signin';

/** One of the user's MCP servers, as of the last Sync, for the MCPs tab. Secret values are masked. */
export interface McpServerInfo {
  /** `global/<name>` or `<repo>/<name>`. */
  key: string;
  name: string;
  scope: 'global' | 'repo';
  repo: string | null;
  /** Where it was found, e.g. "Claude Code (local)". */
  from: string;
  /** The config file, e.g. `~/.claude.json`. */
  file: string;
  /** Other tools with a server of the same name in the same scope. */
  alsoIn: string[];
  kind: McpServerKind;
  transport: 'stdio' | 'http' | 'sse';
  command: string | null;
  args: string[];
  url: string | null;
  env: Array<{ name: string; value: string }>;
  headers: Array<{ name: string; value: string }>;
  /** Workers get it. New servers start off. */
  on: boolean;
  /** Every call from it waits for the user, even in auto mode. */
  askFirst: boolean;
  /** New or changed by the last Sync. */
  updated: boolean;
  /** A repo's server with the same name as a general one, which the repo's workers get instead. */
  replacesGeneral: boolean;
  /** Added by hand in the office, so it can be edited and removed there. Sync leaves it alone. */
  added: boolean;
  /** Something about it in its tool, e.g. turned off there. */
  note: string | null;
  /** Why it last failed to start for a worker, cleared when it starts again. */
  error: { message: string; at: string } | null;
}

export interface McpServersInfo {
  servers: McpServerInfo[];
  syncedAt: string | null;
  outOfDate: boolean;
}

/* ---------- Toolkit usage ---------- */

/** What kind of Toolkit item a worker used. */
export type ToolkitKind = 'skill' | 'agent' | 'mcp';

/** The days the Toolkit tab counts uses over. */
export const TOOLKIT_USAGE_DAYS = 30;

/**
 * How often workers used one Toolkit item in the last TOOLKIT_USAGE_DAYS,
 * counted on this Mac and never uploaded: item names are the user's own words.
 */
export interface ToolkitUsageInfo {
  kind: ToolkitKind;
  /** `skillMatrixKey()` for a skill; a persona's id for a general agent, or `<repo>/<id>` for a repo's; an MCP server's key. */
  itemKey: string;
  count: number;
  lastUsedAt: string;
}

/** How a worker came to read a lesson: in its hire briefing, or from a `recall`. */
export type MemoryUseHow = 'brief' | 'recall';

/**
 * What one worker drew on, for the button by its name in the chat: the
 * Toolkit items it used and the lessons it read and saved. Kept on this Mac.
 */
export interface WorkerUsage {
  /** Most used first. */
  toolkit: Array<{ kind: ToolkitKind; itemKey: string; name: string; count: number; lastUsedAt: string }>;
  /** Newest first; a lesson read both ways is listed once for each. */
  memoriesUsed: Array<{ id: number; repo: string; lesson: string; how: MemoryUseHow; usedAt: string }>;
  /** Newest first. */
  memoriesAdded: Array<{ id: number; repo: string; lesson: string; createdAt: string }>;
}

/* ---------- Worker diff ---------- */

/** How a file differs from the branch's base. A file git does not track yet counts as added. */
export type DiffFileStatus = 'added' | 'modified' | 'deleted';

export interface DiffFile {
  path: string;
  status: DiffFileStatus;
  /** Lines; null for a binary file. */
  added: number | null;
  removed: number | null;
  /** Size of the file's patch; 0 when the whole diff was too big to measure. */
  bytes: number;
}

/**
 * What a worker changed in its worktree since its branch left the base:
 * commits, uncommitted edits and untracked files, read only.
 */
export interface AgentDiff {
  /** The `git diff` patch; empty when `tooLarge`, so each file is asked for on its own. */
  patch: string;
  files: DiffFile[];
  tooLarge: boolean;
  /** Changes whenever the diff does, so the panel can tell it is out of date. */
  fingerprint: string;
}

/** The counts behind the worker panel's View diff button. */
export interface AgentDiffCount {
  files: number;
  added: number;
  removed: number;
  fingerprint: string;
}

/** Where a worker's terminal connects: its own socket, apart from /ws, so its keystrokes and output never reach the bus or the phone. */
export const TERMINAL_PATH = '/terminal';

/** A frame on a worker's terminal socket, from the office. */
export type TerminalFrame = { type: 'output'; data: string } | { type: 'exit'; code: number };

/** A frame on a worker's terminal socket, from the window. */
export type TerminalInput = { type: 'input'; data: string } | { type: 'resize'; cols: number; rows: number };

/** A worker's shell: whether one is running, and whether a command is running in it. */
export interface TerminalState {
  open: boolean;
  busy: boolean;
}

export interface WorkerFile {
  path: string;
  rel: string | null;
  status: 'text' | 'missing' | 'binary' | 'too large';
  contents: string;
  bytes: number;
}

export interface WorkerFiles {
  paths: string[];
  truncated: boolean;
}

/* ---------- Standup ---------- */

/** A done entry for the standup report, with a link to its PR when it has one. */
export interface StandupDoneItem {
  ticketKey: string;
  title: string;
  prUrl: string | null;
  doneAt: string;
  /** The repo the work was in; null when no worker's record says. */
  repoPath: string | null;
}

/** A blocked or stuck worker for the standup report. */
export interface StandupBlockedItem {
  agentId: string;
  name: string;
  ticketKey: string;
  bubble: string;
  status: AgentStatus;
  stuckSince: string;
}

/** An in-progress item for the standup report. */
export interface StandupInProgressItem {
  agentId: string;
  name: string;
  ticketKey: string;
  summary: string;
  status: AgentStatus;
  /** The repo the worker is in; null for one with none. */
  repoPath: string | null;
}

/** Pam's morning standup summary. */
export interface StandupSummary {
  /** When the summary covers from. */
  since: string;
  /** Work completed since the last visit. */
  done: StandupDoneItem[];
  /** Workers that are blocked or need attention, oldest first. */
  blocked: StandupBlockedItem[];
  /** What's queued or in progress now. */
  inProgress: StandupInProgressItem[];
  /** Shout-outs: top worker by completed items, any streaks. */
  shoutouts: {
    topWorker: { name: string; count: number } | null;
    streak: number;
  };
  /** True when nothing happened since the last visit. */
  quiet: boolean;
}

/* ---------- The office's day (timelapse) ---------- */

/**
 * The moments the office keeps a record of, each worth a beat in the
 * timelapse of a day. The record says who and when, never what: no ticket
 * titles, paths or repo names.
 */
export const OFFICE_EVENT_KINDS = ['hire', 'question', 'approval', 'pr', 'done'] as const;
export type OfficeEventKind = (typeof OFFICE_EVENT_KINDS)[number];

/** One moment of the day, as GET /api/day answers. */
export interface OfficeEvent {
  kind: OfficeEventKind;
  workerId: string | null;
  workerName: string;
  at: string;
  /** A finished ticket's title, only when the request asked for titles. */
  title?: string;
}

/** A worker who had a moment in the day: the name and look the timelapse draws them with. */
export interface DayWorker {
  id: string;
  name: string;
  look: WorkerLook | null;
}

/** GET /api/day: the moments between `from` and `to`, oldest first, and the workers in them. */
export interface OfficeDay {
  from: string;
  to: string;
  events: OfficeEvent[];
  workers: DayWorker[];
}

/**
 * A moment as the timelapse's stage reads it, from its `ev` key: the kind,
 * the worker's place in the template's crew (0 is the top worker; null is
 * someone the frame has no desk for), and seconds since the day's midnight.
 */
export interface DayMoment {
  kind: OfficeEventKind;
  worker: number | null;
  at: number;
}

/** The most moments and workers the `ev` key carries: as many workers as the office has desks. */
export const DAY_MOMENTS_MAX = 600;
export const DAY_WORKERS_MAX = 16;
/** Two days of seconds, so a day that runs past midnight still fits. */
const DAY_SECONDS_MAX = 2 * 86_400;

const MOMENT_LETTER: Record<OfficeEventKind, string> = { hire: 'h', question: 'q', approval: 'a', pr: 'p', done: 'd' };
const MOMENT_KIND = new Map(Object.entries(MOMENT_LETTER).map(([kind, letter]) => [letter, kind as OfficeEventKind]));

/**
 * Moments as the `ev` key writes them: a letter for the kind, a hex digit for
 * the worker (`_` for none) and the seconds in base 36, joined by dots, as in
 * `h0rs0.p0s3k`. Short, and safe in an address as it is.
 */
export function encodeDayMoments(moments: readonly DayMoment[]): string {
  return [...moments]
    .sort((a, b) => a.at - b.at)
    .slice(0, DAY_MOMENTS_MAX)
    .map((m) => `${MOMENT_LETTER[m.kind]}${m.worker === null ? '_' : m.worker.toString(16)}${Math.round(m.at).toString(36)}`)
    .join('.');
}

/** The `ev` key read back, oldest first. Anything malformed is left out, so a bad address shows a quieter day rather than failing. */
export function decodeDayMoments(value: string | null): DayMoment[] {
  const out: DayMoment[] = [];
  for (const part of (value ?? '').split('.')) {
    const m = /^([a-z])([0-9a-f_])([0-9a-z]{1,4})$/.exec(part);
    const kind = m ? MOMENT_KIND.get(m[1] as string) : undefined;
    if (!m || !kind) continue;
    const at = parseInt(m[3] as string, 36);
    if (at > DAY_SECONDS_MAX) continue;
    out.push({ kind, worker: m[2] === '_' ? null : parseInt(m[2] as string, 16), at });
    if (out.length === DAY_MOMENTS_MAX) break;
  }
  return out.sort((a, b) => a.at - b.at);
}

/** The servers of one scope after a Sync, for the summary line; `name` is null for the general ones. */
export interface McpSyncInfo {
  name: string | null;
  total: number;
  added: number;
  updated: number;
  removed: number;
}

/* ---------- Office Memory ---------- */

/**
 * Where the memory came from:
 * - `worker`  saved by a worker mid-ticket via the `remember` tool
 * - `user`    saved by the user via "Remember this" or chat command
 * - `review`  learned from a PR review thread
 */
export type MemorySource = 'worker' | 'user' | 'review';

/**
 * What kind of lesson the memory captures:
 * - `convention`  how this repo does things (test style, naming, config)
 * - `gotcha`      flaky tests, fragile modules, commands that don't work here
 * - `correction`  what the user told a worker mid-ticket
 * - `review`      why a PR was rejected or needed changes
 * - `approval`    actions the user always denies
 */
export type MemoryKind = 'convention' | 'gotcha' | 'correction' | 'review' | 'approval';

/** The repo global lessons are saved under: every repo's workers read them. */
export const GLOBAL_REPO = '*';

/**
 * A lesson stored in the office's memory. Workers learn these and are
 * briefed with them on new tickets.
 */
export interface Memory {
  id: number;
  /** The repo this memory belongs to (absolute path), or GLOBAL_REPO for every repo. */
  repo: string;
  /** The lesson text. */
  lesson: string;
  /** What kind of lesson it is. */
  kind: MemoryKind;
  /** Where it came from. */
  source: MemorySource;
  /** The worker who saved it, if any. */
  workerId: string | null;
  workerName: string | null;
  /** The ticket it was learned on, if any. */
  ticketKey: string | null;
  /** For review-sourced memories: the reviewer's name. */
  reviewer: string | null;
  /** For review-sourced memories: link to the thread. */
  threadUrl: string | null;
  /** Files this memory relates to (for boosting in search). */
  files: string[];
  /** When it was created. */
  createdAt: string;
  /** When it was last updated. */
  updatedAt: string;
  /** When it was last used in a briefing or recall. */
  lastUsedAt: string | null;
  /** How many times it has been used. */
  useCount: number;
  /** The embedding model used for this memory's vector. */
  embeddingModel: string | null;
  /** Whether this memory is flagged as stale (long unused). */
  stale: boolean;
  /** Whether this was saved by a worker and not yet seen by the user. */
  unseenByUser: boolean;
}

/** What gets sent when creating or updating a memory. */
export interface MemoryInput {
  lesson: string;
  kind?: MemoryKind;
  files?: string[];
  /** For review-sourced memories. */
  reviewer?: string;
  threadUrl?: string;
}

/**
 * What a worker is doing with Office Memory right now:
 * - `reading`  its hire briefing is being built, or it called `recall`
 * - `saving`   it called `remember`
 */
export type MemoryActivity = 'idle' | 'reading' | 'saving';

/** A memory with its similarity score from search. */
export interface MemoryMatch {
  memory: Memory;
  score: number;
}

/* ---------- Automatic QA and Auto-development (issue #418) ---------- */

/** One repo's automation switches, as Settings shows and saves them. */
export interface RepoAutomationSettings {
  qa: boolean;
  autoDev: boolean;
  autoMerge: boolean;
  readyLabel: string;
  qaCommand: string | null;
  proposedQaCommand: string | null;
  maxFixAttempts: number;
  maxOpenPrs: number;
  paused: boolean;
  stopped: boolean;
  coverageCadence: 'commit' | 'day' | 'week' | 'month' | 'manual';
  /** Every worker's finished work is reviewed before its PR is opened (issue #36). */
  review: boolean;
  /** The id of the skill a reviewer follows here, or null for none. */
  reviewSkill: string | null;
}

/** A skill a repo's reviewer can follow, as the Review skill dropdown lists it. */
export interface ReviewSkillChoice {
  id: string;
  name: string;
  /** The library's own, saved for the repo, or committed in it. */
  from: 'global' | 'repo' | 'committed';
}

/** Where a piece of automated work is, as the status line names it. */
export type AutomationStage =
  | 'discovery'
  | 'tests'
  | 'issue_filed'
  | 'queued'
  | 'working'
  | 'local_commit'
  | 'verification'
  | 'pr'
  | 'blocked'
  | 'stopped'
  | 'needs_you'
  | 'released';

export type CoverageState = 'covered' | 'failing' | 'blocked' | 'not_tested';

export interface CoverageRow {
  feature: string;
  screen: string;
  role: string;
  journey: string;
  state: CoverageState;
  sha: string | null;
  environment: string;
  evidence: string;
  updatedAt: string;
}

/** A routine suite or verification run, by the SHA it ran on. */
export interface AutomationRun {
  id: number;
  sha: string;
  kind: 'suite' | 'verify';
  status: 'running' | 'passed' | 'failed' | 'blocked' | 'interrupted';
  detail: string;
  failing: string[];
  evidenceHash: string | null;
  /** Always 0 for a routine suite: it never asks a model anything. */
  modelCalls: number;
  createdAt: string;
}

export type FindingClass = 'bug' | 'flaky' | 'environment' | 'uncertain';

export interface QaFinding {
  fingerprint: string;
  classification: FindingClass;
  title: string;
  sha: string;
  test: string;
  reproPath: string | null;
  reproHash: string | null;
  /** Runs just the repro, when it can be run on its own. */
  reproCommand: string | null;
  evidence: string;
  /** The tracker issue it became, once the outbox knows. */
  issueKey: string | null;
  issueUrl: string | null;
  outbox: 'pending' | 'posting' | 'uncertain' | 'done' | null;
}

export interface AutoClaim {
  issueKey: string;
  stage: AutomationStage;
  attempt: number;
  fixAttempts: number;
  agentId: string | null;
  baseSha: string | null;
  candidateSha: string | null;
  verification: string | null;
  prUrl: string | null;
  detail: string;
  updatedAt: string;
}

/** Everything Settings shows for one repo's automation. */
export interface RepoAutomationView {
  path: string;
  name: string;
  /** owner/repo, or null when the office can't tell which GitHub repo this is. */
  github: string | null;
  settings: RepoAutomationSettings;
  /** The skills a reviewer can follow in this repo; a repo's own stands in for a global one with the same id. */
  reviewSkills: ReviewSkillChoice[];
  /** The picked review skill is no longer one of `reviewSkills`. */
  reviewSkillMissing: boolean;
  /** Whether the repo has the Ready label: null when it could not be checked. */
  readyLabelExists: boolean | null;
  /** Why nothing can run right now, if something is missing. */
  blocked: string | null;
  runs: AutomationRun[];
  coverage: CoverageRow[];
  findings: QaFinding[];
  claims: AutoClaim[];
  /** The base SHA and time the coverage map was last brought up to date at, if ever. */
  coverageRound: { sha: string; at: string } | null;
  /** Commits on the base branch since then, as far as the local repo knows; null when it can't tell. */
  commitsSinceCoverage: number | null;
}
