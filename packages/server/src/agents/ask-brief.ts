import type { Config } from '../config.js';
import { trackerName, type AgentKind, type ModelMenu, type TrackerId } from '../protocol.js';
import { alsoReading, houseRules, nextStep, whereYouAre, whoYouWorkFor } from '../sources/work-source.js';

/**
 * House rules for a worker sent to find something out.
 *
 * A repo-less researcher is deliberately allowed to read outside its own
 * directory, because a survey of the user's checkouts is exactly the sort of thing
 * he would ask for and it cannot be done from inside an empty folder. Reading
 * is the whole of the licence: writing stays fenced to the notes folder, and
 * every shell command still goes through the permission prompt, so nothing
 * happens off that path without the user clicking Approve.
 */
function researchRules(cfg: Config, notesPath: string, repoPath: string | null, extraRepos: string[]): string[] {
  const rules = [
    ...whoYouWorkFor(),
    repoPath
      ? `Read anything you need in ${andList([repoPath, ...extraRepos])}. Do not change a single file.`
      : 'Read anything you need to answer the question, wherever it lives on this machine.',
    `Write nothing anywhere except ${notesPath} — not even a fix you are certain about.`,
    'Do not commit, push, or open a pull request. Nothing here is meant to ship.',
    'Do not install anything.',
  ];

  // The QUESTION: convention is how the office knows to raise a worker's
  // hand, so it survives whatever else the config says.
  const asking = cfg.agents.standingInstructions.find((s) => s.includes('QUESTION:'));
  if (asking) rules.push(asking);
  return rules;
}

/** A researcher hired with Discuss settles the question with the user before it reads a line. */
const RESEARCH_DISCUSS = [
  'The user wants to talk this through before you start looking. Read nothing yet.',
  '- Tell the user how you read the question in a few sentences.',
  '- Then ask what you would want settled first: scope, where to look, and what a useful answer',
  '  looks like. Ask; do not guess. Start digging only once the user tells you to go.',
].join('\n');

/** "a", "a and b", "a, b and c". */
export function andList(items: string[]): string {
  return items.length > 1 ? `${items.slice(0, -1).join(', ')} and ${items.at(-1)}` : (items[0] ?? '');
}

export interface AskBriefInput {
  /** What the user typed. There is no work order behind this one. */
  task: string;
  key: string;
  kind: AgentKind;
  /** Null when the job has no repo: a researcher working in a notes folder. */
  branch: string | null;
  baseBranch: string | null;
  worktreePath: string;
  repoPath: string | null;
  /** More repos the worker reads beside `repoPath`, until it has a branch. */
  extraRepos?: string[];
  /** An agent from its repo, which stays in it, so its plan cannot pick one of `extraRepos`. */
  fixedRepo?: boolean | undefined;
  /** Hired with Discuss: questions first, and no plan until the user says go. */
  discuss?: boolean | undefined;
  modelMenu?: ModelMenu | null | undefined;
  /** What the office that hired it adds, ahead of the house rules: a Slack job's verify-first instructions (issue #574). */
  note?: string | undefined;
  /** Trackers whose tools the worker has, which is every one switched on and signed in. Defaults to the main tracker. */
  trackers?: string[] | undefined;
}

/**
 * Builds the first message for a worker hired on a free-form job rather than
 * an 8090 work order.
 *
 * Deliberately does not invent scope. A work order arrives with Summary, In
 * Scope and a Definition of Done; a one-line request from the user does not, so the
 * agent is told to come back with a plan and to ask when the request is
 * ambiguous instead of guessing.
 *
 * A research job is told the opposite of the usual instinct: find the answer
 * and leave the code alone. Fixing what it trips over would turn a question
 * into an unreviewed change nobody asked for.
 */
export function buildAskBrief(cfg: Config, input: AskBriefInput): string {
  const { task, key, kind, branch, baseBranch, worktreePath, repoPath } = input;
  const research = kind === 'research';
  const trackers = input.trackers?.length ? input.trackers : [cfg.tracker];
  // A worker with a branch has a worktree of its own, and its runner no longer opens these.
  const extraRepos = repoPath && baseBranch && !branch ? (input.extraRepos ?? []) : [];
  const repo =
    repoPath && baseBranch
      ? { branch, baseBranch, worktreePath, repoPath, extraRepos, fixedRepo: input.fixedRepo, discuss: input.discuss, job: 'request' as const, modelMenu: input.modelMenu }
      : null;
  const parts: string[] = [];

  parts.push(
    research ? 'The user wants you to look into this:' : 'The user has asked you to do this:',
    '',
    task.trim(),
    '',
    '## Where you are',
  );

  if (repo && research) {
    parts.push(
      `- Notes folder: ${worktreePath} (this is your working directory)`,
      `- Repo: ${repoPath}, read only. It is the user's own checkout, on whatever branch they have out.`,
      ...alsoReading(extraRepos),
    );
  } else if (repo) {
    parts.push(...whereYouAre(repo));
  } else {
    parts.push(
      `- Working directory: ${worktreePath}`,
      '- There is no repo and no branch on this job. The directory above is a',
      '  scratch folder that exists only for your notes.',
    );
  }

  parts.push(
    `- This is an ad-hoc job (${key}), not a ticket the office hired you for, so`,
    '  nothing was read for you and no acceptance criteria are written down. If the user',
    `  points you at a ticket in ${andList(trackers.map((t) => trackerName(t as TrackerId)))} or an 8090 work order, read it with the ${andList(trackers.map((t) => `\`mcp__${t}__*\``))}`,
    '  or `mcp__8090__*` tools, not a claude.ai connector, which is not signed in.',
    '',
    '## How to treat it',
  );

  if (research) {
    parts.push(
      '- This is research. Answer the question; do not change code to fix what you find.',
      '- Read whatever you need, and quote file paths and line numbers so the user can check you.',
      '- Say plainly where you are unsure, and what you would need in order to be sure.',
      `- Write your findings to NOTES.md in ${worktreePath} as well as telling me here,`,
      '  so they outlive this conversation.',
    );
  } else {
    parts.push(
      '- The request above is all the scope there is. Do not widen it.',
      '- If it is ambiguous enough that you could do the wrong thing, ask before you start.',
      // The house rules below talk about opening a PR, because they were
      // written for work orders. Without this an agent asked a question
      // stops to check whether it is also meant to ship something.
      '- Answer here. Only commit and open a PR if the request was for a code change.',
    );
  }

  if (input.note?.trim()) parts.push('', '## From the office', input.note.trim());

  // The standing instructions are written for someone shipping a change, and
  // half of them contradict a research job: "work only inside this worktree"
  // forbids reading the very code it was sent to look at, and two of them ask
  // for a PR that cannot exist. Research gets rules that match the job.
  const rules = research ? researchRules(cfg, worktreePath, repoPath, extraRepos) : houseRules(cfg, repoPath);
  if (rules.length) {
    parts.push('', '## House rules', ...rules.map((s) => `- ${s}`));
  }

  parts.push(
    '',
    research
      ? input.discuss
        ? RESEARCH_DISCUSS
        : 'Start by telling me how you plan to find out, in two or three sentences.'
      : repo
        ? nextStep(cfg, repo)
        : 'Start by reading the relevant code and telling me your plan in two or three sentences.',
  );

  return parts.join('\n');
}
