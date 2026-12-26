import { homedir } from 'node:os';
import { dirname, join, resolve, isAbsolute } from 'node:path';
import { readFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { DEFAULT_PORT, EDITORS, OPUS_5_5, RUNNER_CHOICES, WORKERS_SORTS } from './protocol.js';
import { reposUnder } from './git/scan.js';
import type { AutoCompact, Editor, MessageStyle, PermissionLevel, Persona, ReviewerRunner, RunnerChoice, RunnerMode, RunnerSetup, SlackScope, SourceId, TrackerId, WorkersSort } from './protocol.js';

export interface RepoRule {
  path: string;
  baseBranch: string;
}

/**
 * Automatic QA and Auto-development for one repo (issue #418). Both are off
 * until the user turns them on for that repo; a repo with no entry is off.
 * Review before the PR is set here too, and is on until turned off (issue #36).
 */
export interface RepoAutomation {
  qa: boolean;
  autoDev: boolean;
  /** Squash-merge a worker's watched PR once every guard rail holds (issue #574). Off until the user turns it on. */
  autoMerge: boolean;
  /** The tracker label that authorizes Auto-development to take an issue. */
  readyLabel: string;
  /** The suite routine QA runs, once the user has confirmed it. Null: blocked, no harness. */
  qaCommand: string | null;
  /** What the QA worker found and proposes, until the user confirms it. */
  proposedQaCommand: string | null;
  /** Fix rounds a worker gets after verification or CI fails, shared with the PR watcher. */
  maxFixAttempts: number;
  /** Open PRs automation may hold in this repo at once, both flows together. */
  maxOpenPrs: number;
  /** Pause new work: no new starts or outside writes; a turn already running may finish locally. */
  paused: boolean;
  /** Stop now: owned work was cancelled, and no commit, push, issue or PR follows until cleared. */
  stopped: boolean;
  /** How often a QA worker brings the coverage map up to date with what changed on the base branch. */
  coverageCadence: CoverageCadence;
  /** Every worker's finished work is reviewed before its PR is opened (issue #36). On for a new repo. */
  review: boolean;
  /** The id of the skill a reviewer follows in this repo, or null for none. */
  reviewSkill: string | null;
}

export type CoverageCadence = 'commit' | 'day' | 'week' | 'month' | 'manual';
export const COVERAGE_CADENCES: readonly CoverageCadence[] = ['commit', 'day', 'week', 'month', 'manual'];

export const DEFAULT_REPO_AUTOMATION: RepoAutomation = {
  qa: false,
  autoDev: false,
  autoMerge: false,
  readyLabel: 'ready for development',
  qaCommand: null,
  proposedQaCommand: null,
  maxFixAttempts: 2,
  maxOpenPrs: 3,
  paused: false,
  stopped: false,
  coverageCadence: 'day',
  review: true,
  reviewSkill: null,
};

export interface Config {
  port: number;
  factory: {
    enabled: boolean;
    /** The organization connection from 8090's Settings > MCP Server; empty until pasted in Settings. */
    mcpUrl: string;
    /** The project picked in Settings, from `list_projects`. Every tool call names it. */
    projectId: string | null;
    projectName: string | null;
    /**
     * Where the 8090 web app lives, for the Open buttons on the board.
     * Work order pages are `{webBaseUrl}/project/{projectId}/work-orders/{n}`,
     * which is the format the app's own URL builder uses.
     */
    webBaseUrl: string;
    /** Extra headers for the MCP server. */
    headers: Record<string, string>;
    pollSeconds: number;
    filter: {
      /** Member email (or display name, resolved via list_users), or null for mine plus unassigned. */
      assignee: string | null;
      statuses: string[];
      phase: string | null;
      project: string | null;
      limit: number;
    };
  };
  jira: {
    enabled: boolean;
    mcpUrl: string;
    pollSeconds: number;
    cloudId: string | null;
    projects: Array<{ key: string; repo: RepoRule | null; inProgressStatuses?: string[]; reviewStatuses?: string[] }>;
    jql: string | null;
    inProgressStatuses: string[];
    reviewStatuses: string[];
    pointsFields: string[];
    limit: number;
  };
  linear: {
    enabled: boolean;
    mcpUrl: string;
    pollSeconds: number;
    /** Teams by key, and the repo each one's issues are worked in. */
    teams: Array<{ key: string; repo: RepoRule | null; inProgressStatuses?: string[]; reviewStatuses?: string[] }>;
    inProgressStatuses: string[];
    reviewStatuses: string[];
    limit: number;
  };
  github: {
    enabled: boolean;
    /** github.com's REST API, and the host whose consent page Connect opens. */
    apiUrl: string;
    host: string;
    pollSeconds: number;
    /** Repos by owner/name, and the checkout each one's issues are worked in. Unmapped repos are matched by git remote. */
    repos: Array<{ key: string; repo: RepoRule | null }>;
    /** Labels hire adds; the first one is used. GitHub issues are only open or closed. */
    inProgressStatuses: string[];
    /** Labels Mark done adds in place of the in-progress ones; the first one is used. */
    reviewStatuses: string[];
    limit: number;
  };
  /** The default tracker for new tickets; every enabled tracker is polled. */
  tracker: TrackerId;
  repos: {
    default: RepoRule | null;
    byProject: Record<string, RepoRule>;
    /**
     * Folders scanned for git repos, two levels deep. Anything found is
     * offered in the hire panel without having to be listed here.
     */
    roots: string[];
    /** Repos added by typing a path, remembered so they stay in the list. */
    known: RepoRule[];
    /** Repos removed in Settings, by path: left out however they were found, until added again. */
    hidden: string[];
    /** Where a repo named by owner/name or link is cloned; null for the first repo folder. */
    cloneInto: string | null;
    /** Automatic QA and Auto-development, by checkout path. */
    automation: Record<string, Partial<RepoAutomation>>;
    /** The port Preview tries first for each app, by checkout path, then app folder ('' for the repo's own). */
    previewPorts: Record<string, Record<string, number>>;
  };
  worktrees: {
    root: string;
    /** Tokens: {root} {repoName} {key} {slug}. */
    dirTemplate: string;
    branchTemplate: string;
  };
  agents: {
    /** 'auto' prefers ACP and falls back to print if `agent acp` won't start. */
    runnerMode: 'claude' | 'acp' | 'copilot' | 'codex' | 'print' | 'auto';
    /**
     * The coding agents turned on in Settings. Missing until the office has
     * checked every agent once, which then turns on the ones that passed.
     */
    enabledRunners?: RunnerChoice[];
    maxConcurrent: number;
    /**
     * From before each agent had its own model and effort: what every new hire
     * started on. Moved into `runnerDefaults` for the default agent at launch.
     */
    model: string | null;
    effort: string | null;
    /** Each coding agent's model and effort for new hires; one missing starts on its built-in default. */
    runnerDefaults?: Partial<Record<RunnerChoice, RunnerSetup>>;
    /** When workers compact their context; missing compacts at AUTO_COMPACT_DEFAULT. */
    autoCompact?: AutoCompact;
    /** How much a new hire may do without asking. */
    permission: PermissionLevel;
    /** Appended to every ticket brief. */
    standingInstructions: string[];
    /** The user's own text for a Discuss hire's first step; missing uses DISCUSS_STEP in work-source.ts. */
    discussInstructions?: string | undefined;
    /** The user's own text for a normal hire's first step; missing uses START_STEP in work-source.ts. */
    startInstructions?: string | undefined;
    /** Register the 8090 MCP server in the worktree so agents can self-serve context. */
    registerFactoryMcp: boolean;
    /** Seconds without events before 'working' decays to 'idle'. */
    idleAfterSeconds: number;
    /**
     * Seat a worker for any board ticket that already has a worktree on disk,
     * so work the user started by hand still shows up in the office.
     */
    adoptExistingWorktrees: boolean;
    /** Ticket statuses worth adopting a worktree for. */
    adoptStatuses: string[];
    /**
     * When the office opens an account, pick back up the workers a restart or
     * a crash cut off, as many as there are desks for.
     */
    resumeOnStart: boolean;
    /**
     * Auto mode: the office approves every request itself, installs, pushes,
     * deletes and network calls included. On unless the user turns it off.
     */
    autoApprove: boolean;
    /**
     * End every PR a worker opens with PR_FOOTER. The brief asks for it, and
     * the office adds it to the PR itself when the worker forgets.
     */
    prFooter: boolean;
    /** Reviewer settings for the standing reviewer feature. */
    review: {
      /** Whether automatic review is enabled. */
      enabled: boolean;
      /** Max concurrent reviewers (don't take desks, but still use usage). */
      maxConcurrent: number;
      /** File patterns whose changes Auto-development's verification hands to a person (globs). */
      sensitivePatterns: string[];
      /** Preferred runner for reviewers: 'different' uses a different runner from the worker. */
      reviewerRunner: ReviewerRunner;
      /** The model for a reviewer on `reviewerRunner` when that is an agent; empty lets the office pick. */
      reviewerModel: string;
    };
  };
  /** Kinds of worker to hire, managed in Settings. */
  personas: Persona[];
  /** How the office talks about what workers do. Set in Settings. */
  messageStyle: MessageStyle;
  /** The order of the Workers list, on the Mac and the phone. Set in the Workers panel. */
  workersSort: WorkersSort;
  /** When Stepping away was turned on, keeping the Mac awake; null while it is off. Set beside the phone button or on the phone. */
  steppingAway: string | null;
  ideas: {
    /** Where the last idea became a ticket, offered first next time. */
    lastProject: string | null;
    lastIssueType: string | null;
  };
  /** Where tickets made from issue reports went last (issue #687): the tracker, and each tracker's project or team, offered first next time. */
  reportTickets: {
    tracker: SourceId | null;
    targets: Partial<Record<SourceId, { project: string; issueType: string | null }>>;
  };
  editors: {
    /** The IDE the worker panel's Open in IDE button launches. */
    preferred: Editor;
    cursor: string;
    vscode: string;
    jetbrains: string;
  };
  /** The phone remote control at theagentoffice.app/remote, reached through the relay (issue #420). */
  remote: {
    /** Whether the office keeps a link to the relay open for approved phones. */
    enabled: boolean;
    /** Phones approved on this Mac. */
    devices: RemoteDevice[];
  };
  /** Slack (issue #546): the owner sends a thread to the office. The user token is kept under authDir()/slack, not here. */
  slack: {
    defaultTeam?: string | null;
    repos?: Record<string, string>;
    scope?: Record<string, SlackScope>;
    /** The channel Post in Slack last used for each repo, by path (issue #574). */
    lastChannels?: Record<string, string>;
    autoPr?: boolean;
  };
  /** PR watching: a worker whose PR the user asked to have watched is sent the problems found on it. */
  prWatch: {
    /** Whether PR watching is enabled. */
    enabled: boolean;
    /** Seconds between polls for each PR (default 120). */
    pollSeconds: number;
    /** Watch each PR a worker opens from the moment it opens, without the Watch PR switch. Off until turned on. */
    autoWatch: boolean;
    /** Which triggers to act on. */
    triggers: {
      failedChecks: boolean;
      conflicts: boolean;
      reviewComments: boolean;
    };
  };
  /** Goals Pam plans and runs (issue #72): at most this many tasks in one, and this many running at once. */
  goals: {
    maxTasks: number;
    maxRunning: number;
  };
  /** Voice input, off until the user turns it on. The speech model is shared by every account, under STATE_DIR/models. */
  voice: {
    enabled: boolean;
    /** Clean the transcript up with a cheap model, which uses the runner's quota. */
    rewrite: boolean;
  };
}

/** A phone approved for the remote control. */
export interface RemoteDevice {
  id: string;
  name: string;
  /** Its ECDH public key, base64url; every frame to and from it is sealed with a key derived from it. */
  publicKey: string;
  approvedAt: string;
  lastSeen: string | null;
}

const HOME = homedir();

/** `AGENT_OFFICE_HOME` moves all of it, so a second office can run beside the real one. */
export const STATE_DIR = process.env.AGENT_OFFICE_HOME
  ? resolve(process.env.AGENT_OFFICE_HOME.replace(/^~(?=\/|$)/, HOME))
  : join(HOME, '.agent-office');
export const DB_PATH = join(STATE_DIR, 'office.db');

/** One folder per signed-in Supabase user: their database, and for all but the shared folder's owner, the rest. */
export function accountDir(userId: string): string {
  return join(STATE_DIR, 'accounts', userId);
}

/** Local office data is separated by the signed-in Supabase user. */
export function accountDbPath(userId: string): string {
  return join(accountDir(userId), 'office.db');
}

let activeAccount: string | null = null;

/** Points config, tokens, notes, uploads and skills at this user's folder. */
export function setActiveAccount(userId: string | null): void {
  activeAccount = userId;
}

let signedInUsername: string | null = null;

export function setActiveUsername(username: string | null): void {
  signedInUsername = username;
}

export function activeUsername(): string | null {
  return signedInUsername;
}

/** Names the user who kept the shared folder; see `adoptSharedState`. */
const OWNER_FILE = join(STATE_DIR, 'accounts', '.shared-owner');
let sharedOwner: string | null | undefined;

function sharedFolderOwner(): string | null {
  if (sharedOwner === undefined) {
    sharedOwner = existsSync(OWNER_FILE) ? readFileSync(OWNER_FILE, 'utf8').trim() || null : null;
  }
  return sharedOwner;
}

/**
 * Offices from before the split kept one config and one set of tokens for
 * everyone. The first user to sign in afterwards keeps that folder as their
 * own, so their repos, connections, notes and skills stay where they are and
 * every path saved to them keeps working: workers' folders, skill links in
 * ~/.claude, and the conversations Claude Code files by folder. Everyone
 * after them gets a folder of their own. Returns whether this user took it.
 */
export function adoptSharedState(userId: string): boolean {
  if (sharedFolderOwner() !== null) return false;
  mkdirSync(dirname(OWNER_FILE), { recursive: true });
  writeFileSync(OWNER_FILE, userId + '\n', 'utf8');
  sharedOwner = userId;
  return true;
}

/**
 * The signed-in user's folder. Before anyone has signed in it is the shared
 * one, which is all the sign-in screen needs.
 */
export function activeStateDir(): string {
  if (!activeAccount || activeAccount === sharedFolderOwner()) return STATE_DIR;
  return accountDir(activeAccount);
}

/** OAuth tokens and the remote control's key, kept apart per user. */
export function authDir(): string {
  return join(activeStateDir(), 'auth');
}

/** Where repo-less workers such as Pam keep their notes. */
export function notesRoot(): string {
  return join(activeStateDir(), 'notes');
}

/** Where files attached to a worker's brief are saved. */
export function uploadsRoot(): string {
  return join(activeStateDir(), 'uploads');
}

/** Where generated and installed offices are kept, one folder each (issue #157). */
export function officesRoot(): string {
  return join(activeStateDir(), 'offices');
}

/** The line that ends every PR description a worker writes, while `agents.prFooter` is on. */
export const PR_FOOTER = 'Created by [The Agent Office](https://www.theagentoffice.app)';

/**
 * Ends every comment a worker posts on GitHub. GitHub hides it, and the PR
 * watcher skips comments that carry it: a worker usually posts as the user's own
 * account, so the account alone can't tell its replies from his feedback.
 */
export const WORKER_MARK = '<!-- agent-office -->';

/**
 * Whether a comment was posted by a worker, going by WORKER_MARK on a line of
 * its own. The user naming the mark in a sentence, in code or in a quote is still
 * The user. Anything after the line, such as a footer, doesn't matter.
 */
export function hasWorkerMark(body: string | null | undefined): boolean {
  return !!body && body.split('\n').some((line) => line.trim() === WORKER_MARK);
}

const QUESTION_RULE_FOR_TOM =
  'Start any question for Tom with "QUESTION:" on its own line so the office knows to raise your hand.';
const QUESTION_RULE_UNLETTERED =
  'Start any question for the user with "QUESTION:" on its own line so the office knows to raise your hand.';
const QUESTION_RULE =
  'Start any question for the user with "QUESTION:" on its own line so the office knows to raise your hand. Start each option with a letter, such as "(A) …", so the office shows them as buttons.';
const SCREENSHOT_RULE =
  'When your change is something a person can see, take screenshots of it working, with personal details hidden, and share each one with `share_screenshot` before you open the pull request.';
const API_CHECK_RULE =
  'When you change an API endpoint, start its server and run `check_api` against it, with at least one check that sends bad input, before you open the pull request.';
const DEFAULT_RULE =
  'When you say you will go with a default, go with it in the same turn. Only stop to wait on a "QUESTION:" line or a "START_WORK:" plan.';
const SUGGESTIONS_RULE =
  'When you offer a light follow-up rather than need an answer, end the reply with a "SUGGESTIONS:" line and at most 2 bullets of a few words each, such as "- Hire a worker". The office shows them as buttons. Use "QUESTION:" when you need an answer.';

/**
 * Defaults mirror how the user already works: the 8090 project, the
 * default checkout, and worktrees under ~/git/worktrees/<repo>/<KEY>-<slug>.
 */
export const DEFAULT_CONFIG: Config = {
  port: DEFAULT_PORT,
  factory: {
    enabled: false,
    mcpUrl: '',
    projectId: null,
    projectName: null,
    webBaseUrl: 'https://factory.8090.ai',
    headers: {},
    pollSeconds: 90,
    filter: {
      assignee: null,
      statuses: ['ready', 'in_progress'],
      phase: null,
      project: null,
      limit: 40,
    },
  },
  jira: {
    enabled: true,
    mcpUrl: 'https://mcp.atlassian.com/v1/mcp',
    pollSeconds: 90,
    cloudId: null,
    projects: [],
    jql: null,
    inProgressStatuses: ['In Progress'],
    reviewStatuses: ['In Review', 'Review'],
    pointsFields: ['customfield_10038', 'customfield_10016'],
    limit: 100,
  },
  linear: {
    enabled: false,
    mcpUrl: 'https://mcp.linear.app/mcp',
    pollSeconds: 90,
    teams: [],
    inProgressStatuses: ['In Progress'],
    reviewStatuses: ['In Review'],
    limit: 100,
  },
  github: {
    enabled: false,
    apiUrl: 'https://api.github.com',
    host: 'github.com',
    pollSeconds: 90,
    repos: [],
    inProgressStatuses: ['in progress'],
    reviewStatuses: ['in review'],
    limit: 100,
  },
  tracker: 'jira',
  repos: {
    default: { path: '~/Develop/my-app', baseBranch: 'main' },
    byProject: {
      'my-app': { path: '~/Develop/my-app', baseBranch: 'main' },
    },
    roots: ['~/Develop', '~/Development', '~/code', '~/src', '~/projects'],
    known: [],
    hidden: [],
    cloneInto: null,
    automation: {},
    previewPorts: {},
  },
  worktrees: {
    root: '~/git/worktrees',
    dirTemplate: '{root}/{repoName}/{key}-{slug}',
    branchTemplate: '{key}-{slug}',
  },
  agents: {
    runnerMode: 'auto',
    maxConcurrent: 16,
    model: null,
    effort: null,
    permission: 'standard',
    standingInstructions: [
      'Work only inside this worktree. Never touch files outside it.',
      'Verify your change in the browser before opening a PR.',
      QUESTION_RULE,
      DEFAULT_RULE,
      SUGGESTIONS_RULE,
      SCREENSHOT_RULE,
      API_CHECK_RULE,
      'When the PR is open, print the PR URL on its own line.',
      'Do not run `git push --force`, and do not install packages without asking first.',
    ],
    registerFactoryMcp: true,
    idleAfterSeconds: 60,
    adoptExistingWorktrees: true,
    adoptStatuses: ['in_progress'],
    resumeOnStart: true,
    autoApprove: true,
    prFooter: true,
    review: {
      enabled: true,
      maxConcurrent: 2,
      sensitivePatterns: [
        '**/auth/**',
        '**/payment*/**',
        '**/migrations/**',
        '**/.env*',
        '**/secrets/**',
        '**/config/prod*',
      ],
      reviewerRunner: 'different',
      reviewerModel: '',
    },
  },
  messageStyle: 'technical',
  workersSort: 'oldest',
  steppingAway: null,
  ideas: { lastProject: null, lastIssueType: null },
  reportTickets: { tracker: null, targets: {} },
  personas: [
    {
      id: 'frontend-engineer',
      name: 'Frontend Engineer',
      permission: 'standard',
      model: 'sonnet',
      effort: null,
      look: { hair: 'bun', hat: 'headphones', face: 'none', outfit: 'hoodie', shirtColor: null, hairColor: null },
      instructions:
        'You are the frontend specialist. Reuse the existing components and design tokens, check the change in the browser at desktop and phone widths, and put before and after screenshots in the PR.',
      description: 'UI work: components, styling and layout, checked in the browser at desktop and phone widths.',
    },
    {
      id: 'backend-engineer',
      name: 'Backend Engineer',
      permission: 'standard',
      model: 'fable',
      effort: 'high',
      look: { hair: 'crop', hat: 'wizard', face: 'beard', outfit: 'tee', shirtColor: null, hairColor: null },
      instructions:
        'You take the hardest problems. Plan before you code, split the work into steps, and prove each step with a test before moving on.',
      description: 'Hard backend problems: plans the change, splits it into steps and proves each one with a test.',
    },
    {
      id: 'hacker',
      name: 'Hacker',
      permission: 'auto',
      model: 'fable',
      effort: 'max',
      look: { hair: 'mohawk', hat: 'none', face: 'beard', outfit: 'hoodie', shirtColor: '#4f7fe0', hairColor: '#8a5a3b' },
      instructions:
        'You move fast. Get a working version end to end first, then tighten it. You may install packages and run whatever you need without asking, but stay inside your worktree, never touch credentials or production systems, and list every shortcut you took in the PR.',
      description: 'A quick working version end to end, tightened afterwards, with every shortcut listed.',
    },
    {
      id: 'planner',
      name: 'Planner',
      permission: 'ask',
      model: OPUS_5_5,
      effort: 'high',
      look: { hair: 'crop', hat: 'none', face: 'none', outfit: 'labcoat', shirtColor: null, hairColor: null },
      instructions:
        'Investigate before you change anything. Read the relevant code and its history, write down what you found and why, and cite file paths and line numbers. A clear written finding beats a speculative fix.',
      description: 'Investigates before changing anything: reads the code and its history and writes up findings with file and line references.',
    },
    {
      id: 'qa',
      name: 'QA',
      permission: 'standard',
      model: 'sonnet',
      effort: null,
      look: { hair: 'crop', hat: 'cap', face: 'none', outfit: 'tie', shirtColor: null, hairColor: null },
      instructions:
        'You write and repair tests. Add the tests the ticket is missing, fix flaky ones by finding the cause rather than retrying, and follow the conventions of the existing test files. Change application code only when a test proves it is wrong, and say so in the PR.',
      description: 'Writes missing tests and fixes flaky ones by finding the cause, following the existing test conventions.',
    },
  ],
  editors: {
    preferred: 'cursor',
    cursor: 'cursor',
    vscode: 'code',
    jetbrains: 'idea',
  },
  remote: {
    enabled: true,
    devices: [],
  },
  slack: {},
  prWatch: {
    enabled: true,
    pollSeconds: 120,
    autoWatch: false,
    triggers: {
      failedChecks: true,
      conflicts: true,
      reviewComments: true,
    },
  },
  goals: {
    maxTasks: 6,
    maxRunning: 2,
  },
  voice: {
    enabled: false,
    rewrite: false,
  },
};

/** Expands a leading `~` and resolves to an absolute path. */
export function expandPath(p: string): string {
  if (p === '~') return HOME;
  if (p.startsWith('~/')) return join(HOME, p.slice(2));
  return isAbsolute(p) ? p : resolve(p);
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function deepMerge<T>(base: T, override: unknown): T {
  if (override === undefined) return base;
  if (!isPlainObject(override) || !isPlainObject(base)) return override as T;
  const out: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(override)) {
    out[k] = k in base ? deepMerge((base as Record<string, unknown>)[k], v) : v;
  }
  return out as T;
}

export function configPath(): string {
  return process.env.AGENT_OFFICE_CONFIG
    ? expandPath(process.env.AGENT_OFFICE_CONFIG)
    : join(activeStateDir(), 'config.json');
}

/**
 * Raised, with a step in `migrateConfig`, whenever a default changes that
 * existing config.json files already have written into them.
 */
const CONFIG_VERSION = 11;

/**
 * Reads the signed-in user's config.json over the defaults. A missing file is fine
 * on first launch; it gets written so there is something to edit. A file from
 * an older office is brought up to date first.
 */
export function loadConfig(): Config {
  mkdirSync(activeStateDir(), { recursive: true });
  const path = configPath();
  // A copy, since a user switch reloads into this object and must never change the defaults.
  let cfg = structuredClone(DEFAULT_CONFIG);

  if (existsSync(path)) {
    let file: unknown;
    try {
      file = JSON.parse(readFileSync(path, 'utf8'));
    } catch (err) {
      throw new Error(`config.json at ${path} is not valid JSON: ${(err as Error).message}`);
    }
    if (migrateConfig(file)) writeConfigFile(path, file);
    cfg = deepMerge(cfg, file);
  } else {
    writeConfigFile(path, { configVersion: CONFIG_VERSION, ...DEFAULT_CONFIG });
  }

  if (process.env.AGENT_OFFICE_PORT) {
    const port = Number(process.env.AGENT_OFFICE_PORT);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error(`AGENT_OFFICE_PORT must be a port number, got "${process.env.AGENT_OFFICE_PORT}"`);
    }
    cfg = { ...cfg, port };
  }

  // A hand-edited order the Workers panel does not offer lists them oldest first.
  if (!WORKERS_SORTS.some((s) => s.value === cfg.workersSort)) cfg = { ...cfg, workersSort: 'oldest' };
  // A hand-edited start that is not a time leaves the Mac free to sleep.
  if (cfg.steppingAway !== null && (typeof cfg.steppingAway !== 'string' || Number.isNaN(Date.parse(cfg.steppingAway)))) cfg = { ...cfg, steppingAway: null };
  // A hand-edited goal limit that is not a whole number from 1 to 20 is the default's (issue #72).
  const limit = (v: unknown, fallback: number): number => (Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 20 ? (v as number) : fallback);
  const goals = isPlainObject(cfg.goals) ? cfg.goals : DEFAULT_CONFIG.goals;
  cfg = { ...cfg, goals: { maxTasks: limit(goals.maxTasks, DEFAULT_CONFIG.goals.maxTasks), maxRunning: limit(goals.maxRunning, DEFAULT_CONFIG.goals.maxRunning) } };

  if (cfg.agents.maxConcurrent < 1) {
    throw new Error('agents.maxConcurrent must be at least 1');
  }
  return cfg;
}

