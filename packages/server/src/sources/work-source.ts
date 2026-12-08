import { basename } from 'node:path';
import { activeUsername, PR_FOOTER, reviewsBeforePr, WORKER_MARK, type Config } from '../config.js';
import { NO_EFFORT_MODELS, PERMISSION_LEVELS, splitTicketId, type ModelMenu, type SourceId, type Ticket } from '../protocol.js';
import type { McpClient } from './mcp-client.js';
import type { WorkerToolProvider } from './mcp-proxy.js';

/**
 * Everything the office needs from a work tracker.
 *
 * 8090 Software Factory and the trackers in tracker.ts implement it, so another
 * tracker can be dropped in without touching the agent runtime.
 */
export interface WorkSource {
  readonly id: SourceId;
  readonly name: string;
  /** The server it talks to, to name in an error that does not say. */
  host?(): string | null;
  /** Throws NeedsLoginError when an interactive sign-in is required. */
  healthCheck(): Promise<void>;
  list(): Promise<Ticket[]>;
  get(key: string): Promise<TicketDetail>;
  brief(detail: TicketDetail, ctx: BriefContext): string;
  /** Called on hire, from the user's click only. */
  markInProgress(key: string): Promise<void>;
  /** Called on Mark done, from the user's click only. */
  markDone(key: string, opts: { prUrl: string | null; summary: string | null }): Promise<void>;
  workerTools(): WorkerToolProvider | null;
  close(): Promise<void>;
}

export interface BriefContext {
  branch: string | null;
  baseBranch: string;
  worktreePath: string;
  repoPath: string;
  /** The user's optional extra note from the hire sheet. */
  note?: string | undefined;
  /** More repos read beside `repoPath` until there is a branch, when the worker's runner drops them. */
  extraRepos?: string[] | undefined;
  /** An agent from its repo, which stays in it: its plan cannot pick one of `extraRepos`. */
  fixedRepo?: boolean | undefined;
  /** Hired with Discuss: talk the ticket through and ask questions before any plan. */
  discuss?: boolean | undefined;
  /** What the job is called in the brief's next step: a work order's "ticket", an Ask's "request". */
  job?: 'ticket' | 'request' | undefined;
  modelMenu?: ModelMenu | null | undefined;
}

export const START_WORK = 'START_WORK:';
export const READY_FOR_REVIEW = 'READY_FOR_REVIEW:';

/** The standing instructions, plus the review rule while it is on for the worker's repo, and the PR footer rule while it is on. */
export function houseRules(cfg: Config, repoPath: string | null): string[] {
  const rules = [...whoYouWorkFor(), ...cfg.agents.standingInstructions];
  if (reviewsBeforePr(cfg, repoPath)) {
    rules.push(`When your change is done, commit it, print \`${READY_FOR_REVIEW} <commit sha>\` on its own line, and do not push or open a PR until the office says the review passed.`);
  }
  if (cfg.agents.prFooter !== false) rules.push(`End the PR description with the line \`${PR_FOOTER}\`.`);
  rules.push(workerMarkRule());
  return rules;
}

export const WORK_FOR = 'You work for ';

export function whoYouWorkFor(): string[] {
  const name = activeUsername();
  if (!name) return [];
  return [`${WORK_FOR}${name}. Call them ${name} when you talk to them here.`];
}

/** Asks a worker to sign what it posts on GitHub, so the office can tell it from people's feedback. */
export function workerMarkRule(): string {
  return `End every comment, reply or review you post on GitHub with the line \`${WORKER_MARK}\`. GitHub hides it; it tells the office the comment is yours.`;
}

export function whereYouAre(ctx: BriefContext): string[] {
  if (ctx.branch) {
    return [
      `- Worktree: ${ctx.worktreePath} (this is your working directory)`,
      `- Branch: ${ctx.branch}, based on ${ctx.baseBranch}`,
    ];
  }
  return [
    `- Notes folder: ${ctx.worktreePath} (this is your working directory)`,
    `- Repo: ${ctx.repoPath}, read only. It is the user's own checkout, on whatever branch they have out,`,
    '  so do not change, commit or check out anything in it.',
    ...alsoReading(ctx.extraRepos ?? []),
    '- No worktree yet. You get one once the user approves your plan, and the house rules about the',
    '  worktree apply from then on.',
  ];
}

/** A line for each repo read beside the worker's own. */
export function alsoReading(extraRepos: string[]): string[] {
  return extraRepos.map((r) => `- Also: ${r}, read only, another of the user's checkouts.`);
}

/** The tags a first step's text may use, filled in for each hire. */
export const STEP_TAGS = ['{job}', '{baseBranch}'] as const;

/** A normal hire's first step: read, then answer or come back with a plan. */
export const START_STEP = [
  'Start by reading the ticket and the code it touches. Change nothing yet.',
  '- If no code change is needed, answer here.',
  `- If code has to change, end your turn with a line starting ${START_WORK} followed by your plan:`,
  '  what you will change, in which files, and how you will verify it. Once the user approves it you',
  '  get a worktree on a new branch off {baseBranch}.',
  '- If the work belongs in a worktree or branch that already exists, add `WORKTREE: <full path or branch>`',
  "  to your plan and you'll be put there instead of on a new branch.",
].join('\n');