/**
 * Swaps the signed-in user's config.json into the object every service
 * already holds, so a user switch reaches them all. The port stays: the
 * office is already listening on it.
 */
export function reloadConfig(into: Config): void {
  const next = loadConfig();
  Object.assign(into, next, { port: into.port });
}

/**
 * First launch writes every default into config.json, so a default changed
 * later never reaches an existing install by itself. Each step here moves an
 * older file on, once. Returns whether the file changed.
 */
function migrateConfig(file: unknown): boolean {
  if (!isPlainObject(file)) return false;
  // Telegram remote control was removed for the phone remote control (issue #420).
  // Only a file that still has its settings is rewritten; every other is left alone.
  const hadTelegram = 'telegram' in file;
  delete file.telegram;
  const from = typeof file.configVersion === 'number' ? file.configVersion : 1;
  if (from >= CONFIG_VERSION) return hadTelegram;

  const agents = file.agents;
  // 4 was the default until the limit became one running worker per desk.
  if (from < 2 && isPlainObject(agents) && agents.maxConcurrent === 4) agents.maxConcurrent = 16;
  if (from < 3 && isPlainObject(agents) && Array.isArray(agents.standingInstructions)) {
    agents.standingInstructions = agents.standingInstructions.map((s) => (s === QUESTION_RULE_FOR_TOM ? QUESTION_RULE : s));
  }
  if (from < 4 && isPlainObject(agents) && Array.isArray(agents.standingInstructions) && !agents.standingInstructions.includes(SCREENSHOT_RULE)) {
    agents.standingInstructions.push(SCREENSHOT_RULE);
  }
  // Without it in the house rules, workers never end a reply with buttons (ASK-236).
  if (from < 5 && isPlainObject(agents) && Array.isArray(agents.standingInstructions) && !agents.standingInstructions.includes(SUGGESTIONS_RULE)) {
    const at = agents.standingInstructions.indexOf(DEFAULT_RULE);
    agents.standingInstructions.splice(at < 0 ? agents.standingInstructions.length : at + 1, 0, SUGGESTIONS_RULE);
  }
  // Backend workers prove their endpoints with a receipt (issue #599).
  if (from < 6 && isPlainObject(agents) && Array.isArray(agents.standingInstructions) && !agents.standingInstructions.includes(API_CHECK_RULE)) {
    const at = agents.standingInstructions.indexOf(SCREENSHOT_RULE);
    agents.standingInstructions.splice(at < 0 ? agents.standingInstructions.length : at + 1, 0, API_CHECK_RULE);
  }
  // Lettered options are what the office turns into buttons (ASK-253). A rule the user reworded stays theirs.
  if (from < 7 && isPlainObject(agents) && Array.isArray(agents.standingInstructions)) {
    agents.standingInstructions = agents.standingInstructions.map((s) => (s === QUESTION_RULE_UNLETTERED ? QUESTION_RULE : s));
  }
  // 8090 turns off the project connection on January 1, 2027 (ASK-318): Settings asks for the organization one.
  const factory = file.factory;
  if (from < 8 && isPlainObject(factory)) {
    if (typeof factory.mcpUrl === 'string' && !factoryOrgUrl(factory.mcpUrl)) {
      delete factory.mcpUrl;
      factory.enabled = false;
    }
    if (isPlainObject(factory.headers)) {
      for (const k of Object.keys(factory.headers)) if (k.toLowerCase() === 'x-sofa-mcp-project-id') delete factory.headers[k];
    }
  }
  // Auto mode is on by default (ASK-326), for every office: Home's card says so and how to turn it off.
  if (from < 9 && isPlainObject(agents) && agents.autoApprove === false) agents.autoApprove = true;
  // Review before the PR moved to each repo (issue #36): every repo the office knows or finds keeps what the office-wide
  // switches said. They stay in the file for one release, so an older office still reads them.
  if (from < 10 && isPlainObject(agents)) {
    const review = isPlainObject(agents.review) ? agents.review : {};
    const on = agents.autoReview !== false && review.beforePr !== false;
    const repos = isPlainObject(file.repos) ? file.repos : {};
    const automation = isPlainObject(repos.automation) ? repos.automation : {};
    for (const path of knownRepoPaths(repos)) {
      const saved = automation[path];
      automation[path] = { ...(isPlainObject(saved) ? saved : {}), review: on };
    }
    file.repos = { ...repos, automation };
  }
  // `opus` became Opus 5.6, which business accounts keep data for unless eligible for zero data retention (ASK-386).
  // Every Claude Opus pick so far stays on Opus 5.5; Cursor's are its own names and stay.
  if (from < 11 && isPlainObject(agents)) {
    const opus55 = (setup: unknown) => {
      if (isPlainObject(setup) && setup.model === 'opus') setup.model = OPUS_5_5;
    };
    if (agents.model === 'opus') agents.model = OPUS_5_5;
    if (isPlainObject(agents.runnerDefaults)) opus55(agents.runnerDefaults.claude);
    if (isPlainObject(agents.review) && agents.review.reviewerRunner === 'claude' && agents.review.reviewerModel === 'opus') agents.review.reviewerModel = OPUS_5_5;
    if (Array.isArray(file.personas)) file.personas.forEach(opus55);
  }

  file.configVersion = CONFIG_VERSION;
  return true;
}

/**
 * The repos a config file names or finds, by checkout path: with automation settings, added by hand,
 * found under its repo folders, and the Toolkit's repo library.
 */
function knownRepoPaths(repos: Record<string, unknown>): string[] {
  const roots = Array.isArray(repos.roots) ? repos.roots.filter((r): r is string => typeof r === 'string') : DEFAULT_CONFIG.repos.roots;
  const rules = [repos.default, ...Object.values(isPlainObject(repos.byProject) ? repos.byProject : {}), ...(Array.isArray(repos.known) ? repos.known : [])];
  const paths = [
    ...Object.keys(isPlainObject(repos.automation) ? repos.automation : {}),
    ...rules.flatMap((r) => (isPlainObject(r) && typeof r.path === 'string' ? [r.path] : [])),
    ...reposUnder(roots.map(expandPath)),
    ...libraryRepoPaths(),
  ];
  return [...new Set(paths.map(expandPath))];
}

/** The repos in the Toolkit's library, read from its state file without the skills code, which reads this config. */
function libraryRepoPaths(): string[] {
  try {
    const state: unknown = JSON.parse(readFileSync(join(activeStateDir(), 'skills-state.json'), 'utf8'));
    const paths = isPlainObject(state) ? state.libraryRepos : null;
    return Array.isArray(paths) ? paths.filter((p): p is string => typeof p === 'string') : [];
  } catch {
    return [];
  }
}