/**
 * The user hired this worker to talk the job through first, so the brief holds
 * back the plan: questions now, START_WORK only once he says go.
 */
export const DISCUSS_STEP = [
  'The user wants to discuss this {job} with you before any work starts.',
  'Start by reading the {job} and the code it touches. Change nothing yet.',
  '- Tell the user how you read the {job} in a few sentences: what it asks for, and what it touches.',
  '- Then ask the questions you would want answered before starting: scope, approach, edge cases,',
  '  anything the {job} leaves open. Ask them; do not guess the answers. Keep asking while there',
  '  are things worth settling.',
  `- Do not write ${START_WORK} until the user tells you to go. Then end your turn with a line starting`,
  `  ${START_WORK} followed by your plan: what you will change, in which files, and how you will`,
  '  verify it. Once the user approves it you get a worktree on a new branch off {baseBranch}.',
  '- If the work belongs in a worktree or branch that already exists, add `WORKTREE: <full path or branch>`',
  "  to your plan and you'll be put there instead of on a new branch.",
].join('\n');

/** The tags in a first step's text that STEP_TAGS does not have. */
export function unknownStepTags(text: string): string[] {
  const tags = text.match(/\{\w+\}/g) ?? [];
  return [...new Set(tags.filter((t) => !(STEP_TAGS as readonly string[]).includes(t)))];
}

export function nextStep(cfg: Config, ctx: BriefContext): string {
  if (ctx.branch) return 'Start by reading the relevant code and telling me your plan in two or three sentences.';
  const text = ctx.discuss
    ? cfg.agents.discussInstructions || DISCUSS_STEP
    : cfg.agents.startInstructions || START_STEP;
  const filled = text.replace(/\{job\}/g, () => ctx.job ?? 'ticket').replace(/\{baseBranch\}/g, () => ctx.baseBranch);
  return [filled, ...repoStep(ctx), ...modelStep(ctx.modelMenu)].join('\n');
}

/** For a worker that reads other repos: how its plan says which one the worktree goes in. */
function repoStep(ctx: BriefContext): string[] {
  const extra = ctx.extraRepos ?? [];
  if (!extra.length || ctx.fixedRepo) return [];
  return [
    `- The work can go in ${basename(ctx.repoPath)} or in one of the other repos you read. If it belongs in another, add`,
    '  `REPO: <path or folder name>` to your plan and your worktree is made there, on a new branch off that repo\'s',
    `  base branch. Leave it out to work in ${basename(ctx.repoPath)}.`,
  ];
}

/** For a worker with a worktree and other repos it could move to: how to ask. */
export function switchStep(extraRepos: string[]): string {
  const names = extraRepos.map((r) => basename(r));
  return [
    `If the work turns out to belong in ${names.length === 1 ? names[0] : `one of ${names.join(', ')}`} instead, call the office's request_repo_switch tool`,
    'with the repo and why, then end your turn. The user approves it, and it only goes through while your worktree',
    'has no changes and no commits of its own: your worktree and branch are removed and a new one is made there.',
  ].join('\n');
}

function modelStep(menu: ModelMenu | null | undefined): string[] {
  const values = (choices: ModelMenu['models'] | undefined) => (choices ?? []).flatMap((c) => (c.value ? [c.value] : []));
  const models = values(menu?.models);
  if (!models.length) return [];
  const efforts = values(menu?.efforts);
  const none = models.filter((m) => NO_EFFORT_MODELS.has(m));
  return [
    '- Add `MODEL: <model> <effort>` to your plan with the model and effort you recommend for the work.',
    `  Models: ${models.join(', ')}.${efforts.length ? ` Efforts: ${efforts.join(', ')}${none.length ? `, none for ${none.join(', ')}` : ''}.` : ''}`,
    `- Add \`PERMISSION: <level>\` to your plan with how much you should do without asking: ${PERMISSION_LEVELS.map((p) => p.label).join(', ')}.`,
  ];
}

export interface TicketDetail {
  ticket: Ticket;
  /**
   * The tracker's own rendering of the work order. 8090 returns ready-made
   * markdown, so the brief passes it through rather than re-deriving it.
   */
  body: string;
  /** PR URLs already linked on the work order, newest last. */
  pullRequestUrls: string[];
}

/** Finds the first PR URL in a blob of agent output. */
export function findPullRequestUrl(text: string): string | null {
  const m = text.match(/https?:\/\/(?:www\.)?(?:github|gitlab)\.com\/[^\s"')]+\/(?:pull|merge_requests)\/\d+/);
  return m?.[0] ?? null;
}

export class WorkSources {
  private readonly byId = new Map<SourceId, WorkSource>();

  constructor(sources: WorkSource[]) {
    for (const s of sources) this.byId.set(s.id, s);
  }

  all(): WorkSource[] {
    return [...this.byId.values()];
  }

  workerTools(id: string): WorkerToolProvider | null {
    return this.byId.get(id as SourceId)?.workerTools() ?? null;
  }

  resolve(id: string): { source: WorkSource; key: string } {
    const parts = splitTicketId(id);
    const source = parts ? this.byId.get(parts.source) : undefined;
    if (!parts || !source) throw new Error(`${id} does not belong to a connected ticket source.`);
    return { source, key: parts.key };
  }

  async close(): Promise<void> {
    await Promise.all(this.all().map((s) => s.close().catch(() => {})));
  }
}