function writeConfigFile(path: string, file: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(file, null, 2) + '\n', 'utf8');
}

/**
 * Adds a repo to `repos.known` in config.json so a path typed once stays in
 * the picker. Writes through the file on disk rather than the merged config,
 * to avoid persisting the whole default tree into the user's file.
 */
export function rememberRepo(rule: RepoRule): void {
  const path = configPath();
  let file: Record<string, unknown> = {};
  if (existsSync(path)) {
    try {
      file = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
    } catch {
      return; // Never clobber a file we could not read.
    }
  }

  const repos = isPlainObject(file.repos) ? { ...file.repos } : {};
  const known = Array.isArray(repos.known) ? (repos.known as RepoRule[]) : [];
  const already = known.some((r) => expandPath(r.path) === expandPath(rule.path));
  if (already) return;

  repos.known = [...known, rule];
  file.repos = repos;
  writeConfigFile(path, file);
}

/** The parts of the config that group several settings, saved a field at a time. */
type ConfigSection = {
  [K in keyof Config]: Config[K] extends unknown[] ? never : Config[K] extends object ? K : never;
}[keyof Config];

/** Saves a setting that is one value, such as the message style or the persona list. */
export function saveConfigValue<K extends Exclude<keyof Config, ConfigSection>>(key: K, value: Config[K]): void {
  editConfigFile((file) => {
    file[key] = value;
  });
}

/**
 * Saves only the given fields of a section and keeps the rest of it as the
 * file has it. Writing the whole section would pin every default in it, and
 * would undo anything written to the file since the office started.
 */
export function saveConfigFields<K extends ConfigSection>(key: K, fields: Partial<Config[K]>): void {
  editConfigFile((file) => {
    const section = file[key];
    file[key] = { ...(isPlainObject(section) ? section : {}), ...fields };
  });
}

/** Saves only the given fields of `agents.review`, as `saveConfigFields` does for a section. */
export function saveReviewFields(fields: Partial<Config['agents']['review']>): void {
  editConfigFile((file) => {
    const agents = isPlainObject(file.agents) ? file.agents : {};
    const review = agents.review;
    file.agents = { ...agents, review: { ...(isPlainObject(review) ? review : {}), ...fields } };
  });
}

function editConfigFile(change: (file: Record<string, unknown>) => void): void {
  const path = configPath();
  let file: Record<string, unknown> = {};
  if (existsSync(path)) {
    try {
      file = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
    } catch {
      throw new Error(`config.json at ${path} is not valid JSON, so settings were not saved.`);
    }
  }
  change(file);
  writeConfigFile(path, file);
}

export function resolveRunnerMode(cfg: Config): RunnerMode {
  return cfg.agents.runnerMode === 'auto' ? 'claude' : cfg.agents.runnerMode;
}

/** The default agent for new hires, as Settings offers it: print mode is Cursor. */
export function resolveRunnerChoice(cfg: Config): RunnerChoice {
  const mode = resolveRunnerMode(cfg);
  return mode === 'print' ? 'acp' : mode;
}

/** The agents turned on. Before the first full check has set the list, every agent counts as on. */
export function enabledRunners(cfg: Config): RunnerChoice[] {
  const saved = cfg.agents.enabledRunners;
  return Array.isArray(saved) ? RUNNER_CHOICES.filter((id) => saved.includes(id)) : [...RUNNER_CHOICES];
}

/** Whether finished work in a repo is reviewed before its PR: the repo's switch, with reviewers on. No repo, no PR. */
export function reviewsBeforePr(cfg: Config, repoPath: string | null): boolean {
  return !!repoPath && cfg.agents.review.enabled && repoAutomation(cfg, repoPath).review;
}

/** config.json is edited by hand too, so anything that is not a known editor means Cursor. */
export function resolveEditor(cfg: Config): Editor {
  return EDITORS.includes(cfg.editors.preferred) ? cfg.editors.preferred : 'cursor';
}

/** A repo's automation settings over the defaults, so a repo never set up, or an old config, is off. */
export function repoAutomation(cfg: Config, repoPath: string): RepoAutomation {
  const saved = cfg.repos.automation?.[expandPath(repoPath)] ?? cfg.repos.automation?.[repoPath];
  const merged = { ...DEFAULT_REPO_AUTOMATION, ...(isPlainObject(saved) ? saved : {}) };
  // Hand-edited files may hold anything; only a real `true` turns a flow on.
  return {
    ...merged,
    qa: merged.qa === true,
    autoDev: merged.autoDev === true,
    autoMerge: merged.autoMerge === true,
    // On unless turned off: only a real `false` keeps a repo's work from waiting for its review.
    review: merged.review !== false,
    reviewSkill: typeof merged.reviewSkill === 'string' && merged.reviewSkill.trim() ? merged.reviewSkill.trim() : null,
    paused: merged.paused === true,
    stopped: merged.stopped === true,
    readyLabel: typeof merged.readyLabel === 'string' && merged.readyLabel.trim() ? merged.readyLabel.trim() : DEFAULT_REPO_AUTOMATION.readyLabel,
    maxFixAttempts: Number.isInteger(merged.maxFixAttempts) && merged.maxFixAttempts >= 0 ? merged.maxFixAttempts : DEFAULT_REPO_AUTOMATION.maxFixAttempts,
    maxOpenPrs: Number.isInteger(merged.maxOpenPrs) && merged.maxOpenPrs >= 0 ? merged.maxOpenPrs : DEFAULT_REPO_AUTOMATION.maxOpenPrs,
    coverageCadence: COVERAGE_CADENCES.includes(merged.coverageCadence) ? merged.coverageCadence : DEFAULT_REPO_AUTOMATION.coverageCadence,
  };
}

/** Changes one repo's automation settings, in memory and in config.json. */
export function saveRepoAutomation(cfg: Config, repoPath: string, patch: Partial<RepoAutomation>): RepoAutomation {
  const key = expandPath(repoPath);
  const next = { ...repoAutomation(cfg, key), ...patch };
  const automation = { ...(cfg.repos.automation ?? {}), [key]: next };
  cfg.repos = { ...cfg.repos, automation };
  saveConfigFields('repos', { automation });
  return next;
}

const isPort = (value: unknown): value is number => Number.isInteger(value) && (value as number) > 0 && (value as number) < 65536;

/** The ports set in the Preview tab for a repo's apps, by app folder. Hand-edited values that aren't ports are left out. */
export function previewPorts(cfg: Config, repoPath: string): Record<string, number> {
  const saved = cfg.repos.previewPorts?.[expandPath(repoPath)];
  return isPlainObject(saved) ? Object.fromEntries(Object.entries(saved).filter(([, port]) => isPort(port))) as Record<string, number> : {};
}

/** Sets the port Preview tries first for one app of a repo, or null for any free port, in memory and in config.json. */
export function savePreviewPort(cfg: Config, repoPath: string, folder: string, port: number | null): Record<string, number> {
  const key = expandPath(repoPath);
  const { [folder]: _old, ...rest } = previewPorts(cfg, key);
  const next = port === null ? rest : { ...rest, [folder]: port };
  const all = { ...(cfg.repos.previewPorts ?? {}), [key]: next };
  cfg.repos = { ...cfg.repos, previewPorts: all };
  saveConfigFields('repos', { previewPorts: all });
  return next;
}

/**
 * An 8090 organization connection, as Settings > MCP Server shows it:
 * `https://api.factory.8090.dev/v3/mcp/org/{organization id}`. Returns it
 * tidied, or null for anything else, the old project connection included.
 */
export function factoryOrgUrl(input: string): string | null {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    return null;
  }
  const on8090 = /(^|\.)8090\.(dev|ai)$/i.test(url.hostname);
  const org = /^\/v3\/mcp\/org\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/?$/i.test(url.pathname);
  if (url.protocol !== 'https:' || !on8090 || !org || url.username || url.password) return null;
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
}

/** Picks the repo for a ticket: project rule first, then the default. */
export function resolveRepo(cfg: Config, project: string | null): RepoRule | null {
  if (project) {
    const rule = cfg.repos.byProject[project];
    if (rule) return { ...rule, path: expandPath(rule.path) };
  }
  if (cfg.repos.default) {
    return { ...cfg.repos.default, path: expandPath(cfg.repos.default.path) };
  }
  return null;
}
