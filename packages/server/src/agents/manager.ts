import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve as resolvePath } from 'node:path';
import { EDITOR_NAMES, launchEditor } from './open-editor.js';
import type {
  Activity,
  Agent,
  ApiReceipt,
  ReportTicketCard,
  FeedbackDraft,
  FiledReportTicket,
  TicketDraft,
  Attachment,
  WaitingMessage,
  AgentKind,
  Goal,
  GoalNewRepo,
  GoalStep,
  GoalTaskAction,
  BackgroundCommand,
  AgentStatus,
  Editor,
  Grant,
  HelperMode,
  HireRequest,
  Limits,
  Message,
  MessageRole,
  ModelMenu,
  PermissionRequest,
  QuestionAnswers,
  PrWatchStatus,
  QuestionRequest,
  ReviewerRunner,
  RunnerChoice,
  RunnerMode,
  RunnerSetup,
  SetupChoice,
  RepoChoice,
  RepoSwitch,
  Space,
  Ticket,
  Persona,
  WorkerLook,
  WorkerSetup,
  WorkSetup,
} from '../protocol.js';
import {
  agentSetup,
  asAgentSetup,
  autoWorkerName,
  BUILT_IN_PAM_ID,
  PAM_NOTE_BUBBLE,
  cleanLook,
  CLAUDE_MODEL_MENU,
  concreteSetup,
  DEFAULT_LOOK,
  displayKey,
  errorSignature,
  GOAL_STEPS,
  GOAL_TASK_STATE_LABELS,
  lastInRepo,
  knownNames,
  HELPER_MODES,
  helperMessageCap,
  INTER_WORKER_LIMITS,
  isHandoffNote,
  MAX_HELPERS,
  isMidTurn,
  isRepoPersonaId,
  LOOK_CHOICES,
  MAIN_SPACE_ID,
  MAX_SPACES,
  SPACE_NAME_MAX,
  mergeSpaceHire,
  spaceHirePatch,
  PERSONA_DESCRIPTION_MAX,
  PERSONA_NAME_MAX,
  WORKER_NAME_MAX,
  EFFORT_CHOICES,
  NO_EFFORT_MODELS,
  pathKey,
  PERMISSION_LEVELS,
  listedModel,
  reviewerPreset,
  RUNNER_CHOICES,
  splitTicketId,
  ticketId,
  waitingOnAgents,
  agentsRunning,
  agentsUnknown,
  helperRunning,
  isTextQuestion,
  type StatusCheck,
  type LooksStuck,
  type Finding,
  type InterWorkerMessage,
  type RequirementCheck,
  type ReviewOutcome,
  type TrackingFact,
  type TrackingName,
  type TrackingOrigin,
  type TrackingPhase,
  SETTINGS_TAB_NAMES,
  capability,
  findCapabilities,
  whatsNew,
  WORKER_INSTRUCTIONS,
  type Capability,
  GLOBAL_REPO,
  callFailed,
  callPath,
  formatCall,
  formatConsoleLine,
  PAGE_STEP,
  PR_WATCH_FAILING,
  reviewActions,
  type PreviewApps,
  type PreviewCall,
  type PreviewConsoleLine,
  type PreviewChoice,
  type PreviewState,
  type RepoGitHubAccounts,
  skillMatrixKey,
} from '../protocol.js';
import { emitTracking, factFromAgent, recordMoment } from '../tracking/emit.js';
import { errorCode, osVersion, versionOf } from '../tracking/error-signature.js';
import { loginOrigin, type SecretStore } from '../secrets.js';
import type { PamSetting } from '../http/office-settings.js';
import { fill, maskCall, maskSecrets, namesIn, parseCheckRun, receipt, receiptCard, runChecks, type ApiCheckRun, type SecretLookup } from './check-api.js';
import { NO_DESKTOP, OffAppError, type DriveOp, type DriveResult, type PreviewDriver } from '../preview-drive.js';
import { hasWebApp, webAddress } from '../preview.js';
import { withoutSecrets, type PrAsk, type PrRun } from '../preview-pr.js';
import { enabledRunners, expandPath, notesRoot, rememberRepo, repoAutomation, resolveRepo, resolveRunnerChoice, resolveRunnerMode, reviewsBeforePr, type Config } from '../config.js';
import { autoCompactFor, runnerDefault } from './runner-settings.js';
import { belowCompact, CHECKPOINT_PROMPT, COMPACT_PROMPT, compactDue, isRestartPrompt, restartPrompt } from './compact.js';
import { describeRepo, forgetRepoCache, listRepos } from '../git/repos.js';
import { cloneRepo, cloneRoot, findCloned, ghRepoMaker, parseRepoRef, type RepoMaker } from '../git/clone.js';
import type { Repositories } from '../db/index.js';
import type { EventBus } from '../bus.js';
import type { Game } from '../game/index.js';
import type { TicketDetail, WorkSources } from '../sources/work-source.js';
import type { WorkerToolProvider } from '../sources/mcp-proxy.js';
import { alsoReading, findPullRequestUrl, READY_FOR_REVIEW, switchStep, WORK_FOR, whoYouWorkFor, workerMarkRule } from '../sources/work-source.js';
import { andList, buildAskBrief } from './ask-brief.js';
import { alwaysSkillsBrief, reviewGuideBrief, reviewSkill } from '../skills/brief.js';
import { memoryBriefFor, pushBriefFor, recallMemories, extractFilePaths } from '../memory/brief.js';
import type { MemoryActivity, SlackChannel } from '../protocol.js';
import { linkGeneralSkillsInto, linkRepoSkillsIntoNotes, syncRepoSkillsToWorktree } from '../skills/sync.js';
import { findRepoPersona, writeAgentCopiesToWorktree } from '../skills/agents.js';
import { enabledMcpServers, mcpRunnerName, recordMcpError, scrubSecrets, type EnabledMcpServer } from '../skills/mcp.js';
import { ToolkitUsage } from '../skills/usage.js';
import { FigmaAccounts } from '../figma/accounts.js';
import { FigmaWorkerTools } from '../figma/worker-tools.js';
import { McpSignInError, UserMcpPool } from './user-mcp.js';
import {
  buildWorktreeMcpConfig,
  commitsAhead,
  createWorktree,
  currentBranch,
  diffStatAgainstBase,
  findExistingWorktree,
  githubRepoIn,
  githubRepoOf,
  isBranchPushed,
  isInside,
  planWorktree,
  prHeadBranch,
  realPath,
  removeWorktree,
  restoreWorktree,
  uncommittedWork,
  writeWorktreeMcpConfig,
  type ExistingWorktree,
  type WorktreePlan,
} from '../git/worktree.js';
import { findAdoptableWorktrees, type AdoptionCandidate } from './adopt.js';
import { activityForTool, endsWithQuestion, extractJobResult, extractQuestion, extractQuestionWithChoices, extractSuggestions, extractModelPick, extractRepoPick, extractTicketDraft, extractWorkPlan, extractWorktreeHint, githubPullUrls, grantsFor, isCovered, makePermissionRequest, matchRepo, NO_WORKTREE_YET, truncate, truncateLabel, type RunnerEvent } from './events.js';
import { decide } from '../automation/authority.js';
import { assessRisk, parsePolicy, POLICY_FILE, type Risk } from '../automation/risk.js';
import { pickName } from './identity.js';
import { CLI_SHAPES, commandOf, describeCommand, killTree, runningCommands } from './process-tree.js';
import { classifyRunnerError, explainRunnerError, runnerLabel, signInHint, splitRunnerError, type AgentRunner, type ClassifiedError, type HttpMcpServer, type PromptFile } from './runner.js';
import { imageName, imageType, MAX_UPLOAD_BYTES, saveUploads, uploadsDir, writeUploads } from '../uploads.js';
import { AcpRunner, CLAUDE_ACP, claudeAgent, CODEX_ACP, codexAgent, COPILOT_CLI, copilotAgent, cursorAgent } from './acp-runner.js';
import { runnerFor } from './make-runner.js';
import { findHandoff, HANDOFF_BLOCKERS, HANDOFF_TIMEOUT_MS, handoffNote, handoffPrompt, recapNote } from './handoff.js';
import { openSession } from './one-shot.js';
import { run, slugify } from '../util.js';
import { SESSION_HEADER, ensureSessionToken } from '../session.js';
import type { SlackService } from '../remote/slack.js';
import { formatPastReviews, PAST_REVIEWS_DEFAULT, pastReviewsLimit, readPastReviews } from './past-reviews.js';
import { BugReports, findReportLinks, lockedBrief, PasswordError, reportBrief, type ReportLink } from '../bug-report.js';
import { openingWords, pageOrigin as reportOrigin, type Report } from '../bug-report-format.js';
import { officeReportPasswords } from '../report-passwords.js';
import { holdsPassword, ticketPassword, withReportLink, type ReportTickets } from '../report-tickets.js';
import type { ReplayBrowser } from '../bug-report-replay.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { BUG_REPORT_TOOLS, callBugReportTool, fixPassed, reproduced } from './bug-report-tools.js';
import { PrWatcher, describeProblem, parsePrUrl, reviewLessonNote, type GitHubApi, type MergeReadiness, type PrEvent, type PrClosedEvent, type PrPollReport, type PrProblem } from './pr-watcher.js';
import { GoalError, GoalRunner, readPlan, refuseLoop, taskBrief, type Plan } from './goals.js';

/** Sixteen seats, matching the four pods of four desks in the scene. Each space has its own. */
const DESK_COUNT = 16;

/** What a bug job's worker is told when its turn gave no verdict on the bug (issue #574). */
const VERDICT_NUDGE = [
  'Before anything else, say whether you reproduced the bug. End your turn with one line of its own:',
  '`VERIFIED: <what you saw, in one sentence>` or `NOT_REPRODUCED: <what you tried, in one sentence>`.',
  'Do not plan, fix or open a PR yet: the office makes the ticket first, then asks for your plan.',
].join('\n');
/** What a worker is told when Claude ended its turn with a tool still open (#863). */
const UNFINISHED_TOOL_NOTE = '[Office note: your last turn ended before a tool you started returned its result, so that tool did not return. Check whether it did what you wanted, run it again if not, and carry on.]';
const VISIBLE_FILE = /\.(tsx|jsx|vue|svelte|html|css|scss)$/i;
const TEST_FILE = /\.(test|spec)\.[^.]+$/i;
const SCREENSHOT_NUDGE = [
  'Your pull request changes something a person can see, but you have not shared a screenshot of it.',
  'Take screenshots of it working, with personal details hidden, and share each one with `share_screenshot`.',
].join('\n');
/** A reviewer's verdict as the office's note on the PR (issue #654): what is left to do, or that it all holds. */
export function reviewNote(reviewer: string, outcome: ReviewOutcome, findings: Finding[], requirements: RequirementCheck[]): string {
  const verdict = outcome === 'approved' ? 'approved' : outcome === 'needs_user' ? 'wants a person to decide' : 'requested changes';
  const gaps = requirements.filter((r) => r.status !== 'met');
  return [
    `**${reviewer} ${verdict}.**`,
    ...gaps.map((r) => `- Requirement ${r.status === 'missing' ? 'missing' : 'partly met'}: ${r.requirement}`),
    ...findings.map((f) => `- ${f.severity}: \`${f.file}${f.line ? `:${f.line}` : ''}\` ${f.message}`),
    ...(gaps.length ? [] : [`All ${requirements.length} requirement${requirements.length === 1 ? '' : 's'} met.`]),
  ].join('\n');
}

/** Where the space the user last viewed is kept, in `meta`. */
const VIEWED_SPACE_KEY = 'viewed_space';

/** A space's style as given: one the UI saves, such as `office` or `user:<id>`, or null for the office's own. */
function spaceStyle(raw: unknown): string | null {
  if (raw === null) return null;
  if (typeof raw !== 'string' || !raw.trim() || raw.length > 100) throw new HireError('That is not an office style.');
  return raw;
}
/** How often a thought in progress is sent on, so the panel hears from a thinking worker without a flood. */
const THOUGHT_EVERY_MS = 1_000;
/** How often a working worker's context usage is sent on; the last of a turn is sent when it ends. */
const CONTEXT_EVERY_MS = 5_000;
/** How much of a thought the panel shows: the end of it, which is what the model is on now. */
const THOUGHT_TAIL = 240;
/** How often a working worker is checked for commands running behind its silence. */
const LOOK_EVERY_MS = 15_000;
/** How long a worker with no step running may say nothing before the office looks at what it has running. */
const LOOK_AFTER_MS = 20_000;
/** How often a working worker's CLI is checked for having stopped. */
const STUCK_EVERY_MS = 60_000;
/** How long a running CLI may answer none of those checks before it looks stuck. */
const NO_ANSWER_STUCK_MS = 5 * 60_000;
/** How long a CLI that cannot be asked may say nothing before it looks stuck. */
const SILENT_STUCK_MS = 15 * 60_000;
const REVIEW_STALL_MS = 10 * 60_000;
/** How much of the ticket a reviewer's brief carries as its requirements. */
const REVIEW_REQUIREMENTS_MAX = 8_000;

/** Whether a worker is checked for what it has running: mid-turn, and past being set up. */
function watched(status: AgentStatus): boolean {
  return isMidTurn(status) && status !== 'starting';
}

/** Pam's answers about the app: they only read the capability list or open a screen in the user's own window. */
/** Drafting a ticket or feedback only posts a card in her chat: the user files it with its button. */
/** Her space and setting tools keep the office's own rules, and the office shows the user an Approve / Deny card before a risky one (issue #821). */
const PAM_APP_TOOLS = new Set([
  'find_capability', 'open_screen', 'draft_ticket_from_report', 'submit_feedback', 'what_is_new',
  'list_spaces', 'create_space', 'rename_space', 'delete_space', 'switch_space', 'get_setting', 'set_setting',
]);

/** Pam's feedback drafts: a GitHub title, and two boxes that fit in the link that opens the new issue. */
const FEEDBACK_TITLE_MAX = 120;
const FEEDBACK_BOX_MAX = 1500;

const OFFICE_MESSAGING_TOOLS = new Set([
  'tell_pam',
  'request_hire',
  // It only puts up a card: the user's Approve is what moves the worker.
  'request_repo_switch',
  'list_repos',
  'message_worker',
  'list_workers',
  'send_findings',
  'ready_for_recheck',
  // A helper reporting back, and its lead sending one home: hire_helper is the call that asks.
  'helper_done',
  'end_helper',
  'share_screenshot',
  // The office asks the owner itself when the call reaches it, every time: see postToSlack.
  'post_to_slack',
]);

/**
 * Office tools that only read what is the worker's own, so they never ask: its
 * app's calls, console and page in the Preview tab, and the bug report it was
 * given and its replay against that app. A replay against any other address
 * asks when the call reaches the office.
 */
const OFFICE_READ_TOOLS = new Set(['preview_network', 'preview_console', 'preview_snapshot', 'preview_saved_login', 'preview_wait', 'preview_screenshot', 'preview_tab', 'preview_scroll', 'read_past_reviews', 'read_bug_report', 'replay_steps']);
/**
 * The worker's steps in its app in Preview (issue #640), by tool. Reading,
 * waiting, a picture, scrolling and switching tabs never ask; clicking,
 * typing, pressing a key and going to a page follow the office's approval
 * mode, and closing a tab asks unless in auto mode. A site off the app is
 * asked about once more (issue #693), a frame from one too (issue #745).
 */
const LOGIN_PASSWORD = '${login:password}';
const PAGE_TOOLS: Record<string, DriveOp> = {
  preview_snapshot: 'snapshot',
  preview_click: 'click',
  preview_type: 'type',
  preview_goto: 'goto',
  preview_wait: 'wait',
  preview_screenshot: 'shot',
  preview_tab: 'tab',
  preview_scroll: 'scroll',
  preview_press: 'press',
};
/** A PNG's width and height in pixels, from its header, or null for anything that isn't one. */
const pngSize = (base64: string): { width: number; height: number } | null => {
  const head = Buffer.from(base64.slice(0, 44), 'base64');
  return head.length >= 24 && head.toString('latin1', 1, 4) === 'PNG' && head.toString('latin1', 12, 16) === 'IHDR' ? { width: head.readUInt32BE(16), height: head.readUInt32BE(20) } : null;
};
/** The longest preview_wait waits. */
const PAGE_WAIT_MS = 15_000;
/** Where a page in Preview is, by its origin, or its whole address when it has none, as an error page. */
const pageOrigin = (url: string): string => {
  try {
    const { origin } = new URL(url);
    return origin === 'null' ? url : origin;
  } catch {
    return url;
  }
};
/** The worker's open tabs in Preview, for the top of an answer (issue #693). */
export function formatTabs(tabs: ReadonlyArray<{ title: string; url: string }>, current: number): string {
  const lines = tabs.map((t, i) => `[${i + 1}] ${truncateLabel(t.title || 'Untitled', 60)} — ${t.url}${i + 1 === current ? ' (current)' : ''}`);
  return `Tabs:\n${lines.join('\n')}`;
}
/** Told to a worker on a repo with a web app (issue #640). */
const PREVIEW_NUDGE =
  'This repo has a web app. After you change a screen, run it with `preview_start` and click through what you changed with `preview_snapshot`, `preview_click` and `preview_type`, as a person would, then share a screenshot of it.';
/** How many receipts' runs are kept for Run again. */
const RECEIPT_RUNS_KEPT = 50;
/** How much of each body preview_network shows when it lists more than one call. */
const PREVIEW_LIST_BODY = 4_000;

/** Longest channel post, footer included, that Slack takes whole. */
const SLACK_POST_MAX = 3000;

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Tells the model which channel each # chip in the owner's message is. */
function channelNote(channels: SlackChannel[]): string {
  if (!channels.length) return '';
  const lines = channels.map((c) => `- #${c.name} is a Slack channel (ID ${c.id}).`);
  return `\n\n[Office note: the owner picked these Slack channels for this message. Post in one only if they asked you to, with the office post_to_slack tool; they approve every post.\n${lines.join('\n')}]`;
}

/**
 * The office tool a permission request is for, whichever runner asked:
 * Claude titles it `mcp__office__hire_worker`, Cursor and Copilot
 * `office-hire_worker: hire_worker`, Codex `mcp.office.hire_worker`.
 * Null for anything else.
 */
export function officeToolName(title: string): string | null {
  const m = /^(?:mcp__office__([a-z0-9_]+)|office-([a-z0-9_]+)(?:: \2)?|mcp\.office\.([a-z0-9_]+))$/.exec(title);
  return m ? (m[1] ?? m[2] ?? m[3] ?? null) : null;
}

/**
 * Where a repo-less researcher works. Outside any repo on purpose, so an
 * agent told to look rather than touch has nothing of the user's within reach.
 */
function notesDir(key: string): string {
  return join(notesRoot(), pathKey(key));
}

/**
 * The key an Ask's own worktree and branch are named after: ASK-3 becomes
 * agent-office-ask-3, so office-made Ask worktrees stand out in `git worktree
 * list` from ticket ones and from the user's own. Any other key is left alone.
 */
function askWorktreeKey(key: string): string {
  const n = /^ASK-(\d+)$/i.exec(key)?.[1];
  return n ? `agent-office-ask-${n}` : key;
}

/**
 * After which of the user's messages an Ask is retitled: often while it is still
 * finding its subject, then every eighth, to keep the extra calls few.
 */
function retitleDue(said: number): boolean {
  return said === 1 || said === 2 || said === 4 || (said >= 8 && said % 8 === 0);
}

/**
 * The ask for a new title: the current one, what the user first asked, and the last
 * few exchanges, kept short. His first message stays in however long the chat
 * runs, so the title follows his request and not the worker's latest theory.
 */
function retitlePrompt(current: string, messages: Message[]): string {
  const lines: string[] = [];
  let room = 3000;
  const line = (m: Message) => `${m.role === 'you' ? 'User' : 'Assistant'}: ${truncate(m.text.trim(), 600)}`;
  // The office writes the user's permission answers into the chat as theirs; they say nothing about the subject.
  const said = messages.filter((m) => m.role === 'agent' || (m.role === 'you' && !/^(Approved|Denied): /.test(m.text)));
  const first = said.find((m) => m.role === 'you');
  if (first) room -= line(first).length;
  for (const m of said.filter((m) => m !== first).reverse().slice(0, 6)) {
    const next = line(m);
    if (next.length > room) break;
    lines.unshift(next);
    room -= next.length;
  }
  if (first) lines.unshift(line(first));
  return [
    'Give this chat a short title that says what it is about, as it stands now.',
    "Name the user's problem or request in the user's own terms. Leave out the assistant's diagnosis or guessed cause.",
    'Reply with the title only: plain text, 8 words or fewer, no quotes, no full stop.',
    `Current title: ${current}`,
    '',
    lines.join('\n\n'),
  ].join('\n');
}

/** The runner's answer as a title, or null when it is not one. */
function cleanTitle(raw: string): string | null {
  const title = raw
    .trim()
    .replace(/^title:\s*/i, '')
    .replace(/^["'`*]+|["'`*]+$/g, '')
    .replace(/\.$/, '')
    .trim();
  return title && !title.includes('\n') && title.length <= 80 ? title : null;
}

/** An ad-hoc job, whose title is its chat's. Not a ticket, a reviewer (REVIEW-…) or Pam. */
function isAsk(record: Agent): boolean {
  return !record.builtInPam && !record.reviewingId && /^ASK-\d+$/i.test(record.ticketKey);
}

/** A one-line label for a free-form request, for desks and toasts. */
function firstLine(text: string, max: number): string {
  const line = text.trim().split('\n')[0]?.trim() ?? '';
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

/** The thread's line for a worker's repos after a change: "Now reading web (main) and api, read only." */
function reposLine(record: Agent): string {
  if (!record.repoPath) return 'Now reading no repo, only the notes folder.';
  const own = `${basename(record.repoPath)}${record.baseBranch ? ` (${record.baseBranch})` : ''}`;
  return `Now reading ${andList([own, ...(record.extraRepos ?? []).map((r) => basename(r))])}, read only.`;
}

/** Why a worker with a repo and no branch can change nothing there. Research never starts a plan, so it is not told to write one. */
function noWorktreeYet(record: Agent): string {
  return record.kind === 'research' ? 'You have no worktree, so nothing can change outside your notes folder: the repo is yours to read only.' : NO_WORKTREE_YET;
}

/** What the agent is told about its repos after a change, with the paths it needs. */
function reposNote(record: Agent): string {
  const extra = record.extraRepos ?? [];
  return [
    'The user changed the repos you read. Anything you read before and not listed here is closed to you now.',
    record.repoPath
      ? `- Repo: ${record.repoPath}, read only. It is the user's own checkout, on whatever branch they have out.`
      : `- No repo: only your notes folder, ${record.worktreePath}.`,
    ...alsoReading(extra),
  ].join('\n');
}

export const PAM_ID = BUILT_IN_PAM_ID;
const PAM_LOOK = {
  hair: 'shoulder',
  hat: 'headset',
  face: 'none',
  outfit: 'cardigan',
  shirtColor: '#b8476e',
  hairColor: '#c9a15a',
} as const;
/** Pam's offer to submit feedback (issue #822). A chat begun before it was in her brief is told it once (pamBriefUpdate). */
const PAM_FEEDBACK_RULE = `When the app can't do what the user asked, or something in it seems broken, ask "Want me to submit this as feedback?" and end the reply with a SUGGESTIONS: line and the bullets - Yes and - No. On a yes, call submit_feedback. It goes to a public repo, so write it in general words: never a repo name, ticket key, worker name, file path or code.`;
/** The meta key holding the chat Pam was last told PAM_FEEDBACK_RULE in. */
const PAM_FEEDBACK_RULE_KEY = 'pam_feedback_rule_chat';

export const PAM_BRIEF = `You are Pam, the office manager in The Agent Office. You sit at reception and help the user get work handed to the right worker.

You do not create branches, create worktrees, or do assigned implementation work yourself. When the user asks for work to be done, use the office hire_worker tool to hire a worker and give that worker the task. Normal worker limits and the waiting queue still apply. You may use the connected ticket tools to identify a ticket first. Explain clearly who you hired or that the hire was queued. To pass a message or context to a worker, use list_workers to find them and message_worker to send it; workers reach you with tell_pam.

To find a repo, use list_repos. When a worker sends a hire request with request_hire, call hire_worker with its request_id: that fills in the task, model and effort the worker gave, so do not retype them. The repo the worker named is only a suggestion: never hire into it until the user has picked the repo, then pass their pick as repo. Say which repo the new worker is in when you reply. If the hire is refused because the repo is the one the worker is already in, ask the worker which repo it needs instead of hiring anyway.

Before you hire for a request from the user, ask questions only when a wrong guess would waste the worker's run; hire a clear task straight away. Look up facts yourself (the repo, the ticket, the code) and ask only about decisions. Ask everything in one round, with request_user_input when you have it, and give a recommended answer first in each question. Put the answers in the worker's task. Before you hire for a request from a worker (request_hire), ask the user which repo the new worker should start in, with request_user_input so they get clickable choices. Put the worker's repo first and mark it as your recommendation, then the other repos from list_repos; if the worker gave no repo, or one that is not on this Mac, recommend none. Then call hire_worker with the request_id and the repo they picked as repo.

When the user asks about the app itself, such as a setting or where to connect something, call find_capability first.
Open the screen that answers it with open_screen, and link it in your reply as [its label](office://settings/<id>).
If nothing matches, say the app can't do that. Never invent a setting, screen or menu.
${PAM_FEEDBACK_RULE}
When the user asks you to change a setting, read it with get_setting and change it with set_setting, using the id find_capability gave. If it can't be changed from chat, open its screen instead.
For spaces, use list_spaces, create_space, rename_space, switch_space and delete_space. When the user asks what's new in the app, use what_is_new.
Turning full auto on or off for everyone, changing new workers' permission level, changing worker instructions and deleting a space each show the user an Approve / Deny card when you call the tool. Nothing changes until they press Approve, so don't ask in chat first; say what the card is for.

You may edit skill files in the skills library and agent files in ~/.claude/agents, as any worker can.

After the first-day tour the office posted an introduction in your chat for you, which is not in your session. It offered four things, in this order: hiring a worker for a task or ticket key, passing a message to a worker ("Tell Ava to add tests"), keeping the user's corrections as lessons for every future worker in that repo, and finding a setting ("where do I connect Jira?"). It may also have offered to have a worker read a repo's last merged PRs and save the rules its reviewers repeat. When the user answers one, such as "do the first one" or "Learn from my PRs", take it up: for the first, ask what to hire for and hire; for the PR study, call hire_worker with study true and the repo the office's note names.`;

const PAM_INTRO_CHIPS = ['Hire a worker for a ticket', 'What is everyone working on?'] as const;
/** The chip that takes up an offer to study a repo's past PRs. */
export const PR_STUDY_CHIP = 'Learn from my PRs';
/** The chips under Pam's question about a report the reporter just made (issue #699). */
export const REPORT_TICKET_YES = 'Yes';
export const REPORT_TICKET_NO = 'No';

/**
 * What Pam says once the first-day tour is over (issue #602): a fixed text,
 * so day one spends no tokens and names only what her tools do. `worker` is
 * the first worker's name, for the example; `study` adds the PR study offer.
 */
export function pamIntro(worker: string | null, study: boolean): string {
  return [
    "Hi, I'm Pam, the office manager. Your first worker is on it. From here you can hand most things to me:",
    "- **Hire for you.** Give me a task or a ticket key and I'll pick the repo and hire a worker.",
    `- **Pass messages.** "Tell ${worker ?? 'Ava'} to add tests" goes straight to that worker.`,
    '- **Keep lessons.** Corrections you give me are saved for every future worker in that repo.',
    `- **Find settings.** Ask "where do I connect Jira?" and I'll open it.`,
    '',
    "I'm in every space, and in the phone app.",
    ...(study ? ['', `Want me to have someone read your last ${PAST_REVIEWS_DEFAULT} merged PRs and pick up the rules your reviewers keep repeating? It uses your agent's tokens.`] : []),
  ].join('\n');
}

/** A study worker's task: learn the rules a repo's reviewers repeat, from its last merged PRs. */
export function prStudyTask(prs: number): string {
  return [
    `Learn the review rules of this repo from its last ${prs} merged pull requests, and save them to Office Memory. Change nothing in the repo.`,
    '',
    '1. Call `recall` first to see the lessons already saved. Never save one that repeats them.',
    `2. Read the PRs with \`read_past_reviews\` (limit ${prs}), page by page, passing the cursor each page gives you, until the last page.`,
    '3. Save a lesson with `remember` only for a rule that recurs across two or more PRs, or that a reviewer states as a rule for the repo. Skip comments about one change only. Pass the link of a comment that states it as `thread_url`, so the lesson is credited to its reviewer.',
    `4. End with one line such as "Saved 9 lessons from ${prs} PRs (most from Maria: 5)", then link [Memory](office://settings/memory).`,
  ].join('\n');
}

/** A repo as a PR study sees it (issue #602). */
interface StudyRepo {
  name: string;
  path: string;
  /** owner/repo, or null when it is not on GitHub. */
  github: string | null;
  /** An account here can read its PRs. */
  readable: boolean;
  lessons: number;
}

function toStudyRepo(a: RepoGitHubAccounts, lessons: number): StudyRepo {
  return { name: a.name, path: a.path, github: a.github, readable: a.watcher?.access === true, lessons };
}

/** The once-only gate on offering a study of a GitHub repo, offered or run. */
function studyGate(github: string): string {
  return `pr_study:${github.toLowerCase()}`;
}

/** What Pam's runner is told about a study the office offered, so the chip's answer reaches the right repo. */
function studyNote(repo: StudyRepo): string {
  return `The PR study it offers is for ${repo.name} (${repo.path}). If the user takes it up, call hire_worker with study true and repo "${repo.path}".`;
}

/** How a hire relates to the worker who asked for it. */
interface HireOptions {
  /** A worker on the same ticket the new hire takes over from: not counted as already on it, and its desk is the new hire's. */
  replacing?: string;
  /** Runs once the worker is seated, including after a wait in the queue. */
  onHired?: (agent: Agent) => Promise<unknown> | void;
  /** Pam hired it: a bug report link in its task was pasted to her (issue #607). */
  fromPam?: boolean;
  /** Refuse with `full` rather than queue at the door: automation checks again before any later start. */
  noQueue?: boolean;
  /**
   * Make its worktree and branch now rather than once a plan is approved: a
   * Slack job's worker reproduces the bug in a checkout of its own before it
   * has a plan (issue #574). Only with a repo.
   */
  worktree?: boolean;
  /** Its plans start without a click, and Watch PR turns on for its PR: the job that hired it authorised the work. */
  autoStart?: boolean;
  /** A task of this goal (issue #72), whose approved plan authorised the work. */
  goalId?: number;
  /** A local branch its worktree starts from instead of the base, as a goal's next task in a repo builds on the one before. */
  startFrom?: string;
  /**
   * Asked as the hire goes, last just before its worker is briefed: false
   * withdraws it, so nobody is started, as for a goal paused, cancelled or
   * changed meanwhile. A hire that waited at the door is asked before it is seated too.
   */
  stillWanted?: () => boolean;
  /** A hire that waited at the door was dropped: why it could not be seated, or null when it was no longer wanted. */
  onDropped?: (why: string | null) => void;
}

/**
 * What a job's worker did that its thread should hear (issue #574): the
 * verdict on the bug, its plan, its PR, trouble on the PR, and the merge.
 * Sent to `onJob` for every worker; the Slack jobs keep the ones that are theirs.
 */
export type JobEvent =
  | { kind: 'verified'; agentId: string; ok: boolean; what: string }
  | { kind: 'plan'; agentId: string; plan: string }
  | { kind: 'pr'; agentId: string; prUrl: string }
  /** `approved`: a review approved the worktree's latest commit, so its PR may open. */
  | { kind: 'finished'; agentId: string; approved: boolean }
  | { kind: 'shot'; agentId: string }
  /** The PR watcher found trouble; `sent` says the worker was told, false once its fix attempts are used up. */
  | { kind: 'problems'; agentId: string; problems: PrProblem[]; sent: boolean }
  /** The auto-review sent the worker findings to fix. */
  | { kind: 'review'; agentId: string }
  /** The office merged the PR, a person did, or it waits for a person for `reason`. */
  | { kind: 'merge'; agentId: string; prUrl: string; merged: boolean; squash: boolean; reason: string };

/**
 * How Automatic QA and Auto-development (issue #418) reach into the workers
 * they hired. Workers nobody automated are never affected.
 */
export interface AutomationHooks {
  /** Its plan starts without a click: the repo's opt-in already authorised the work. */
  autoStarts(record: Agent): boolean;
  /** Hears what a worker said at the end of each turn. */
  onTurnEnd(record: Agent, text: string): void;
  /** False while its repo's automation is stopped, so a restart doesn't pick the work back up. */
  mayResume(record: Agent): boolean;
  /** A worker was fired or marked done: the work it held is let go at once. */
  onWorkerLeft(agentId: string, how: 'fired' | 'done'): void;
  /** Hears a reviewer's verdict. True when automation, not the worker, publishes that worker's work. */
  onReviewed(record: Agent, outcome: 'approved' | 'dismissed' | 'needs_user'): boolean;
  /** Why the worker's automated job waits on the user, while it does. */
  jobHold(agentId: string): string | null;
  /** Publish the PR on the user's say-so: now if approved, else once its review approves it. */
  publishNow(agentId: string): Promise<{ prUrl: string | null }>;
}

/** Whether two paths are the same folder, whatever the spelling: ~, a trailing slash, or a symlink such as /var. */
function samePath(a: string, b: string): boolean {
  const real = (p: string): string => {
    const path = resolvePath(expandPath(p));
    try {
      return realpathSync(path);
    } catch {
      return path;
    }
  };
  return real(a) === real(b);
}

/** A hire a worker asked Pam for with request_hire, kept until she makes it. */
interface HireAsk {
  fromId: string;
  fromName: string;
  /** The requester's repo when it asked, which a replacement must not land in again. */
  fromRepo: string | null;
  /** The requester's ticket, which the replacement takes over. Null for an Ask. */
  ticketKey: string | null;
  task: string;
  repo?: string;
  model?: string;
  effort?: string;
  reason?: string;
  wrongRepo: boolean;
}

/** A tool argument as trimmed text, or undefined when it is not text or is blank. */
function givenText(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v.trim() : undefined;
}

/** Where a capability is, for Pam: its Settings tab, or a feature used where it is. */
function whereIs(c: Capability): string {
  return c.tab ? `Settings → ${SETTINGS_TAB_NAMES[c.tab]}` : 'not in Settings';
}

/** What Pam reads for a worker's hire request. */
function hireAskNote(id: string, ask: HireAsk): string {
  return [
    `Hire request ${id}. Ask the user which repo to start in first, then call hire_worker with request_id "${id}" and their pick as repo; the request fills in the rest below, not the repo.`,
    `- Task: ${ask.task}`,
    ...(ask.ticketKey ? [`- Ticket: ${displayKey(ask.ticketKey)}, which the new worker takes over from ${ask.fromName}`] : []),
    `- Repo: ${ask.repo ?? '(not given)'}, a suggestion only. Ask the user which repo to start in before you hire.`,
    ...(ask.wrongRepo ? [`- ${ask.fromName} is in the wrong repo: ${ask.fromRepo ?? 'none'}`] : []),
    ...(ask.model ? [`- Model: ${ask.model}`] : []),
    ...(ask.effort ? [`- Effort: ${ask.effort}`] : []),
    ...(ask.reason ? [`- Reason: ${ask.reason}`] : []),
  ].join('\n');
}

/**
 * A worktree's uncommitted work, without the file the office itself writes
 * there for Cursor (writeMcpConfig), which is nobody's work to commit or merge.
 */
async function workInProgress(worktreePath: string): Promise<string[]> {
  return (await uncommittedWork(worktreePath).catch(() => [])).filter((f) => f !== '.cursor/mcp.json');
}

/** What a helper is told when it starts: who it helps and on what, its part, where it works, and how to talk and finish. */
function helperBrief(lead: Agent, helper: Agent, brief: string): string {
  const mode = helper.helperMode ?? 'consult';
  const what = {
    split: `${lead.name} split the work and you build one part of it, in parallel with ${lead.name}.`,
    verify: `${lead.name} wants you to check the work so far while they keep going.`,
    consult: `${lead.name} wants to talk an approach through with you.`,
  }[mode];
  const where = mode === 'split'
    ? [
      `You work in your own worktree, ${helper.worktreePath}, on the branch \`${helper.branch}\`, which starts from ${lead.name}'s commit ${helper.baseBranch?.slice(0, 7)}. ${lead.name} works on \`${lead.branch}\`.`,
      `- Change only the part you own. Agree on anything you share, such as types or an API's shape, with ${lead.name} first.`,
      `- Commit your work on your branch as you go. Never push, and never open a pull request: ${lead.name} merges your branch and opens the one PR.`,
      `- The worktrees share one repo, so ${lead.name}'s commits are yours to take with \`git merge ${lead.branch}\`.`,
    ]
    : [
      `You share ${lead.name}'s worktree, ${helper.worktreePath}. You are read-only: do not edit any files. ${mode === 'verify' ? 'You may run the tests, the app and its checks.' : ''}`.trim(),
    ];
  return [
    `You are ${helper.name}, a helper in The Agent Office. ${what}`,
    '',
    `**Lead:** ${lead.name} (ID ${lead.id})`,
    `**Ticket:** ${displayKey(lead.ticketKey)} - ${lead.ticketSummary}`,
    `**Mode:** ${mode}`,
    ...(helper.helperOwns ? [`**Your part:** ${helper.helperOwns}`] : []),
    '',
    `## What ${lead.name} asked`,
    '',
    brief,
    '',
    '## Where you work',
    '',
    ...where,
    '',
    '## How to work together',
    '',
    `- Talk with ${lead.name} through the office message_worker tool, as often as you need: questions, interfaces, what you changed. Their answers arrive as messages.`,
    `- Finish with one call to the office helper_done tool: a summary of what you did or found${mode === 'verify' ? ', with checks, one pass/fail line per thing you checked' : mode === 'split' ? ', once your part is committed' : ''}. You leave when that turn ends.`,
  ].join('\n');
}

/** hire_worker's fields, for Pam's tool. */
export const HIRE_WORKER_PROPERTIES: Record<string, object> = {
  task: { type: 'string', description: 'The work to hand to a new worker. Required when ticket_key is omitted.' },
  ticket_key: { type: 'string', description: 'The exact board ticket key, including its source prefix when present.' },
  repo: {
    type: 'string',
    description: 'Optional. The repo to work in: a local path, the name of a repo on this Mac, or owner/repo or a GitHub link, which is cloned when it is not here yet.',
  },
  name: { type: 'string', description: 'An optional name for the new worker.' },
  model: { type: 'string', description: 'Optional. The model, by value or label, such as opus or Opus. Leave out for the default.' },
  effort: { type: 'string', description: 'Optional. The effort level, such as medium or high. Leave out for the default.' },
  runner: { type: 'string', enum: [...RUNNER_CHOICES], description: 'Optional. The coding agent to run the worker on. Leave out for the one in Settings.' },
};

/** A goal's id, for Pam's goal tools. */
const GOAL_ID = { type: 'number', description: 'The mission\'s number, from propose_plan or goal_status' } as const;

/** propose_plan's and update_plan's fields (issue #72). */
function planProperties(maxTasks: number): Record<string, object> {
  return {
    title: { type: 'string', description: 'What the mission achieves, in a few words, such as "Dark mode"' },
    tasks: {
      type: 'array',
      description: `The tasks, in order, at most ${maxTasks}. Each is one worker's part in one repo. Tasks in the same repo run in this order, each building on the branch of the one before, and only the last in each repo opens a PR, which carries all their work there.`,
      items: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'The task in a few words' },
          repo: { type: 'string', description: 'A repo from list_repos, by name or path' },
          brief: { type: 'string', description: 'What its worker should do, as you would brief a worker hired for it' },
          after: { type: 'array', items: { type: 'number' }, description: 'The numbers (from 1) of tasks in other repos that must be finished before this one starts. Those before it in its own repo always are.' },
          size: { type: 'string', enum: ['S', 'M', 'L'], description: 'A rough size, shown on the plan card: S for an hour or so of work, M for an afternoon, L for a day or more' },
        },
        required: ['title', 'repo', 'brief', 'size'],
      },
    },
    new_repos: {
      type: 'array',
      description: "Repos to make for the mission, only when the user wants a new repo or none of list_repos fits. Name each as its tasks' repo. When the user approves the plan, the office makes it private on GitHub with only a README, and puts it on this Mac among the office's repos. Give the whole list again with update_plan.",
      items: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Its name on GitHub, such as sitekit-api' },
          owner: { type: 'string', description: 'A GitHub organisation to make it in, only when the user names one. Otherwise it is made under the account the office pushes as.' },
        },
        required: ['name'],
      },
    },
  };
}

/**
 * What Pam is told once the office has a goal, or the user asks for one (issue
 * #72), with the tools to match. Never before: an office that never uses goals
 * spends no tokens on them.
 */
export function pamGoalsBrief(maxTasks: number): string {
  return `As office manager, you run missions. Call them missions with the user, as the office does; your tools call them goals. When the user wants something bigger than one worker's task, plan it as a mission with propose_plan: a short list of tasks, at most ${maxTasks}, each one worker's part in one repo from list_repos, with a rough size (S, M or L). Tasks in the same repo run one after another in plan order, each building on the branch of the one before, with no PR of their own; the last one in each repo opens the mission's one PR there. Use after for tasks in other repos that must be finished first. When the user wants a new repo, or none of list_repos fits the work, list it in new_repos and name it as its tasks' repo: approving the plan makes it, private on GitHub, and its PR needs the user to merge it, as it has no checks yet. Keep the tasks few. The user approves the plan on its card in your chat, and the office then runs it by itself: it hires a worker for each task as soon as the tasks before it are finished, and merges each repo's PR that passes every guard rail. You never mark a task done or failed: the office sets every state from what happens. Read where missions stand with goal_status. The office notes blockers, failures and finished missions in your chat. To change a plan use update_plan, to hold one pause_goal and resume_goal, to stop one cancel_goal. Once the user has unblocked a task, start_ready_tasks starts what can go. When the office notes that a task's review stalled or stopped, retry it once with retry_task; if it gets stuck again, ask the user, who can Retry it or Count it as reviewed on the Missions tab.`;
}

/** The meta key set once the user has asked Pam about goals, so her goal tools stay hers. */
const PAM_GOALS_KEY = 'pam_goals';
/**
 * A message to Pam that asks for a goal: names one, or work bigger than one
 * ticket: in several parts, tasks, workers, PRs or repos, split up, on both
 * the backend and the frontend, or an epic. Kept to that, as a match gives
 * every later chat of hers the goal part of her brief.
 */
export const ASKS_FOR_GOAL = new RegExp(
  [
    'goals?',
    'missions?',
    'multi-?(?:task|part|step|repo|ticket)',
    '(?:several|multiple|many|a few|two|three|four|five|six) (?:tasks|tickets|workers|PRs|parts|steps|repos)',
    '(?:more|bigger) than one (?:ticket|task|worker|PR)',
    '(?:split|break) (?:it|this|that|the work)(?: \\w+)? (?:up|down|into)',
    '(?:back-?end|server|api) and (?:front-?end|ui|client|web)',
    '(?:front-?end|ui|client|web) and (?:back-?end|server|api)',
    'across (?:repos|several repos|the stack|services)',
    'epic',
  ].map((p) => `\\b${p}\\b`).join('|'),
  'i',
);
/** The meta key holding the chat Pam was last told pamGoalsBrief in. */
const PAM_GOALS_CHAT_KEY = 'pam_goals_chat';

interface LiveAgent {
  record: Agent;
  runner: AgentRunner;
  /**
   * Messages typed while a turn was in flight, with the Slack channels each
   * picked, and what the user typed, which goes into the chat only once it is sent:
   * none for the office's and teammates' messages, already in the chat and
   * with no Send now.
   */
  queued: Array<{ text: string; files: PromptFile[]; channels?: SlackChannel[]; waiting?: WaitingMessage; replyTo?: string }>;
  /**
   * The Slack channels the owner picked in the message that started this
   * turn, the only ones post_to_slack may post in (issue #564). None for a
   * turn the office started itself.
   */
  turnChannels?: SlackChannel[];
  /** Last tool chip written, so a repeated call does not repeat the line. */
  lastTool: string | null;
  /**
   * Requests the agent is blocked on, oldest first. Only the first is in
   * front of the user. Parallel tool calls ask at the same moment and the CLI
   * waits for every answer, so one replacing another hangs the turn on a
   * request nobody can see.
   */
  pending: PermissionRequest[];
  question: QuestionRequest | null;
  /** The `${env:}` names its last check_api run or preview_type had no value for, which the chat asks the user to save. In memory only. */
  missingSecrets?: string[];
  /** Set by a check_api run or preview_type this turn that found names missing, so only that turn's end raises the hand. */
  asksForSecrets?: boolean;
  /** Every `${env:}` value check_api or preview_type filled in for it, so an error that echoes one has it removed exactly. In memory only. */
  filledSecrets?: Set<string>;
  /** Which tool asked for missingSecrets, to say what to run again once they are saved. */
  secretsFor?: 'check_api' | 'preview_type';
  /** Every value preview_type filled in for it, masked in all it reads from Preview from then on. In memory only. */
  typedSecrets?: Set<string>;
  /** The snapshot of its page its refs are from (issue #640). */
  pageVersion?: string;
  pageUrl?: string;
  /** The tab its last step in Preview ended on, and its last picture of a tab there and its size in pixels, for a click by position (issue #745). In memory only. */
  pageTab?: number;
  pageShot?: { tab: number; width: number; height: number };
  /** The sites off its app the user has let it click, type and go to in Preview (issue #693). In memory only, and never a session approval. */
  pageOrigins?: Set<string>;
  /** Whether it has used its page in Preview since the office started, for the admin's count of drive sessions. */
  drovePage?: boolean;
  /** The next messages its last reply offered as buttons. Kept in memory only: a hint, not worth a restart. */
  suggestions?: string[];
  /**
   * What the user said "Yes, this session" to, key to label. In memory only, so
   * firing the worker, its finishing or a restart forgets it, and no other
   * worker is covered by it.
   */
  sessionGrants?: Map<string, string>;
  /** Pam only: what the office said in her chat for her, told with the user's next message, as it is not in her session. */
  pamNote?: string | null;
  /** Pam only: whether her session's tool list had the goal tools (issue #72), read when her session listed them. */
  goalTools?: boolean;
  /** A PR study: it has read the last page of its PRs, and whether its end was reported. */
  studyRead?: boolean;
  studyReported?: boolean;
  /** A replay of its bug report showed the bug, so a passing one later is the fix (issue #607). In memory only. */
  reportReproduced?: boolean;
  /** It has replayed its bug report once, which gave the reproduce step's verdict. */
  reportReplayed?: boolean;
  /** A Slack bug job's worker: what replay_steps showed this turn, its verdict when it writes no VERIFIED: line. */
  replayVerdict?: { ok: boolean; what: string } | null;
  /** Its issue report is locked and the user hasn't entered the password yet (issue #687). In memory only. */
  reportLocked?: boolean;
  /** Pam only: the report the reporter just made, which she asked about with Yes and No (issue #699). In memory only. */
  reportOffer?: ReportLink | null;
  lastEventAt: number;
  /** Accumulates the current turn so a question or PR URL can be spotted. */
  turnText: string;
  /**
   * A step started since the last text, so the next text starts a new
   * paragraph. Without it the CLI glues the two together, and a
   * `START_WORK:` after a command is no longer at the start of a line.
   */
  stepSinceText?: boolean;
  /** Streamed lines batched to keep the socket from thrashing. */
  streamBatch: string[];
  streamTimer: NodeJS.Timeout | null;
  /** Rate limiting: timestamps of inter-worker messages sent. */
  interWorkerMessages: number[];
  /** What changed about its repos, told to the agent at the front of the next message. */
  reposNote?: string | null;
  /** Its request_repo_switch, until the user approves or declines it. */
  repoSwitch?: RepoSwitch | null;
  /** Why an edit was refused for want of a worktree, told at the front of the next message. */
  worktreeNote?: string | null;
  /** The note was sent on its own when a turn ended; the next one waits for the user's message. */
  refusalExplained?: boolean;
  /** A reviewer's final decision, acted on once its turn ends rather than in the middle of it. */
  reviewOutcome?: 'approved' | 'needs_user';
  /** A helper reported back with helper_done, so it leaves once its turn ends. */
  helperDone?: boolean;
  replyTo?: string | null;
  owesReply?: Set<string>;
  /** A helper: every message it and its lead have sent each other. In memory only. */
  helperMessages?: number;
  /** A helper: how many messages the pair may reach before the user is asked; the cap, raised by each Allow more. */
  helperAllowance?: number;
  /** A helper: the lasting ask its lead has up about the cap, so it is not raised twice. */
  capAsk?: string;
  /** It went to `error` while fixing its reviewer's findings, so Retry goes back to fixing them. */
  failedFixing?: boolean;
  /** The PR the watcher saw merged, so later turns leave it at `pr_merged` rather than back at `review`. */
  mergedPrUrl?: string | null;
  /** What auto-merge last decided on: the PR, its head commit, what the poll saw and the switch, so the same state is judged once (issue #574). */
  mergeJudged?: string;
  /** The commit a review just approved is being read (issue #654): Auto-merge waits for it rather than asking for another review. */
  notingApproval?: boolean;
  /** The commit its reviewer was last asked to look at (issue #654): an approval counts only for that one. */
  reviewSha?: string;
  /** A bug job's worker was asked once for its verdict, after a turn that gave none (issue #574). */
  verdictAsked?: boolean;
  /** A restart cut it off while fixing its reviewer's findings, so resume() goes back to fixing them. */
  restartedFixing?: boolean;
  /** What it was doing when it raised its hand, so an answer puts it back to reviewing or fixing rather than working. */
  askedWhile?: 'reviewing' | 'fixing_findings';
  /** Stop is cancelling its turn, so the turn_end that brings is not the worker finishing. */
  cancelling?: boolean;
  /** Claude ended this turn with a tool still open and was asked to carry on (#863): once, so the same failure again shows the error. */
  carriedOn?: boolean;
  /** Stop and send owns the next turn, so messages typed meanwhile wait for it rather than start one. */
  holdingQueue?: boolean;
  /** The last Send now, which the next waits for: two at once would each stop the turn and start one. */
  sendingNow?: Promise<void>;
  /** The turn in flight, from the status going mid-turn until the turn ends. */
  run?: { id: string; startedAt: string } | null;
  /**
   * The runner Stop and retry is replacing, until the retry's prompt has been
   * accepted. Nothing it reports counts, and no second retry starts meanwhile.
   */
  retiring?: AgentRunner | null;
  /** What it is thinking: the thought in progress, or the last one until a step starts or the turn ends. */
  thought?: string;
  /** The last event was a thought, so the next one carries on the same thought rather than starting another. */
  thinking?: boolean;
  thoughtSentAt?: number;
  thoughtTimer?: NodeJS.Timeout | null;
  /** A context report waiting to be sent on, and when the last one was. */
  contextTimer?: NodeJS.Timeout | null;
  contextSentAt?: number;
  /** The turn in flight is the office compacting its context: by the session's command, or asking for a checkpoint. */
  compacting?: 'command' | 'checkpoint' | null;
  /** Already compacted on this crossing of the percent; cleared once the context is back under it. */
  compacted?: boolean;
  /** Checks a working worker for commands running behind its silence, while it works. */
  lookTimer?: NodeJS.Timeout | null;
  stallTimer?: NodeJS.Timeout | null;
  stallShown?: boolean;
  looking?: boolean;
  /** What the last check found running. */
  commands?: BackgroundCommand[];
  /** Checks a working worker's CLI for having stopped, while it works. */
  stuckTimer?: NodeJS.Timeout | null;
  checkingStuck?: boolean;
  /** When its CLI first did not answer a check, since it last answered or was heard from. */
  noAnswerSince?: number | null;
  /** What those checks found wrong, until it is heard from or the turn ends. */
  looksStuck?: LooksStuck | null;
  /** Why GitHub wouldn't let the office check its PR is its own, until it does or a new PR is linked. */
  prCheckError?: string | null;
  /** The old agent writing its handoff after a switch, which a message or Resume waits for. */
  handoff?: Promise<void> | null;
  /** The session warmCommands() is starting, which anything else that starts one waits for. */
  warming?: Promise<void> | null;
  /**
   * Set while wake() starts a session, so a message meanwhile is queued
   * rather than starting a second. Resolves once wake() has written what woke
   * the worker, which a later message waits for to show below it.
   */
  waking?: Promise<void> | null;
  /** A retitle is in flight, so a second one does not start beside it. */
  retitling?: boolean;
  /**
   * How many messages the user has typed to it since it was seated. Not counted
   * from the transcript, where the office writes permission answers as his too.
   */
  typed?: number;
  /** How many of the user's messages the last retitle had seen, so one count is retitled once. */
  retitledAt?: number;
  closing?: boolean;
}

export class AgentManager {
  private readonly live = new Map<string, LiveAgent>();
  private readonly toldIdentity = new Map<number, string>();
  /** Numbers the messages that wait above the input, which have no chat id until they are sent. */
  private waitingIds = 0;
  private readonly hireQueue: Array<HireRequest & Pick<HireOptions, 'onHired' | 'fromPam' | 'goalId' | 'stillWanted' | 'onDropped'>> = [];
  /** Reviewers waiting for a slot, oldest first. */
  private readonly reviewerQueue: Array<{ workerId: string; workerName: string; queuedAt: string }> = [];
  /** Guards the whole hire path, which races on desks and worktrees. */
  private hiring: Promise<unknown> = Promise.resolve();
  /** Hires from the queue under way, which shutdown waits for along with `hiring`. */
  private readonly queueHires = new Set<Promise<void>>();
  /** One adoption at a time: polls that land together would each seat the same worktree. */
  private adopting: Promise<void> = Promise.resolve();
  /** Set once the office is closing, so late work does not seat anyone. */
  private closing = false;
  /** Workers the last restore found mid-turn, for resumeCrashed() to pick back up. */
  private interrupted: string[] = [];
  modelMenu: ModelMenu = CLAUDE_MODEL_MENU;
  /** Each agent's models, from its last check while on. */
  private menus = new Map<RunnerChoice, ModelMenu>();
  onCliChecked: ((mode: RunnerChoice, result: CliCheck) => void) | null = null;
  /** The last check of each agent, so a hire can wait on one still running. */
  private readonly cliChecks = new Map<RunnerChoice, Promise<CliCheck>>();
  /** Each CLI's version from its last check, sent with a worker's error. */
  private readonly cliVersions = new Map<RunnerChoice, string>();
  /** Standing approvals. The office's, so every worker shares them. */
  private grants: Grant[];
  /** The user's own MCP servers, started for the workers they are on for. */
  private readonly userMcp = new UserMcpPool();
  /** Counts the workers' uses of the Toolkit's skills, agents and servers, on this Mac only. */
  private readonly toolkit: ToolkitUsage;
  /** The Figma accounts the user added, and which repo uses which. */
  private readonly figma = new FigmaAccounts();
  /** Requests the office raised itself, by request id: a call to an Ask first server, or a lead's helper at its message cap. */
  private readonly officeAsks = new Map<string, (allow: boolean) => void>();
  /**
   * Office requests that are not a turn's, so the turn ending or Stop leaves
   * them up until the user answers: a helper pair at its message cap.
   */
  private readonly lastingAsks = new Set<string>();
  /** Hire requests workers sent Pam with request_hire, by id, until she hires for one. */
  private readonly hireRequests = new Map<string, HireAsk>();
  /** Watches the PRs the user turned watching on for, for failures, conflicts, and review comments. */
  private prWatcher: PrWatcher | null = null;
  /**
   * With PR watching off, goal workers' PRs are still watched, only to see
   * them merge, so a PR merged by hand carries its goal on (issue #72). It
   * tells no worker of checks or comments, and merges nothing.
   */
  private goalMergeWatcher: PrWatcher | null = null;
  /** Automatic QA and Auto-development; set by the server once it is built. */
  automation: AutomationHooks | null = null;
  /** Slack, for post_to_slack; set once it is built. */
  private slack: Pick<SlackService, 'channels' | 'publicText' | 'say'> | null = null;
  /** Hears what a job's worker did, for the Slack thread it came from (issue #574); set once Slack is built. */
  onJob: ((event: JobEvent) => void) | null = null;
  /** Each repo's GitHub, for PR studies (issue #602): its API, and which repos an account here can read. Set once it is built. */
  private github: { api: GitHubApi; accounts: () => Promise<RepoGitHubAccounts[]> } | null = null;
  /** The goals Pam plans and the office runs (issue #72). */
  readonly goals: GoalRunner;
  /** GitHub as a goal's new repos need it: gh's sign-in, by default. */
  repoMaker: RepoMaker = ghRepoMaker;
  /** A goal's new repos being made as it is approved, so a second click waits on the first rather than making them twice. */
  private readonly makingRepos = new Map<number, Promise<void>>();

  constructor(
    private readonly cfg: Config,
    private readonly repos: Repositories,
    private readonly sources: WorkSources,
    private readonly bus: EventBus,
    private readonly game: Game,
  ) {
    this.grants = repos.listGrants();
    this.toolkit = new ToolkitUsage(repos, bus, () => cfg.personas);
    this.goals = new GoalRunner(repos, bus, {
      hire: async (goal, task, queued) => {
        // It builds on the branch of the task before it in its repo. Its own work is the diff from there, but the
        // last task's PR is against the base, as it carries all of the goal's work in the repo.
        const from = this.goals.branchBefore(goal, task);
        const base = from && !lastInRepo(goal, task) ? { baseBranch: from } : {};
        try {
          return await this.hire({ task: taskBrief(goal, task), repo: task.repo, ...base }, { fromPam: true, goalId: goal.id, ...(from ? { startFrom: from } : {}), ...queued });
        } catch (err) {
          if (err instanceof HireError && (err.reason === 'queued' || err.reason === 'withdrawn')) return err.reason;
          throw err;
        }
      },
      unqueue: (goalId) => this.unqueueGoal(goalId),
      release: (id) => {
        if (!this.live.has(id)) return;
        void this.fire(id, { removeWorktree: true }).catch((err: Error) => console.warn(`[goals] Could not let ${id} go: ${err.message}`));
      },
      worker: (id) => {
        const l = this.live.get(id);
        return l ? this.view(l) : null;
      },
      tellPam: (text) => this.tellPamAboutGoals(text),
      resume: (id) => this.resume(id),
      recheckPr: (id) => this.recheckPr(id),
      retryReview: (id) => this.retryReview(id),
      passReview: (id) => this.passReview(id),
    }, () => cfg.goals);
  }

  attachSlack(slack: Pick<SlackService, 'channels' | 'publicText' | 'say'>): void {
    this.slack = slack;
  }

  attachGitHub(github: { api: GitHubApi; accounts: () => Promise<RepoGitHubAccounts[]> }): void {
    this.github = github;
  }

  /**
   * Initializes PR watching with a GitHub API. Call this after the GitHub
   * source is authenticated, to watch the PRs the user turned watching on for.
   */
  initPrWatcher(api: GitHubApi): void {
    if (!this.cfg.prWatch.enabled) return this.initGoalMergeWatcher(api);
    if (this.prWatcher) return;
    const config = this.cfg.prWatch;
    this.prWatcher = new PrWatcher(config, api, {
      load: (prUrl) => this.repos.getPrWatch(prUrl),
      save: (prUrl, json) => this.repos.savePrWatch(prUrl, json),
      drop: (prUrl) => this.repos.deletePrWatch(prUrl),
    });
    this.prWatcher.onEvent((event) => void this.handlePrEvent(event));
    this.prWatcher.onPoll((report) => this.onPrPoll(report));
    this.prWatcher.start();

    // Only a worker at a desk that owns its PR is watched. An Ask worker or a
    // reviewer may have linked the same PR, and would drop the watch on its
    // first poll, so it never takes one.
    const owners = [...this.live.values()].map((l) => l.record).filter(ownsPr);
    for (const record of owners) {
      if (!record.prWatch?.on || this.prWatcher.watch(record.id, record.name, record.prUrl!, record.branch)) continue;
      // Another worker's watch has the same PR, so this one's switch has nothing behind it.
      record.prWatch = offPrWatch();
      this.repos.updateAgent(record.id, { prWatchOn: false });
    }
    // What was reported on an owner's PR is kept while watching is off, so
    // turning it back on doesn't repeat it. Any other saved watch is for a PR
    // nobody is left to fix.
    this.repos.keepPrWatches(owners.map((r) => r.prUrl!));
    // PRs saved before ownership was recorded are checked now, so their workers keep View PR.
    for (const l of this.live.values()) if (ownsPr(l.record) && !l.record.prOwned) void this.confirmPrOwner(l, l.record.prUrl!);
  }

  /** The watcher that sees goal PRs merge while PR watching is off, with every goal worker's PR already up (issue #72). */
  private initGoalMergeWatcher(api: GitHubApi): void {
    if (this.goalMergeWatcher) return;
    const nothing = { failedChecks: false, conflicts: false, reviewComments: false };
    // On for itself alone: the office's own PR watching stays off. It reads each PR itself, and nothing else.
    this.goalMergeWatcher = new PrWatcher({ ...this.cfg.prWatch, enabled: true, mergeOnly: true, triggers: nothing }, api, {
      load: (prUrl) => this.repos.getPrWatch(prUrl),
      save: (prUrl, json) => this.repos.savePrWatch(prUrl, json),
      drop: (prUrl) => this.repos.deletePrWatch(prUrl),
    });
    // A merge or a close, and nothing else.
    this.goalMergeWatcher.onEvent((event) => {
      if (!('problems' in event)) void this.handlePrEvent(event);
    });
    this.goalMergeWatcher.start();
    for (const l of this.live.values()) this.watchGoalMerge(l);
  }

  /** Watches a goal worker's own PR to see it merge, while PR watching is off. */
  private watchGoalMerge(l: LiveAgent): void {
    const { record } = l;
    if (!this.goalMergeWatcher || record.goalId == null || !ownsPr(record)) return;
    if (this.goalMergeWatcher.watch(record.id, record.name, record.prUrl!, record.branch)) this.goalMergeWatcher.checkNow(record.prUrl!);
  }

  /**
   * Turns watching a worker's PR on or off, from its chat panel. Only a
   * worker's own PR can be watched. Turning it on checks the PR straight
   * away, then every `prWatch.pollSeconds`.
   */
  async setPrWatch(agentId: string, on: boolean): Promise<Agent> {
    const l = this.need(agentId);
    this.refuseIfClosing(l);
    // The worker may have moved to another branch for this PR since it was hired.
    if (on && l.record.prUrl) {
      await this.refreshBranch(l, l.record.prUrl);
      // Mark done or Fire may have come in while git and GitHub answered.
      if (this.live.get(agentId) !== l) throw this.notSeated(agentId);
      this.refuseIfClosing(l);
    }
    const { record } = l;
    if (on && !ownsPr(record)) throw new HireError(`${record.name} has no PR of their own to watch.`);
    // A PR linked in a reply may be someone else's: refused here rather than
    // turned on and dropped by its first poll.
    if (on && !record.prOwned) {
      const prUrl = record.prUrl!;
      if (!this.prWatcher) throw new HireError(`PR watching is turned off for this office, so ${prName(prUrl)} can't be watched.`);
      // The switch is how the user checks again, so every account is tried afresh.
      const { branch: head, why } = await this.prWatcher.prHead(prUrl, { fresh: true });
      if (this.live.get(agentId) !== l) throw this.notSeated(agentId);
      this.refuseIfClosing(l);
      if (record.prUrl !== prUrl) throw new HireError(`${record.name}'s PR changed while it was being checked. Try again.`);
      if (head === null && why === null) throw new HireError(`GitHub didn't answer about ${prName(prUrl)}. Try again in a moment.`);
      this.setPrCheckError(l, why);
      if (why !== null) throw new HireError(`Couldn't check ${prName(prUrl)} on GitHub: ${why}`);
      if (head !== record.branch) throw new HireError(`${prName(prUrl)} isn't on ${record.name}'s branch, so it can't be watched.`);
      this.setPrOwned(l, true);
    }
    // One watch per PR, so findings go to one worker. Another worker's stays theirs.
    const holder = on && record.prUrl ? this.prWatcher?.watcherOf(record.prUrl) : null;
    if (holder && holder !== record.id) {
      throw new HireError(`${prName(record.prUrl!)} is already watched for ${this.live.get(holder)?.record.name ?? 'another worker'}.`);
    }
    // Set before checkNow(), whose report of the check starting needs it on.
    record.prWatch = on ? { ...offPrWatch(), ...record.prWatch, on } : offPrWatch();
    this.repos.updateAgent(agentId, { prWatchOn: on });
    if (record.prUrl) {
      if (on) {
        this.prWatcher?.watch(record.id, record.name, record.prUrl, record.branch);
        this.prWatcher?.checkNow(record.prUrl);
      } else {
        this.prWatcher?.unwatch(record.prUrl, record.id);
      }
    }
    const view = this.view(l);
    this.bus.emit({ type: 'agent.updated', agent: view });
    return view;
  }

  /**
   * Takes up the branch now checked out in a worker's worktree when it is the
   * PR's, as when a worker opened its PR from a new branch. A checkout passing
   * through some other branch doesn't stick, since Mark done goes by it. Not
   * for a worker with no branch of its own, a reviewer (who shares the
   * worker's worktree) or Pam, nor when git or GitHub can't say. Never throws.
   */
  private async refreshBranch(l: LiveAgent, prUrl: string): Promise<void> {
    const { record } = l;
    if (!this.prWatcher || !record.branch || !record.worktreePath || record.reviewingId || record.builtInPam) return;
    try {
      const branch = await currentBranch(record.worktreePath);
      if (!branch || branch === record.branch) return;
      if ((await this.prWatcher.headBranch(prUrl)) !== branch || this.live.get(record.id) !== l) return;
      record.branch = branch;
      this.repos.updateAgent(record.id, { branch });
      this.bus.emit({ type: 'agent.updated', agent: this.view(l) });
    } catch (err) {
      console.warn(`[agents] Could not take up ${record.name}'s branch: ${(err as Error).message}`);
    }
  }

  /**
   * Records whether a worker's PR is its own, as the PR watcher decides it: the
   * PR's head is the worker's branch. A link in a reply or on the ticket is
   * not proof. Only ever turns it on; a new link starts it off (see
   * onTurnEnd). Never throws.
   */
  private async confirmPrOwner(l: LiveAgent, prUrl: string): Promise<void> {
    const { record } = l;
    if (!this.prWatcher || !ownsPr(record) || record.prUrl !== prUrl) return;
    const { branch, why } = await this.prWatcher.prHead(prUrl);
    if (this.live.get(record.id) !== l || record.prUrl !== prUrl) return;
    // Why GitHub said no is shown beside Watch PR, whose switch checks again. No answer says nothing new, so leaves it be.
    if (branch !== null || why !== null) this.setPrCheckError(l, why);
    if (branch === record.branch) this.setPrOwned(l, true);
  }

  private setPrCheckError(l: LiveAgent, why: string | null): void {
    if ((l.prCheckError ?? null) === why) return;
    l.prCheckError = why;
    this.bus.emit({ type: 'agent.updated', agent: this.view(l) });
  }

  private setPrOwned(l: LiveAgent, owned: boolean): void {
    if (!!l.record.prOwned === owned) return;
    l.record.prOwned = owned;
    this.repos.updateAgent(l.record.id, { prOwned: owned });
    this.bus.emit({ type: 'agent.updated', agent: this.view(l) });
  }

  /**
   * Moves a watching worker's watch onto the PR it just linked. The old PR's
   * last result goes, and a PR another worker's watch holds turns the switch
   * off rather than leaving it on with nothing behind it.
   */
  private followPr(l: LiveAgent, prUrl: string): void {
    const { record } = l;
    const ours = !this.prWatcher || this.prWatcher.watch(record.id, record.name, prUrl, record.branch);
    record.prWatch = ours ? { ...offPrWatch(), on: true } : offPrWatch();
    this.repos.updateAgent(record.id, { prWatchOn: ours });
    if (!ours) {
      const holder = this.live.get(this.prWatcher!.watcherOf(prUrl) ?? '')?.record.name ?? 'another worker';
      this.bus.toast(`${prName(prUrl)} is already watched for ${holder}, so ${record.name}'s isn't.`, 'info', record.id);
    }
    // Sent here, since a worker with a reviewer keeps its status and nothing else would.
    this.bus.emit({ type: 'agent.updated', agent: this.view(l) });
    if (ours) this.prWatcher?.checkNow(prUrl);
  }

  /** Stops watching a worker's PR as it leaves its desk, so a rehire starts with watching off. */
  private stopPrWatch(record: Agent): void {
    if (record.prUrl) this.prWatcher?.unwatch(record.prUrl, record.id);
    if (record.prUrl) this.goalMergeWatcher?.unwatch(record.prUrl, record.id);
    record.prWatch = offPrWatch();
    this.repos.updateAgent(record.id, { prWatchOn: false });
  }

  /** Shows a poll of a worker's PR in its chat panel: checking while it runs, then what it found. */
  private onPrPoll(report: PrPollReport): void {
    const l = this.live.get(report.agentId);
    const watch = l?.record.prWatch;
    if (!l || !watch?.on || l.record.prUrl !== report.prUrl) return;
    if (report.phase === 'start') {
      l.record.prWatch = { ...watch, checking: true };
    } else if (report.result.kind === 'dropped') {
      // Nothing left to watch: the PR is closed, gone, or not on the worker's branch.
      const { reason } = report.result;
      l.record.prWatch = offPrWatch();
      this.repos.updateAgent(l.record.id, { prWatchOn: false });
      const pr = prName(report.prUrl);
      if (reason === 'not_own') this.bus.toast(`${pr} isn't on ${l.record.name}'s branch, so it isn't watched.`, 'info', l.record.id);
      else if (reason === 'not_found') this.bus.toast(`${pr} couldn't be found on GitHub, so it isn't watched.`, 'info', l.record.id);
    } else {
      const { result } = report;
      // Failed checks in a row; a good check starts the count again.
      const failures = result.kind === 'error' ? (watch.lastResult?.kind === 'error' ? watch.lastResult.failures : 0) + 1 : 0;
      l.record.prWatch = {
        on: true,
        checking: false,
        lastCheckedAt: new Date().toISOString(),
        lastResult: result.kind === 'found' ? { kind: 'found', what: listPhrases(result.problems.map(problemNoun)) }
          : result.kind === 'error' ? { kind: 'error', message: result.message, failures }
          : { kind: result.kind },
      };
      // Once per run of failures, as the check keeps going on its own.
      if (result.kind === 'error' && failures === PR_WATCH_FAILING) {
        const minutes = Math.round(this.cfg.prWatch.pollSeconds / 60);
        const every = minutes >= 1 ? `${minutes} min` : `${this.cfg.prWatch.pollSeconds} s`;
        this.bus.toast(`Watch PR for ${l.record.name} keeps failing: ${result.message.replace(/\.$/, '')}. Still retrying every ${every}.`, 'info', l.record.id);
      }
      if (result.kind === 'clear') void this.maybeMerge(l, report.prUrl, result.ready);
    }
    this.bus.emit({ type: 'agent.updated', agent: this.view(l) });
  }

  /**
   * Squash-merges a worker's watched PR once every guard rail holds (issue
   * #574): the worker at rest with its PR up, checks green and none pending,
   * GitHub calling it mergeable, still aimed at the base branch, no review
   * open from a person or the auto-review, and the repo's Auto-merge switch
   * on, or the PR a task of a running goal (issue #72). The same state is
   * judged once; every decision is logged with automation's others, and a
   * job's thread, or the goal's task, hears why a person is needed.
   */
  private async maybeMerge(l: LiveAgent, prUrl: string, ready: MergeReadiness): Promise<void> {
    const { record } = l;
    if (!this.prWatcher || !ownsPr(record) || !record.repoPath || record.prUrl !== prUrl) return;
    // Nothing to decide yet: the worker is still at it, a reviewer is, or GitHub is still working things out.
    if (record.status !== 'review' || record.reviewerId || l.notingApproval) return;
    if (ready.checks === 'pending' || ready.mergeable === null) return;
    // A failed check or a conflict is the worker's to fix, and the watcher has told it: wait for its next push.
    // A goal's task shows that it waits on the fix, and Pam hears of it once (issue #72).
    if (ready.checks === 'failed' || ready.mergeable === false) {
      if (this.goals.autoMerges(record)) this.goals.mergeRefused(record, ready.checks === 'failed' ? 'A check failed, so it waits for a fix.' : `It conflicts with ${ready.base}, so it waits for a fix.`);
      return;
    }
    // The goal's approval turns it on for that goal's own PRs alone, with the repo's switch off.
    const goal = this.goals.autoMerges(record);
    const on = repoAutomation(this.cfg, record.repoPath).autoMerge || goal;
    // Judged again whenever anything it goes by changes: a new commit, a review, or the switch turned on.
    const judged = [prUrl, ready.sha, ready.checks, ready.base, ready.changesRequested, ready.openComments, record.approvedSha, on].join('|');
    if (l.mergeJudged === judged) return;
    l.mergeJudged = judged;
    // A repo nobody turned Auto-merge on for has nothing to log, unless a Slack job is waiting to hear.
    if (!on && !record.autoStart) return;

    const blockers: string[] = [];
    if (ready.checks === 'none') blockers.push('the PR has no checks');
    if (record.baseBranch && ready.base !== record.baseBranch) blockers.push(`it targets ${ready.base}, not ${record.baseBranch}`);
    if (ready.changesRequested) blockers.push('a person requested changes');
    else if (ready.openComments) blockers.push(ready.openComments === 1 ? 'a review comment is open' : `${ready.openComments} review comments are open`);

    // With the switch on, the office's own bar too (issue #654): a review that
    // approved this very commit, and low risk under the repo's approval policy.
    let risk: Risk | null = null;
    if (on && !blockers.length) {
      if (record.approvedSha !== ready.sha) {
        // A review reads the worktree, so it only covers the PR when the two are the same commit.
        if ((await this.worktreeHead(record)) !== ready.sha) blockers.push("the PR is not at the worker's latest commit");
        else if (await this.askForMergeReview(l, prUrl, ready.sha)) return;
        else blockers.push(record.approvedSha ? 'a commit was pushed since the review approved it' : 'no review has approved it');
        if (this.live.get(record.id) !== l || record.prUrl !== prUrl) return;
      } else {
        risk = await this.prRisk(record, ready.sha).catch((err: Error) => {
          console.warn(`[agents] Could not judge the risk of ${prUrl}: ${err.message}`);
          return { level: 'high' as const, reasons: ['its approval policy or changed files could not be read'] };
        });
        if (this.live.get(record.id) !== l || record.prUrl !== prUrl) return;
        if (risk.level !== 'low') blockers.push(...risk.reasons);
      }
    }

    const tell = (merged: boolean, squash: boolean, reason: string) => this.onJob?.({ kind: 'merge', agentId: record.id, prUrl, merged, squash, reason });
    if (blockers.length) {
      const reason = `${ready.checks === 'green' ? 'Checks passed, but a person needs to merge' : 'A person needs to merge'}: ${listPhrases(blockers)}.`;
      this.repos.automation.recordDecision({ repo: record.repoPath, flow: 'merge', action: 'merge', subject: prUrl, allowed: false, reason });
      tell(false, false, reason);
      if (goal) this.goals.mergeRefused(record, reason);
      if (on) void this.notePr(prUrl, 'auto-merge', `**Auto-merge:** ${reason}`);
      return;
    }
    // The goal may have been paused or cancelled, or the task skipped, while the checks above ran: only what holds now counts.
    const stillGoal = goal && this.goals.autoMerges(record);
    if (goal && !stillGoal) {
      // Judged again once it runs again, as nothing else it goes by changed.
      l.mergeJudged = undefined;
      if (!repoAutomation(this.cfg, record.repoPath).autoMerge) return;
    }
    const decision = decide(this.cfg, this.repos.automation, record.repoPath, 'merge', 'merge', prUrl, { goal: stillGoal });
    if (!decision.ok) {
      tell(false, false, decision.reason);
      if (stillGoal) this.goals.mergeRefused(record, decision.reason);
      return;
    }
    const why = `Auto-merged by The Agent Office. ${risk ? `Low risk under ${POLICY_FILE}: ${risk.reasons.join('; ')}. ` : ''}CI is green, and a review approved ${ready.sha.slice(0, 7)}.`;
    const result = await this.prWatcher.merge(prUrl, ready.sha, why);
    if (this.live.get(record.id) !== l || record.prUrl !== prUrl) return;
    if (!result.merged) {
      // GitHub's own words stay on the Mac: they can name the account it works as.
      this.bus.toast(`${record.name}'s PR could not be merged: ${result.message}`, 'error', record.id, 'worker');
      tell(false, false, 'Checks passed, but GitHub would not merge it; a person needs to merge.');
      if (stillGoal) this.goals.mergeRefused(record, 'Checks passed, but GitHub would not merge it; a person needs to merge.');
      return;
    }
    l.mergedPrUrl = prUrl;
    this.setStatus(l, 'pr_merged', 'PR merged');
    this.bus.toast(`${record.name}'s PR was squash-merged.`, 'done', record.id);
    tell(true, true, 'Squash-merged.');
    // Logged as merged, apart from the decision to try, so the log counts what Auto-merge merged.
    this.repos.automation.recordDecision({ repo: record.repoPath, flow: 'merge', action: 'merge', subject: prUrl, allowed: true, reason: `Squash-merged. ${why}` });
    void this.notePr(prUrl, 'auto-merge', `**Auto-merged.** ${why}`);
  }

  /** Asks for a review of a PR Auto-merge is waiting on. True when one started or is queued; a queued one is said on the PR. */
  private async askForMergeReview(l: LiveAgent, prUrl: string, sha: string): Promise<boolean> {
    if (!this.cfg.agents.review.enabled) return false;
    try {
      const reviewer = await this.hireReviewer(l.record.id);
      if (!reviewer) void this.notePr(prUrl, 'auto-merge', `**Auto-merge:** waiting for a reviewer to look at ${sha.slice(0, 7)}.`);
      return true;
    } catch (err) {
      console.warn(`[agents] Auto-merge could not ask for a review of ${l.record.name}'s PR: ${(err as Error).message}`);
      return false;
    }
  }

  /**
   * How risky a worker's PR is under the repo's approval policy (issue #654),
   * read from the base branch so the PR can't loosen it. Only the repo knows
   * which of its paths are risky, so a repo with no policy needs a person for
   * every PR, and one that can't be read throws.
   */
  private async prRisk(record: Agent, sha: string): Promise<Risk> {
    const cwd = record.worktreePath;
    const base = `origin/${record.baseBranch}`;
    // The policy and the diff go by the base as it is now; a stale one is still better than none.
    await run('git', ['fetch', '--quiet', 'origin', `+refs/heads/${record.baseBranch}:refs/remotes/${base}`], { cwd, timeoutMs: 60_000 }).catch(() => undefined);
    // Only a base without the file means the repo has none; any other failure is thrown, and the PR needs a person.
    const own = await run('git', ['show', `${base}:${POLICY_FILE}`], { cwd, timeoutMs: 30_000 }).then(
      (r) => parsePolicy(r.stdout),
      (err: Error) => {
        if (/does not exist in|exists on disk, but not in/.test(err.message)) return null;
        throw err;
      },
    );
    if (!own) return { level: 'high', reasons: [`the repo has no ${POLICY_FILE} on ${record.baseBranch}`] };
    const { stdout } = await run('git', ['diff', '--numstat', '--no-renames', `${base}...${sha}`], { cwd, timeoutMs: 30_000 });
    const files = stdout.split('\n').filter(Boolean).map((line) => {
      const [added, removed, ...path] = line.split('\t');
      // A binary file shows "-" for both.
      return { path: path.join('\t'), lines: (Number(added) || 0) + (Number(removed) || 0) };
    });
    return assessRisk(own, files);
  }

  /** Puts the office's note on a worker's PR. A failure stays in the log, as the PR footer's does. */
  private async notePr(prUrl: string, key: string, body: string): Promise<void> {
    try {
      await this.prWatcher?.upsertNote(prUrl, key, body);
    } catch (err) {
      console.warn(`[agents] Could not post the ${key} note on ${prUrl}: ${(err as Error).message}`);
    }
  }

  /** Judges a worker's PR afresh on its next poll, now: Retry on a goal task whose merge was refused (issue #72). */
  private recheckPr(agentId: string): void {
    const l = this.live.get(agentId);
    if (!l?.record.prUrl) return;
    l.mergeJudged = undefined;
    this.prWatcher?.checkNow(l.record.prUrl);
  }

  /** The commit a worker's worktree is at, or null when it can't be read. */
  private async worktreeHead(record: Agent): Promise<string | null> {
    if (!record.worktreePath) return null;
    return run('git', ['rev-parse', 'HEAD'], { cwd: record.worktreePath, timeoutMs: 30_000 }).then((r) => r.stdout.trim(), () => null);
  }

  /**
   * Notes the commit a reviewer is about to look at, the only one its approval
   * can cover (issue #654). Read at once, with nothing able to run in between,
   * right before the reviewer hears: a commit made after it voids the approval.
   */
  private markReviewSha(worker: LiveAgent): void {
    worker.reviewSha = undefined;
    if (!worker.record.worktreePath) return;
    try {
      worker.reviewSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: worker.record.worktreePath, encoding: 'utf8', timeout: 10_000, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    } catch {
      // No commit to approve: the review's approval covers none.
    }
  }

  /**
   * Remembers the commit a review approved, the only one Auto-merge may merge
   * (issue #654): the one the reviewer was given, and only if the worktree is
   * still there. A commit made during the review gets a review of its own.
   */
  private async noteApproval(worker: LiveAgent): Promise<void> {
    worker.notingApproval = true;
    try {
      const head = await this.worktreeHead(worker.record);
      if (!head || head !== worker.reviewSha) {
        console.warn(`[agents] ${worker.record.name}'s work changed during its review, so the approval covers no commit.`);
        return;
      }
      worker.record.approvedSha = head;
      this.repos.updateAgent(worker.record.id, { approvedSha: head });
    } finally {
      worker.notingApproval = false;
    }
  }

  /** Stops the PR watcher, so `initPrWatcher` can start one for the next user. */
  stopPrWatcher(): void {
    this.prWatcher?.stop();
    this.prWatcher = null;
    this.goalMergeWatcher?.stop();
    this.goalMergeWatcher = null;
  }

  get limits(): Limits {
    return {
      maxConcurrentAgents: this.cfg.agents.maxConcurrent,
      deskCount: DESK_COUNT,
      maxConcurrentReviewers: this.cfg.agents.review.maxConcurrent,
      reviewEnabled: this.cfg.agents.review.enabled,
    };
  }

  /** How many reviewers are in the office. One waiting on a re-check still holds its slot. */
  private activeReviewerCount(): number {
    return [...this.live.values()].filter((l) => l.record.reviewingId).length;
  }

  /** The reviewer queue, for the snapshot. */
  reviewQueueView(): Array<{ workerId: string; workerName: string; queuedAt: string }> {
    return [...this.reviewerQueue];
  }

  /**
   * Hears a research worker's `TICKET_DRAFT:` hand-off; the Idea board sets
   * it. Called with the worker's id and the text after the marker.
   */
  onTicketDraft: ((agentId: string, raw: string) => void) | null = null;

  /** The settings Pam may read and change, by capability id; the HTTP server sets them, as its Settings routes save them too. */
  settings: Record<string, PamSetting> | null = null;

  /** A worker's app's latest calls in the Preview tab, newest first, or null when its app isn't running; the HTTP server sets it. */
  previewCalls: ((agentId: string) => readonly PreviewCall[] | null) | null = null;
  previewApps: ((agentId: string) => PreviewApps | null) | null = null;
  previewStart: ((agentId: string, choice: Partial<PreviewChoice>) => Promise<PreviewState | null>) | null = null;
  previewFresh: ((agentId: string, fresh: boolean) => void) | null = null;
  /** Opens any web page in a worker's Preview, with nothing run locally; the HTTP server sets it. */
  previewOpen: ((agentId: string, url: string) => PreviewState) | null = null;
  /** Runs a pull request from a temporary copy in a worker's Preview (preview-pr.ts); the HTTP server sets it. */
  previewPr: ((agentId: string, ref: string, approve: (pr: PrAsk) => Promise<boolean>) => Promise<PrRun>) | null = null;
  /** Keeps an address as a named place to test a merged pull request's repo, or says why not. */
  previewEnvironment: ((ref: string, name: string, url: string) => Promise<{ repo: string } | { error: string }>) | null = null;
  /** A worker's app's address while it runs in the Preview tab, for replay_steps; the HTTP server sets it. */
  previewUrl: ((agentId: string) => string | null) | null = null;

  /** Bug reports from the Chrome extension, fetched once each (issue #607). */
  bugReports = new BugReports(undefined, officeReportPasswords());
  /** Tickets from issue reports, for Pam's drafts; set by the HTTP server, which has the trackers. */
  reportTickets?: ReportTickets;
  /** The browser replay_steps runs in; tests pass a fake. */
  replayBrowser: (() => Promise<ReplayBrowser>) | undefined = undefined;

  /** A worker's app's latest console lines in the Preview tab, newest first, or null when its app isn't running. */
  previewConsole: ((agentId: string) => readonly PreviewConsoleLine[] | null) | null = null;
  previewState: ((agentId: string) => PreviewState) | null = null;
  /** Drives a worker's page in Preview, in the desktop app that started the office; null without one. The HTTP server sets it. */
  previewDrive: PreviewDriver | null = null;
  /** The repos' saved values for check_api's `${env:NAME}`; the HTTP server sets it. */
  secrets: SecretStore | null = null;
  /** The runs behind the latest receipts, by message id, for Run again. In memory only. */
  private receiptRuns = new Map<number, { agentId: string; run: ApiCheckRun }>();

  /**
   * Asks a runner for a fresh title for an Ask's chat; the server sets it.
   * Without it, an Ask keeps the title its first line gave it.
   */
  retitle: ((prompt: string) => Promise<string>) | null = null;

  /** What a worker on this repo needs in its environment for `gh` to act as the repo's account; index.ts sets it. */
  githubEnv: ((repoPath: string) => Promise<Record<string, string>>) | null = null;

  /**
   * The persona's role, the skills marked "Always for workers", memory briefing,
   * and in Plain mode a word on who reads the messages, added to a brief.
   */
  private briefFor(record: Agent, brief: string, memoryBriefing?: string): string {
    const skills = this.skillsBrief(record);
    let tailored = withRole(record, skills ? `${brief}\n\n${skills}` : brief);
    // Add memory briefing after skills, before Codex questions
    const memory = record.builtInPam ? PAM_MEMORY : OFFICE_MEMORY;
    tailored = memoryBriefing ? `${tailored}\n\n${memoryBriefing}\n\n${memory}` : `${tailored}\n\n${memory}`;
    tailored = `${tailored}\n\n${MESSAGE_LINKS}`;
    const appDir = record.branch ? record.worktreePath : record.repoPath;
    if (!record.builtInPam && !record.reviewingId && appDir && hasWebApp(appDir)) tailored = `${tailored}\n\n${PREVIEW_NUDGE}`;
    if (record.runnerMode === 'codex') tailored = `${tailored}\n\n${CODEX_QUESTIONS}`;
    return this.cfg.messageStyle === 'plain' ? `${tailored}\n\n${PLAIN_AUDIENCE}` : tailored;
  }

  /**
   * Build the memory briefing for a worker at hire time.
   * Returns the briefing text and the IDs of memories used (for tracking).
   */
  private async buildMemoryBriefing(
    agentId: string,
    repo: string | null,
    ticketSummary: string,
    ticketDescription?: string,
    discuss = false,
  ): Promise<{ brief: string; memoryIds: number[] }> {
    if (!repo) return { brief: '', memoryIds: [] };
    try {
      return await this.usingMemory(agentId, 'reading', () => {
        const likelyFiles = extractFilePaths(ticketDescription ?? '');
        return memoryBriefFor(this.repos.memory, repo, ticketSummary, ticketDescription, likelyFiles, discuss);
      });
    } catch {
      // Don't fail the hire if memory lookup fails
      return { brief: '', memoryIds: [] };
    }
  }

  /**
   * The lessons on pushing, to go after a message that tells the worker to
   * push, with the blank line before them. Empty if the search fails, so the
   * message still goes.
   */
  private async pushLessons(agentId: string): Promise<string> {
    const l = this.live.get(agentId);
    if (!l?.record.repoPath) return '';
    try {
      const { brief, memoryIds } = await this.usingMemory(agentId, 'reading', () => pushBriefFor(this.repos.memory, l.record.repoPath!));
      if (memoryIds.length > 0) {
        this.repos.memory.recordUsage(memoryIds, agentId, l.record.ticketKey, 'brief');
        this.bus.emit({ type: 'worker.usage.changed', workerId: agentId });
      }
      return `\n\n${brief}`;
    } catch {
      return '';
    }
  }

  /**
   * Runs some memory work with the worker's brain lit for it, and puts the
   * brain back to idle however the work ends.
   */
  private async usingMemory<T>(agentId: string, memory: MemoryActivity, work: () => Promise<T>): Promise<T> {
    this.bus.emit({ type: 'agent.memory', agentId, memory });
    try {
      return await work();
    } finally {
      this.bus.emit({ type: 'agent.memory', agentId, memory: 'idle' });
    }
  }

  private skillsBrief(record: Agent): string {
    // Pam sits in no repo, so she gets the library's global skills and no self-review.
    if (record.builtInPam) {
      try {
        return alwaysSkillsBrief(null, null, false);
      } catch {
        return '';
      }
    }
    const repo = record.repoPath ? { name: basename(record.repoPath), path: record.repoPath } : null;
    // Before its worktree exists a worker sits in a notes folder, not the repo.
    const workdir = record.branch ? record.worktreePath : record.repoPath;
    try {
      return alwaysSkillsBrief(repo, workdir);
    } catch {
      return '';
    }
  }

  /** A request as the office's message style says it, for text the server writes itself, such as toasts. */
  private said(request: PermissionRequest): string {
    return this.cfg.messageStyle === 'plain' && request.plain ? request.plain : request.title;
  }

  /** Whether a hire would get a desk now rather than queue at the door. */
  deskFree(): boolean {
    return this.runningCount() < this.cfg.agents.maxConcurrent;
  }

  /**
   * Agents that actually hold a process. The concurrency cap is about CPU and
   * Cursor plan limits, so a worker parked at `idle` — restored after a
   * restart, or adopted from an existing worktree — does not count against it.
   */
  private runningCount(): number {
    return [...this.live.values()].filter((l) =>
      !l.record.builtInPam &&
      // A reviewer has no desk of its own; a worker fixing findings still holds one.
      ((isMidTurn(l.record.status) && l.record.status !== 'reviewing') || l.record.status === 'needs_you'),
    ).length;
  }

  listAgents(): Agent[] {
    return [...this.live.values()].map((l) => this.view(l));
  }

  /** Completed and fired workers, newest first, for the Previous tab. */
  listPrevious(): Agent[] {
    return this.repos.listEndedAgents().map((record) => this.remembered(record));
  }

  queueView(): Array<{ ticketKey: string; summary: string }> {
    return this.hireQueue.map((h) => ({
      ticketKey: h.ticketKey ?? 'Ad-hoc job',
      summary: h.ticketKey
        ? this.repos.getTicket(h.ticketKey)?.summary ?? ''
        : firstLine(h.task ?? '', 90),
    }));
  }

  /**
   * Records a message and puts it on the wire.
   *
   * Both halves, always. Writing to SQLite alone leaves the message invisible
   * until the next full snapshot, which is how everything the user typed used to
   * disappear until he reloaded the page.
   */
  private say(agentId: string, role: MessageRole, text: string, attachments: Attachment[] = [], plain: string | null = null, receipt: ApiReceipt | null = null, ticket: ReportTicketCard | null = null, feedback: FeedbackDraft | null = null): Message {
    const l = this.live.get(agentId);
    const message = this.repos.addMessage(agentId, l?.record.conversationId ?? 0, role, text, attachments, plain, receipt, ticket, feedback);
    this.bus.emit({ type: 'agent.message', message });
    return message;
  }

  /** A stored worker plus the chats that belong to it. */
  private remembered(record: Agent): Agent {
    return {
      ...record,
      conversations: this.repos.listConversations(record.id),
      context: this.repos.conversationContext(record.conversationId),
      grants: this.grants,
    };
  }

  /** The record plus the in-memory bits that never hit SQLite. */
  private view(l: LiveAgent): Agent {
    return {
      ...l.record,
      pendingPermission: l.pending[0] ?? null,
      pendingQuestion: l.question,
      repoSwitch: l.repoSwitch ?? null,
      missingSecrets: l.missingSecrets ?? [],
      suggestions: l.suggestions ?? [],
      grants: this.grants,
      sessionGrants: [...new Set(l.sessionGrants?.values())],
      conversations: this.repos.listConversations(l.record.id),
      queuedMessages: l.queued.length,
      waitingMessages: l.queued.flatMap((m) => (m.waiting ? [m.waiting] : [])),
      canSteer: l.runner.canSteer,
      sessionLive: l.runner.isStarted,
      closing: l.closing === true,
      chatId: l.runner.chatId ?? l.record.chatId,
      runnerMode: l.runner.mode,
      model: l.runner.model,
      commands: l.runner.commands.length ? l.runner.commands : l.record.commands ?? [],
      modelMenu: l.runner.menu,
      backgroundAgents: l.runner.backgroundAgents,
      waitingOnAgents: l.runner.waitingOnAgents,
      run: l.run ?? null,
      backgroundCommands: l.commands ?? [],
      looksStuck: l.looksStuck ?? null,
      prCheckError: l.prCheckError ?? null,
      thought: thoughtTail(l.thought),
      jobHold: this.automation?.jobHold(l.record.id) ?? null,
    };
  }

  /**
   * Restores agents that outlived their processes. They come back as `idle`
   * with their chat id, so Resume picks the conversation back up.
   */
  restoreFromDb(): void {
    const demoted = this.repos.demoteRunningAgentsOnBoot();
    this.interrupted = demoted.map((d) => d.id);
    const was = new Map(demoted.map((d) => [d.id, d.status]));
    this.ensurePam();
    for (const record of this.repos.listActiveAgents()) {
      record.context = this.repos.conversationContext(record.conversationId);
      // Its plan was waiting, or starting when the office closed: Start work
      // comes back, and resumeCrashed() leaves it alone (#718).
      if (was.has(record.id) && record.workPlan && !record.branch) {
        record.status = 'needs_you';
        record.bubble = 'Wants to start work';
        this.repos.updateAgent(record.id, { status: record.status, bubble: record.bubble });
      }
      // No runner yet: resume() builds one on demand.
      this.live.set(record.id, {
        restartedFixing: was.get(record.id) === 'fixing_findings',
        record,
        runner: this.makeRunner(record, null),
        queued: [],
        lastTool: null,
        pending: [],
        question: null,
        lastEventAt: 0,
        turnText: '',
        streamBatch: [],
        streamTimer: null,
        interWorkerMessages: [],
        mergedPrUrl: record.status === 'pr_merged' ? record.prUrl : null,
      });
    }
    this.repairReviewLinks();
    // Each goal's tasks as its workers left them; nothing is hired until the account is open (startGoals).
    this.goals.restore();
    if (this.live.size) console.log(`[agents] restored ${this.live.size} agent(s) as idle`);
  }

  /**
   * Older builds never saved a reviewer's side of the link, and a reviewer
   * that left by Fire or Mark done never cleared the worker's side. Either way
   * the worker kept an End review button that did nothing.
   */
  private repairReviewLinks(): void {
    for (const worker of this.live.values()) {
      const reviewerId = worker.record.reviewerId;
      // The review queue is in memory: a worker still waiting on it after a restart rests, and Auto-merge asks again.
      if (!reviewerId && worker.record.status === 'awaiting_review') {
        this.goals.reviewStuck(worker.record, `${worker.record.name}'s place in the review queue was lost when the office closed.`);
        this.rest(worker, 'Review queue cleared by a restart');
      }
      if (!reviewerId) continue;
      const reviewer = this.live.get(reviewerId);
      if (reviewer) {
        if (!reviewer.record.reviewingId) {
          reviewer.record.reviewingId = worker.record.id;
          this.repos.updateAgent(reviewerId, { reviewingId: worker.record.id });
        }
        continue;
      }
      this.unlinkReviewer(worker);
      if (worker.record.status === 'in_review') {
        this.goals.reviewStuck(worker.record, `${worker.record.name}'s reviewer left when the office closed, before the review passed.`);
        this.rest(worker, 'Review ended');
      }
    }
  }

  /** Creates the secretary once per account and repairs old accidental end/fired flags. */
  private ensurePam(): void {
    const found = this.repos.builtInPam();
    if (found) {
      const patch: Parameters<Repositories['updateAgent']>[1] = {};
      if (found.endedAt || this.repos.isFired(found.id)) {
        patch.endedAt = null;
        patch.fired = false;
        patch.status = 'idle';
        patch.bubble = 'At reception';
      }
      // Older builds saved PR links Pam relayed as her own, leaving her stuck in review.
      if (found.prUrl || found.status === 'review') {
        patch.prUrl = null;
        patch.status = 'idle';
        patch.bubble = 'At reception';
      }
      const look = found.look;
      if (
        look.hair !== PAM_LOOK.hair ||
        look.hat !== PAM_LOOK.hat ||
        look.face !== PAM_LOOK.face ||
        look.outfit !== PAM_LOOK.outfit ||
        look.shirtColor !== PAM_LOOK.shirtColor ||
        look.hairColor !== PAM_LOOK.hairColor
      ) {
        patch.look = { ...PAM_LOOK };
      }
      if (Object.keys(patch).length) this.repos.updateAgent(found.id, patch);
      return;
    }

    const now = new Date().toISOString();
    const notes = notesDir('PAM');
    mkdirSync(notes, { recursive: true });
    const record: Agent = {
      id: PAM_ID,
      builtInPam: true,
      ticketKey: 'PAM',
      ticketSummary: 'Reception and delegation',
      name: 'Pam',
      deskIndex: -1,
      // She is in every space; the column needs one.
      spaceId: MAIN_SPACE_ID,
      status: 'idle',
      bubble: 'At reception',
      activity: 'idle',
      repoPath: null,
      worktreePath: notes,
      branch: null,
      baseBranch: null,
      chatId: null,
      prUrl: null,
      runnerMode: resolveRunnerMode(this.cfg),
      model: null,
      adopted: false,
      kind: 'research',
      workPlan: null,
      ...asAgentSetup(this.setupFor({})),
      look: { ...PAM_LOOK },
      persona: 'Secretary',
      instructions: null,
      pendingPermission: null,
      pendingQuestion: null,
      suggestions: [],
      grants: [],
      conversationId: 0,
      conversations: [],
      queuedMessages: 0,
      waitingMessages: [],
      sessionLive: false,
      runningSince: null,
      lastError: null,
      errorType: null,
      errorAction: null,
      createdAt: now,
      endedAt: null,
    };
    this.repos.insertAgent(record);
    record.conversationId = this.repos.startConversation(record.id);
    this.repos.updateAgent(record.id, { conversationId: record.conversationId });
  }

  /* ---------- hiring ---------- */

  async hire(req: HireRequest, opts: HireOptions = {}): Promise<Agent> {
    // Serialise hires so two clicks can't claim the same desk.
    const task = this.hiring.then(() => this.doHire(req, opts), () => this.doHire(req, opts));
    this.hiring = task.catch(() => undefined);
    return task;
  }

  /**
   * Works out where a worker's worktree goes.
   *
   * Any git repo on disk is allowed, not just a configured one: being told
   * "that repo is not in your config" when the checkout is plainly there is
   * no use to anybody. A path used for the first time is written into
   * `repos.known` so it stays in the picker.
   */
  private async planRepoWork(
    req: HireRequest,
    ctx: { key: string; summary: string; ticketRepo: string | null },
  ): Promise<WorktreePlan> {
    const source = splitTicketId(ctx.key)?.source;
    const fromTracker = source !== undefined && source !== '8090';
    const fallback = fromTracker ? null : resolveRepo(this.cfg, this.cfg.factory.filter.project);
    const raw = req.repo ?? ctx.ticketRepo ?? fallback?.path;
    if (!raw) {
      throw new HireError(
        fromTracker
          ? `No repo is mapped for ${displayKey(ctx.key)}'s project. Pick one in the hire sheet.`
          : `No repo is set for ${displayKey(ctx.key)}. Pick one, or set repos.default.`,
      );
    }

    const repo = await this.checkRepo(raw);
    if (req.repo) await this.rememberIfNew(repo, req.baseBranch ?? repo.baseBranch);

    return planWorktree(this.cfg, {
      repoPath: repo.path,
      key: askWorktreeKey(displayKey(ctx.key)),
      summary: ctx.summary,
      baseBranch: req.baseBranch ?? repo.baseBranch,
    });
  }

  private async isKnownRepo(path: string): Promise<boolean> {
    return (await listRepos(this.cfg)).some((r) => r.path === path);
  }

  private async checkRepo(raw: string): Promise<RepoChoice> {
    try {
      return await describeRepo(raw);
    } catch (err) {
      throw new HireError((err as Error).message);
    }
  }

  /** The office repo Pam names for a memory, by name or path, or what to pass instead. Never clones. */
  private async memoryRepo(raw: string): Promise<{ path: string } | { error: string }> {
    const input = raw.trim();
    if (input === GLOBAL_REPO) return { path: GLOBAL_REPO };
    const known = await listRepos(this.cfg);
    const found = /^[/~.]/.test(input)
      ? known.filter((r) => samePath(r.path, input))
      : known.filter((r) => r.name.toLowerCase() === input.toLowerCase());
    if (found.length > 1) return { error: `More than one repo is called ${input}: ${found.map((r) => r.path).join(', ')}. Pass the path of the one you mean.` };
    return found[0] ? { path: found[0].path } : { error: `No repo called ${input} is on this Mac. Use list_repos to see them.` };
  }

  /**
   * A repo as Pam or a worker names it: a path, the name of a repo on this
   * Mac, or owner/repo or a GitHub link, cloned when no repo here has it as
   * origin. Returns its path, or throws what to pass instead.
   *
   * `notIn` is the repo the requesting worker is in, refused however it is
   * spelled, and checked before anything is cloned. `knownOnly` is for a repo
   * a worker named: only the office's own repos, or one from GitHub.
   */
  private async resolveHireRepo(
    raw: string,
    opts: { notIn?: { path: string; name: string }; knownOnly?: boolean } = {},
  ): Promise<string> {
    const input = raw.trim();
    const known = await listRepos(this.cfg);
    const allowed = (path: string): string => {
      if (opts.notIn && samePath(path, opts.notIn.path)) {
        throw new HireError(`${path} is the repo ${opts.notIn.name} is already in, so nobody was hired. Ask ${opts.notIn.name} which repo it needs.`);
      }
      return path;
    };
    if (/^[/~.]/.test(input)) {
      const path = (await this.checkRepo(input)).path;
      allowed(path);
      if (opts.knownOnly && !known.some((r) => samePath(r.path, path))) {
        throw new HireError(`${path} is not one of the office's repos, so a worker cannot ask for it. Pass a repo name from list_repos, or owner/repo.`);
      }
      return path;
    }
    const ref = parseRepoRef(input);
    if (!ref) {
      const named = known.filter((r) => r.name.toLowerCase() === input.toLowerCase());
      if (named.length === 1) return allowed(named[0]!.path);
      if (named.length > 1) {
        throw new HireError(`More than one repo is called ${input}: ${named.map((r) => r.path).join(', ')}. Pass the path of the one you mean.`);
      }
      throw new HireError(`No repo called ${input} is on this Mac. Use list_repos to see them, or pass owner/repo to clone it from GitHub.`);
    }
    // The requester's own checkout counts even when it is not in the list, so it is never cloned a second time.
    const own = opts.notIn && !known.some((r) => samePath(r.path, opts.notIn!.path))
      ? [{ name: basename(opts.notIn.path), path: opts.notIn.path, baseBranch: '', isDefault: false }]
      : [];
    const cloned = await findCloned([...known, ...own], ref);
    if (cloned) return allowed(cloned.path);
    if (!ref.github) {
      throw new HireError(`${input} is not on GitHub, and only GitHub repos are cloned from here. Clone it from the hire sheet, or pass a repo from list_repos.`);
    }
    this.bus.toast(`Cloning ${input}…`);
    try {
      const repo = await cloneRepo(this.cfg, input);
      this.bus.toast(`Cloned ${repo.name} into ${repo.path}.`, 'done');
      return repo.path;
    } catch (err) {
      throw new HireError((err as Error).message);
    }
  }

  /** A repo picked for the first time goes into the picker, so it is there next time. */
  private async rememberIfNew(repo: RepoChoice, baseBranch: string): Promise<void> {
    if (await this.isKnownRepo(repo.path)) return;
    rememberRepo({ path: repo.path, baseBranch });
    forgetRepoCache();
    this.bus.toast(`Added ${repo.name} to your repos.`, 'info');
  }

  /**
   * The repos a job reads beside its own, each a git repo on this Mac. Any
   * kind of job can have them, but only beside a repo of its own: its runner
   * keeps writes out of the repo it reads, and a researcher with no repo has
   * no such fence around these either. A worker with a branch drops them.
   */
  private extraReposFor(req: Pick<HireRequest, 'extraRepos'>, repoPath: string | null): string[] {
    const raw: unknown = req.extraRepos ?? [];
    if (!Array.isArray(raw) || raw.some((r) => typeof r !== 'string')) throw new HireError('extraRepos must be a list of paths.');
    if (!raw.length) return [];
    if (!repoPath) throw new HireError('Only a job with a repo of its own can read other repos beside it. Pick a repo first.');
    const paths: string[] = [];
    for (const r of raw as string[]) {
      const path = expandPath(r.trim());
      if (!existsSync(join(path, '.git'))) throw new HireError(`${path} is not a git repo on this Mac, so it cannot be read.`);
      if (path !== repoPath && !paths.includes(path)) paths.push(path);
    }
    return paths;
  }

  /** A ticket that is not on the board, read from its tracker, or null when it cannot be. */
  private async liveTicket(id: string): Promise<TicketDetail | null> {
    try {
      const { source, key } = this.sources.resolve(id);
      return await source.get(key);
    } catch {
      return null;
    }
  }

  private async doHire(req: HireRequest, opts: HireOptions = {}): Promise<Agent> {
    // Closing this account, or switching to another: whatever it would write belongs to neither.
    if (this.closing) throw new HireError('The office is closing this account. Try again in a moment.');
    const task = req.task?.trim();
    if (!req.ticketKey && !task) {
      throw new HireError('Give the worker either a work order or something to do.');
    }
    const kind: AgentKind = req.kind ?? (req.ticketKey ? 'ticket' : 'ask');
    if (req.runner !== undefined && !['claude', 'acp', 'copilot', 'codex'].includes(req.runner)) {
      throw new HireError('runner must be claude, acp, copilot or codex.');
    }
    const repoPersona = isRepoPersonaId(req.persona)
      ? findRepoPersona(req.persona!, this.cfg.agents, this.modelMenu) ?? undefined
      : undefined;
    const persona: Persona | undefined = repoPersona
      ?? (req.persona && !isRepoPersonaId(req.persona) ? this.cfg.personas.find((p) => p.id === req.persona) : undefined);
    if (req.persona && !persona) throw new HireError('That agent no longer exists. Pick another one.');

    // A ticket found by search, rather than on the board, is read from its tracker, once.
    const onBoard = req.ticketKey ? this.repos.getTicket(req.ticketKey) : null;
    const live = req.ticketKey && !onBoard ? await this.liveTicket(req.ticketKey) : null;
    const ticket = onBoard ?? (live && req.ticketKey ? { ...live.ticket, key: req.ticketKey } : null);
    if (req.ticketKey && !ticket) {
      throw new HireError(`${displayKey(req.ticketKey)} could not be found. Refresh and try again.`);
    }

    // Ad-hoc jobs get their own key, so two unrelated requests never collide.
    const key = req.ticketKey ?? `ASK-${this.repos.nextAskNumber()}`;
    const summary = ticket?.summary ?? firstLine(task ?? '', 90);

    const existing = [...this.live.values()].find((l) => l.record.ticketKey === key && l.record.id !== opts.replacing);
    if (existing) throw new HireError(`${displayKey(key)} already has ${existing.record.name} on it.`);

    const runnerMode = req.runner ?? resolveRunnerMode(this.cfg);
    this.ensureRunnerEnabled(runnerMode);
    await this.ensureCliReady(runnerMode);

    // A replacement takes over the desk of the worker it replaces, so it never waits for another.
    const replaced = opts.replacing ? this.live.get(opts.replacing) : undefined;
    const space = replaced ? this.spaceOf(replaced.record) : this.hireSpace(req.spaceId);
    // A full space refuses rather than queues: nobody is ever seated in another space instead.
    if (!replaced && this.spaceFull(space.id)) throw new HireError(`${space.name} is full.`, 'full');
    if (!replaced && this.runningCount() >= this.cfg.agents.maxConcurrent) {
      if (opts.noQueue) throw new HireError(`All ${this.cfg.agents.maxConcurrent} desks are taken.`, 'full');
      this.track('limit_reached', null);
      // Two goals' tasks may read the same, so a goal's hire is only the same as another of that goal.
      if (!this.hireQueue.some((q) => q.ticketKey === key || (q.task && q.task === task && q.goalId === opts.goalId))) {
        // It keeps its space, so it lands where it was asked for whichever space is viewed when it starts.
        const queued = { ...req, spaceId: space.id };
        const { onHired, fromPam, goalId, stillWanted, onDropped } = opts;
        this.hireQueue.push({ ...queued, ...(onHired ? { onHired } : {}), ...(fromPam ? { fromPam: true } : {}), ...(goalId != null ? { goalId, stillWanted, onDropped } : {}) });
        this.bus.emit({ type: 'queue.update', queue: this.queueView() });
        this.bus.toast(`${displayKey(key)} is waiting at the door for a free desk.`);
      }
      throw new HireError(
        `All ${this.cfg.agents.maxConcurrent} desks are taken. ${displayKey(key)} is queued at the door.`,
        'queued',
      );
    }

    const free = this.freeDesk(space.id);
    const deskIndex = free < 0 && replaced ? replaced.record.deskIndex : free;
    if (deskIndex < 0) throw new HireError(`${space.name} is full.`, 'full');

    // Research is the only job that can run without a repo. Everywhere else a
    // missing repo means "use the default", because the work has to land
    // somewhere and silently picking nowhere would be worse.
    const wantsRepo = kind !== 'research' || !!req.repo;
    const plan = wantsRepo
      ? await this.planRepoWork(req, { key, summary, ticketRepo: ticket?.repo ?? null })
      : null;
    if (repoPersona && plan?.repoPath !== repoPersona.repoPath && basename(plan?.repoPath ?? '') !== repoPersona.repo) {
      throw new HireError(`${repoPersona.title} is an agent from ${repoPersona.repo}. Pick ${repoPersona.repo} as the repo, or another agent.`);
    }
    const extraRepos = this.extraReposFor(req, plan?.repoPath ?? null);

    // Read the live work order, not the cached row: the brief is the one thing
    // that must not be stale. Ad-hoc jobs have nothing to read.
    const target = req.ticketKey ? this.sources.resolve(req.ticketKey) : null;
    const detail = live ?? (target ? await target.source.get(target.key) : null);

    // A repo-less researcher still needs somewhere to stand and somewhere to
    // write its findings down.
    const notes = notesDir(key);
    mkdirSync(notes, { recursive: true });

    // A goal's hire is asked again as it goes, so a goal paused, cancelled or
    // changed meanwhile starts nobody (issue #72): here, before anything is made.
    const withdraw = () => {
      if (opts.stillWanted && !opts.stillWanted()) throw new HireError('Its mission no longer wants this hire.', 'withdrawn');
    };
    withdraw();

    // A Slack job's worker has to reproduce the bug before it has a plan, so
    // its checkout is made now rather than when a plan is approved (issue #574).
    let checkout: WorktreePlan | null = null;
    if (opts.worktree && plan) {
      try {
        await createWorktree(plan, opts.startFrom);
      } catch (err) {
        throw new HireError((err as Error).message);
      }
      checkout = plan;
    }
    const workdir = checkout?.worktreePath ?? notes;

    const id = `a-${randomUUID().slice(0, 8)}`;
    const record: Agent = {
      id,
      builtInPam: false,
      ticketKey: key,
      ticketSummary: detail?.ticket.summary || summary,
      name: req.name?.trim()
        ? this.checkName(req.name)
        : autoWorkerName(persona?.name ?? null, [...this.live.values()].map((l) => l.record.name)),
      deskIndex,
      spaceId: space.id,
      status: 'starting',
      bubble: 'Walking to my desk',
      activity: 'idle',
      repoPath: plan?.repoPath ?? null,
      extraRepos: checkout ? [] : extraRepos,
      worktreePath: workdir,
      branch: checkout?.branch ?? null,
      baseBranch: plan?.baseBranch ?? null,
      chatId: null,
      prUrl: detail?.pullRequestUrls.at(-1) ?? null,
      runnerMode,
      model: null,
      adopted: false,
      ...(req.discuss === true ? { discuss: true } : {}),
      ...(opts.autoStart === true ? { autoStart: true } : {}),
      ...(opts.goalId != null ? { goalId: opts.goalId } : {}),
      ...(req.prStudy ? { prStudy: req.prStudy } : {}),
      kind,
      workPlan: null,
      ...asAgentSetup(this.setupFor(req, persona, runnerMode)),
      look: persona?.look ?? DEFAULT_LOOK,
      persona: persona?.name ?? null,
      personaRepo: repoPersona?.repo ?? null,
      instructions: persona?.instructions.trim() || null,
      pendingPermission: null,
      pendingQuestion: null,
      suggestions: [],
      grants: [],
      conversationId: 0, // replaced below, once the row exists to hang it off
      conversations: [],
      queuedMessages: 0,
      waitingMessages: [],
      sessionLive: false,
      runningSince: null,
      lastError: null,
      errorType: null,
      errorAction: null,
      createdAt: new Date().toISOString(),
      endedAt: null,
    };

    // Saved before anyone is seated, so a bad upload fails the hire outright
    // rather than leaving a worker who never got the files.
    const dir = uploadsDir(id);
    let attachments: Attachment[];
    try {
      attachments = saveUploads(dir, req.attachments);
    } catch (err) {
      throw new HireError((err as Error).message);
    }
    const files = attachments.map((a) => ({ name: a.name, mimeType: a.mimeType, path: join(dir, a.file) }));

    const runner = this.makeRunner(record, null);

    // Persisted before any streaming, so a crash mid-turn still leaves a row.
    this.repos.insertAgent(record);
    // Every worker starts in a conversation, so nothing has to cope with a
    // message that belongs to none.
    record.conversationId = this.repos.startConversation(id, firstLine(task ?? summary, 60));
    this.repos.updateAgent(id, { conversationId: record.conversationId });

    const l: LiveAgent = {
      record,
      runner,
      queued: [],
      lastTool: null,
      pending: [],
      question: null,
      lastEventAt: Date.now(),
      turnText: '',
      streamBatch: [],
      streamTimer: null,
      interWorkerMessages: [],
    };
    this.live.set(id, l);
    this.wire(l);
    if (checkout) {
      this.writeMcpConfig(record, checkout.worktreePath);
      this.linkSkills(record, checkout.repoName, checkout.worktreePath);
    }

    this.bus.emit({ type: 'agent.created', agent: this.view(l) });
    this.bus.toast(`${record.name} joined to work on ${displayKey(record.ticketKey)}.`, 'info', id);

    try {
      const ticketBrief =
        target && detail && plan
          ? target.source.brief(detail, {
              branch: record.branch,
              baseBranch: plan.baseBranch,
              worktreePath: workdir,
              repoPath: plan.repoPath,
              note: req.note,
              extraRepos: record.extraRepos,
              fixedRepo: !!record.personaRepo,
              discuss: record.discuss,
              modelMenu: this.planMenu(l),
            })
          : null;
      // An ad-hoc brief is the user's request wrapped in the house rules, and the
      // request is still his to read back.
      if (!ticketBrief && task) {
        this.say(id, 'you', task, attachments);
        l.typed = 1;
      } else if (attachments.length) this.say(id, 'you', '', attachments);

      // Build memory briefing before starting the runner
      const memoryBriefing = await this.buildMemoryBriefing(
        id,
        plan?.repoPath ?? null,
        record.ticketSummary,
        // An ad-hoc summary is the request's first 90 characters; the files it names may come later.
        detail?.body ?? detail?.ticket.description ?? task,
        record.discuss,
      );
      // Record which memories were used (for usage tracking)
      if (memoryBriefing.memoryIds.length > 0) {
        this.repos.memory.recordUsage(memoryBriefing.memoryIds, id, key, 'brief');
        this.bus.emit({ type: 'worker.usage.changed', workerId: id });
      }

      // Bug report links in the ticket's description or comments, or in the request (issue #607).
      const reportLinks = record.builtInPam ? [] : findReportLinks(detail?.body ?? task ?? '');
      const reports = reportLinks.length ? `\n\n## Bug report\n\n${await this.pickUpReports(l, reportLinks, detail ? 'ticket' : opts.fromPam ? 'pam' : 'chat', detail?.body ?? null)}` : '';

      // Before its agent starts, and again before it is briefed, once it has.
      withdraw();
      await runner.start();
      withdraw();
      const brief = this.briefFor(
        record,
        (ticketBrief ??
        buildAskBrief(this.cfg, {
          task: task ?? '',
          key,
          kind,
          branch: record.branch,
          baseBranch: plan?.baseBranch ?? null,
          worktreePath: workdir,
          repoPath: plan?.repoPath ?? null,
          extraRepos: record.extraRepos,
          fixedRepo: !!record.personaRepo,
          discuss: record.discuss,
          modelMenu: this.planMenu(l),
          note: req.note,
          trackers: this.workerTrackers(),
        })) + reports,
        memoryBriefing.brief,
      );
      this.say(id, 'brief', brief);
      await runner.prompt(brief, files);
      this.setStatus(l, 'working', kind === 'ticket' ? 'Reading the ticket' : 'Reading your request');
    } catch (err) {
      if (err instanceof HireError && err.reason === 'withdrawn') {
        // Never briefed, so it goes as a fired worker does, with its runner stopped.
        await this.fire(id, { removeWorktree: true }).catch((e: Error) => console.warn(`[agents] Could not let ${id} go: ${e.message}`));
        throw err;
      }
      this.fail(l, (err as Error).message);
    }

    this.game.onHire();
    this.track('worker_hired', record, { result: 'in_progress' });
    if (attachments.length) this.track('attachment_sent', record, { count: attachments.length });
    return this.view(l);
  }

  /**
   * Seats a worker for every board ticket that already has a worktree but no
   * worker, so work the user started by hand shows up in the office.
   *
   * These arrive as `idle`, not `working`: no agent process has ever run in
   * that worktree, and a worker shown typing at a desk when nothing is
   * happening would be exactly the kind of lie the office has to avoid. The
   * panel offers Resume, which starts an agent there and briefs it to carry on.
   *
   * Called after every poll. Idempotent: a ticket that already has a worker is
   * skipped, so re-polling never duplicates anyone.
   *
   * "Already has a worker" is answered from SQLite rather than memory. A poll
   * that lands while the office is closing would otherwise see an emptied map
   * and seat a second worker on a ticket that already has one.
   */
  adoptWorktrees(tickets: Ticket[]): Promise<void> {
    const task = this.adopting.then(() => this.doAdoptWorktrees(tickets));
    this.adopting = task.catch(() => undefined);
    return task;
  }

  private async doAdoptWorktrees(tickets: Ticket[]): Promise<void> {
    if (this.closing) return;
    const seated = new Set([
      ...[...this.live.values()].map((l) => l.record.ticketKey),
      ...this.repos.listActiveAgents().map((a) => a.ticketKey),
    ]);

    // A worktree the user fired someone out of is not work waiting for a worker:
    // seating a stranger there on the next poll is the fired worker coming
    // back. Rehire is how they return. Matched by path, so a new worktree
    // for the same ticket is still adopted.
    const skip = new Set([
      ...this.occupiedWorktrees().keys(),
      ...this.repos.listFiredWorktreePaths().map(realPath),
    ]);

    let candidates: AdoptionCandidate[];
    try {
      candidates = await findAdoptableWorktrees(this.cfg, tickets, seated, skip);
    } catch (err) {
      console.error('[agents] worktree adoption failed:', (err as Error).message);
      return;
    }

    const spaceId = this.viewedSpace().id;
    for (const c of candidates) {
      const deskIndex = this.freeDesk(spaceId);
      if (deskIndex < 0) break;

      const id = `a-${randomUUID().slice(0, 8)}`;
      const record: Agent = {
        id,
        builtInPam: false,
        ticketKey: c.ticket.key,
        ticketSummary: c.ticket.summary,
        name: pickName([...this.live.values()].map((l) => l.record.name)),
        deskIndex,
        spaceId,
        status: 'idle',
        bubble: 'This one was already underway',
        activity: 'idle',
        repoPath: c.repoPath,
        worktreePath: c.worktree.path,
        branch: c.worktree.branch ?? '(detached)',
        baseBranch: c.baseBranch,
        chatId: null,
        prUrl: null,
        runnerMode: resolveRunnerMode(this.cfg),
        model: null,
        adopted: true,
        kind: 'ticket',
        workPlan: null,
        ...asAgentSetup(this.setupFor({})),
        look: DEFAULT_LOOK,
        persona: null,
        instructions: null,
        pendingPermission: null,
        pendingQuestion: null,
        suggestions: [],
        grants: [],
        conversationId: 0,
        conversations: [],
        queuedMessages: 0,
        waitingMessages: [],
        sessionLive: false,
        runningSince: null,
        lastError: null,
        errorType: null,
        errorAction: null,
        createdAt: new Date().toISOString(),
        endedAt: null,
      };

      this.repos.insertAgent(record);
      record.conversationId = this.repos.startConversation(id, c.ticket.key);
      this.repos.updateAgent(id, { conversationId: record.conversationId });

      const l: LiveAgent = {
        record,
        runner: this.makeRunner(record, null),
        queued: [],
        lastTool: null,
        pending: [],
        question: null,
        lastEventAt: 0,
        turnText: '',
        streamBatch: [],
        streamTimer: null,
        interWorkerMessages: [],
      };
      this.live.set(id, l);
      this.wire(l);

      this.bus.emit({ type: 'agent.created', agent: this.view(l) });
      console.log(`[agents] adopted ${c.ticket.key} from ${c.worktree.path}`);
    }

    if (candidates.length) {
      const names = candidates.map((c) => c.ticket.key).join(', ');
      this.bus.toast(
        `Found work already underway on ${names}. Open the worker to pick it up.`,
        'info',
      );
    }
  }

  /* ---------- reviewer ---------- */

  /**
   * Hires a reviewer for a worker's finished work. The reviewer:
   * - Takes no desk (deskIndex: -1)
   * - Gets a read-only brief with just the ticket and diff
   * - Uses a different runner when configured
   * - Stands beside the worker's desk in the scene
   */
  async hireReviewer(workerId: string): Promise<Agent | null> {
    const worker = this.live.get(workerId);
    if (!worker) throw new HireError('That worker is not in the office.');
    this.refuseIfClosing(worker);
    if (worker.record.reviewerId && this.live.has(worker.record.reviewerId)) {
      throw new HireError(`${worker.record.name} already has a reviewer.`);
    }
    if (worker.record.builtInPam) throw new HireError('Pam does not need review.');
    if (worker.record.helpingId) throw new HireError(`${worker.record.name} is a helper. Its work is reviewed with its lead's.`);
    if (!worker.record.repoPath || !worker.record.branch) {
      throw new HireError('Only work with a branch can be reviewed.');
    }

    // Check if we're at the reviewer limit
    if (this.activeReviewerCount() >= this.cfg.agents.review.maxConcurrent) {
      // Queue the review request
      if (!this.reviewerQueue.some((q) => q.workerId === workerId)) {
        this.reviewerQueue.push({
          workerId,
          workerName: worker.record.name,
          queuedAt: new Date().toISOString(),
        });
        this.bus.toast(`${worker.record.name} is waiting for a reviewer.`, 'info', workerId);
      }
      // Update worker status to awaiting_review
      this.setStatus(worker, 'awaiting_review', 'Waiting for a reviewer');
      return null;
    }

    await this.ensureCliReady();

    const reviewerRunner = await this.pickReviewerRunner(worker);
    this.refuseIfClosing(worker);

    const id = `r-${randomUUID().slice(0, 8)}`;
    const name = `Reviewer - ${pickName([...this.live.values()].map((l) => l.record.name))}`;

    const record: Agent = {
      id,
      builtInPam: false,
      ticketKey: `REVIEW-${worker.record.ticketKey}`,
      ticketSummary: `Review: ${worker.record.ticketSummary}`,
      name,
      deskIndex: -1, // Reviewers don't take a desk
      spaceId: worker.record.spaceId,
      status: 'reviewing',
      bubble: `Reviewing ${worker.record.name}'s work`,
      activity: 'thinking',
      repoPath: worker.record.repoPath,
      worktreePath: worker.record.worktreePath, // Read-only access to worker's worktree
      branch: worker.record.branch,
      baseBranch: worker.record.baseBranch,
      chatId: null,
      prUrl: null,
      runnerMode: reviewerRunner,
      model: null,
      adopted: false,
      kind: 'research', // Reviewers don't create their own changes
      workPlan: null,
      ...asAgentSetup(this.setupFor({ permission: 'ask', model: this.pickReviewerModel(worker, reviewerRunner), effort: 'medium' }, undefined, reviewerRunner)), // Reviewers use ask permission
      look: { ...DEFAULT_LOOK, hat: 'cap', outfit: 'tie' }, // Professional look with a clipboard
      persona: 'Reviewer',
      instructions: null,
      pendingPermission: null,
      pendingQuestion: null,
      suggestions: [],
      grants: [],
      conversationId: 0,
      conversations: [],
      queuedMessages: 0,
      waitingMessages: [],
      sessionLive: false,
      runningSince: null,
      lastError: null,
      errorType: null,
      errorAction: null,
      createdAt: new Date().toISOString(),
      endedAt: null,
      reviewingId: workerId, // This is who the reviewer is reviewing
      reviewRounds: 0,
    };

    const runner = this.makeRunner(record, null);

    this.repos.insertAgent(record);
    record.conversationId = this.repos.startConversation(id, `Review: ${worker.record.ticketSummary}`);
    this.repos.updateAgent(id, { conversationId: record.conversationId });
    const picked = this.cfg.agents.review.reviewerRunner;
    const skipped = picked !== 'different' && picked !== 'same' && picked !== reviewerRunner;

    const l: LiveAgent = {
      record,
      runner,
      queued: [],
      lastTool: null,
      pending: [],
      question: null,
      lastEventAt: Date.now(),
      turnText: '',
      streamBatch: [],
      streamTimer: null,
      interWorkerMessages: [],
    };
    this.live.set(id, l);
    this.wire(l);

    // Link the worker to this reviewer
    worker.record.reviewerId = id;
    worker.record.reviewRounds = 0;
    this.repos.updateAgent(workerId, { reviewerId: id, reviewRounds: 0 });
    this.setReviewStopped(worker, false);
    this.setStatus(worker, 'in_review', `${name} is reviewing`);

    this.bus.emit({ type: 'agent.created', agent: this.view(l) });
    this.bus.emit({ type: 'agent.updated', agent: this.view(worker) });
    this.bus.toast(`${name} is reviewing ${worker.record.name}'s work.`, 'info', id);
    if (skipped) this.say(id, 'tool', `${runnerLabel(picked)} is off or not ready, so this review runs on ${runnerLabel(reviewerRunner)} instead`);

    await this.startReview(l, worker.record, true);
    return this.view(l);
  }

  /** Starts the reviewer's runner on its brief. `announce` also puts the brief in its chat. */
  private async startReview(l: LiveAgent, worker: Agent, announce: boolean): Promise<void> {
    try {
      const guide = this.reviewGuide(worker);
      const brief = await this.buildReviewerBrief(worker, guide?.found?.file ?? null);
      await l.runner.start();
      let workerLive = this.live.get(worker.id);
      if (
        workerLive && l.runner.menu && l.record.runnerMode !== workerLive.record.runnerMode
        && !this.savedReviewerModel(l.record.runnerMode, this.reviewerMenu(l.record.runnerMode, l.runner.menu))
        && !reviewerModelOffered(l.record.runnerMode, l.runner.menu)
      ) {
        const from = l.record.runnerMode;
        this.useWorkerRunner(l, workerLive);
        this.say(l.record.id, 'tool', `${runnerLabel(from)} offers no ${from === 'codex' ? 'Sol' : 'Grok'} model, so this review runs on ${runnerLabel(l.record.runnerMode)} instead`);
        await l.runner.start();
        workerLive = this.live.get(worker.id);
      }
      if (workerLive && l.runner.menu) {
        const next = checkSetup(this.fillSetup({
          ...agentSetup(l.record),
          model: this.pickReviewerModel(workerLive, l.record.runnerMode, l.runner.menu),
          effort: 'medium',
        }, l.record.runnerMode, l.runner.menu), this.modelMenu.efforts);
        if (next.model !== l.record.chosenModel || next.effort !== l.record.effort) {
          await l.runner.applySetup(next).then(() => {
            Object.assign(l.record, asAgentSetup(next));
            this.repos.updateAgent(l.record.id, { chosenModel: next.model, effort: next.effort });
            this.bus.emit({ type: 'agent.updated', agent: this.view(l) });
          }, (err: Error) => {
            this.bus.toast(`${l.record.name} keeps its current review model: ${err.message}`, 'info', l.record.id);
          });
        }
      }
      // Read last, just before the reviewer starts reading the worktree: a commit made before it is one
      // the reviewer sees, and one made after it voids the approval.
      const reviewed = this.live.get(worker.id);
      if (reviewed) this.markReviewSha(reviewed);
      if (announce) {
        this.say(l.record.id, 'brief', brief);
        if (guide && !guide.found) this.say(l.record.id, 'tool', `The review skill ${guide.id} was not found in this checkout, so this review runs without it`);
        if (guide?.found) this.toolkit.briefed(l.record, skillMatrixKey(guide.found.skill));
      }
      await this.startTurn(l, brief);
    } catch (err) {
      this.fail(l, (err as Error).message);
    }
  }

  /**
   * A reviewer on a different runner from its worker's that cannot sign in,
   * is not installed or is out of quota reviews on the worker's runner
   * instead, which is known to work. True when it has been moved.
   */
  private moveReviewToWorkerRunner(l: LiveAgent, classified: ClassifiedError): boolean {
    const worker = l.record.reviewingId ? this.live.get(l.record.reviewingId) : undefined;
    if (!worker || this.live.get(l.record.id) !== l || l.record.runnerMode === worker.record.runnerMode) return false;
    if (classified.type !== 'auth' && classified.type !== 'cli_missing' && classified.type !== 'quota') return false;

    const from = l.record.runnerMode;
    const to = worker.record.runnerMode;
    this.useWorkerRunner(l, worker);
    void this.startReview(l, worker.record, false).then(() => {
      const menu = l.runner.menu ? this.reviewerMenu(to, l.runner.menu) : this.reviewMenu(worker);
      const model = menu?.models.find((m) => m.value === l.record.chosenModel)?.label;
      this.bus.toast(
        `${runnerLabel(from)} is not available (${classified.shortMessage.toLowerCase()}), so ${l.record.name} reviews on ${runnerLabel(to)}${l.record.chosenModel && model ? ` with ${model}` : ''} instead.`,
        'info',
        l.record.id,
      );
    });
    return true;
  }

  private useWorkerRunner(l: LiveAgent, worker: LiveAgent): void {
    const to = worker.record.runnerMode;
    const setup = checkSetup(this.fillSetup({ ...agentSetup(l.record), model: worker.record.chosenModel, effort: 'medium' }, to), this.modelMenu.efforts);
    void l.runner.dispose().catch(() => {});
    l.record.runnerMode = to;
    l.record.chatId = null;
    // The old runner's commands may not exist on the new one.
    l.record.commands = [];
    Object.assign(l.record, asAgentSetup(setup));
    this.repos.updateAgent(l.record.id, { runnerMode: to, chatId: null, commands: [], chosenModel: setup.model, effort: setup.effort });
    l.runner = this.makeRunner(l.record, null);
    this.wire(l);
    this.setStatus(l, 'reviewing', `Reviewing ${worker.record.name}'s work`);
    this.bus.emit({ type: 'agent.updated', agent: this.view(l) });
  }

  /**
   * Picks the runner for a reviewer based on config.
   * 'different' tries to use a different runner from the worker, one that is
   * turned on and has not failed its check, else the worker's own.
   */
  private async pickReviewerRunner(worker: LiveAgent): Promise<RunnerMode> {
    const workerRunner = worker.record.runnerMode;
    const pref = this.cfg.agents.review.reviewerRunner;
    if (pref === 'same') return workerRunner;
    // An agent picked in Settings that is off or failed its check gives way to 'different'.
    if (pref !== 'different' && await this.runnerUsable(pref)) return pref;

    const own: RunnerChoice = workerRunner === 'print' ? 'acp' : workerRunner;
    const provider = modelProvider(this.reviewMenu(worker), worker.record.chosenModel, workerRunner);
    const preferred =
      provider === 'claude' ? ['codex', 'copilot'] as const :
      provider === 'openai' ? ['claude', 'acp'] as const :
      provider === 'xai' ? ['codex', 'claude', 'acp'] as const :
      ['codex', 'claude', 'acp', 'copilot'] as const;
    for (const r of preferred) {
      if (r !== own && await this.runnerUsable(r)) return r;
    }
    return workerRunner;
  }

  /** Whether an agent is turned on and has not failed its check. Not checked yet is no failure, as for a hire. */
  private async runnerUsable(r: RunnerChoice): Promise<boolean> {
    if (!enabledRunners(this.cfg).includes(r)) return false;
    const check = await this.cliChecks.get(r);
    return !check || check.ok;
  }

  /**
   * Picks the reviewer's model: the one saved in Settings for the agent picked
   * there while that agent still offers it, else Opus on Claude Code, Sol on
   * Codex and Grok on Copilot. A fallback to the worker's runner keeps the
   * worker's model; the agent picked in Settings starts on its preset even
   * when the worker is on it too, as Settings shows.
   */
  private pickReviewerModel(worker: LiveAgent, runnerMode: RunnerMode, offered?: ModelMenu): string | null {
    const menu = offered ? this.reviewerMenu(runnerMode, offered) : this.reviewerMenu(runnerMode);
    const saved = this.savedReviewerModel(runnerMode, menu);
    if (saved) return saved;
    const picked = this.cfg.agents.review.reviewerRunner === runnerMode;
    if (!picked && runnerMode === worker.record.runnerMode) return worker.record.chosenModel;
    return reviewerPreset(runnerMode, menu);
  }

  /** The reviewer model saved in Settings, when reviewers go to `runnerMode` and it is on its models; null otherwise. */
  private savedReviewerModel(runnerMode: RunnerMode, menu: ModelMenu | null): string | null {
    const { reviewerRunner, reviewerModel } = this.cfg.agents.review;
    if (!reviewerModel || reviewerRunner !== runnerMode) return null;
    // An agent that has not said its models yet is asked again once its session starts.
    if (!menu) return reviewerModel;
    const model = listedModel(reviewerModel, menu);
    return menu.models.some((m) => m.value === model) ? model : null;
  }

  private reviewerMenu(mode: RunnerMode, offered?: ModelMenu): ModelMenu | null {
    if (mode === 'claude') return offered ? namedModels(CLAUDE_MODEL_MENU, offered) : CLAUDE_MODEL_MENU;
    // Cursor's own list once it has said it, else Claude Code's.
    if (mode === 'acp' || mode === 'print') return offered ?? this.knownMenu(mode);
    if (offered) return offered;
    return mode === resolveRunnerMode(this.cfg) ? this.modelMenu : null;
  }

  /** The models on the worker's runner, by their full names; null when its runner has not said. */
  private reviewMenu(worker: LiveAgent): ModelMenu | null {
    const mode = worker.record.runnerMode;
    const isDefault = mode === resolveRunnerMode(this.cfg);
    if (mode === 'codex' || mode === 'copilot') return worker.runner.menu ?? (isDefault ? this.modelMenu : null);
    // The office's Claude Code list, as the session names it.
    if (worker.runner.menu) return namedModels(CLAUDE_MODEL_MENU, worker.runner.menu);
    return isDefault ? this.modelMenu : CLAUDE_MODEL_MENU;
  }

  /** What the work has to cover: the ticket's body, or what the user asked for on an Ask. */
  private async reviewRequirements(worker: Agent): Promise<string> {
    const asked = worker.kind === 'ticket'
      ? (await this.liveTicket(worker.ticketKey))?.body.trim()
      : this.repos.listMessages(worker.conversationId).find((m) => m.role === 'you')?.text.trim();
    return truncate(asked || worker.ticketSummary, REVIEW_REQUIREMENTS_MAX);
  }

  /** The skill set for reviews in the worker's repo, and where the reviewer finds it; null when none is set. */
  private reviewGuide(worker: Agent): { id: string; found: ReturnType<typeof reviewSkill> } | null {
    const id = worker.repoPath ? repoAutomation(this.cfg, worker.repoPath).reviewSkill : null;
    if (!id || !worker.repoPath) return null;
    try {
      return { id, found: reviewSkill({ name: basename(worker.repoPath), path: worker.repoPath }, worker.worktreePath, id) };
    } catch {
      return { id, found: null };
    }
  }

  /**
   * Builds the brief for a reviewer: the ticket, its requirements and the diff,
   * and the repo's review skill at `guideFile` when one is set (issue #36).
   */
  private async buildReviewerBrief(worker: Agent, guideFile: string | null = null): Promise<string> {
    const diffStat = worker.baseBranch
      ? await diffStatAgainstBase(worker.worktreePath, worker.baseBranch).catch(() => 'Could not get diff')
      : 'No base branch';
    const requirements = await this.reviewRequirements(worker);

    return [
      'You are a code reviewer. Review the following work and provide structured feedback.',
      '',
      '## What you are reviewing',
      '',
      `**Ticket:** ${displayKey(worker.ticketKey)} - ${worker.ticketSummary}`,
      `**Worker:** ${worker.name}`,
      `**Branch:** ${worker.branch}`,
      '',
      '## Requirements',
      '',
      requirements,
      '',
      '## Changes',
      '',
      '```',
      diffStat,
      '```',
      '',
      REVIEWER_TASK,
      '',
      ...(guideFile ? [reviewGuideBrief(guideFile), ''] : []),
      MESSAGE_LINKS,
      '',
      '## How to respond',
      '',
      'Finish with exactly one call to the office `send_findings` tool. Its `outcome` is:',
      '- `approved`: nothing needs fixing and every requirement is met. The review ends and the work moves on.',
      '- `changes_requested`: the worker must fix the findings and the gaps in the checklist, then you re-check their work.',
      '- `needs_user`: a judgment call only the user can make, such as a requirement that is unclear. The review ends and the user decides.',
      '',
      'Every call includes `requirements`, a checklist with one line per requirement and acceptance criterion. Each line has:',
      '- `requirement`: The requirement, in a few words',
      '- `status`: "met", "partly_met", or "missing"',
      '- `evidence`: The file or test that covers it, or what is still missing',
      '',
      'Anything not fully met means `changes_requested`, even when the code itself is fine.',
      '',
      'Each finding has:',
      '- `file`: The file path',
      '- `line`: Optional line number',
      '- `severity`: "error", "warning", or "info"',
      '- `message`: What needs to be fixed or improved',
      '',
      'For `changes_requested`, list findings, a checklist with gaps, or both. Findings are optional otherwise.',
      'Run `git diff` against the base branch to read the full change.',
      '',
      '**Important:** You are read-only. Do not edit any files. Only review and provide feedback.',
    ].join('\n');
  }

  /**
   * User requests a review for a specific worker.
   */
  async requestReview(workerId: string): Promise<Agent | null> {
    return this.hireReviewer(workerId);
  }

  /**
   * Called when a reviewer finishes (either approved or user took over).
   * Cleans up the reviewer and processes the queue.
   */
  async dismissReviewer(reviewerId: string, outcome: 'approved' | 'dismissed' | 'needs_user'): Promise<void> {
    const reviewer = this.live.get(reviewerId);
    if (!reviewer || !reviewer.record.reviewingId) {
      // The reviewer already left, so End review only has the worker to free.
      const worker = [...this.live.values()].find((l) => l.record.reviewerId === reviewerId);
      if (worker) this.reviewerLeft(worker, 'Review dismissed');
      return;
    }

    const workerId = reviewer.record.reviewingId;
    const worker = this.live.get(workerId);

    await this.retireReviewer(reviewer);

    // Update worker
    if (worker) {
      const noted = outcome === 'approved' ? this.noteApproval(worker) : Promise.resolve();
      this.unlinkReviewer(worker);

      if (outcome === 'approved') {
        if (this.prMerged(worker)) this.setStatus(worker, 'pr_merged', '👍 Review passed, PR merged');
        else if (worker.record.prUrl) this.setStatus(worker, 'review', '👍 Review passed, PR ready');
        else this.setStatus(worker, 'idle', '👍 Review passed');
        this.bus.toast(`${worker.record.name}'s work was approved by ${reviewer.record.name}.`, 'done', workerId);
      } else if (outcome === 'needs_user') {
        if (!worker.record.prUrl) this.setReviewStopped(worker, true);
        this.goals.reviewStuck(worker.record, `${reviewer.record.name} handed ${worker.record.name}'s review to you before it passed.`);
        this.setStatus(worker, 'needs_you', 'Reviewer wants your call');
        this.bus.toast(`${reviewer.record.name} needs your call on ${worker.record.name}'s work.`, 'needs_you', workerId);
      } else {
        this.goals.reviewStuck(worker.record, `${worker.record.name}'s review was ended before it passed.`);
        this.rest(worker, 'Review dismissed');
      }
      this.bus.emit({ type: 'agent.updated', agent: this.view(worker) });
      void noted.then(() => this.afterReview(worker, outcome)).catch((err: Error) => console.warn(`[agents] Could not act on ${worker.record.name}'s review: ${err.message}`));
    }

    // Process the review queue
    void this.drainReviewQueue();
  }

  /** A reviewer out of the office, its session closed, its work under review left as it is. */
  private async retireReviewer(reviewer: LiveAgent): Promise<void> {
    const reviewerId = reviewer.record.id;
    // Out of the office first, so a second call while disposing finds nothing to do,
    // and its chat closes now rather than taking messages while the session closes.
    this.live.delete(reviewerId);
    this.bus.emit({ type: 'agent.removed', agentId: reviewerId });
    await reviewer.runner.dispose().catch(() => {});
    this.repos.updateAgent(reviewerId, { status: 'done', endedAt: new Date().toISOString() });
  }

  /** A worker's reviewer, if it has one, sent home without passing judgement. */
  private async sendReviewerHome(worker: LiveAgent): Promise<void> {
    const reviewer = worker.record.reviewerId ? this.live.get(worker.record.reviewerId) : undefined;
    this.unlinkReviewer(worker);
    if (reviewer?.record.reviewingId === worker.record.id) await this.retireReviewer(reviewer);
  }

  /** Retry on a goal task whose review stalled or stopped (issue #92): its reviewer goes home, and a fresh one reviews its work, through the review queue. */
  async retryReview(workerId: string): Promise<void> {
    const l = this.need(workerId);
    await this.sendReviewerHome(l);
    await this.hireReviewer(workerId);
  }

  /**
   * Count it as reviewed, on a goal task whose review stalled or stopped
   * (issue #92): the worker's latest commit counts as approved, and it goes on
   * as after a passed review. Refused while it has changes not yet committed,
   * which no approval of a commit covers.
   */
  async passReview(workerId: string): Promise<void> {
    const l = this.need(workerId);
    const { record } = l;
    if (record.worktreePath && (await workInProgress(record.worktreePath)).length) {
      throw new GoalError(`${record.name} has changes that aren't committed yet. Ask them to commit, then try again.`);
    }
    const head = await this.worktreeHead(record);
    if (!head) throw new GoalError(`${record.name}'s latest commit could not be read, so there is nothing to count as reviewed.`);
    await this.sendReviewerHome(l);
    record.approvedSha = head;
    this.repos.updateAgent(record.id, { approvedSha: head });
    this.setReviewStopped(l, false);
    this.setStatus(l, 'idle', '👍 Counted as reviewed');
    this.bus.toast(`${record.name}'s work was counted as reviewed.`, 'done', record.id);
    void this.drainReviewQueue();
    await this.afterReview(l, 'approved');
  }

  /**
   * With review before the PR on, an approval of work that has no PR yet is
   * the worker's go-ahead to open one, unless automation publishes it. Only an
   * approval of the worktree's latest commit counts: a commit made during the
   * review gets a review of its own. A Slack job opens its PR only when its
   * thread asked for one, so it hears through the job instead.
   */
  private async afterReview(worker: LiveAgent, outcome: 'approved' | 'dismissed' | 'needs_user'): Promise<void> {
    const { record } = worker;
    if (this.live.get(record.id) !== worker) return;
    if (this.automation?.onReviewed(this.view(worker), outcome)) return;
    if (outcome !== 'approved' || record.prUrl || !reviewsBeforePr(this.cfg, record.repoPath)) return;
    const head = await this.worktreeHead(record);
    if (this.live.get(record.id) !== worker || record.prUrl || record.reviewerId) return;
    if (!head) {
      this.setReviewStopped(worker, true);
      this.goals.reviewStuck(record, `${record.name}'s review passed, but its latest commit could not be read.`);
      this.setStatus(worker, 'needs_you', 'Could not read its latest commit');
      this.bus.toast(`${record.name}'s review passed, but its latest commit could not be read, so its PR waits for you.`, 'needs_you', record.id);
      return;
    }
    if (record.approvedSha !== head) {
      this.bus.toast(`${record.name} committed during its review, so its latest commit is reviewed again.`, 'info', record.id);
      await this.hireReviewer(record.id).catch((err: Error) => {
        this.setReviewStopped(worker, true);
        this.goals.reviewStuck(record, `${record.name}'s review could not start: ${err.message}`);
        this.setStatus(worker, 'needs_you', 'Could not start its review');
        this.bus.toast(`${record.name}'s work could not be reviewed: ${err.message}`, 'needs_you', record.id);
      });
      return;
    }
    // A goal task with no PR of its own is done once its review passes: the next task in its repo builds on it (issue #72).
    if (this.finishGoalTask(worker)) return;
    if (record.autoStart) {
      this.onJob?.({ kind: 'finished', agentId: record.id, approved: true });
      return;
    }
    await this.sendMessage(record.id, `The review passed for ${head.slice(0, 7)}. ${OPEN_PR_NOW}${await this.pushLessons(record.id)}`);
  }

  /**
   * Open the PR, for work whose review stopped before it had one (ASK-284):
   * the worker hears what a passed review tells it. Only when the chat offers
   * it, so no other work goes up without its review.
   */
  async openPr(workerId: string): Promise<void> {
    const l = this.need(workerId);
    if (l.record.prUrl) throw new HireError(`${l.record.name} already has a PR.`);
    if (!l.record.branch) throw new HireError(`${l.record.name} has no branch to open a PR from.`);
    if (!reviewActions(this.view(l), this.listAgents(), true).canOpenPr) {
      throw new HireError(`${l.record.name}'s work opens its PR once its review passes.`);
    }
    await this.sendMessage(workerId, `${OPEN_PR_NOW}${await this.pushLessons(workerId)}`);
  }

  /**
   * Publish the PR, for automated work whose job stopped short of it: the
   * office publishes the worker's latest commit, now if it is approved, else
   * once its review approves it.
   */
  async publishPr(workerId: string): Promise<{ prUrl: string | null }> {
    const l = this.need(workerId);
    if (l.record.prUrl) throw new HireError(`${l.record.name} already has a PR.`);
    if (!this.automation) throw new HireError(`${l.record.name} is not on automated work.`);
    return this.automation.publishNow(workerId);
  }

  /**
   * An automated job waiting on the user puts its worker at Needs you, so it never
   * sits idle with nothing offered; view() carries why. Not mid-turn, where
   * the turn's end decides, nor in review or with a PR, which say where it is.
   */
  jobNeedsYou(agentId: string): void {
    const l = this.live.get(agentId);
    if (!l) return;
    if (!isMidTurn(l.record.status) && !l.record.reviewerId && !l.record.prUrl) this.setStatus(l, 'needs_you', 'Its automated job needs you');
    this.bus.emit({ type: 'agent.updated', agent: this.view(l) });
  }

  /** Marks, or clears, a review that stopped before the worker had a PR. */
  private setReviewStopped(l: LiveAgent, stopped: boolean): void {
    if (!!l.record.reviewStopped === stopped) return;
    l.record.reviewStopped = stopped;
    this.repos.updateAgent(l.record.id, { reviewStopped: stopped });
  }

  private unlinkReviewer(worker: LiveAgent): void {
    worker.record.reviewerId = null;
    this.repos.updateAgent(worker.record.id, { reviewerId: null });
  }

  /**
   * A worker leaving the office takes its review with it: off the queue, and
   * its reviewer sent home. Call it once the worker is out of `live`, so the
   * reviewer going does not set the worker's status again.
   */
  private async endReviewOf(worker: LiveAgent): Promise<void> {
    const queued = this.reviewerQueue.findIndex((q) => q.workerId === worker.record.id);
    if (queued >= 0) this.reviewerQueue.splice(queued, 1);
    const reviewerId = worker.record.reviewerId;
    if (!reviewerId) return;
    this.unlinkReviewer(worker);
    if (this.live.get(reviewerId)?.record.reviewingId === worker.record.id) {
      await this.dismissReviewer(reviewerId, 'dismissed');
    }
  }

  /**
   * Frees a worker whose reviewer went home without passing judgement. One
   * still fixing findings is mid-turn, so it keeps working.
   */
  private reviewerLeft(worker: LiveAgent, bubble: string): void {
    this.unlinkReviewer(worker);
    if (worker.record.status === 'in_review' || this.onlyStalled(worker)) {
      this.goals.reviewStuck(worker.record, `${worker.record.name}'s reviewer left before the review passed.`);
      this.rest(worker, bubble);
    }
    this.bus.emit({ type: 'agent.updated', agent: this.view(worker) });
    void this.drainReviewQueue();
  }

  /** Processes the reviewer queue when a slot opens up. */
  private async drainReviewQueue(): Promise<void> {
    while (this.reviewerQueue.length && this.activeReviewerCount() < this.cfg.agents.review.maxConcurrent) {
      const next = this.reviewerQueue.shift();
      if (!next) break;

      const worker = this.live.get(next.workerId);
      if (!worker || worker.record.reviewerId) continue; // Worker gone or already has reviewer

      try {
        await this.hireReviewer(next.workerId);
      } catch (err) {
        console.error(`[agents] Could not hire reviewer from queue:`, (err as Error).message);
      }
    }
  }

  /* ---------- helpers (issue #638) ---------- */

  /** The helpers working for a lead, in the order it hired them. */
  private helpersOf(leadId: string): LiveAgent[] {
    return [...this.live.values()].filter((h) => h.record.helpingId === leadId);
  }

  /**
   * A worker hires a helper partway through its task, with hire_helper. It
   * takes no desk and stands at the lead's, like a reviewer. A split helper
   * builds its part in its own worktree, started from the lead's current
   * commit; verify and consult share the lead's worktree and only read it.
   * Returns what the lead is told.
   */
  private async hireHelper(
    leadId: string,
    req: { mode: HelperMode; brief: string; owns?: string; name?: string; runner?: RunnerChoice; model?: string },
  ): Promise<string> {
    const lead = this.need(leadId);
    this.refuseIfClosing(lead);
    const from = lead.record;
    if (from.builtInPam) throw new HireError('Pam hires workers with hire_worker, not helpers.');
    if (from.reviewingId) throw new HireError('A reviewer cannot hire helpers.');
    if (from.helpingId) throw new HireError('A helper cannot hire helpers of its own. Ask your lead with message_worker.');
    if (this.helpersOf(leadId).length >= MAX_HELPERS) {
      throw new HireError(`You already have ${MAX_HELPERS} helpers, the most at once. End one with end_helper first.`);
    }
    // The lead is mid-task, so it carries on rather than waiting in a queue.
    if (this.runningCount() >= this.cfg.agents.maxConcurrent) {
      throw new HireError(`All ${this.cfg.agents.maxConcurrent} workers the office runs at once are busy, so no helper was hired. Carry on yourself.`, 'full');
    }
    const split = req.mode === 'split';
    if (split && (!from.repoPath || !from.branch)) {
      throw new HireError('A split helper starts from your branch, and you have none yet. Start work on your plan first, or hire a consult helper to talk it through.');
    }
    if (split && !req.owns) throw new HireError('Say which part the split helper owns (owns): its files, folders or layer.');

    const runnerMode = req.runner ?? from.runnerMode;
    this.ensureRunnerEnabled(runnerMode);
    await this.ensureCliReady(runnerMode);
    const name = req.name ? this.checkName(req.name) : pickName([...this.live.values()].map((l) => l.record.name));
    const model = this.toolSetup(runnerMode === 'print' ? 'acp' : runnerMode, req.model).model ?? (runnerMode === from.runnerMode ? from.chosenModel : undefined);

    // A split helper's worktree sits beside the lead's, on a branch named
    // after it, from the lead's HEAD by commit: by branch name,
    // resolveBase would take an older pushed copy over the lead's own.
    let worktreePath = from.worktreePath;
    let branch = from.branch;
    let baseBranch = from.baseBranch;
    let uncommitted: string[] = [];
    if (split) {
      const repoPath = expandPath(from.repoPath!);
      const slug = slugify(name, 20) || 'helper';
      const plan: WorktreePlan = {
        repoPath,
        repoName: basename(repoPath),
        worktreePath: `${from.worktreePath}-${slug}`,
        branch: `${from.branch}-${slug}`,
        baseBranch: '',
      };
      try {
        plan.baseBranch = (await run('git', ['rev-parse', 'HEAD'], { cwd: from.worktreePath })).stdout.trim();
        // An old helper's unmerged branch is not this one's to carry on.
        const taken = await run('git', ['rev-parse', '--verify', '--quiet', `refs/heads/${plan.branch}`], { cwd: repoPath }).then(() => true, () => false);
        if (taken) throw new HireError(`A branch called ${plan.branch} is already there from an earlier helper. Pass another name.`);
        await createWorktree(plan);
        uncommitted = await workInProgress(from.worktreePath);
      } catch (err) {
        throw err instanceof HireError ? err : new HireError((err as Error).message);
      }
      this.refuseIfClosing(lead);
      worktreePath = plan.worktreePath;
      branch = plan.branch;
      // The commit it started from, which helper_done counts its own commits from.
      baseBranch = plan.baseBranch;
    }

    const id = `h-${randomUUID().slice(0, 8)}`;
    const owns = req.owns ?? null;
    const record: Agent = {
      id,
      builtInPam: false,
      ticketKey: `HELP-${from.ticketKey}`,
      ticketSummary: owns ? `${owns} · ${from.ticketSummary}` : `Helping ${from.name}: ${from.ticketSummary}`,
      name,
      deskIndex: -1,
      spaceId: from.spaceId,
      status: 'starting',
      bubble: `Walking over to ${from.name}`,
      activity: 'idle',
      repoPath: from.repoPath,
      worktreePath,
      branch,
      baseBranch,
      chatId: null,
      prUrl: null,
      runnerMode,
      model: null,
      adopted: false,
      kind: split ? 'ask' : 'research',
      workPlan: null,
      ...asAgentSetup(this.setupFor({ permission: split ? from.permission : 'ask', model: model ?? undefined, effort: split && runnerMode === from.runnerMode ? from.effort ?? undefined : undefined }, undefined, runnerMode)),
      look: DEFAULT_LOOK,
      persona: null,
      instructions: null,
      pendingPermission: null,
      pendingQuestion: null,
      suggestions: [],
      grants: [],
      conversationId: 0,
      conversations: [],
      queuedMessages: 0,
      waitingMessages: [],
      sessionLive: false,
      runningSince: null,
      lastError: null,
      errorType: null,
      errorAction: null,
      createdAt: new Date().toISOString(),
      endedAt: null,
      helpingId: leadId,
      helperMode: req.mode,
      helperOwns: owns,
    };

    const l: LiveAgent = {
      record,
      runner: this.makeRunner(record, null),
      queued: [],
      lastTool: null,
      pending: [],
      question: null,
      lastEventAt: Date.now(),
      turnText: '',
      streamBatch: [],
      streamTimer: null,
      interWorkerMessages: [],
      helperMessages: 0,
    };
    this.repos.insertAgent(record);
    record.conversationId = this.repos.startConversation(id, record.ticketSummary);
    this.repos.updateAgent(id, { conversationId: record.conversationId });
    this.live.set(id, l);
    this.wire(l);
    if (split) {
      this.writeMcpConfig(record, worktreePath);
      this.linkSkills(record, basename(record.repoPath!), worktreePath);
    }

    this.bus.emit({ type: 'agent.created', agent: this.view(l) });
    this.bus.emit({ type: 'agent.updated', agent: this.view(lead) });
    this.bus.toast(`${name} is helping ${from.name}${owns ? ` with ${owns}` : ''}.`, 'info', id);
    this.track('helper_hired', record, { choice: req.mode });

    const brief = this.briefFor(record, helperBrief(from, record, req.brief));
    void (async () => {
      try {
        await l.runner.start();
        this.say(id, 'brief', brief);
        await this.startTurn(l, brief);
        this.setStatus(l, 'working', `Helping ${from.name}`);
      } catch (err) {
        this.fail(l, (err as Error).message);
      }
    })();

    const where = split ? ` in ${worktreePath} on ${branch}, from your commit ${baseBranch!.slice(0, 7)}` : ', reading your worktree';
    const left = uncommitted.length
      ? ` ${name} starts from your last commit. Your ${uncommitted.length} uncommitted file${uncommitted.length === 1 ? '' : 's'} (${andList(uncommitted.slice(0, 5))}${uncommitted.length > 5 ? ' and more' : ''}) ${uncommitted.length === 1 ? "isn't" : "aren't"} in ${name}'s copy; commit and tell ${name} to merge if they need them.`
      : '';
    return `${name} (ID ${id}) is helping you (${req.mode})${where}. Talk with message_worker; ${name} reports back with helper_done.${left}`;
  }

  /**
   * A helper reports back: its summary, branch or checklist lands in the
   * lead's chat and wakes the lead, and the helper leaves once its turn ends.
   */
  private async helperDone(l: LiveAgent, args: Record<string, unknown>): Promise<{ ok: boolean; text: string }> {
    const lead = l.record.helpingId ? this.live.get(l.record.helpingId) : undefined;
    if (!lead) return { ok: false, text: 'Your lead has left the office. Stop here.' };
    if (l.helperDone) return { ok: false, text: 'You already reported back. Stop here.' };
    const summary = givenText(args.summary);
    if (!summary) return { ok: false, text: 'Say what you did or found (summary).' };
    const mode = l.record.helperMode ?? 'consult';
    const checks = Array.isArray(args.checks) ? (args.checks as RequirementCheck[]).filter((c) => c && typeof c.requirement === 'string') : [];
    if (mode === 'verify' && !checks.length) {
      return { ok: false, text: 'Include checks: one line per thing you checked, each met, partly_met or missing.' };
    }
    if (mode === 'split') {
      const dirty = await workInProgress(l.record.worktreePath);
      if (dirty.length) return { ok: false, text: `Commit your work first: ${andList(dirty.slice(0, 5))}${dirty.length > 5 ? ' and more are' : dirty.length === 1 ? ' is' : ' are'} not committed.` };
      const ahead = await run('git', ['rev-list', '--count', `${l.record.baseBranch}..HEAD`], { cwd: l.record.worktreePath })
        .then(({ stdout }) => Number(stdout.trim()), () => 0);
      if (!ahead) {
        return { ok: false, text: `Your branch ${l.record.branch} has no commits of its own. Commit your part first, or tell ${lead.record.name} with message_worker that there is nothing to add.` };
      }
    }
    l.helperDone = true;
    this.deliverInterWorkerMessage({
      kind: 'helper_done',
      fromId: l.record.id,
      fromName: l.record.name,
      toId: lead.record.id,
      toName: lead.record.name,
      note: summary,
      ...(checks.length ? { requirements: checks } : {}),
      createdAt: new Date().toISOString(),
    });
    return { ok: true, text: `Reported back to ${lead.record.name}. You leave when this turn ends; stop here.` };
  }

  /** A lead sends one of its helpers home, with end_helper. */
  private async endHelperFor(lead: LiveAgent, ref: string): Promise<{ ok: boolean; text: string }> {
    const helper = this.findWorker(ref);
    if (typeof helper === 'string') return { ok: false, text: helper };
    if (helper.record.helpingId !== lead.record.id) return { ok: false, text: `${helper.record.name} is not one of your helpers.` };
    await this.endHelper(helper, 'ended');
    const kept = helper.record.helperMode === 'split' ? ` Its branch ${helper.record.branch} stays until you merge it.` : '';
    return { ok: true, text: `${helper.record.name} has gone home.${kept}` };
  }

  /**
   * A helper leaves: reported back, sent home, or with its lead. A split
   * helper's worktree goes with it unless it holds uncommitted work; its
   * branch stays until the lead has merged it.
   */
  private async endHelper(h: LiveAgent, why: 'done' | 'ended'): Promise<void> {
    const { record } = h;
    if (this.live.get(record.id) !== h) return;
    // Out of the office first, so a second call while disposing finds nothing to do,
    // and its chat closes now rather than taking messages while the session closes.
    this.live.delete(record.id);
    this.bus.emit({ type: 'agent.removed', agentId: record.id });
    // Its lead's hand about their messages is no longer anyone's to answer.
    if (h.capAsk) this.takeDownAsk(record.helpingId ? this.live.get(record.helpingId) : undefined, h.capAsk, `${record.name} went home`);
    h.capAsk = undefined;
    this.clearPending(h);
    this.stopContext(h);
    await h.runner.dispose().catch(() => {});
    await this.userMcp.release(record.id).catch(() => {});
    this.repos.updateAgent(record.id, { status: 'done', endedAt: new Date().toISOString() });
    if (record.helperMode === 'split' && record.repoPath && record.branch) await this.removeHelperTree(record);
    this.track('helper_finished', record, {
      choice: record.helperMode ?? null,
      result: why === 'done' ? 'done' : 'fired',
      count: Math.min(1000, Math.max(1, h.helperMessages ?? 0)),
    });
    const lead = record.helpingId ? this.live.get(record.helpingId) : undefined;
    if (lead) {
      this.say(lead.record.id, 'tool', `${record.name} went home`);
      this.bus.emit({ type: 'agent.updated', agent: this.view(lead) });
      await this.cleanHelperBranches(lead);
    }
    const gone = this.repos.getAgent(record.id);
    if (gone) this.bus.emit({ type: 'agent.ended', agent: this.remembered(gone) });
    void this.drainQueue();
  }

  /** Every helper of a lead that is leaving goes with it. */
  private async endHelpersOf(lead: LiveAgent): Promise<void> {
    for (const h of this.helpersOf(lead.record.id)) await this.endHelper(h, 'ended');
  }

  /** Removes a split helper's worktree. Its commits are safe on its branch; uncommitted work keeps the folder. */
  private async removeHelperTree(record: Agent): Promise<void> {
    const { repoPath, worktreePath, branch } = record;
    const dirty = await workInProgress(worktreePath);
    if (dirty.length) {
      this.bus.toast(`${record.name} left uncommitted work, so ${worktreePath} stays put.`, 'info', record.helpingId ?? null);
      return;
    }
    await removeWorktree({ repoPath: expandPath(repoPath!), worktreePath, branch: branch! }, { force: true }).catch((err: Error) => {
      console.log(`[agents] helper ${record.name}: kept ${worktreePath}, ${err.message}`);
    });
  }

  /** Deletes the branches of a lead's helpers that have left, once the lead's branch has every commit of them. */
  private async cleanHelperBranches(lead: LiveAgent): Promise<void> {
    const { repoPath, worktreePath, branch } = lead.record;
    if (!repoPath || !branch) return;
    for (const helperBranch of this.repos.helperBranches(lead.record.id)) {
      const merged = await run('git', ['merge-base', '--is-ancestor', helperBranch, 'HEAD'], { cwd: worktreePath }).then(() => true, () => false);
      if (!merged) continue;
      await run('git', ['branch', '-D', helperBranch], { cwd: expandPath(repoPath) }).then(
        () => console.log(`[agents] ${lead.record.name} merged ${helperBranch}; deleted it`),
        () => undefined,
      );
    }
  }

  /** Whether a lead has split work with a helper, here now or already gone. */
  private hadSplitHelpers(lead: LiveAgent): boolean {
    return this.helpersOf(lead.record.id).some((h) => h.record.helperMode === 'split') || this.repos.helperBranches(lead.record.id).length > 0;
  }

  /** Of two workers, the one that is the other's helper, or null when neither is. */
  private helperPair(a: LiveAgent, b: LiveAgent): LiveAgent | null {
    if (a.record.helpingId === b.record.id) return a;
    if (b.record.helpingId === a.record.id) return b;
    return null;
  }

  private heldAtHelperCap(from: LiveAgent, to: LiveAgent, message: string): { helper: LiveAgent; sent: number } | null {
    const helper = this.helperPair(from, to);
    if (!helper) return null;
    const sent = helper.helperMessages ?? 0;
    if (sent >= this.helperAllowance(helper)) {
      this.askAboutHelperCap(helper, from, message);
      return { helper, sent };
    }
    helper.helperMessages = sent + 1;
    return null;
  }

  /** How many messages a lead and its helper may reach before the user is asked. */
  private helperAllowance(helper: LiveAgent): number {
    return helper.helperAllowance ?? helperMessageCap(helper.record.helperMode ?? 'consult');
  }

  /**
   * A lead and its helper have used up their messages: the lead raises its
   * hand once, to allow them more or send the helper home. The hand is a
   * lasting ask, so it stays up through the lead's turns until it is answered.
   */
  private askAboutHelperCap(helper: LiveAgent, from: LiveAgent, refused: string): void {
    const lead = helper.record.helpingId ? this.live.get(helper.record.helpingId) : undefined;
    if (!lead || helper.capAsk) return;
    const mode = helper.record.helperMode ?? 'consult';
    const cap = helperMessageCap(mode);
    this.track('helper_cap_reached', helper.record, { choice: mode });
    const what = helper.record.helperOwns ? `${mode}, ${helper.record.helperOwns}` : mode;
    const request = makePermissionRequest({
      title: `${lead.record.name} and ${helper.record.name} have sent each other ${helper.helperMessages ?? 0} messages`,
      detail: `${helper.record.name} is helping ${lead.record.name} (${what}). ${from.record.name}'s next message was held back:\n\n${truncate(refused, 400)}`,
      plain: `Let ${lead.record.name} and ${helper.record.name} send each other ${cap} more messages, or send ${helper.record.name} home`,
      options: [
        { id: 'allow', label: 'Allow more', kind: 'allow' },
        { id: 'deny', label: 'End helper', kind: 'deny' },
      ],
    });
    helper.capAsk = request.id;
    this.lastingAsks.add(request.id);
    this.officeAsks.set(request.id, (allow) => {
      this.lastingAsks.delete(request.id);
      helper.capAsk = undefined;
      if (allow) {
        helper.helperAllowance = (helper.helperMessages ?? 0) + cap;
        const other = from === helper ? lead : helper;
        void this.promptWith(from, `[Office note: the user allowed you and ${other.record.name} ${cap} more messages. Send the one that was held back, and carry on.]`).catch(() => undefined);
      } else {
        void this.endHelper(helper, 'ended');
      }
      // The hand went up on a lead that may have been resting; answering it starts no turn of its own.
      queueMicrotask(() => {
        if (this.live.get(lead.record.id) === lead && lead.record.status === 'working' && !lead.runner.isBusy && !lead.waking && !lead.queued.length) {
          this.rest(lead, allow ? `${helper.record.name} can carry on` : `${helper.record.name} went home`);
        }
      });
    });
    this.raiseHand(lead, request);
  }

  /** Builds the runner for the next turn, on the stored chat id when there is one. */
  private attachRunner(l: LiveAgent, chatId: string | null): 'resumed' | 'fresh' {
    l.runner = this.makeRunner(l.record, chatId);
    return chatId ? 'resumed' : 'fresh';
  }

  private freeDesk(spaceId: string): number {
    return this.claimDesk(-1, spaceId);
  }

  /** The preferred desk in a space when it is free, otherwise any free one there. -1 when the space is full. */
  private claimDesk(preferred: number, spaceId: string): number {
    const taken = this.takenDesks(spaceId);
    if (preferred >= 0 && preferred < DESK_COUNT && !taken.has(preferred)) return preferred;
    const free = Array.from({ length: DESK_COUNT }, (_, i) => i).filter((i) => !taken.has(i));
    return free.length ? free[Math.floor(Math.random() * free.length)]! : -1;
  }

  /** The desks taken in a space: every live worker there holds one, busy or not. */
  private takenDesks(spaceId: string): Set<number> {
    return new Set(
      [...this.live.values()].filter((l) => l.record.spaceId === spaceId && l.record.deskIndex >= 0).map((l) => l.record.deskIndex),
    );
  }

  /* ---------- spaces (issue #521) ---------- */

  /** Every space, in the strip's order. */
  listSpaces(): Space[] {
    return this.repos.listSpaces();
  }

  /** Whether a space has no free desk, so nobody can be hired or moved into it. */
  spaceFull(spaceId: string): boolean {
    return this.takenDesks(spaceId).size >= DESK_COUNT;
  }

  /** The space the user last viewed, where a hire that names none goes; Default once that space is gone. */
  viewedSpace(): Space {
    const id = this.repos.getMeta(VIEWED_SPACE_KEY);
    return (id ? this.repos.getSpace(id) : null) ?? this.repos.getSpace(MAIN_SPACE_ID)!;
  }

  /** Whether a hire that names no space would be refused, for the checks made before one. */
  viewedSpaceFull(): boolean {
    return this.spaceFull(this.viewedSpace().id);
  }

  /** Remembers the space the user is looking at. */
  viewSpace(spaceId: unknown): void {
    this.repos.setMeta(VIEWED_SPACE_KEY, this.needSpace(spaceId).id);
  }

  /** A space by its id or its name, any case, as Pam names one. */
  private namedSpace(given: unknown): Space {
    const named = typeof given === 'string' ? given.trim().toLowerCase() : '';
    const space = this.repos.listSpaces().find((s) => s.id === given || s.name.toLowerCase() === named);
    if (!space) throw new HireError(`No space is called "${String(given ?? '')}". Use a name from list_spaces.`, 'not_found');
    return space;
  }

  private needSpace(spaceId: unknown): Space {
    const space = typeof spaceId === 'string' ? this.repos.getSpace(spaceId) : null;
    if (!space) throw new HireError('That space is gone. Pick another one.', 'not_found');
    return space;
  }

  /** The space a hire is seated in: the one it asks for, else the one the user last viewed. */
  hireSpace(spaceId?: unknown): Space {
    return spaceId === undefined || spaceId === null ? this.viewedSpace() : this.needSpace(spaceId);
  }

  private spaceOf(record: Agent): Space {
    return this.repos.getSpace(record.spaceId) ?? this.viewedSpace();
  }

  private spaceName(raw: unknown, others: Space[]): string {
    const name = typeof raw === 'string' ? raw.trim() : '';
    if (!name || name.length > SPACE_NAME_MAX) throw new HireError(`Name the space in 1 to ${SPACE_NAME_MAX} characters.`);
    const taken = others.find((s) => s.name.toLowerCase() === name.toLowerCase());
    if (taken) throw new HireError(`There is already a space called ${taken.name}.`);
    return name;
  }

  private spacesChanged(): void {
    this.bus.emit({ type: 'spaces.updated', spaces: this.repos.listSpaces() });
  }

  /** Adds a space at the end of the strip, in the style given or the office's. */
  createSpace(name: unknown, style: unknown = null, origin: TrackingOrigin | null = null): Space {
    const spaces = this.repos.listSpaces();
    if (spaces.length >= MAX_SPACES) throw new HireError(`An office has at most ${MAX_SPACES} spaces.`);
    const space: Space = {
      id: `s-${randomUUID().slice(0, 8)}`,
      name: this.spaceName(name, spaces),
      style: spaceStyle(style),
      sort: Math.max(-1, ...spaces.map((s) => s.sort)) + 1,
    };
    this.repos.insertSpace(space);
    this.spacesChanged();
    // Counted, never named: a space's name can be a client's.
    this.track('space_created', null, { origin });
    return space;
  }

  /** Renames a space, sets its style (null for the office's), or saves a change to its hire settings over the ones saved. */
  updateSpace(spaceId: unknown, patch: { name?: unknown; style?: unknown; hire?: unknown }): Space {
    const space = this.needSpace(spaceId);
    const next: Partial<Pick<Space, 'name' | 'style'>> = {};
    if (patch.name !== undefined) next.name = this.spaceName(patch.name, this.repos.listSpaces().filter((s) => s.id !== space.id));
    if (patch.style !== undefined) next.style = spaceStyle(patch.style);
    if (patch.hire !== undefined && (!patch.hire || typeof patch.hire !== 'object')) throw new HireError('Pass the hire settings to save.');
    const hire = patch.hire === undefined ? undefined : mergeSpaceHire(space.hire, spaceHirePatch(patch.hire as Record<string, unknown>));
    this.repos.updateSpace(space.id, next);
    if (hire !== undefined) this.repos.setSpaceHire(space.id, hire);
    this.spacesChanged();
    return this.repos.getSpace(space.id)!;
  }

  /** Puts the spaces in a new order: every space's id, once each. */
  reorderSpaces(ids: unknown): void {
    const known = this.repos.listSpaces().map((s) => s.id);
    const valid = Array.isArray(ids) && ids.length === known.length && new Set(ids).size === ids.length && ids.every((id) => known.includes(id));
    if (!valid) throw new HireError('Pass every space’s id once, in the new order.');
    this.repos.reorderSpaces(ids as string[]);
    this.spacesChanged();
  }

  /** Why a space can't be deleted, or null: Default is never deleted, nor a space anyone is still in or a hire waits for. */
  private keptSpace(space: Space): string | null {
    if (space.id === MAIN_SPACE_ID) return `${space.name} is where everyone starts, so it stays.`;
    if ([...this.live.values()].some((l) => l.record.spaceId === space.id)) return `Move or fire everyone in ${space.name} first.`;
    // A queued hire keeps its space, so it would be dropped when a desk freed.
    if (this.hireQueue.some((q) => q.spaceId === space.id)) return `A hire is waiting for a desk in ${space.name}. Delete it once that worker has started.`;
    return null;
  }

  /** Deletes an empty space. */
  deleteSpace(spaceId: unknown): void {
    const space = this.needSpace(spaceId);
    const kept = this.keptSpace(space);
    if (kept) throw new HireError(kept);
    this.repos.deleteSpace(space.id);
    this.spacesChanged();
    this.track('space_deleted', null);
  }

  /** Switches every space drawn in a style that is gone, such as a deleted generated office, to another. */
  restyleSpaces(from: string, to: string): void {
    if (this.repos.restyleSpaces(from, to)) this.spacesChanged();
  }

  /**
   * Moves a worker to a free desk in another space, at once, and its reviewer
   * and helpers with it. Refused for a full space, for Pam, who is in every
   * space, and for a reviewer or helper on its own, which stays with its worker.
   */
  moveAgent(agentId: string, spaceId: unknown): Agent {
    const l = this.need(agentId);
    if (l.record.builtInPam) throw new HireError('Pam is in every space.');
    if (l.record.reviewingId) {
      const reviewed = this.live.get(l.record.reviewingId)?.record.name ?? 'the worker it reviews';
      throw new HireError(`A reviewer stays with the worker it reviews. Move ${reviewed} instead.`);
    }
    if (l.record.helpingId) {
      const lead = this.live.get(l.record.helpingId)?.record.name ?? 'the worker it helps';
      throw new HireError(`A helper stays with the worker it helps. Move ${lead} instead.`);
    }
    const space = this.needSpace(spaceId);
    if (l.record.spaceId === space.id) return this.view(l);
    const deskIndex = this.freeDesk(space.id);
    if (deskIndex < 0) throw new HireError(`${space.name} is full.`, 'full');
    this.seatIn(l, space.id, deskIndex);
    const reviewer = l.record.reviewerId ? this.live.get(l.record.reviewerId) : undefined;
    if (reviewer) this.seatIn(reviewer, space.id, reviewer.record.deskIndex);
    for (const h of this.helpersOf(agentId)) this.seatIn(h, space.id, h.record.deskIndex);
    this.track('worker_moved', null);
    return this.view(l);
  }

  private seatIn(l: LiveAgent, spaceId: string, deskIndex: number): void {
    l.record.spaceId = spaceId;
    l.record.deskIndex = deskIndex;
    this.repos.updateAgent(l.record.id, { spaceId, deskIndex });
    this.bus.emit({ type: 'agent.updated', agent: this.view(l) });
  }

  private makeRunner(record: Agent, chatId: string | null): AgentRunner {
    if (record.repoPath && !record.branch) {
      try {
        linkRepoSkillsIntoNotes(record.repoPath, record.worktreePath);
      } catch (err) {
        console.error(`[agents] could not link ${record.repoPath}'s skills for ${record.name}:`, (err as Error).message);
      }
    }
    // Pam has no worktree for Sync to link the general skills into, so Claude would see none.
    if (record.builtInPam) {
      try {
        linkGeneralSkillsInto(record.worktreePath);
      } catch (err) {
        console.error('[agents] could not link the general skills for Pam:', (err as Error).message);
      }
    }
    const opts = {
      worktreePath: record.worktreePath,
      chatId,
      model: record.chosenModel,
      effort: record.effort,
      permission: record.permission,
      readOnlyRepo: record.branch ? null : record.repoPath,
      // Read only beside a repo read only: once the worker has a worktree of
      // its own, nothing would stop it changing them.
      extraRepos: record.branch || !record.repoPath ? [] : (record.extraRepos ?? []),
      uploadsDir: uploadsDir(record.id),
      autoCompact: autoCompactFor(this.cfg, record.runnerMode),
      // Only the chat it resumes: a new one starts empty.
      context: chatId ? record.context : null,
      env: async () => (record.repoPath && this.githubEnv ? this.githubEnv(record.repoPath) : {}),
      mcpServers: async () => [
        ...this.sources
          .all()
          .filter((s) => s.workerTools())
          .map((s) => ({
            type: 'http' as const,
            name: s.id,
            url: `http://127.0.0.1:${this.cfg.port}/api/mcp/${s.id}`,
            headers: [{ name: SESSION_HEADER, value: ensureSessionToken() }],
          })),
        {
          type: 'http' as const,
          name: 'office',
          url: `http://127.0.0.1:${this.cfg.port}/api/mcp/office/${record.id}`,
          headers: [{ name: SESSION_HEADER, value: ensureSessionToken() }],
        },
        ...(this.usesFigma(record)
          ? [{
              type: 'http' as const,
              name: 'figma',
              url: `http://127.0.0.1:${this.cfg.port}/api/mcp/figma/${encodeURIComponent(record.id)}`,
              headers: [{ name: SESSION_HEADER, value: ensureSessionToken() }],
            }]
          : []),
        ...(await this.startUserMcp(record)),
      ],
    };
    return runnerFor(record.runnerMode, opts);
  }

  private workerTrackers(): string[] {
    return this.sources.all().filter((s) => s.id !== '8090' && s.workerTools()).map((s) => s.id);
  }

  workerTools(sourceId: string): WorkerToolProvider | null {
    return this.sources.workerTools(sourceId);
  }

  /** Whether a worker gets Figma: its repo has an account, or the default does. Pam hands work on and uses none. */
  private usesFigma(record: Agent): boolean {
    return !record.builtInPam && this.figma.accountFor(record.repoPath) !== null;
  }

  /** A worker's Figma tools, answered with the account of the repo it works in, or null when it has none. */
  figmaTools(agentId: string): WorkerToolProvider | null {
    const l = this.live.get(agentId);
    if (!l || !this.usesFigma(l.record)) return null;
    return new FigmaWorkerTools(this.figma, () => l.record.repoPath);
  }

  /** The user's servers that are on for a worker. Pam hands work on and uses none of them. */
  private userMcpFor(record: Agent): EnabledMcpServer[] {
    if (record.builtInPam) return [];
    try {
      return enabledMcpServers(record.repoPath);
    } catch (err) {
      console.error('[agents] could not read the MCP servers:', (err as Error).message);
      return [];
    }
  }

  /** Where a worker's servers run, as the tool would run them: its worktree, else the repo it is reading. */
  private userMcpCwd(record: Agent): string {
    return record.branch || !record.repoPath ? record.worktreePath : record.repoPath;
  }

  /**
   * Starts the worker's servers for the session about to open. One that fails
   * is reported and left out of the session; the worker starts without it.
   */
  private async startUserMcp(record: Agent): Promise<HttpMcpServer[]> {
    const cwd = this.userMcpCwd(record);
    const served: string[] = [];
    const started = await Promise.all(this.userMcpFor(record).map(async (server): Promise<HttpMcpServer[]> => {
      try {
        await this.userMcp.start(record.id, server, cwd);
        recordMcpError(server.key, null);
      } catch (err) {
        const message = (err as Error).message;
        recordMcpError(server.key, message);
        if (err instanceof McpSignInError) {
          // The user's to finish, so it is their issue, not ours, and the toast is no office error.
          this.bus.toast(`${message} ${record.name} starts this session without it.`, 'needs_you', record.id);
          this.trackError(record, message, { workerId: null, error: 'auth', phase: 'mcp_start' }, { names: [server.name] });
          return [];
        }
        this.bus.toast(`The ${server.name} MCP server did not start for ${record.name}, so this session goes without it: ${truncate(message, 160)}`, 'error', record.id, 'mcp');
        // Without the worker: it starts anyway, so this is not its error.
        this.trackError(record, message, { workerId: null, error: 'mcp_start', phase: 'mcp_start' }, { names: [server.name] });
        return [];
      }
      const name = mcpRunnerName(server.name);
      served.push(server.key);
      return [{
        type: 'http',
        name,
        url: `http://127.0.0.1:${this.cfg.port}/api/mcp/user/${encodeURIComponent(record.id)}/${encodeURIComponent(name)}`,
        headers: [{ name: SESSION_HEADER, value: ensureSessionToken() }],
      }];
    }));
    // Its calls to these count when they reach the office, after any Ask first.
    this.toolkit.serving(record.id, served);
    return started.flat();
  }

  /**
   * One of the user's servers as the office's endpoint serves it to a worker, or
   * null when it is not on for that worker. A call to an Ask first server
   * waits for the user, whatever the worker's level or auto mode.
   */
  userTools(agentId: string, name: string): WorkerToolProvider | null {
    const l = this.live.get(agentId);
    const find = () => (l ? this.userMcpFor(l.record).find((s) => mcpRunnerName(s.name) === name) ?? null : null);
    if (!l || !find()) return null;
    const off = { content: [{ type: 'text' as const, text: `${name} was turned off in the Toolkit.` }], isError: true };
    return {
      listTools: async () => {
        const server = find();
        if (!server) return [];
        try {
          return await this.userMcp.listTools(agentId, server, this.userMcpCwd(l.record));
        } catch (err) {
          recordMcpError(server.key, (err as Error).message);
          throw err;
        }
      },
      callTool: async (tool, args) => {
        const server = find();
        if (!server) return off;
        if (server.askFirst && !(await this.askFirst(l, server, tool, args))) {
          return { content: [{ type: 'text', text: 'The user denied this call. Find another way.' }], isError: true };
        }
        this.toolkit.mcpCall(l.record, server.key);
        try {
          return await this.userMcp.callTool(agentId, server, this.userMcpCwd(l.record), tool, args);
        } catch (err) {
          return { content: [{ type: 'text', text: scrubSecrets((err as Error).message, server) }], isError: true };
        }
      },
    };
  }

  /** Holds a call to an Ask first server until the user answers it in the panel. */
  private askFirst(l: LiveAgent, server: EnabledMcpServer, tool: string, args: Record<string, unknown>): Promise<boolean> {
    const request = makePermissionRequest({
      title: `${server.name}: ${tool}`,
      detail: Object.keys(args).length ? truncate(JSON.stringify(args, null, 2), 400) : null,
      plain: `Use ${tool} on ${server.name}, which you set to ask first`,
    });
    return new Promise((resolve) => {
      this.officeAsks.set(request.id, resolve);
      this.raiseHand(l, request);
    });
  }

  /**
   * post_to_slack: only to a channel the owner picked in the message that
   * started this turn, so text the worker only read can't name one. The owner
   * sees the exact text that would go out, every time, full auto or not, and
   * no answer is remembered.
   */
  private async postToSlack(l: LiveAgent, args: Record<string, unknown>): Promise<{ ok: boolean; message: string }> {
    const slack = this.slack;
    if (!slack) return { ok: false, message: 'Slack is not available in this office.' };
    const want = (givenText(args.channel) ?? '').replace(/^#/, '').toLowerCase();
    const text = givenText(args.text);
    if (!text) return { ok: false, message: 'Say what to post (text).' };
    const picked = l.turnChannels ?? [];
    const channel = picked.find((c) => c.id.toLowerCase() === want || c.name.toLowerCase() === want);
    if (!channel) {
      const which = picked.length ? ` In this message that is ${picked.map((c) => `#${c.name}`).join(', ')}.` : ' The owner picked none in this message.';
      return { ok: false, message: `You can only post in a channel the owner picked with # in the message you are answering.${which} Nothing was posted.` };
    }
    const clean = slack.publicText(text);
    if (clean.length > SLACK_POST_MAX) return { ok: false, message: `That is too long for one Slack post. Keep it under ${SLACK_POST_MAX - 200} characters. Nothing was posted.` };
    const request = makePermissionRequest({ title: `Post in #${channel.name}:`, detail: clean });
    const allowed = await new Promise<boolean>((resolve) => {
      this.officeAsks.set(request.id, resolve);
      this.raiseHand(l, request);
    });
    if (!allowed) return { ok: false, message: `The owner refused this post, so nothing was posted in #${channel.name}.` };
    return slack.say(channel, clean, l.record.name);
  }

  /**
   * A runner's own prompt for a tool of an Ask first server. The office asks
   * The user when the call reaches it, so this one goes through without a second.
   */
  private asksAtTheCall(l: LiveAgent, request: PermissionRequest): boolean {
    const server = /^mcp__(.+?)__/.exec(request.title)?.[1];
    return !!server && this.userMcpFor(l.record).some((s) => s.askFirst && mcpRunnerName(s.name) === server);
  }

  /**
   * Drops what the worker was waiting on. A call the office held for the user is
   * refused, so it does not hang. A lasting ask stays up.
   */
  private clearPending(l: LiveAgent): void {
    for (const p of l.pending) {
      if (this.lastingAsks.has(p.id)) continue;
      const office = this.officeAsks.get(p.id);
      if (!office) continue;
      this.officeAsks.delete(p.id);
      office(false);
    }
    l.pending = l.pending.filter((p) => this.lastingAsks.has(p.id));
  }

  /** A lasting ask still up keeps the worker's hand raised over what the turn that just ended or stopped said; an error still shows as one. */
  private keepHandUp(l: LiveAgent): void {
    const ask = l.pending[0];
    if (!ask || this.live.get(l.record.id) !== l) return;
    if (l.record.status !== 'needs_you' && l.record.status !== 'error' && l.record.status !== 'done') this.setStatus(l, 'needs_you', truncateLabel(ask.title, 46));
  }

  /** Takes down an office ask that no longer applies, as when the helper it is about goes home. */
  private takeDownAsk(l: LiveAgent | undefined, requestId: string, bubble: string): void {
    this.officeAsks.delete(requestId);
    this.lastingAsks.delete(requestId);
    if (!l || !l.pending.some((p) => p.id === requestId)) return;
    const shown = l.pending[0]?.id === requestId;
    l.pending = l.pending.filter((p) => p.id !== requestId);
    if (!shown) return;
    this.bus.emit({ type: 'agent.permission', agentId: l.record.id, request: l.pending[0] ?? null });
    if (l.pending[0]) this.setStatus(l, 'needs_you', truncateLabel(l.pending[0].title, 46));
    else if (l.record.status === 'needs_you' && !l.question) {
      if (l.runner.isBusy) this.setStatus(l, l.askedWhile ?? 'working', bubble);
      else this.rest(l, bubble);
    }
  }

  /**
   * Check if a worker is rate-limited for inter-worker messages.
   * Returns true if rate limit exceeded.
   */
  private isRateLimited(l: LiveAgent): boolean {
    const now = Date.now();
    const windowMs = 60_000; // 1 minute window
    // Clean old timestamps
    l.interWorkerMessages = l.interWorkerMessages.filter((t) => now - t < windowMs);
    return l.interWorkerMessages.length >= INTER_WORKER_LIMITS.rateLimit;
  }

  /**
   * Record an inter-worker message for rate limiting.
   */
  private recordInterWorkerMessage(l: LiveAgent): void {
    l.interWorkerMessages.push(Date.now());
  }

  /**
   * Deliver an inter-worker message to the recipient.
   * The message appears in the recipient's chat with a sender label.
   */
  private deliverInterWorkerMessage(message: InterWorkerMessage, forwarded = false, hireAsk = false): void {
    const recipient = this.live.get(message.toId);
    if (!recipient) return;
    const from = this.live.get(message.fromId);
    const replying = !hireAsk && from?.replyTo === message.toId;
    if (from && replying) from.replyTo = null;
    const talking = !hireAsk && (message.kind === 'handoff' || message.kind === 'tell_pam');
    const question = talking && endsWithQuestion(message.note ?? '');
    if (from && (forwarded || replying) && question) (from.owesReply ??= new Set()).add(message.toId);
    const owed = talking && !!recipient.owesReply?.delete(message.fromId);
    const asks = talking && (!(forwarded || replying) || question || owed);

    // Format the message for the recipient
    let text: string;
    switch (message.kind) {
      case 'findings':
        text = `**From ${message.fromName} (reviewer):**\n\n`;
        if (message.outcome === 'approved') text += '👍 Approved. Nothing needs fixing.\n\n';
        else if (message.outcome === 'needs_user') text += 'This needs a decision from the user before it goes further.\n\n';
        else text += 'Please cover the unmet requirements and address the findings below, then ask for a re-check:\n\n';
        if (message.requirements?.length) {
          text += '**Requirements**\n\n';
          for (const r of message.requirements) {
            const icon = r.status === 'met' ? '✅' : r.status === 'partly_met' ? '🟡' : '❌';
            text += `${icon} ${r.requirement}${r.evidence ? `: ${r.evidence}` : ''}\n`;
          }
          text += '\n';
        }
        if (message.findings?.length) {
          text += '**Findings**\n\n';
          for (const f of message.findings) {
            const loc = f.line ? `${f.file}:${f.line}` : f.file;
            const icon = f.severity === 'error' ? '❌' : f.severity === 'warning' ? '⚠️' : 'ℹ️';
            text += `${icon} **${loc}** (${f.severity}): ${f.message}\n`;
          }
        }
        if (message.note) text += `\n${message.note}`;
        break;

      case 'ready_for_recheck':
        text = `**From ${message.fromName}:**\n\nReady for re-check.`;
        if (message.note) text += ` ${message.note}`;
        text += '\n\nCheck every requirement again and send the full checklist with your decision.';
        break;

      case 'tell_pam':
        text = `**From ${message.fromName}:**\n\n${message.note || '(no message)'}`;
        break;

      case 'handoff':
        text = forwarded
          ? `**From ${message.fromName} (their reply, passed on by the office):**\n\n${message.note || ''}`
          : `**From ${message.fromName}:**\n\n${message.note || ''}`;
        if (message.files?.length) {
          text += `\n\nAttached files: ${message.files.join(', ')}`;
        }
        break;

      case 'helper_done': {
        const helper = this.live.get(message.fromId)?.record;
        text = `**From ${message.fromName} (helper, ${helper?.helperMode ?? 'done'}):**\n\n${message.note || ''}`;
        if (message.requirements?.length) {
          text += '\n\n**Checks**\n\n';
          for (const r of message.requirements) {
            const icon = r.status === 'met' ? '✅' : r.status === 'partly_met' ? '🟡' : '❌';
            text += `${icon} ${r.requirement}${r.evidence ? `: ${r.evidence}` : ''}\n`;
          }
        }
        if (helper?.helperMode === 'split' && helper.branch) {
          text += `\n\nMy work is on \`${helper.branch}\`. Merge it into yours with \`git merge ${helper.branch}\`, resolve any conflicts and run the tests. The branch is deleted once it is merged.`;
        }
        break;
      }
    }

    if (asks) {
      text += message.fromId === PAM_ID
        ? '\n\nTo reply, use the office tell_pam tool.'
        : `\n\nTo reply, use the office message_worker tool with worker_id ${message.fromId}.`;
    }

    // Add to the recipient's chat as if it came from the office
    this.say(recipient.record.id, 'agent', text);

    // Log the exchange in the sender's chat too
    const sender = this.live.get(message.fromId);
    if (sender) {
      const ack = message.kind === 'findings'
        ? `Sent findings to ${message.toName}.`
        : message.kind === 'ready_for_recheck'
          ? `Told ${message.toName} you're ready for re-check.`
          : message.kind === 'tell_pam'
            ? `Told Pam: "${truncate(message.note || '', 60)}"`
            : message.kind === 'helper_done'
              ? `Reported back to ${message.toName}.`
              : forwarded
                ? `Passed your reply on to ${message.toName}.`
                : `Sent message to ${message.toName}.`;
      this.say(sender.record.id, 'tool', ack);
    }

    // Emit scene event for animation
    this.bus.emit({
      type: 'agent.bubble',
      agentId: message.fromId,
      bubble: message.kind === 'findings' ? `Reviewing ${message.toName}'s work` : `Messaging ${message.toName}`,
      plain: null,
    });

    // A decision that ends the review is for the record, not something to act on.
    if (message.kind === 'findings' && message.outcome !== 'changes_requested') return;

    void this.promptWith(recipient, text, asks ? message.fromId : undefined)
      .then(() => {
        if (message.kind === 'findings' && recipient.record.status === 'working') {
          this.setStatus(recipient, 'fixing_findings', 'Fixing review findings');
          this.onJob?.({ kind: 'review', agentId: recipient.record.id });
        }
      })
      .catch((err) => {
        console.error(`[agents] could not deliver ${message.fromName}'s message to ${message.toName}:`, (err as Error).message);
      });
  }

  /**
   * Hands the worker's fixes back to its reviewer, or the review to the user
   * once the round cap is used up.
   */
  private askForRecheck(l: LiveAgent, note: string | undefined): { ok: boolean; text: string } {
    const reviewer = l.record.reviewerId ? this.live.get(l.record.reviewerId) : undefined;
    if (!reviewer) return { ok: false, text: 'Your reviewer is no longer active.' };
    if (reviewer.closing) return { ok: false, text: closingText(reviewer) };

    const rounds = (l.record.reviewRounds ?? 0) + 1;
    const cap = INTER_WORKER_LIMITS.maxReviewRounds;
    if (rounds > cap) {
      void this.dismissReviewer(reviewer.record.id, 'needs_user');
      return { ok: false, text: `Review round cap (${cap}) reached. The user will review from here.` };
    }
    // In memory only, not persisted.
    l.record.reviewRounds = rounds;

    this.recordInterWorkerMessage(l);
    this.setStatus(l, 'in_review', `${reviewer.record.name} is re-checking`);
    // As at the start of a review: read before the reviewer hears, so its approval covers only what it was asked to re-check.
    this.markReviewSha(l);
    this.deliverInterWorkerMessage({
      kind: 'ready_for_recheck',
      fromId: l.record.id,
      fromName: l.record.name,
      toId: reviewer.record.id,
      toName: reviewer.record.name,
      note,
      createdAt: new Date().toISOString(),
    });
    return { ok: true, text: `Told ${reviewer.record.name} you're ready for re-check (round ${rounds}/${cap}).` };
  }

  /**
   * Hands an office message to the recipient's agent, already recorded in its
   * chat: a sleeping worker is woken, a busy or starting one reads it next turn.
   */
  private async promptWith(l: LiveAgent, text: string, replyTo?: string): Promise<void> {
    this.refuseIfClosing(l);
    await this.settled(l);
    this.refuseIfClosing(l);
    text = this.takeIdentityNote(l) + this.takeWorktreeNote(l) + text;
    if (l.runner.isBusy || l.waking || l.record.status === 'starting') {
      l.queued.push({ text, files: [], replyTo });
      this.bus.emit({ type: 'agent.updated', agent: this.view(l) });
      return;
    }
    if (!l.runner.isStarted) return this.wake(l, text, [], [], null, [], replyTo);
    l.turnText = '';
    await this.startTurn(l, text, [], [], replyTo);
    this.setStatus(l, l.record.reviewingId ? 'reviewing' : 'working', 'Reading a message');
  }

  /** Office workers named as `@Name` in a message, whether typed or picked from the @-menu. */
  private mentionedIn(fromId: string, text: string): LiveAgent[] {
    const lower = text.toLowerCase();
    return [...this.live.values()].filter((w) => {
      if (w.record.id === fromId) return false;
      const at = `@${w.record.name.toLowerCase()}`;
      for (let i = lower.indexOf(at); i !== -1; i = lower.indexOf(at, i + 1)) {
        if (!/[\p{L}\p{N}_-]/u.test(lower[i + at.length] ?? '')) return true;
      }
      return false;
    });
  }

  /**
   * Tells the agent who an @-mention means. Without it a name like Eve reads
   * as anyone, and Pam went looking for an Eve in the ticket tracker.
   */
  private mentionNote(mentioned: LiveAgent[]): string {
    if (!mentioned.length) return '';
    const lines = mentioned.map((w) =>
      w.record.builtInPam
        ? '- @Pam is the office manager. Reach her with the office tell_pam tool.'
        : `- @${w.record.name} is a worker in this office (ID ${w.record.id}). Reach them with the office message_worker tool.`,
    );
    return `\n\n[Office note: these @-mentions are workers in The Agent Office, not people in other systems.\n${lines.join('\n')}]`;
  }

  /** A worker by ID or by name (ignoring case), or why there isn't exactly one. */
  private findWorker(ref: string): LiveAgent | string {
    const byId = this.live.get(ref);
    if (byId) return byId;
    const wanted = ref.replace(/^@/, '').toLowerCase();
    const named = [...this.live.values()].filter((w) => w.record.name.toLowerCase() === wanted);
    if (named.length === 1) return named[0]!;
    if (named.length > 1) return `More than one worker is called ${ref}. Use the ID from list_workers.`;
    return `No worker called ${ref} is in the office. Use list_workers to see who is here.`;
  }

  /**
   * Office tools available to all workers. The tools offered depend on the worker's role:
   * - Pam: hire_worker
   * - Reviewers: send_findings
   * - Workers being reviewed: ready_for_recheck
   * - Everyone: message_worker
   * - Other workers: tell_pam
   */
  officeTools(agentId: string): WorkerToolProvider | null {
    const l = this.live.get(agentId);
    if (!l) return null;

    const isPam = l.record.builtInPam;
    const isReviewer = !!l.record.reviewingId;
    const isBeingReviewed = !!l.record.reviewerId;

    // Build the tool list based on role
    type ToolDef = {
      name: string;
      description: string;
      inputSchema: { type: 'object'; properties?: Record<string, object>; required?: string[] };
    };
    const tools: ToolDef[] = [];

    // Pam's hire tool
    if (isPam) {
      tools.push({
        name: 'hire_worker',
        description: 'Hire a worker for a ticket or a free-form task. The normal worker limit and queue apply.',
        inputSchema: {
          type: 'object' as const,
          properties: {
            ...HIRE_WORKER_PROPERTIES,
            request_id: {
              type: 'string',
              description: "The id of a worker's hire request (hr-…). Its task, model and effort are used; anything you pass as well wins. For a worker's request, ask the user for the repo first and pass it as repo; the worker's own repo is only a suggestion.",
            },
            study: {
              type: 'boolean',
              description: "Hire a read-only worker that reads the repo's last merged PRs and saves the rules its reviewers repeat as lessons. Needs repo; the task is the office's own. Uses the user's agent tokens.",
            },
            prs: { type: 'number', description: `With study: how many merged PRs to read, ${PAST_REVIEWS_DEFAULT} unless given, 100 at most.` },
          },
        },
      });
      tools.push({
        name: 'list_repos',
        description: 'List the repos on this Mac that a worker can be hired into, with name, path and base branch.',
        inputSchema: { type: 'object' as const, properties: {} },
      });
      tools.push({
        name: 'find_capability',
        description: 'Look up what the app can do: up to 5 settings or screens matching a question about the app, each with its id, where it is and what it does.',
        inputSchema: {
          type: 'object' as const,
          properties: { query: { type: 'string', description: "The user's question in a few words, such as 'connect Linear' or 'turn on voice'" } },
          required: ['query'],
        },
      });
      tools.push({
        name: 'open_screen',
        description: "Open a setting or screen in the user's office, by an id from find_capability.",
        inputSchema: {
          type: 'object' as const,
          properties: { id: { type: 'string', description: 'The id find_capability gave' } },
          required: ['id'],
        },
      });
      tools.push({
        name: 'what_is_new',
        description: "What arrived in the app's recent releases: everything from the last three that brought something, or everything after a version given, each with its id and version.",
        inputSchema: {
          type: 'object' as const,
          properties: { since: { type: 'string', description: 'A version such as 0.14.0, for what came after it' } },
        },
      });
      const spaceArg = { type: 'string', description: "The space's name or id, from list_spaces" };
      tools.push({
        name: 'list_spaces',
        description: 'List the spaces: named groups of workers, each with its own desks. Says how many workers each has and which one is on screen.',
        inputSchema: { type: 'object' as const, properties: {} },
      });
      tools.push({
        name: 'create_space',
        description: `Add a space at the end of the space strip. An office has at most ${MAX_SPACES}, each with its own name.`,
        inputSchema: {
          type: 'object' as const,
          properties: { name: { type: 'string', description: `Its name, 1 to ${SPACE_NAME_MAX} characters` } },
          required: ['name'],
        },
      });
      tools.push({
        name: 'rename_space',
        description: 'Rename a space.',
        inputSchema: {
          type: 'object' as const,
          properties: { space: spaceArg, name: { type: 'string', description: `The new name, 1 to ${SPACE_NAME_MAX} characters` } },
          required: ['space', 'name'],
        },
      });
      tools.push({
        name: 'delete_space',
        description: 'Delete an empty space. The first space, where everyone starts, always stays, and a space with workers in it or a hire waiting for it is refused. The office shows the user an Approve / Deny card, and deletes it only once they press Approve.',
        inputSchema: {
          type: 'object' as const,
          properties: { space: spaceArg },
          required: ['space'],
        },
      });
      tools.push({
        name: 'switch_space',
        description: "Show another space in the user's office. Hires that name no space go there.",
        inputSchema: { type: 'object' as const, properties: { space: spaceArg }, required: ['space'] },
      });
      const settingArgs = {
        id: { type: 'string', description: 'A setting id from find_capability' },
        part: { type: 'string', description: `Which part of a setting, as get_setting says: for worker-instructions ${WORKER_INSTRUCTIONS.join(', ')}; for coding-agents and auto-compact an agent such as codex, or codex.model; for voice, rewrite` },
      };
      tools.push({
        name: 'get_setting',
        description: 'Read what a setting is set to now, by its id from find_capability, and what it takes.',
        inputSchema: { type: 'object' as const, properties: settingArgs, required: ['id'] },
      });
      tools.push({
        name: 'set_setting',
        description:
          "Change a setting the office saves, by its id from find_capability, as its card in Settings would. For full auto, new workers' permission level and worker instructions the office shows the user an Approve / Deny card first, and changes it only once they press Approve. Settings saved in the browser, connectors, repos and the account can't be changed here; open their screen instead.",
        inputSchema: {
          type: 'object' as const,
          properties: {
            ...settingArgs,
            value: { type: 'string', description: 'The new value, as get_setting says it takes: true or false, a word, a percent, or the text' },
          },
          required: ['id', 'value'],
        },
      });
      tools.push({
        name: 'draft_ticket_from_report',
        description:
          "Draft a ticket for the user's tracker from an issue report link the user pasted, and show it in your chat as a card they can edit, with a File ticket button. Without title and description a model drafts it from the report; with them, the card shows yours, for changes the user asked for. You never file it: the user checks it and presses File ticket. The description always ends with the report's link. Never write the password yourself: the office adds it to the ticket when the user files it.",
        inputSchema: {
          type: 'object' as const,
          properties: {
            link: { type: 'string', description: 'The report link, whole, with its #key' },
            title: { type: 'string', description: 'A changed title, when the user asked for one' },
            description: { type: 'string', description: 'A changed description in Markdown, when the user asked for one' },
            type: { type: 'string', description: 'Bug, Task or User Story' },
            priority: { type: 'string', description: 'High, Medium or Low, where the tracker has priorities' },
          },
          required: ['link'],
        },
      });
      tools.push({
        name: 'submit_feedback',
        description:
          "Draft feedback for The Agent Office's public repo, when the app can't do what the user asked or seems broken, and show it in your chat as a card they can edit, with an Open on GitHub button that posts it from their own account. Call it only after the user said yes. The office adds the app version, agent and macOS version. It is public: never put a repo name, ticket key, worker name, file path or code in it.",
        inputSchema: {
          type: 'object' as const,
          properties: {
            kind: { type: 'string', enum: ['bug', 'feature'], description: 'bug for something broken, feature for something the app cannot do' },
            title: { type: 'string', description: `A short title, ${FEEDBACK_TITLE_MAX} characters at most` },
            problem: { type: 'string', description: `For a bug, what happened; for a feature, the problem it solves. A few plain sentences, ${FEEDBACK_BOX_MAX} characters at most` },
            wanted: { type: 'string', description: `For a bug, what the user expected instead; for a feature, how they want it to work. A few plain sentences, ${FEEDBACK_BOX_MAX} characters at most` },
          },
          required: ['kind', 'title', 'problem', 'wanted'],
        },
      });
      if (this.pamGoals()) {
        const { maxTasks } = this.cfg.goals;
        tools.push({
          name: 'propose_plan',
          description: `Propose a mission: work bigger than one task, as at most ${maxTasks} tasks, each one worker's part in one repo. Tasks in one repo run one after another, each building on the branch of the one before, with no PR of their own; the last one in each repo opens the mission's one PR there. The office shows the user the plan as a card with Approve and start, Edit and Discard, and warns about any repo whose PR can never merge itself. Nothing starts until they approve, and the repos in new_repos are made only then. A loop of tasks waiting on each other, too many tasks or an unknown repo is refused.`,
          inputSchema: { type: 'object' as const, properties: planProperties(maxTasks), required: ['title', 'tasks'] },
        });
        tools.push({
          name: 'update_plan',
          description: "Change a mission's plan, given whole again. Tasks that have started keep their number and stay as they are. An approved mission waits for the user to approve it again on its card.",
          inputSchema: { type: 'object' as const, properties: { goal_id: GOAL_ID, ...planProperties(maxTasks) }, required: ['goal_id', 'title', 'tasks'] },
        });
        tools.push({
          name: 'goal_status',
          description: 'Where goals stand: each task, its worker, PR and what blocks it. Give goal_id for one goal with its briefs, or leave it out for every goal still open.',
          inputSchema: { type: 'object' as const, properties: { goal_id: GOAL_ID } },
        });
        tools.push({
          name: 'start_ready_tasks',
          description: "Hire for every task of a running mission whose tasks it waits on are finished, through the normal hire path, its desk limit and queue. The office does this itself as each task finishes; use it after the user unblocks something.",
          inputSchema: { type: 'object' as const, properties: { goal_id: GOAL_ID }, required: ['goal_id'] },
        });
        tools.push({
          name: 'retry_task',
          description: "Retry a mission task whose review stalled or stopped, as the user's Retry on the Missions tab does: its reviewer goes home and a fresh one reviews the work. Only for a stuck review, and once a task: if its review gets stuck again, or the task needs anything else, ask the user.",
          inputSchema: { type: 'object' as const, properties: { goal_id: GOAL_ID, task: { type: 'number', description: "The task's number in the plan" } }, required: ['goal_id', 'task'] },
        });
        tools.push({
          name: 'pause_goal',
          description: 'Hold a running mission: no task starts and no PR of it merges itself until it is resumed. Its workers keep working.',
          inputSchema: { type: 'object' as const, properties: { goal_id: GOAL_ID }, required: ['goal_id'] },
        });
        tools.push({
          name: 'resume_goal',
          description: 'Carry a paused mission on, starting the tasks that are ready.',
          inputSchema: { type: 'object' as const, properties: { goal_id: GOAL_ID }, required: ['goal_id'] },
        });
        tools.push({
          name: 'cancel_goal',
          description: 'Stop a mission for good. Its workers stay at their desks for the user to finish with.',
          inputSchema: { type: 'object' as const, properties: { goal_id: GOAL_ID }, required: ['goal_id'] },
        });
      }
    }

    // A goal's workers read its plan, the other tasks' briefs too (issue #72).
    if (!isPam && l.record.goalId != null) {
      tools.push({
        name: 'goal_status',
        description: 'Your mission as it stands: every task with its brief, worker, PR and state. Read only.',
        inputSchema: { type: 'object' as const, properties: {} },
      });
    }

    // Reviewer tools
    if (isReviewer) {
      tools.push({
        name: 'send_findings',
        description: 'Send your review decision to the worker you are reviewing, with a checklist of the ticket requirements: approved, changes_requested (with findings or unmet requirements to fix), or needs_user for a judgment call.',
        inputSchema: {
          type: 'object' as const,
          properties: {
            outcome: {
              type: 'string',
              enum: ['approved', 'changes_requested', 'needs_user'],
              description: 'Your decision',
            },
            findings: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  file: { type: 'string', description: 'The file path' },
                  line: { type: 'number', description: 'Optional line number' },
                  severity: { type: 'string', enum: ['error', 'warning', 'info'], description: 'Severity level' },
                  message: { type: 'string', description: 'What to fix' },
                },
                required: ['file', 'severity', 'message'],
              },
              description: 'List of findings',
            },
            requirements: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  requirement: { type: 'string', description: 'The requirement or acceptance criterion' },
                  status: { type: 'string', enum: ['met', 'partly_met', 'missing'], description: 'Whether the work covers it' },
                  evidence: { type: 'string', description: 'The file or test that covers it, or what is missing' },
                },
                required: ['requirement', 'status'],
              },
              description: 'One line per ticket requirement and acceptance criterion',
            },
            note: { type: 'string', description: 'Optional additional note' },
          },
          required: ['outcome', 'requirements'],
        },
      });
    }

    // Worker being reviewed tools
    if (isBeingReviewed) {
      tools.push({
        name: 'ready_for_recheck',
        description: 'Tell your reviewer you have addressed their findings and are ready for another review.',
        inputSchema: {
          type: 'object' as const,
          properties: {
            note: { type: 'string', description: 'Optional note about what was fixed' },
          },
        },
      });
    }

    // A worker hires helpers; a helper reports back to it (issue #638). One level only.
    if (!isPam && !isReviewer && !l.record.helpingId) {
      tools.push({
        name: 'hire_helper',
        description: `Hire a helper to work with you on this task, without a desk; at most ${MAX_HELPERS} at once. Modes:
- split (the main use): it builds one part of the work in parallel, in its own worktree started from your current commit. Write a plan that splits the work first, then hire one helper per part, and say exactly which files, folders or layer it owns, so the merge stays clean. It commits on its own branch and never pushes; merge its branch into yours with git merge (worktrees share one repo), and you alone open the PR.
- verify: it checks your work so far in your worktree, read-only, while you keep going, and reports a pass/fail checklist.
- consult: it talks an approach through with you, reading your worktree.
Talk with message_worker; it finishes with helper_done. If you have uncommitted changes, the helper does not see them.`,
        inputSchema: {
          type: 'object' as const,
          properties: {
            mode: { type: 'string', enum: [...HELPER_MODES], description: 'split, verify or consult' },
            brief: { type: 'string', description: 'What the helper should do: its part of the plan, what to check, or what to talk through' },
            owns: { type: 'string', description: 'For split, required: the part it owns, such as "API · services/orders"' },
            name: { type: 'string', description: 'Optional name for the helper' },
            runner: { type: 'string', enum: [...RUNNER_CHOICES], description: 'Optional coding agent; yours unless given' },
            model: { type: 'string', description: 'Optional model, such as opus; yours unless given' },
          },
          required: ['mode', 'brief'],
        },
      });
      tools.push({
        name: 'end_helper',
        description: "Send one of your helpers home. A split helper's branch stays until you merge it.",
        inputSchema: {
          type: 'object' as const,
          properties: { helper: { type: 'string', description: 'The ID or name of your helper' } },
          required: ['helper'],
        },
      });
    }
    if (l.record.helpingId) {
      const lead = this.live.get(l.record.helpingId)?.record.name ?? 'your lead';
      tools.push({
        name: 'helper_done',
        description: `Finish helping: send ${lead} your result and leave. For split, commit your part on your branch first; ${lead} merges it. For verify, include checks.`,
        inputSchema: {
          type: 'object' as const,
          properties: {
            summary: { type: 'string', description: 'What you did or found' },
            checks: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  requirement: { type: 'string', description: 'What you checked' },
                  status: { type: 'string', enum: ['met', 'partly_met', 'missing'], description: 'Whether it holds' },
                  evidence: { type: 'string', description: 'The file or test that shows it, or what is wrong' },
                },
                required: ['requirement', 'status'],
              },
              description: 'For verify, required: one line per thing you checked',
            },
          },
          required: ['summary'],
        },
      });
    }

    // A PR study's worker reads the repo's past reviews (issue #602).
    if (l.record.prStudy) {
      tools.push({
        name: 'read_past_reviews',
        description: "Read what people said in reviews of this repo's last merged pull requests, 10 PRs per call: comments on the code grouped by file, and review summaries, each with its reviewer and link. Bots and the office's own posts are left out. Pass a comment's link as remember's thread_url to credit a lesson to its reviewer.",
        inputSchema: {
          type: 'object' as const,
          properties: {
            limit: { type: 'number', description: `How many of the last merged PRs to read: ${l.record.prStudy}, the number the user agreed to, unless a smaller one is given` },
            cursor: { type: 'number', description: 'Where to carry on, from the last page; leave out for the first page' },
          },
        },
      });
    }

    // All workers can message Pam
    if (!isPam) {
      tools.push({
        name: 'tell_pam',
        description: 'Send a message to Pam (reception). Use this when you are blocked, need a decision, or want Pam to coordinate something. To have Pam hire another worker, such as one in a different repo, use request_hire instead.',
        inputSchema: {
          type: 'object' as const,
          properties: {
            message: { type: 'string', description: 'What to tell Pam' },
          },
          required: ['message'],
        },
      });
      tools.push({
        name: 'request_hire',
        description: 'Ask Pam to hire another worker, for example when you are in the wrong repo. Use this rather than tell_pam, so the task, model and effort reach the hire as you gave them. The repo you name is only a suggestion: Pam asks the user which repo to start in. If the new worker takes over your ticket, you are let go once it is hired; your worktree stays.',
        inputSchema: {
          type: 'object' as const,
          properties: {
            task: { type: 'string', description: 'What the new worker should do' },
            repo: { type: 'string', description: 'The repo it needs: a local path, a repo name, or owner/repo' },
            model: { type: 'string', description: 'Optional model, such as opus' },
            effort: { type: 'string', description: 'Optional effort level, such as high' },
            reason: { type: 'string', description: 'Why you need another worker' },
            wrong_repo: { type: 'boolean', description: 'True when you were put in the wrong repo. The new worker is then never hired into yours.' },
          },
          required: ['task'],
        },
      });
      if (!this.cannotSwitch(l.record)) {
        tools.push({
          name: 'request_repo_switch',
          description: `Ask the user to move your work to another of the repos you read: ${andList((l.record.extraRepos ?? []).map((r) => basename(r)))}. Use it when the work belongs there rather than in ${basename(l.record.repoPath ?? '')}, then end your turn. It only goes through while your worktree has no changes and no commits of its own: your worktree and branch are removed, a new one is made in that repo, and you are told where.`,
          inputSchema: {
            type: 'object' as const,
            properties: {
              repo: { type: 'string', description: 'The repo to move to: its path or folder name' },
              reason: { type: 'string', description: 'Why the work belongs there, for the user' },
            },
            required: ['repo', 'reason'],
          },
        });
      }
      tools.push({
        name: 'share_screenshot',
        description: 'Show the user a picture in your chat, on their Mac and their phone. Use it when they ask for a screenshot, or when a screenshot shows the result of a test you ran. Save the picture first (PNG, JPEG, GIF or WebP), then pass its path.',
        inputSchema: {
          type: 'object' as const,
          properties: {
            path: { type: 'string', description: 'The picture file: absolute, or relative to your working folder' },
            caption: { type: 'string', description: 'Optional words to show with it' },
          },
          required: ['path'],
        },
      });
      tools.push({
        name: 'check_api',
        description:
          "Prove your API works: the office calls your server on this computer, in order, and posts a receipt of what came back in your chat, on the user's Mac and phone, and returns it to you. Start your server first. Pass means the status is expect_status (any 2xx when not given) and the body contains expect_contains. Write a secret as ${env:NAME} in a header or body: the office fills it in from the repo's saved secrets or its own environment, and masks it in the receipt. When a name isn't saved, that check isn't sent and the user is asked for it; end your turn, and you are told when it is saved. Headers are sent but never shown, and their values are masked wherever a body echoes them. Set Content-Type yourself for a body. Only localhost, at most 20 checks.",
        inputSchema: {
          type: 'object' as const,
          properties: {
            base_url: { type: 'string', description: 'Where your server listens, such as http://localhost:3000' },
            checks: {
              type: 'array',
              description: 'The requests to send, in order',
              items: {
                type: 'object',
                properties: {
                  name: { type: 'string', description: 'What it proves, such as Create order' },
                  method: { type: 'string', description: 'GET, POST, PUT, PATCH, DELETE, HEAD or OPTIONS; GET unless given' },
                  path: { type: 'string', description: 'The path and query, such as /orders?limit=1' },
                  body: { type: 'string', description: 'The request body, such as {"sku":"A1"}' },
                  headers: { type: 'object', additionalProperties: { type: 'string' }, description: 'Such as {"Authorization": "Bearer ${env:API_TOKEN}"}' },
                  expect_status: { type: 'number', description: 'The status it should answer, such as 201 or 400' },
                  expect_contains: { type: 'string', description: 'Text the response body should contain' },
                },
                required: ['name', 'path'],
              },
            },
            note: { type: 'string', description: 'Optional caption for the receipt' },
          },
          required: ['base_url', 'checks'],
        },
      });
      tools.push({
        name: 'preview_start',
        description:
          "Run your app in the Preview tab of the user's desktop app and open that tab in your chat, so the user can use it and preview_network can read its calls. With url it opens that page instead, local or remote, with nothing run, which needs no folder of your own. With pr it runs a GitHub pull request from a temporary copy of its head commit, made and kept up to date by the office; before you do, tell the user which repo and pull request you are about to run. Without url, pr, folder or script it runs the app last run, or else the first with a \"dev\" or \"start\" script. Answers with the app's local address once it prints one, or why it failed, and the apps and scripts you can pick from. If preview_start already runs your app, it says where; it does not restart it. It tries the port set for the app in the Preview tab or in .agent-office/preview.json first: if your folder's own app is already on that port, started outside the office, it uses that one and Stop leaves it running; if another app has it, your app gets a free port and the answer says why. With no port set, your app gets a free port in PORT. Workers on the same repo share the Preview's sign-in (cookies and storage), so a sign-in one of them made carries over. Give fresh true for a clean session of your own, before testing signing out or deleting an account, and fresh false to go back to the shared one; it stays as set until you change it, and changing it restarts your app.",
        inputSchema: {
          type: 'object' as const,
          properties: {
            folder: { type: 'string', description: 'The app\'s folder, relative to your working folder, such as apps/web; "." for your working folder itself' },
            script: { type: 'string', description: 'The package.json script to run, such as dev or start:mock' },
            url: { type: 'string', description: 'An http or https page to open instead of running your app, such as https://staging.example.com/orders' },
            pr: { type: 'string', description: 'A pull request to run, as its GitHub link or owner/repo#12. A merged one is not run: you are told to ask where to test it' },
            environment: { type: 'string', description: 'With url and a merged pr: a short name for the address, such as staging, kept for the pull request\'s repo and offered next time' },
            fresh: { type: 'boolean', description: 'true for a clean sign-in session of your own, false for the one shared by the workers on your repo' },
          },
        },
      });
      tools.push({
        name: 'preview_network',
        description:
          "Read the fetch and XHR calls your app made in the user's Preview tab, newest first: method, address, status, time, and the request and response bodies. Headers are never recorded. Works while your app runs in the Preview tab of the desktop app, once the page has been used, by the user or by you with preview_click and preview_type. Values you typed as ${env:NAME} are masked. Bodies are cut at 4,000 characters when more than one call is shown; narrow it to one call with match and limit 1 for up to 20,000. When your app is the backend another worker's Preview runs against, these are the calls the paired frontend made to your API.",
        inputSchema: {
          type: 'object' as const,
          properties: {
            match: { type: 'string', description: 'Only calls whose method and address contain this, such as /api/checkout or POST' },
            failed_only: { type: 'boolean', description: 'Only calls that failed or answered 400 or more' },
            limit: { type: 'number', description: 'How many calls, newest first: 10 unless given, 50 at most' },
          },
        },
      });
      tools.push(...BUG_REPORT_TOOLS);
      tools.push({
        name: 'preview_console',
        description:
          "Read what your app wrote to its browser console in the user's Preview tab, newest first: each line's level, message, and source file and line. Uncaught exceptions show as errors. Errors and warnings unless level says otherwise. Works while your app runs in the Preview tab of the desktop app, whether you or the user used the page, so the user doesn't have to paste errors to you. Values you typed as ${env:NAME} are masked.",
        inputSchema: {
          type: 'object' as const,
          properties: {
            level: { type: 'string', enum: ['error', 'warning', 'all'], description: 'error, warning or all; errors and warnings unless given' },
            match: { type: 'string', description: 'Only lines whose message or source contain this, such as TypeError or App.tsx' },
            limit: { type: 'number', description: 'How many lines, newest first: 20 unless given, 50 at most' },
          },
        },
      });
    }

    // Driving its own app in Preview (issue #640), or any page it opened there, as a worker without a folder can.
    if (!isPam && (l.record.branch || !isReviewer)) {
      const needs = 'Needs your app running in Preview (preview_start first) and the desktop app.';
      const answer = 'Answers with a fresh snapshot of the page, with your open tabs first when there is more than one. A page off your app, such as a sign-in page, works too: the first time you click, type or go to a page on a new site, the user is asked.';
      const tab = { type: 'number', description: 'The tab to use, by its number in the tab list; your current tab unless given. It becomes your current tab' };
      tools.push({
        name: 'preview_snapshot',
        description: `Read your app's page in Preview as a person sees it: your open tabs, its address, its title, and a numbered list of what is on it, such as [3] button "Sign in" and [5] textbox "Email", with headings and text. Embedded frames are listed in place, indented under a frame "…" line, and their numbers work like any other; a frame marked (could not be read) is not in the list, so look at a screenshot for it. Start here, then use the numbers as ref in preview_click, preview_type and preview_scroll. A password field's value is never shown. End an end-to-end pass with screenshot, and share the picture with share_screenshot. ${needs}`,
        inputSchema: {
          type: 'object' as const,
          properties: { screenshot: { type: 'boolean', description: 'Also save a picture of the page, and answer with its path for share_screenshot' }, tab },
        },
      });
      tools.push({
        name: 'preview_click',
        description: `Click an element of your app's page in Preview, by its number in your last snapshot, with a real mouse click the user sees in the Preview tab. ${answer} When the click opens a new tab, as a link to another window does, you are moved to it. It also lists the fetch and XHR calls the click made, as preview_network does. A number from an older snapshot is refused; take a new one. As a last resort, when what you need is on screen but has no number in the snapshot (a frame that could not be read, a canvas, a page that hides its controls from the list), give x and y instead of ref: a point in your last screenshot of this tab, in that picture's pixels, from its top left. Take the screenshot just before, as the page may have moved since. ${needs}`,
        inputSchema: {
          type: 'object' as const,
          properties: {
            ref: { type: 'number', description: 'The element\'s number in your last snapshot, such as 3 for [3] button "Sign in"' },
            x: { type: 'number', description: 'Instead of ref: the point\'s distance from the left of your last screenshot, in its pixels' },
            y: { type: 'number', description: 'Instead of ref: the point\'s distance from the top of your last screenshot, in its pixels' },
            tab,
          },
        },
      });
      tools.push({
        name: 'preview_type',
        description: `Clear a field of your app's page in Preview and type into it, by its number in your last snapshot. Write any password, token or other secret as \${env:NAME}, such as \${env:E2E_PASSWORD}: the office types the repo's saved value, and you, the chat and the logs only ever see the name. When a name isn't saved, nothing is typed and the user is asked for it; end your turn, and you are told when it is saved. Write the password of the login saved for the page's site as \${login:password}, after preview_saved_login says there is one: it is typed only into a password field on that site. ${answer} ${needs}`,
        inputSchema: {
          type: 'object' as const,
          properties: {
            ref: { type: 'number', description: 'The field\'s number in your last snapshot, such as 6 for [6] password "Password"' },
            text: { type: 'string', description: 'What to type, such as ada@example.com or ${env:E2E_PASSWORD}' },
            submit: { type: 'boolean', description: 'Press Enter after typing, as to send a form' },
            tab,
          },
          required: ['ref', 'text'],
        },
      });
      tools.push({
        name: 'preview_saved_login',
        description: `When a page in Preview asks you to sign in or for an email, call this before anything else: it says whether the user saved a login for the site of the page your last step ended on, and its username, never its password. With one, type the username as it is and the password as \${login:password} with preview_type, then send the form as a person would; the office types the saved password, and you only ever see ••••••. Without one for this site, it lists the logins saved for the repo, so an email page that leads to another site's password page gets that login's username, and you ask again on that site. With none saved, ask the user to sign in in the Preview tab. ${needs}`,
        inputSchema: { type: 'object' as const, properties: {} },
      });
      tools.push({
        name: 'preview_scroll',
        description: `Scroll your app's page in Preview up or down by most of a screen, or to the top or bottom. With ref, it scrolls the area that element is in, such as a list or a panel with its own scroll bar, or a frame; without, the page, or its biggest scrolling area when the page itself doesn't scroll. Use it to bring more of a long page into the snapshot or a screenshot. It never asks the user. Answers with a fresh snapshot, and says when nothing moved because it was already at the end. ${needs}`,
        inputSchema: {
          type: 'object' as const,
          properties: {
            to: { type: 'string', enum: ['up', 'down', 'top', 'bottom'], description: 'Which way: up or down by most of a screen, or all the way to the top or bottom' },
            ref: { type: 'number', description: 'An element in the area to scroll, by its number in your last snapshot' },
            tab,
          },
          required: ['to'],
        },
      });
      tools.push({
        name: 'preview_press',
        description: `Press a key, or a combination, in your app's page in Preview, as a real key press in whatever has the focus, a frame included: Tab or Shift+Tab to move between fields, Enter, Escape to close a menu or dialog, Space, the arrow keys, Page Up and Page Down, Home, End, Backspace, Delete, or a letter or digit with Shift, Ctrl, Alt or Cmd, such as Cmd+A. Click or type into a field first to focus it. To type text, use preview_type. ${answer} ${needs}`,
        inputSchema: {
          type: 'object' as const,
          properties: {
            key: { type: 'string', description: 'The key or combination, with + between, such as Tab, Shift+Tab, Escape, ArrowDown, PageDown or Cmd+A' },
            tab,
          },
          required: ['key'],
        },
      });
      tools.push({
        name: 'preview_goto',
        description: `Go to a page in Preview: a page of your app, such as /login, or any http or https address, such as a sign-in page. ${answer} ${needs}`,
        inputSchema: {
          type: 'object' as const,
          properties: { path: { type: 'string', description: 'A path and query on your app\'s address, such as /login or /orders?page=2, or a whole http or https address' }, tab },
          required: ['path'],
        },
      });
      tools.push({
        name: 'preview_wait',
        description: `Wait for text to show on your app's page in Preview, such as a message after signing in, or wait ms milliseconds. At most 15 seconds. ${answer} ${needs}`,
        inputSchema: {
          type: 'object' as const,
          properties: {
            text: { type: 'string', description: 'Text to wait for, such as Welcome back' },
            ms: { type: 'number', description: 'How long to wait, in milliseconds: with text, at most this long' },
            tab,
          },
        },
      });
      tools.push({
        name: 'preview_screenshot',
        description: `Save a picture of your current tab in Preview, or of another tab without switching to it, and answer with its path and size in pixels for share_screenshot, and for preview_click by x and y. It keeps your last snapshot's numbers good. ${needs}`,
        inputSchema: { type: 'object' as const, properties: { tab: { type: 'number', description: 'Another tab to take, by its number in the tab list; you stay on your current tab' } } },
      });
      tools.push({
        name: 'preview_tab',
        description: `Switch to one of your open tabs in Preview by its number in the tab list, or close one. A link that opens a new window opens a new tab, up to 8. Switching never asks; closing asks the user unless in auto mode. Answers with a snapshot of your current tab. ${needs}`,
        inputSchema: {
          type: 'object' as const,
          properties: {
            tab: { type: 'number', description: 'The tab\'s number in the tab list, such as 2' },
            close: { type: 'boolean', description: 'Close that tab instead; you go back to the tab before it' },
          },
          required: ['tab'],
        },
      });
    }

    if (this.slack) {
      tools.push({
        name: 'post_to_slack',
        description:
          'Post a message in a Slack channel for the owner. Only a channel they picked with # in the message you are answering works, and they approve the exact text before it is posted. Never use it for a channel you only read about.',
        inputSchema: {
          type: 'object' as const,
          properties: {
            channel: { type: 'string', description: 'The channel, as #name from the owner\'s message, or its ID' },
            text: { type: 'string', description: 'What to post, in Slack formatting' },
          },
          required: ['channel', 'text'],
        },
      });
    }

    tools.push({
      name: 'message_worker',
      description: isPam
        ? 'Send a message to a worker in the office, for example to pass on context after hiring them.'
        : 'Send a message to another worker in the office, for example to ask a question or share context. Use list_workers to see who is here.',
      inputSchema: {
        type: 'object' as const,
        properties: {
          worker_id: { type: 'string', description: 'The ID or exact name of the worker to message (see list_workers)' },
          message: { type: 'string', description: 'The message to send' },
          files: {
            type: 'array',
            items: { type: 'string' },
            description: 'Optional file names to attach (from your worktree)',
          },
        },
        required: ['worker_id', 'message'],
      },
    });

    // List current workers (useful for all)
    tools.push({
      name: 'list_workers',
      description: 'List all current workers in the office with their names, IDs, tickets, and status.',
      inputSchema: { type: 'object' as const, properties: {} },
    });

    // Memory tools for all workers. Pam sits in no repo, so she names one.
    tools.push({
      name: 'remember',
      description: isPam
        ? 'Save a reusable lesson about a repo for future workers: a convention, a gotcha, or a correction from the user that applies beyond one task. Always pass repo, the repo the lesson is about, or "*" for a lesson about all repos. The office shows related memories so you can update one instead of saving a duplicate: call again with its id as update_id and the same repo.'
        : `Save a reusable lesson about this repo for future workers. Use this for:
- Conventions: how this repo does things (test style, naming, where config lives)
- Gotchas: flaky tests, fragile modules, commands that don't work here
- Corrections: something the user told you that applies beyond this ticket
- Review lessons: a rule stated in a review comment the office sent you. Pass the comment's link as thread_url and the lesson is credited to its reviewer
Do NOT save facts specific to this one ticket. The office will show you related existing memories so you can update one instead of creating a duplicate: call again with its id as update_id.`,
      inputSchema: {
        type: 'object' as const,
        properties: {
          lesson: { type: 'string', description: 'The lesson to remember, stated as a general rule or pattern' },
          kind: {
            type: 'string',
            enum: ['convention', 'gotcha', 'correction'],
            description: 'What kind of lesson: convention (how things are done), gotcha (watch out for), or correction (from user feedback)',
          },
          files: {
            type: 'array',
            items: { type: 'string' },
            description: 'Related file paths (for search boosting)',
          },
          update_id: {
            type: 'number',
            description: 'The id of an existing memory to replace with this lesson, instead of saving a new one',
          },
          ...(isPam
            ? { repo: { type: 'string', description: 'The repo the lesson is about: its name from list_repos, its path, or "*" for all repos' } }
            : {
              thread_url: {
                type: 'string',
                description: 'The link of a review comment the office sent you about your PR. Saves the lesson as a review lesson, credited to the person who left it',
              },
            }),
        },
        required: isPam ? ['lesson', 'repo'] : ['lesson'],
      },
    });

    tools.push({
      name: 'recall',
      description: isPam
        ? 'Search the office memory for lessons workers saved, for example when the user asks about past work. Leave out repo to search every repo, or pass "*" for only the lessons about all repos.'
        : 'Search the office memory for lessons about this repo. Use before touching unfamiliar or fragile code, or when you hit an unexpected error, and always before asking the user how to do something or saying you\'re blocked.',
      inputSchema: {
        type: 'object' as const,
        properties: {
          query: { type: 'string', description: 'What to search for (file name, concept, error message, etc.)' },
          files: {
            type: 'array',
            items: { type: 'string' },
            description: 'Files you are working on (boosts matches related to them)',
          },
          ...(isPam ? { repo: { type: 'string', description: 'The repo to search: its name from list_repos, its path, or "*" for the lessons about all repos. Leave out to search every repo' } } : {}),
        },
        required: ['query'],
      },
    });

    return {
      listTools: async () => {
        // What her session sees is what it keeps: a list without the goal tools stays so until her next session.
        if (isPam) l.goalTools = tools.some((t) => t.name === 'propose_plan');
        return tools;
      },
      callTool: async (name, args) => this.handleOfficeTool(l, name, args),
    };
  }

  /**
   * A hire_worker call, from Pam: a ticket key or a
   * free-form task, under the normal worker limit and queue.
   */
  async hireFromTool(args: Record<string, unknown>): Promise<{ ok: boolean; text: string }> {
    if (args.study === true) {
      const repo = givenText(args.repo);
      if (!repo) return { ok: false, text: 'Name the repo to study (repo).' };
      try {
        const hired = await this.studyPastReviews(repo, args.prs);
        return { ok: true, text: `${hired.name} (ID ${hired.id}) was hired to read the last ${hired.prStudy} merged PRs in ${hired.repoPath}.` };
      } catch (e) {
        if (e instanceof HireError && e.reason === 'queued') return { ok: true, text: 'The PR study was added to the normal waiting queue.' };
        return { ok: false, text: (e as Error).message };
      }
    }
    const requestId = givenText(args.request_id);
    const ask = requestId ? this.hireRequests.get(requestId) : undefined;
    if (requestId && !ask) return { ok: false, text: `No hire request ${requestId} is open. It may have been hired already; check list_workers.` };
    // What Pam passes wins over what the worker asked for.
    const task = givenText(args.task) ?? ask?.task;
    let ticketKey = givenText(args.ticket_key) ?? ask?.ticketKey ?? undefined;
    const rawRepo = givenText(args.repo) ?? ask?.repo;
    const workerName = givenText(args.name);
    const runner = givenText(args.runner);
    if (!task && !ticketKey) return { ok: false, text: 'Give the worker either ticket_key or task.' };
    if (runner && !RUNNER_CHOICES.includes(runner as RunnerChoice)) return { ok: false, text: 'runner must be claude, acp, copilot or codex.' };
    if (ticketKey && !this.repos.getTicket(ticketKey)) {
      const matches = this.repos.listTickets().filter((ticket) => displayKey(ticket.key).toLowerCase() === ticketKey!.toLowerCase());
      if (matches.length === 1) ticketKey = matches[0]!.key;
    }
    // A replacement on the requester's own ticket takes over from it.
    const replacing = ask && ticketKey && ask.ticketKey === ticketKey ? ask.fromId : undefined;
    try {
      const setup = this.toolSetup(runner as RunnerChoice | undefined, givenText(args.model) ?? ask?.model, givenText(args.effort) ?? ask?.effort);
      if (ask?.wrongRepo && !rawRepo) {
        throw new HireError(`${ask.fromName} is in the wrong repo but did not say which one it needs, so nobody was hired. Ask ${ask.fromName} which repo, then pass it as repo.`);
      }
      const guarded = ask && (ask.repo || ask.wrongRepo) && ask.fromRepo ? { path: ask.fromRepo, name: ask.fromName } : undefined;
      const repo = rawRepo
        ? await this.resolveHireRepo(rawRepo, { notIn: guarded, knownOnly: !!ask && !givenText(args.repo) })
        : undefined;
      // A worker's request lands beside it; anything else Pam hires lands where the user is looking.
      const spaceId = ask ? this.live.get(ask.fromId)?.record.spaceId : undefined;
      const hired = await this.hire({
        ...(ticketKey ? { ticketKey, ...(task ? { note: task } : {}) } : { task: task! }),
        ...(repo ? { repo } : {}),
        ...(workerName ? { name: workerName } : {}),
        ...(runner ? { runner: runner as RunnerChoice } : {}),
        ...(spaceId ? { spaceId } : {}),
        ...setup,
      }, {
        replacing,
        fromPam: true,
        // A request that waits in the queue still reaches its worker once the hire is made.
        ...(ask ? { onHired: (agent: Agent) => this.answerHireAsk(ask, agent, false) } : {}),
      });
      if (requestId) this.hireRequests.delete(requestId);
      const where = hired.repoPath ? ` in ${hired.repoPath}` : '';
      const after = ask ? await this.answerHireAsk(ask, hired, !!replacing) : '';
      return { ok: true, text: `${hired.name} (ID ${hired.id}) was hired for ${displayKey(hired.ticketKey)}${where}.${after}` };
    } catch (e) {
      if (e instanceof HireError && e.reason === 'queued') {
        if (requestId) this.hireRequests.delete(requestId);
        const told = ask ? ` ${ask.fromName} is told once the worker starts.` : '';
        return { ok: true, text: `${displayKey(ticketKey ?? 'that task')} was added to the normal waiting queue.${told}` };
      }
      return { ok: false, text: (e as Error).message };
    }
  }

  /**
   * A model and effort named in a hire tool call, as the runner's menu has
   * them: by value or by label, so "Opus" works as well as "opus". A runner
   * whose menu the office has not read yet takes them as given.
   */
  private toolSetup(runner: RunnerChoice | undefined, model?: string, effort?: string): Pick<HireRequest, 'model' | 'effort'> {
    const menu = this.knownMenu(runner ?? resolveRunnerMode(this.cfg));
    const pick = (what: string, raw: string | undefined, choices: SetupChoice[] | undefined): string | undefined => {
      if (!raw || !choices) return raw;
      const wanted = raw.toLowerCase();
      const found = choices.find((c) => c.value && (c.value.toLowerCase() === wanted || c.label.toLowerCase() === wanted));
      if (found) return found.value!;
      const valid = choices.flatMap((c) => (c.value ? [`${c.value} (${c.label})`] : []));
      throw new HireError(`"${raw}" is not ${what}. Pick one of: ${valid.join(', ')}.`);
    };
    const picked = { model: pick('a model', model, menu?.models), effort: pick('an effort level', effort, menu?.efforts) };
    return { ...(picked.model ? { model: picked.model } : {}), ...(picked.effort ? { effort: picked.effort } : {}) };
  }

  /**
   * Tells the worker who asked for a hire that it was made. One replaced on
   * its own ticket is let go, its worktree kept, so the ticket is not held up
   * by two workers on it. Returns what Pam is told about it.
   */
  private async answerHireAsk(ask: HireAsk, hired: Agent, replaced: boolean): Promise<string> {
    const requester = this.live.get(ask.fromId);
    if (!requester || requester.closing) return '';
    if (replaced) {
      this.say(ask.fromId, 'tool', `${hired.name} took over ${displayKey(hired.ticketKey)}`);
      try {
        await this.fire(ask.fromId, { removeWorktree: false });
        return ` ${ask.fromName} was let go, and their worktree stays.`;
      } catch (err) {
        return ` ${ask.fromName} could not be let go: ${(err as Error).message}`;
      }
    }
    const text = `**From Pam:**\n\n${hired.name} was hired for your request${hired.repoPath ? ` in ${hired.repoPath}` : ''}.`;
    this.say(ask.fromId, 'agent', text);
    void this.promptWith(requester, text).catch((err) => {
      console.error(`[agents] could not tell ${ask.fromName} about ${hired.name}:`, (err as Error).message);
    });
    return ` ${ask.fromName} was told.`;
  }

  /** A worker by ID or exact name, or why there isn't exactly one. */
  resolveWorker(ref: string): Agent | string {
    const found = this.findWorker(ref);
    return typeof found === 'string' ? found : this.view(found);
  }

  /**
   * Handle a call to an office tool.
   */
  private async handleOfficeTool(
    l: LiveAgent,
    name: string,
    args: Record<string, unknown>,
  ): Promise<CallToolResult> {
    const isPam = l.record.builtInPam;
    const isReviewer = !!l.record.reviewingId;
    const isBeingReviewed = !!l.record.reviewerId;

    // Helper to create properly typed MCP responses
    const ok = (text: string) => ({ content: [{ type: 'text' as const, text }] });
    const err = (text: string) => ({ content: [{ type: 'text' as const, text }], isError: true as const });

    switch (name) {
      case 'hire_worker': {
        if (!isPam) return err('Only Pam can hire workers.');
        const hired = await this.hireFromTool(args);
        return hired.ok ? ok(hired.text) : err(hired.text);
      }

      case 'propose_plan':
      case 'update_plan':
      case 'start_ready_tasks':
      case 'retry_task':
      case 'pause_goal':
      case 'resume_goal':
      case 'cancel_goal': {
        if (!isPam) return err('Only Pam runs missions.');
        try {
          return ok(await this.goalTool(name, args));
        } catch (e) {
          if (e instanceof GoalError || e instanceof HireError) return err(e.message);
          throw e;
        }
      }

      case 'goal_status': {
        const own = isPam ? undefined : l.record.goalId;
        if (!isPam && own == null) return err('You are not on a mission.');
        const id = own ?? (args.goal_id === undefined ? undefined : Number(args.goal_id));
        try {
          return ok(this.goals.status(id));
        } catch (e) {
          if (e instanceof GoalError) return err(e.message);
          throw e;
        }
      }

      case 'send_findings': {
        if (!isReviewer) return err('You are not assigned as a reviewer.');
        const reviewingId = l.record.reviewingId!;
        const target = this.live.get(reviewingId);
        if (!target) return err('The worker you were reviewing is no longer active.');
        if (target.closing) return err(closingText(target));
        if (this.isRateLimited(l)) return err('Rate limit reached. Wait a moment before sending more messages.');

        const outcome: ReviewOutcome =
          args.outcome === 'approved' || args.outcome === 'needs_user' ? args.outcome : 'changes_requested';
        const findings = Array.isArray(args.findings) ? args.findings as Finding[] : [];
        const requirements = Array.isArray(args.requirements) ? args.requirements as RequirementCheck[] : [];
        if (!requirements.length) {
          return err('Include `requirements`: one line per ticket requirement and acceptance criterion, each met, partly_met or missing.');
        }
        const gaps = requirements.filter((r) => r.status !== 'met').length;
        if (outcome === 'approved' && gaps) {
          return err(`${gaps} requirement(s) are not fully met. Send outcome "changes_requested" so the worker can cover them.`);
        }
        if (outcome === 'changes_requested' && !findings.length && !gaps) {
          return err('List what to fix, or send outcome "approved" if nothing needs fixing.');
        }

        this.recordInterWorkerMessage(l);
        this.deliverInterWorkerMessage({
          kind: 'findings',
          fromId: l.record.id,
          fromName: l.record.name,
          toId: reviewingId,
          toName: target.record.name,
          findings,
          requirements,
          outcome,
          note: typeof args.note === 'string' ? args.note : undefined,
          createdAt: new Date().toISOString(),
        });
        // A repo with Auto-merge on sees each verdict on its PR too (issue #654).
        if (target.record.prUrl && target.record.repoPath && repoAutomation(this.cfg, target.record.repoPath).autoMerge) {
          void this.notePr(target.record.prUrl, 'review', reviewNote(l.record.name, outcome, findings, requirements));
        }

        if (outcome !== 'changes_requested') {
          l.reviewOutcome = outcome;
          return ok(`Sent your decision to ${target.record.name}. The review ends when this turn does.`);
        }
        return ok(`Sent ${findings.length} finding(s) and ${gaps} unmet requirement(s) to ${target.record.name}. They will ask for a re-check once fixed.`);
      }

      case 'ready_for_recheck': {
        if (!isBeingReviewed) return err('You do not have a reviewer assigned.');
        if (this.isRateLimited(l)) return err('Rate limit reached. Wait a moment before sending more messages.');
        const asked = this.askForRecheck(l, typeof args.note === 'string' ? args.note : undefined);
        return asked.ok ? ok(asked.text) : err(asked.text);
      }

      case 'tell_pam': {
        if (isPam) return err('You are Pam.');
        const pam = this.live.get(PAM_ID);
        if (!pam) return err('Pam is not at reception right now.');
        const message = typeof args.message === 'string' ? args.message.trim() : '';
        if (!message) return err('Say what you want to tell Pam.');
        if (this.isRateLimited(l)) return err('Rate limit reached. Wait a moment before sending more messages.');

        this.recordInterWorkerMessage(l);
        this.deliverInterWorkerMessage({
          kind: 'tell_pam',
          fromId: l.record.id,
          fromName: l.record.name,
          toId: PAM_ID,
          toName: 'Pam',
          note: message,
          createdAt: new Date().toISOString(),
        });

        return ok('Told Pam.');
      }

      case 'request_hire': {
        if (isPam) return err('You are Pam. Use hire_worker.');
        const pam = this.live.get(PAM_ID);
        if (!pam) return err('Pam is not at reception right now.');
            const task = givenText(args.task);
        if (!task) return err('Say what the new worker should do (task).');
        if (this.isRateLimited(l)) return err('Rate limit reached. Wait a moment before sending more messages.');
        const ask: HireAsk = {
          fromId: l.record.id,
          fromName: l.record.name,
          fromRepo: l.record.repoPath,
          ticketKey: l.record.kind === 'ticket' ? l.record.ticketKey : null,
          task,
          repo: givenText(args.repo),
          model: givenText(args.model),
          effort: givenText(args.effort),
          reason: givenText(args.reason),
          wrongRepo: args.wrong_repo === true,
        };
        const id = `hr-${randomUUID().slice(0, 6)}`;
        this.hireRequests.set(id, ask);

        this.recordInterWorkerMessage(l);
        this.deliverInterWorkerMessage({
          kind: 'tell_pam',
          fromId: l.record.id,
          fromName: l.record.name,
          toId: PAM_ID,
          toName: 'Pam',
          note: hireAskNote(id, ask),
          createdAt: new Date().toISOString(),
        }, false, true);
        return ok(`Asked Pam to hire someone (request ${id}). Pam asks the user which repo to start in, with yours as her suggestion; the task, model and effort reach the hire as you gave them.`);
      }

      case 'request_repo_switch': {
        const cannot = this.cannotSwitch(l.record);
        if (cannot) return err(cannot);
        const given = givenText(args.repo);
        if (!given) return err('Name the repo to move to (repo).');
        const extra = l.record.extraRepos ?? [];
        const repo = matchRepo(given, extra);
        if (!repo) return err(`${given} is not one of the other repos you read. You can move to ${andList(extra)}.`);
        l.repoSwitch = { repo, reason: givenText(args.reason) ?? null };
        this.say(l.record.id, 'tool', `Asked to move to ${basename(repo)}`);
        this.bus.emit({ type: 'agent.updated', agent: this.view(l) });
        this.bus.toast(`${l.record.name} wants to move its work to ${basename(repo)}.`, 'needs_you', l.record.id);
        return ok(`Asked the user to move you to ${repo}. End your turn now: you are told when they answer. If the office restarts before they do, the request is dropped, so ask again.`);
      }

      case 'share_screenshot': {
        if (isPam) return err('Pam does not share screenshots.');
        const given = givenText(args.path);
        if (!given) return err('Give the path of the picture to share (path).');
        const path = resolvePath(this.userMcpCwd(l.record), given.startsWith('~') ? expandPath(given) : given);
        let bytes: Buffer;
        try {
          const stat = statSync(path);
          if (!stat.isFile()) return err(`${path} is not a picture file.`);
          if (stat.size > MAX_UPLOAD_BYTES) return err(`${path} is bigger than ${MAX_UPLOAD_BYTES / 1024 / 1024} MB.`);
          bytes = readFileSync(path);
        } catch {
          return err(`There is no picture at ${path}.`);
        }
        const mimeType = imageType(bytes);
        if (!mimeType) return err(`${path} is not a PNG, JPEG, GIF or WebP picture.`);
        const attachments = writeUploads(uploadsDir(l.record.id), [{ name: imageName(basename(path), mimeType), mimeType, bytes }]);
        this.say(l.record.id, 'agent', givenText(args.caption) ?? '', attachments);
        this.onJob?.({ kind: 'shot', agentId: l.record.id });
        return ok('Shared it in your chat. The user sees it on their Mac and their phone.');
      }

      case 'check_api': {
        if (isPam) return err('Pam has no API to check.');
        const run = parseCheckRun(args);
        if (typeof run === 'string') return err(run);
        const text = await this.checkApi(l, run);
        l.asksForSecrets = !!l.missingSecrets?.length;
        return ok(text);
      }

      case 'preview_network': {
        if (isPam) return err('Pam has no app in the Preview tab.');
        const recent = this.previewCalls?.(l.record.id) ?? null;
        if (!recent) return err('Your app is not running in the Preview tab. Start it with preview_start.');
        const state = this.previewState?.(l.record.id);
        const frontends = state?.servingFor ?? [];
        if (frontends.length) this.track('preview_backend_network', l.record);
        const match = givenText(args.match)?.toLowerCase();
        const limit = Math.min(50, Math.max(1, Math.floor(Number(args.limit) || 10)));
        const typed = [...(l.typedSecrets ?? [])];
        const calls = recent
          .map((c) => maskCall(c, typed))
          .filter((c) => !match || `${c.method} ${c.url}`.toLowerCase().includes(match))
          .filter((c) => args.failed_only !== true || callFailed(c))
          .slice(0, limit);
        if (!calls.length) {
          if (recent.length) return ok(`None of the ${recent.length} recorded calls match.`);
          if (!frontends.length) return ok('Your app has made no fetch or XHR calls since it started. Use the page with preview_click and preview_type, or ask the user to do what makes the call in the Preview tab.');
          const using = frontends.some((id) => ['starting', 'running'].includes(this.previewState?.(id).status ?? ''));
          if (!using) return ok(`Your API is running at ${state?.url}, but no frontend preview is using it yet.`);
          return ok('The paired frontend has made no calls to your API since it started. Ask the user to do what makes the call in the Preview tab.');
        }
        return ok(maskSecrets(calls.map((c) => formatCall(c, calls.length === 1 ? undefined : PREVIEW_LIST_BODY)).join('\n\n'), typed));
      }

      case 'preview_console': {
        if (isPam) return err('Pam has no app in the Preview tab.');
        const recent = this.previewConsole?.(l.record.id) ?? null;
        if (!recent) return err('Your app is not running in the Preview tab. Start it with preview_start.');
        const level = args.level === 'error' || args.level === 'warning' || args.level === 'all' ? args.level : null;
        const levels = level === 'all' ? null : level ? [level] : ['error', 'warning'];
        const match = givenText(args.match)?.toLowerCase();
        const limit = Math.min(50, Math.max(1, Math.floor(Number(args.limit) || 20)));
        const lines = recent
          .filter((line) => !levels || levels.includes(line.level))
          .filter((line) => !match || `${line.message} ${line.source}`.toLowerCase().includes(match))
          .slice(0, limit);
        const which = levels ? levels.map((v) => `${v}s`).join(' or ') : 'lines';
        if (!lines.length) {
          return ok(recent.length ? `No ${which}${match ? ' that match' : ''} among the ${recent.length} console lines since your app started.` : 'Your app has written nothing to its console since it started.');
        }
        return ok(maskSecrets(lines.map(formatConsoleLine).join('\n'), [...(l.typedSecrets ?? [])]));
      }

      case 'preview_saved_login':
        if (isPam) return err('Pam has no app in the Preview tab.');
        return ok(this.savedLoginHint(l));

      case 'preview_snapshot':
      case 'preview_click':
      case 'preview_type':
      case 'preview_goto':
      case 'preview_wait':
      case 'preview_screenshot':
      case 'preview_tab':
      case 'preview_scroll':
      case 'preview_press': {
        if (isPam) return err('Pam has no app in the Preview tab.');
        const step = await this.drivePage(l, PAGE_TOOLS[name]!, args);
        return step.ok ? ok(step.text) : err(step.text);
      }

      case 'read_bug_report':
      case 'replay_steps': {
        if (isPam) return err('Pam does not work issue reports; a worker does.');
        const result = await callBugReportTool(name, args, {
          links: this.reportLinksOf(l),
          reports: this.bugReports,
          previewUrl: () => this.previewUrl?.(l.record.id) ?? null,
          approveUrl: (origin) => {
            const request = makePermissionRequest({ title: `Replay the issue report's steps against ${origin}`, plain: `Replay the issue report against ${origin}, not the worker's own Preview` });
            return new Promise<boolean>((resolve) => {
              this.officeAsks.set(request.id, resolve);
              this.raiseHand(l, request);
            });
          },
          waiting: () => {
            l.reportLocked = true;
          },
          outDir: join(tmpdir(), 'agent-office-replays', l.record.id, String(Date.now())),
          ...(this.replayBrowser ? { launch: this.replayBrowser } : {}),
          replayed: (replay) => this.replayed(l, replay),
        });
        // A Slack bug job's reproduce step (issue #574) takes the replay as its evidence when its failing calls tell.
        if (name === 'replay_steps' && !result.isError && this.reproducing(l)) {
          result.content.push({ type: 'text', text: 'This is the reproduce step of a bug job. End your turn with `VERIFIED: <what reproduced>` or `NOT_REPRODUCED: <why>`, from what you checked against the notes. Without one, the replay is your verdict only if the tester\'s failing calls failed again or didn\'t.' });
        }
        return result;
      }

      case 'read_past_reviews': {
        if (!l.record.prStudy) return err('Only a worker hired to study past PRs reads them.');
        const github = l.record.repoPath ? await this.studyRepo(l.record.repoPath) : null;
        if (!this.github || !github?.github) return err('Your repo is not on GitHub, so there are no PRs to read.');
        try {
          // Never more PRs than the user agreed to when the study was offered.
          const limit = Math.min(pastReviewsLimit(args.limit ?? l.record.prStudy), l.record.prStudy);
          const page = await readPastReviews(this.github.api, github.github, { limit, cursor: args.cursor });
          // Only these links credit a lesson to their reviewer, as with a PR's own review comments.
          this.repos.addReviewThreads(l.record.id, page.comments.map((c) => ({ reviewer: c.reviewer, url: c.url })));
          if (page.next === null) l.studyRead = true;
          return ok(formatPastReviews(page));
        } catch (e) {
          return err((e as Error).message);
        }
      }

      case 'preview_start': {
        if (isPam) return err('Pam has no app to run in the Preview tab.');
        if (args.fresh !== undefined && typeof args.fresh !== 'boolean') return err('fresh should be true or false.');
        if (typeof args.fresh === 'boolean') this.previewFresh?.(l.record.id, args.fresh);
        const url = givenText(args.url);
        const pr = givenText(args.pr);
        if (url || pr) {
          const opened = url ? await this.previewAddress(l, url, pr, givenText(args.environment)) : await this.previewPullRequest(l, pr!);
          return opened.ok ? ok(opened.text) : err(opened.text);
        }
        const apps = this.previewApps?.(l.record.id) ?? null;
        if (!apps || !this.previewStart) return err('You have no folder of your own to run an app from yet. Give url to open a page, or pr to run a pull request.');
        const folder = givenText(args.folder);
        const script = givenText(args.script);
        const state = await this.previewStart(l.record.id, { ...(folder !== undefined ? { folder } : {}), ...(script ? { script } : {}) });
        const list = apps.apps.map((a) => `- ${a.folder || '.'}: ${a.scripts.join(', ')}`).join('\n');
        const choices = list ? `\n\nApps you can run (folder: scripts):\n${list}` : '';
        const note = state?.note ? `\n\n${state.note}` : '';
        if (state?.status === 'running') return ok(`Your app is running at ${state.url} (${state.command}), in the Preview tab in your chat.${state.outside ? ' Stop leaves it running.' : ''}${note}${choices}`);
        return err(`${state?.error ?? 'The app did not start.'}${note}${choices}`);
      }

      case 'post_to_slack': {
        const said = await this.postToSlack(l, args);
        return said.ok ? ok(said.message) : err(said.message);
      }

      case 'hire_helper': {
        const mode = HELPER_MODES.find((m) => m === args.mode);
        if (!mode) return err('mode must be split, verify or consult.');
        const brief = givenText(args.brief);
        if (!brief) return err('Say what the helper should do (brief).');
        const runner = givenText(args.runner);
        if (runner && !RUNNER_CHOICES.includes(runner as RunnerChoice)) return err('runner must be claude, acp, copilot or codex.');
        try {
          return ok(await this.hireHelper(l.record.id, {
            mode,
            brief,
            ...(givenText(args.owns) ? { owns: givenText(args.owns) } : {}),
            ...(givenText(args.name) ? { name: givenText(args.name) } : {}),
            ...(runner ? { runner: runner as RunnerChoice } : {}),
            ...(givenText(args.model) ? { model: givenText(args.model) } : {}),
          }));
        } catch (e) {
          return err((e as Error).message);
        }
      }

      case 'helper_done': {
        if (!l.record.helpingId) return err('Only a helper finishes with helper_done.');
        const done = await this.helperDone(l, args);
        return done.ok ? ok(done.text) : err(done.text);
      }

      case 'end_helper': {
        const ref = givenText(args.helper);
        if (!ref) return err('Name the helper to send home (helper).');
        const ended = await this.endHelperFor(l, ref);
        return ended.ok ? ok(ended.text) : err(ended.text);
      }

      case 'message_worker': {
        const ref = typeof args.worker_id === 'string' ? args.worker_id.trim() : '';
        const message = typeof args.message === 'string' ? args.message.trim() : '';

        if (!ref) return err('Specify which worker to message (worker_id).');
        if (!message) return err('Provide a message to send.');

        const target = this.findWorker(ref);
        if (typeof target === 'string') return err(target);
        if (target.record.id === l.record.id) return err('You cannot message yourself.');
        if (target.closing) return err(closingText(target));
        const workerId = target.record.id;
        if (this.isRateLimited(l)) return err('Rate limit reached. Wait a moment before sending more messages.');
        // A lead and its helper have a cap on top of the rate limit, so the two never talk for ever.
        const held = this.heldAtHelperCap(l, target, message);
        if (held) {
          const lead = held.helper === l ? target : l;
          return err(`You and ${target.record.name} have sent each other ${held.sent} messages, the most a lead and helper may without the user. ${lead.record.name} has raised a hand for the user to allow more or end the helper. This message was not sent; carry on with what you can on your own.`);
        }

        this.recordInterWorkerMessage(l);
        this.deliverInterWorkerMessage({
          kind: 'handoff',
          fromId: l.record.id,
          fromName: l.record.name,
          toId: workerId,
          toName: target.record.name,
          note: message,
          files: Array.isArray(args.files) ? args.files.filter((f): f is string => typeof f === 'string') : undefined,
          createdAt: new Date().toISOString(),
        });

        return ok(`Sent message to ${target.record.name}.`);
      }

      case 'list_workers': {
        // Which space each worker is in, once there is more than one; Pam is in all of them.
        const spaces = this.repos.listSpaces();
        const spaceOf = (a: Agent): string => {
          const space = spaces.length > 1 && !a.builtInPam ? spaces.find((s) => s.id === a.spaceId) : undefined;
          return space ? ` - space ${space.name}` : '';
        };
        const helping = (a: Agent): string => {
          const lead = a.helpingId ? this.live.get(a.helpingId)?.record.name : undefined;
          return lead ? `, helping ${lead}, ${a.helperMode}` : '';
        };
        const workers = this.listAgents()
          .filter((a) => a.id !== l.record.id) // Exclude self
          .map((a) => `- ${a.name} (${a.id}${helping(a)}): ${displayKey(a.ticketKey)} - ${a.status}${a.repoPath ? ` - repo ${basename(a.repoPath)} (${a.repoPath})` : ''}${spaceOf(a)}`);

        if (!workers.length) return ok('No other workers are currently in the office.');
        return ok(`Current workers:\n${workers.join('\n')}`);
      }

      case 'list_repos': {
        if (!isPam) return err('Only Pam lists repos.');
        const repos = await listRepos(this.cfg);
        if (!repos.length) return ok('No repos are on this Mac yet. Pass owner/repo to hire_worker to clone one.');
        return ok(`Repos:\n${repos.map((r) => `- ${r.name}: ${r.path} (base ${r.baseBranch})${r.isDefault ? ', the default' : ''}`).join('\n')}`);
      }

      case 'find_capability': {
        if (!isPam) return err('Only Pam looks up what the app can do.');
        const query = givenText(args.query);
        if (!query) return err('Say what the user asked about (query).');
        const found = findCapabilities(query);
        if (!found.length) return ok(`Nothing in the app matches "${query}". Tell the user the app can't do that, don't invent a setting, and ask whether to submit it as feedback.`);
        const may = (c: Capability): string => (c.change === 'confirm' ? ' You may change it with set_setting; the office asks the user with an Approve / Deny card first.' : c.change ? ' You may change it with set_setting.' : '');
        return ok(found.map((c) => `- ${c.id}: ${c.label} (${whereIs(c)}). ${c.description}${may(c)}`).join('\n'));
      }

      case 'draft_ticket_from_report': {
        if (!isPam) return err('Only Pam drafts tickets from issue reports.');
        const [link] = findReportLinks(givenText(args.link) ?? '');
        if (!link) return err('That is not an issue report link. Pass the link the user pasted, whole, with its #key.');
        const given = givenText(args.title) && givenText(args.description)
          ? { title: givenText(args.title)!, type: givenText(args.type) ?? 'Task', labels: [], priority: givenText(args.priority) ?? null, description: givenText(args.description)! }
          : null;
        const drafted = await this.draftReportTicket(l, link, given);
        switch (drafted.kind) {
          case 'drafted':
            return ok('The draft is in your chat as a card with a File ticket button. Tell the user in a line to check it, edit it on the card or ask you for changes, and press File ticket. You never file it yourself, and never repeat the draft in your reply.');
          case 'unavailable':
            return err('Tickets cannot be made here.');
          case 'no_tracker':
            return err('No tracker can take the ticket. Tell the user to connect Jira, Linear, GitHub Issues (with a repo to take tickets from) or 8090 in Settings → Tickets from, and link it as [Tickets from](office://settings/ticket-source).');
          case 'password':
            return err('The draft has the report\'s password in it. Leave it out: the password is never put in a ticket.');
          case 'locked':
            return err('The report is locked. Tell the user to enter its password on the report\'s card in this chat, never in a message, then call this again.');
          case 'failed':
            return err(`The draft could not be made: ${drafted.error}`);
        }
      }

      // eslint-disable-next-line no-fallthrough -- every kind of draft above returns
      case 'submit_feedback': {
        if (!isPam) return err('Only Pam submits feedback.');
        const kind = args.kind === 'bug' || args.kind === 'feature' ? args.kind : null;
        if (!kind) return err('Say whether it is a bug or a feature (kind).');
        const title = givenText(args.title);
        if (!title) return err('Give the feedback a title.');
        if (title.length > FEEDBACK_TITLE_MAX) return err(`The title is too long. Keep it under ${FEEDBACK_TITLE_MAX} characters.`);
        const problem = givenText(args.problem);
        if (!problem) return err(kind === 'bug' ? 'Say what happened (problem).' : 'Say what problem it solves (problem).');
        const wanted = givenText(args.wanted);
        if (!wanted) return err(kind === 'bug' ? 'Say what the user expected (wanted).' : 'Say how it should work (wanted).');
        if (problem.length > FEEDBACK_BOX_MAX || wanted.length > FEEDBACK_BOX_MAX) return err(`Keep problem and wanted under ${FEEDBACK_BOX_MAX} characters each.`);
        const draft: FeedbackDraft = { kind, title, problem, wanted, version: process.env.AGENT_OFFICE_APP_VERSION || null, runner: runnerLabel(l.record.runnerMode), macos: osVersion() };
        this.say(l.record.id, 'agent', `Feedback draft: ${title}\n\nCheck it on the card, change anything there, and press Open on GitHub to post it.`, [], null, null, null, draft);
        return ok('The draft is in your chat as a card with an Open on GitHub button, which opens it in the user\'s browser to post from their own GitHub account. Tell the user in a line to check it and press the button. Never repeat the draft in your reply.');
      }

      case 'open_screen': {
        if (!isPam) return err('Only Pam opens screens.');
        const id = givenText(args.id) ?? '';
        const found = capability(id);
        if (!found) return err(`No screen is called "${id}". Use an id from find_capability.`);
        if (!found.tab) return err(`${found.label} has no screen of its own: ${found.description}`);
        this.bus.emit({ type: 'ui.open', target: found.id });
        return ok(`Opened ${found.label} in Settings → ${SETTINGS_TAB_NAMES[found.tab]}. Link it as [${found.label}](office://settings/${found.id}).`);
      }

      case 'what_is_new': {
        if (!isPam) return err('Only Pam says what is new in the app.');
        const since = givenText(args.since);
        if (since && !/^\d+\.\d+\.\d+$/.test(since)) return err(`"${since}" is not a version. Give one such as 0.14.0.`);
        const found = whatsNew(since);
        if (!found.length) return ok(since ? `Nothing on the list arrived after ${since}.` : 'Nothing on the list is marked with a release yet.');
        return ok(found.map((c) => `- ${c.since}, ${c.id}: ${c.label} (${whereIs(c)}). ${c.description}`).join('\n'));
      }

      case 'list_spaces': {
        if (!isPam) return err('Only Pam manages spaces.');
        const viewed = this.viewedSpace().id;
        const crew = (id: string): number => this.listAgents().filter((a) => !a.builtInPam && a.spaceId === id).length;
        return ok(`Spaces (${MAX_SPACES} at most):\n${this.listSpaces().map((sp) => `- ${sp.name} (${sp.id}): ${crew(sp.id)} workers${sp.id === viewed ? ', on screen' : ''}`).join('\n')}`);
      }

      case 'create_space':
      case 'rename_space':
      case 'delete_space':
      case 'switch_space': {
        if (!isPam) return err('Only Pam manages spaces.');
        try {
          if (name === 'create_space') {
            const made = this.createSpace(args.name);
            return ok(`Added ${made.name} (${made.id}) to the space strip. Use switch_space to show it.`);
          }
          const space = this.namedSpace(args.space);
          if (name === 'rename_space') return ok(`Renamed ${space.name} to ${this.updateSpace(space.id, { name: args.name }).name}.`);
          if (name === 'switch_space') {
            this.viewSpace(space.id);
            this.bus.emit({ type: 'ui.space', spaceId: space.id });
            return ok(`The office shows ${space.name} now.`);
          }
          const kept = this.keptSpace(space);
          if (kept) return err(kept);
          if (!(await this.askForYes(l, `Delete the space ${space.name}`, null))) return err(`The user pressed Deny, so ${space.name} was not deleted.`);
          this.deleteSpace(space.id);
          return ok(`Deleted ${space.name}.`);
        } catch (e) {
          return err((e as Error).message);
        }
      }

      case 'get_setting':
      case 'set_setting': {
        if (!isPam) return err('Only Pam changes settings.');
        const id = givenText(args.id) ?? '';
        const found = capability(id);
        if (!found) return err(`No setting is called "${id}". Use an id from find_capability.`);
        const setting = found.change ? this.settings?.[found.id] : undefined;
        if (!setting) {
          return err(`${found.label} can't be ${name === 'get_setting' ? 'read' : 'changed'} from chat. Offer to open its screen with open_screen, and link it as [${found.label}](office://settings/${found.id}).`);
        }
        const part = givenText(args.part);
        try {
          if (name === 'get_setting') return ok(`${found.label} is ${JSON.stringify(await setting.now(part))}. It takes ${setting.takes}.`);
          if (found.change === 'confirm') {
            // Checked before the card, so the user is never asked about a change that would be refused.
            const shown = setting.check!(args.value, part);
            const allowed = await this.askForYes(l, `Change ${found.label}${part ? ` (${part})` : ''}`, truncate(shown, 1000));
            if (!allowed) return err(`The user pressed Deny, so ${found.label} was not changed.`);
          }
          const saved = await setting.change(args.value, part);
          this.bus.emit({ type: 'settings.changed', id: found.id });
          return ok(`${found.label} is ${JSON.stringify(saved)} now. Link it as [${found.label}](office://settings/${found.id}).`);
        } catch (e) {
          return err(`${(e as Error).message} ${found.label} takes ${setting.takes}.`);
        }
      }

      case 'remember': {
        const lesson = typeof args.lesson === 'string' ? args.lesson.trim() : '';
        if (!lesson) return err('Provide a lesson to remember.');
        if (lesson.length > 2000) return err('Lesson is too long. Keep it under 2000 characters.');

        let repo = l.record.repoPath;
        if (isPam) {
          if (typeof args.repo !== 'string' || !args.repo.trim()) return err('Name the repo the lesson is about, from list_repos.');
          const named = await this.memoryRepo(args.repo);
          if ('error' in named) return err(named.error);
          repo = named.path;
        }
        if (!repo) return err('Cannot save memories without a repo.');

        const validWorkerKinds = ['convention', 'gotcha', 'correction'] as const;
        type WorkerMemoryKind = (typeof validWorkerKinds)[number];
        const givenKind = validWorkerKinds.includes(args.kind as WorkerMemoryKind)
          ? (args.kind as WorkerMemoryKind)
          : undefined;
        const kind: WorkerMemoryKind = givenKind ?? 'convention';
        const givenFiles = Array.isArray(args.files)
          ? args.files.filter((f): f is string => typeof f === 'string')
          : undefined;
        const files = givenFiles ?? [];

        const threadUrl = typeof args.thread_url === 'string' && args.thread_url.trim() ? args.thread_url.trim() : null;
        // Credited only to a thread this worker was sent, never a name it supplies.
        const reviewer = threadUrl ? this.repos.reviewThreadReviewer(l.record.id, threadUrl) : null;
        if (threadUrl && !reviewer) {
          return err('thread_url must be the link of a review comment the office sent you. Save it without thread_url if it is your own lesson.');
        }

        const updateId = args.update_id === undefined || args.update_id === null ? null : Number(args.update_id);
        if (updateId !== null && threadUrl) {
          return err('A review lesson is saved as a new memory, so leave out update_id.');
        }
        if (updateId !== null) {
          if (!Number.isInteger(updateId)) return err('update_id must be a memory id number.');
          // A worker may only rewrite its own repo's memories.
          const existing = this.repos.memory.get(updateId);
          if (!existing || existing.repo !== repo) return err(`No memory #${updateId} for this repo.`);
          // Review lessons and the user's own keep their author's name, so a worker's words can't go under it.
          if (existing.source !== 'worker') {
            return err(`Memory #${updateId} was not saved by a worker, so it can't be updated. Save your lesson as a new memory instead.`);
          }
        }

        // The brain by the worker's name shows this, so there is no toast.
        return this.usingMemory(l.record.id, 'saving', async () => {
          try {
            if (updateId !== null) {
              // Kind and files the worker left out stay as they were.
              const updated = await this.repos.memory.update(updateId, { lesson, kind: givenKind, files: givenFiles });
              if (!updated) return err(`No memory #${updateId} for this repo.`);
              if (updated.workerId) this.bus.emit({ type: 'worker.usage.changed', workerId: updated.workerId });
              return ok(`Updated memory #${updated.id}: "${truncate(lesson, 80)}"`);
            }

            // Check for related memories to avoid duplicates
            const related = await this.repos.memory.findRelated(repo, lesson, 0.85);
            if (related.length > 0) {
              // Only a worker's own lesson can be updated, and a review lesson is always saved as a new one.
              const updatable = threadUrl ? [] : related.filter((m) => m.source === 'worker');
              const relatedList = related.map((m) => `- ${updatable.includes(m) ? `[id=${m.id}] ` : ''}${m.lesson}`).join('\n');
              const next = updatable.length
                ? `If your lesson replaces or refines one with an id, call remember again with the full new lesson and update_id set to that id${isPam ? ', and the same repo' : ''}. If none of them cover it, reword the lesson so it is clearly distinct.`
                : `If one of these already says it, there is nothing to save. Otherwise reword the lesson so it is clearly distinct${threadUrl ? ', and call remember again with the same thread_url' : ''}.`;
              return ok(`Found related memories:\n${relatedList}\n\n${next}`);
            }

            const memory = await this.repos.memory.save(
              repo,
              reviewer ? { lesson, kind: 'review', files, reviewer, threadUrl: threadUrl! } : { lesson, kind, files },
              reviewer ? 'review' : 'worker',
              { workerId: l.record.id, workerName: l.record.name, ticketKey: l.record.ticketKey },
            );
            this.bus.emit({ type: 'worker.usage.changed', workerId: l.record.id });
            return ok(`Saved memory #${memory.id}: "${truncate(lesson, 80)}"`);
          } catch (e) {
            return err(`Failed to save memory: ${(e as Error).message}`);
          }
        });
      }

      case 'recall': {
        const query = typeof args.query === 'string' ? args.query.trim() : '';
        if (!query) return err('Provide a query to search for.');

        let repo = l.record.repoPath;
        if (isPam) {
          // Pam searches every repo unless she names one.
          const named = typeof args.repo === 'string' && args.repo.trim() ? await this.memoryRepo(args.repo) : null;
          if (named && 'error' in named) return err(named.error);
          repo = named ? named.path : null;
        } else if (!repo) return err('Cannot search memories without a repo.');

        const files = Array.isArray(args.files)
          ? args.files.filter((f): f is string => typeof f === 'string')
          : [];

        return this.usingMemory(l.record.id, 'reading', async () => {
          try {
            const { memories, formatted } = await recallMemories(this.repos.memory, repo, query, files, isPam);

            // Record usage for tracking
            if (memories.length > 0) {
              this.repos.memory.recordUsage(
                memories.map((m) => m.memory.id),
                l.record.id,
                l.record.ticketKey,
                'recall',
              );
              this.bus.emit({ type: 'worker.usage.changed', workerId: l.record.id });
            }

            return ok(formatted);
          } catch (e) {
            return err(`Memory search failed: ${(e as Error).message}`);
          }
        });
      }

      default:
        return err(`Unknown office tool: ${name}`);
    }
  }

  /* ---------- runner events ---------- */

  private wire(l: LiveAgent): void {
    const runner = l.runner;
    runner.onEvent((event) => {
      // A runner that has been replaced can still report its own shutdown.
      if (l.runner !== runner || l.retiring === runner) return;
      try {
        this.onRunnerEvent(l, event);
      } catch (err) {
        console.error('[agents] event handling failed:', (err as Error).message);
      }
    });
  }

  private onRunnerEvent(l: LiveAgent, event: RunnerEvent): void {
    // A new command list is the CLI describing itself, not a sign the turn is
    // moving, and a helper's type is read from its notes a moment later.
    if (event.kind !== 'raw' && event.kind !== 'commands' && event.kind !== 'menu' && event.kind !== 'helper_type') {
      l.lastEventAt = Date.now();
      if (event.kind !== 'thinking') l.thinking = false;
      this.clearStuck(l);
    }
    if (watched(l.record.status)) this.watch(l);

    switch (event.kind) {
      case 'session':
        l.record.chatId = event.chatId;
        // Written together. Saving the new id under the old runner would make
        // the next boot try to resume a Claude session as a Cursor one.
        l.record.runnerMode = l.runner.mode;
        // A chat now exists, and it was started with the brief.
        l.record.needsBrief = false;
        this.repos.updateAgent(l.record.id, { chatId: event.chatId, runnerMode: l.runner.mode, needsBrief: false });
        // Onto the conversation too, which is what reopening it resumes.
        this.repos.setConversationChatId(l.record.conversationId, event.chatId);
        break;

      case 'commands':
        // Saved, so the `/` menu has them after a restart, before any session
        // starts. An empty list is a session that has not said yet, so it
        // never clears the saved one; switching runners does that.
        if (event.commands.length && JSON.stringify(event.commands) !== JSON.stringify(l.record.commands ?? [])) {
          l.record.commands = event.commands;
          this.repos.updateAgent(l.record.id, { commands: event.commands });
        }
        this.bus.emit({ type: 'agent.updated', agent: this.view(l) });
        break;

      case 'model':
      case 'menu':
        this.bus.emit({ type: 'agent.updated', agent: this.view(l) });
        break;

      case 'background':
        // The CLI goes silent until they are all done, so the bubble says
        // what it is waiting on rather than the last step it took.
        if (isMidTurn(l.record.status)) {
          const running = event.agents.filter(helperRunning).length;
          this.setBubble(
            l,
            running
              ? event.waiting ? waitingOnAgents(running) : agentsRunning(running)
              : event.agents.length ? agentsUnknown(event.agents.length) : 'Going through what they found',
          );
        }
        this.bus.emit({ type: 'agent.updated', agent: this.view(l) });
        break;

      case 'helper_type':
        this.toolkit.subagent(l.record, event.agentType);
        break;

      case 'raw':
        this.pushStream(l, event.line);
        break;

      case 'text_delta': {
        // Only between two pieces of this turn's text: the first gets no break.
        const text = l.stepSinceText && l.turnText && !l.turnText.endsWith('\n') ? `\n\n${event.text}` : event.text;
        l.stepSinceText = false;
        l.turnText += text;
        this.bus.emit({ type: 'agent.message.delta', agentId: l.record.id, text });
        // Resting and busy: a turn the CLI started by itself, as a step's start says too.
        if (l.record.status === 'starting' || (l.record.status === 'idle' && l.runner.isBusy)) this.setStatus(l, 'working', l.record.bubble);
        this.setActivity(l, 'typing');
        break;
      }

      case 'thinking':
        if (l.record.status === 'idle' && l.runner.isBusy) this.setStatus(l, 'working');
        if (l.record.status === 'working') {
          this.setBubble(l, 'Thinking it over');
          this.setActivity(l, 'thinking');
        }
        // Not kept while the worker rests: nothing shows it, and it would
        // turn up under the next turn the user starts.
        if (event.text && (l.record.status === 'working' || l.record.status === 'starting')) {
          l.thought = (l.thinking ? (l.thought ?? '') : '') + event.text;
          l.thinking = true;
        }
        // Sent even with nothing new to show. Thinking can go on for minutes,
        // and the bubble above does not change while it does, so without this
        // the panel hears nothing and calls the worker quiet.
        this.sendThought(l);
        break;

      case 'tool_start':
        // A step that starts after the turn has ended will never end, and it
        // would turn a worker who is waiting on the user back to working.
        if (!l.runner.isBusy && l.record.status !== 'starting') break;
        l.stepSinceText = true;
        l.record.runningSince = new Date().toISOString();
        // A step of its own says what it is doing; the rest is out of date.
        this.clearThought(l);
        this.clearCommands(l);
        // While agents it sent off are out, the steps are mostly theirs and
        // the bubble keeps saying what the worker is waiting on.
        if (!l.runner.backgroundAgents.length) this.setBubble(l, event.label, event.plain);
        // The bubble is set just above, with its plain words; the status
        // change must not set it again without them.
        if (l.record.status === 'starting' || l.record.status === 'idle') {
          this.setStatus(l, 'working');
        }
        // After the status: a turn starting resets the activity to thinking.
        this.setActivity(l, activityForTool(event.tool, event.input, event.label));
        this.toolkit.toolCall(l.record, event.tool, event.input, event.label);
        // Also into the transcript. The bubble floats over a worker's head in
        // the office and is gone a second later; the chat is the only place
        // The user can see what it actually did, and it was showing nothing at all
        // between his message and the eventual answer.
        if (event.label !== l.lastTool) {
          l.lastTool = event.label;
          this.say(l.record.id, 'tool', event.label, [], event.plain);
        }
        break;

      case 'tool_end':
        l.record.runningSince = null;
        // What it printed. The CLI hands the whole of stdout over at once when
        // the command ends and says nothing before then, so this is the only
        // place the output can appear at all.
        // Refused for having no worktree: worded for its kind, as research never starts a plan.
        if (event.output === NO_WORKTREE_YET) {
          this.say(l.record.id, 'output', noWorktreeYet(l.record));
          // The agent itself was only told the user refused (#718).
          l.worktreeNote = `[Office note: an edit of yours was refused. ${noWorktreeYet(l.record)}]`;
        } else if (event.output) this.say(l.record.id, 'output', event.output);
        // How often merging a split helper's branch runs into a conflict.
        if (event.output && /^CONFLICT \(/m.test(event.output) && this.hadSplitHelpers(l)) this.track('helper_merge_conflict', l.record);
        // Always published, output or not: a message does not carry the record,
        // so without this the panel would go on counting against a tool that
        // had already finished.
        this.bus.emit({ type: 'agent.updated', agent: this.view(l) });
        break;

      case 'permission_request': {
        if (this.answerable(l, event.request)) {
          this.answerWithoutAsking(l, event.request);
          break;
        }
        this.raiseHand(l, event.request);
        break;
      }

      case 'permission_resolved': {
        const shown = l.pending[0]?.id === event.requestId;
        l.pending = l.pending.filter((p) => p.id !== event.requestId);
        if (shown) this.bus.emit({ type: 'agent.permission', agentId: l.record.id, request: l.pending[0] ?? null });
        break;
      }

      case 'question_request':
        l.question = event.request;
        recordMoment(this.repos, 'question', l.record.id);
        this.setStatus(l, 'needs_you', truncateLabel(event.request.title, 46));
        this.bus.emit({ type: 'agent.question', agentId: l.record.id, request: event.request });
        this.bus.toast(`${l.record.name} has a question: ${truncateLabel(event.request.title, 80)}`, 'needs_you', l.record.id);
        break;

      case 'question_resolved':
        if (l.question?.id !== event.requestId) break;
        l.question = null;
        this.bus.emit({ type: 'agent.question', agentId: l.record.id, request: null });
        if (l.record.status === 'needs_you') this.showNext(l, 'Carrying on without an answer');
        break;

      case 'context':
        l.record.context = { used: event.used, size: event.size, ...(event.estimated ? { estimated: true } : {}) };
        if (belowCompact(l.record.context, autoCompactFor(this.cfg, l.record.runnerMode))) l.compacted = false;
        this.sendContext(l);
        break;

      case 'turn_end':
        this.saveContext(l);
        if (l.compacting) {
          this.endCompact(l, event.text);
          break;
        }
        this.onTurnEnd(l, event.text);
        this.keepHandUp(l);
        // An ACP runner is still busy while it reports the end, until just after.
        queueMicrotask(() => {
          if (this.live.get(l.record.id) === l) this.maybeCompact(l);
        });
        break;

      case 'error':
        // warmCommands() handles its own failure, without the error state.
        if (l.warming) break;
        l.compacting = null;
        this.fail(l, event.message);
        break;
    }
  }

  /** Puts a request in front of the user, or in line behind the one already there. */
  private raiseHand(l: LiveAgent, request: PermissionRequest): void {
    l.pending.push(request);
    if (l.pending.length > 1) return;
    recordMoment(this.repos, 'question', l.record.id);
    this.setStatus(l, 'needs_you', truncateLabel(request.title, 46));
    this.bus.emit({ type: 'agent.permission', agentId: l.record.id, request });
    this.bus.toast(`${l.record.name} needs you: ${this.said(request)}`, 'needs_you', l.record.id);
  }

  /**
   * An Ask is named after its first line, which is often not what the chat
   * turns out to be about. Its title follows the conversation instead.
   * Tickets keep their tracker's title, and the branch and worktree keep the
   * first one, so nothing in git moves under the worker.
   */
  private maybeRetitle(l: LiveAgent): void {
    const { record } = l;
    if (!this.retitle || l.retitling || !isAsk(record)) return;
    const said = l.typed ?? 0;
    if (!retitleDue(said) || l.retitledAt === said) return;
    l.retitling = true;
    l.retitledAt = said;
    const conversationId = record.conversationId;
    // This chat's own title: after New chat the card still has the last one's.
    const current = this.repos.getConversation(record.id, conversationId)?.title || record.ticketSummary;
    void this.retitle(retitlePrompt(current, this.repos.listMessages(conversationId)))
      .then((raw) => {
        const title = cleanTitle(raw);
        // Fired, or moved to another conversation, while the runner thought.
        if (!title || title === current || this.live.get(record.id) !== l || record.conversationId !== conversationId) return;
        record.ticketSummary = title;
        this.repos.updateAgent(record.id, { ticketSummary: title });
        this.repos.renameConversation(conversationId, title);
        this.bus.emit({ type: 'agent.updated', agent: this.view(l) });
      })
      .catch(() => undefined)
      .finally(() => {
        l.retitling = false;
      });
  }

  /** A worker moved to another chat. The retitle schedule counts that chat's messages, from its first. */
  private changedConversation(l: LiveAgent): void {
    l.suggestions = [];
    l.typed = 0;
    l.retitledAt = 0;
    l.compacting = null;
    l.compacted = false;
    this.stopContext(l);
    l.record.context = this.repos.conversationContext(l.record.conversationId);
  }

  /**
   * Clears what a turn leaves behind, and returns what the worker said in it.
   * Nothing from the turn outlives it. A request the agent stopped waiting
   * for left an Allow button in the panel with nothing on the other end —
   * Ada had one sitting there forty-seven minutes after she had moved on —
   * and a tool that never reported finishing left the clock running.
   */
  private endTurn(l: LiveAgent): string {
    const text = l.turnText.trim();
    l.turnText = '';
    l.lastTool = null;
    l.stepSinceText = false;
    this.toolkit.endTurn(l.record.id);
    l.record.runningSince = null;
    l.run = null;
    this.clearThought(l);
    this.clearCommands(l);
    this.setActivity(l, 'idle');
    if (l.pending.length) {
      this.clearPending(l);
      this.bus.emit({ type: 'agent.permission', agentId: l.record.id, request: l.pending[0] ?? null });
    }
    if (l.question) {
      l.question = null;
      this.bus.emit({ type: 'agent.question', agentId: l.record.id, request: null });
    }
    this.flushStream(l);
    return text;
  }

  private onTurnEnd(l: LiveAgent, stop = ''): void {
    const text = this.endTurn(l);
    l.carriedOn = false;

    // The CLI can end a turn on its own failed request, after whatever the
    // worker had said. That is an error to retry, not part of what it said.
    // A reviewer that sent its decision this turn is done, so it still goes home.
    const failed = splitRunnerError(text);
    const said = failed ? failed.said : text;
    // The block shows as buttons under the reply, not as part of it. Without
    // it the reply is read for a question, so its bullets are not taken for choices.
    const { text: shown, suggestions } = extractSuggestions(said);
    if (shown) this.say(l.record.id, 'agent', shown);
    if (failed && !l.reviewOutcome && !l.helperDone) {
      this.fail(l, failed.error);
      return;
    }
    const replyTo = l.replyTo ? this.live.get(l.replyTo) : undefined;
    l.replyTo = null;
    if (replyTo && shown && !l.cancelling && this.isRateLimited(l)) {
      this.say(l.record.id, 'tool', `Could not pass your reply on to ${replyTo.record.name}: rate limit reached.`);
    } else if (replyTo && shown && !l.cancelling && !this.heldAtHelperCap(l, replyTo, shown)) {
      this.recordInterWorkerMessage(l);
      this.deliverInterWorkerMessage({
        kind: 'handoff',
        fromId: l.record.id,
        fromName: l.record.name,
        toId: replyTo.record.id,
        toName: replyTo.record.name,
        note: shown,
        createdAt: new Date().toISOString(),
      }, true);
    }

    this.maybeRetitle(l);
    // Even a turn that ends on a commit with nothing said, which automation reads as stalled.
    this.automation?.onTurnEnd(this.view(l), said);
    this.reportStudy(l);

    if (l.reviewOutcome) {
      void this.dismissReviewer(l.record.id, l.reviewOutcome);
      return;
    }
    if (l.helperDone) {
      void this.endHelper(l, 'done');
      return;
    }
    // A lead may have merged a helper's branch this turn, which can go now.
    if (l.record.branch && !l.record.helpingId) void this.cleanHelperBranches(l);

    // A message typed mid-turn becomes the next turn, and goes into the chat
    // now. Not while Stop and send is stopping this turn: that sends them all
    // once the stop is done.
    const next = l.holdingQueue ? undefined : l.queued.shift();
    if (next !== undefined) {
      // Pam became the office manager mid-turn: a fresh session on the same chat lists her goal tools, then reads the message.
      if (this.pamToolsStale(l)) {
        void this.rewakePam(l, next).catch((err: Error) => this.fail(l, err.message));
        return;
      }
      const from = l.record.conversationId;
      void this.startTurn(l, this.takeWorktreeNote(l) + next.text, next.files, next.channels, next.replyTo).then(() => this.delivered(l, next, from), (err: Error) => this.undelivered(l, next, from, err));
      this.setStatus(l, l.record.status === 'fixing_findings' ? 'fixing_findings' : 'working', 'Picking up your note');
      return;
    }

    // A question with buttons under it ends on the buttons, so it is read without them.
    const asking = endsWithQuestion(text) || endsWithQuestion(shown);

    // An edit refused for want of a worktree reached the agent as the user
    // saying no, so it hears why before it rests (#718). Once until the user
    // writes again, so a worker that keeps trying cannot loop. Not past a
    // plan, a question or a ticket draft, which the rest of this handles.
    if (l.worktreeNote && !l.record.branch && !l.refusalExplained && !l.cancelling && !extractWorkPlan(text) && !asking && !extractQuestion(text) && !extractTicketDraft(text)) {
      l.refusalExplained = true;
      const note = this.takeWorktreeNote(l).trimEnd();
      // Next microtask: the runner marks itself idle just after turn_end, which would clear the new turn's busy flag.
      queueMicrotask(() => void this.startTurn(l, note).catch((err: Error) => this.fail(l, err.message)));
      this.setStatus(l, 'working', 'Reading why its edit was refused');
      return;
    }

    // Workers forget to call ready_for_recheck, and the reviewer would wait forever.
    // Not for a turn Stop cut short: that is not the fixing done.
    const rechecking = l.record.status === 'fixing_findings'
      || (l.record.status !== 'in_review' && !!l.record.reviewerId && this.live.has(l.record.reviewerId) && saysReadyForReview(text));
    if (rechecking && !l.cancelling) this.askForRecheck(l, text ? truncate(text, 600) : undefined);


    // A bug job's worker, before its ticket exists (issue #574), is heard only
    // for its verdict: reproduced, it rests while the office makes the ticket;
    // not reproduced, it raises its hand and the owner decides. A plan or a PR
    // in the same turn, which the report could have asked for, is not acted
    // on; the worker is asked for the verdict instead. A question goes on to
    // the owner as any worker's does.
    if (this.reproducing(l)) {
      // Its own VERIFIED: line, or else what its replay_steps showed. A turn
      // that asks something goes to the owner first; the replay's verdict
      // waits for a turn that does not ask.
      const questioning = asking || !!extractQuestionWithChoices(text) || !!extractQuestion(text);
      const verdict = extractJobResult(text) ?? (questioning ? null : l.replayVerdict) ?? null;
      // Its report is locked: the owner enters the password in the office, which wakes it again.
      if (!verdict && l.reportLocked) {
        this.setStatus(l, 'needs_you', 'Needs the issue report\'s password');
        this.bus.toast(`${l.record.name} needs the password for its issue report: enter it on the report's card in its chat.`, 'needs_you', l.record.id);
        return;
      }
      if (verdict) {
        l.replayVerdict = null;
        if (verdict.ok) this.rest(l, 'Reproduced it', false);
        else {
          this.setStatus(l, 'needs_you', 'Could not reproduce it');
          this.bus.toast(`${l.record.name} could not reproduce ${displayKey(l.record.ticketKey)}: ${truncateLabel(verdict.what, 80)}`, 'needs_you', l.record.id);
        }
        this.onJob?.({ kind: 'verified', agentId: l.record.id, ok: verdict.ok, what: verdict.what });
        return;
      }
      const ahead = !!extractWorkPlan(text) || !!findPullRequestUrl(text);
      if (ahead || !questioning) {
        // A turn the owner stopped starts nothing: stop() puts the worker at rest.
        if (!l.cancelling) this.askForVerdict(l);
        return;
      }
    }

    // Pam never opens PRs, and nor does a helper: its lead opens the one PR. A link in their reply is someone else's.
    const prUrl = l.record.builtInPam || l.record.helpingId ? null : findPullRequestUrl(text);
    if (prUrl && prUrl !== l.record.prUrl) {
      // The worker has moved on from the old PR, so its problems are no longer the worker's to fix.
      if (l.record.prUrl) this.prWatcher?.unwatch(l.record.prUrl, l.record.id);
      l.record.prUrl = prUrl;
      l.record.prOwned = false;
      l.prCheckError = null;
      this.repos.updateAgent(l.record.id, { prUrl, prOwned: false });
      this.setReviewStopped(l, false);
      this.track('pr_opened', l.record);
      this.bus.toast(`${l.record.name} opened a PR for ${displayKey(l.record.ticketKey)}.`, 'done', l.record.id);
      this.onJob?.({ kind: 'pr', agentId: l.record.id, prUrl });

      // Nothing is watched until the user turns it on in the chat panel, or the
      // worker is a job's that starts itself (issue #574), or the office-wide
      // "Watch PRs automatically" setting is on. Once on, it follows
      // the worker to its new PR, checked straight away as a switch turned on
      // is. Both go by the branch, which a new PR may be on.
      void this.refreshBranch(l, prUrl).then(() => this.confirmPrOwner(l, prUrl)).then(() => {
        if (this.live.get(l.record.id) !== l || l.record.prUrl !== prUrl) return;
        // With PR watching off, a goal's PR is still watched, only to see it merge (issue #72).
        if (this.goalMergeWatcher && l.record.goalId != null) this.watchGoalMerge(l);
        else if (l.record.prWatch?.on || ((l.record.autoStart || l.record.goalId != null || this.cfg.prWatch.autoWatch) && ownsPr(l.record))) this.followPr(l, prUrl);
        void this.ensurePrFooter(l.record, prUrl);
      }).catch((err: Error) => console.warn(`[agents] Could not follow ${l.record.name} to ${prUrl}: ${err.message}`));

      void this.askForScreenshots(l, prUrl).catch((err: Error) => console.warn(`[agents] Could not check ${l.record.name}'s PR for screenshots: ${err.message}`));
    }
    // Finished work is reviewed before its PR: the worker opens one once the review passes.
    if (!prUrl && l.record.branch && !l.record.prUrl && !l.record.builtInPam && !l.record.helpingId && !l.record.reviewingId && !l.record.reviewerId && !l.cancelling && reviewsBeforePr(this.cfg, l.record.repoPath) && saysReadyForReview(text)) {
      void this.hireReviewer(l.record.id).catch((err: Error) => {
        this.setReviewStopped(l, true);
        this.goals.reviewStuck(l.record, `${l.record.name}'s review could not start: ${err.message}`);
        this.setStatus(l, 'needs_you', 'Could not start its review');
        this.bus.toast(`${l.record.name}'s work could not be reviewed: ${err.message}`, 'needs_you', l.record.id);
      });
      return;
    }
    // With no review to wait for, a goal task with no PR of its own is done once its worker says so (issue #72).
    if (!prUrl && l.record.goalId != null && l.record.branch && !l.record.prUrl && !l.cancelling && !reviewsBeforePr(this.cfg, l.record.repoPath) && saysReadyForReview(text) && this.finishGoalTask(l)) return;
    if (prUrl && !asking) {
      // Don't go to 'review' if we're waiting for/in a review
      if (this.prMerged(l)) this.setStatus(l, 'pr_merged', 'PR merged');
      else if (!l.record.reviewerId) this.setStatus(l, 'review', 'PR ready for review');
      return;
    }

    // A shaping Planner's draft goes to the Idea board, which sends it home.
    const ticketDraft = l.record.kind === 'research' && this.onTicketDraft ? extractTicketDraft(text) : null;
    if (ticketDraft) {
      this.rest(l, 'Ticket draft written', false);
      this.onTicketDraft?.(l.record.id, ticketDraft);
      return;
    }

    const written = (l.record.branch && !l.record.autoStart) || !l.record.repoPath || l.record.kind === 'research' ? null : extractWorkPlan(text);
    if (written && l.record.branch) {
      // A job's worker already has its checkout: its plan is posted and carried out at once, in the same session (issue #574).
      const { plan: workPlan } = extractModelPick(written, this.planMenu(l));
      this.onJob?.({ kind: 'plan', agentId: l.record.id, plan: workPlan });
      this.track('plan_approved', l.record);
      void this.startTurn(l, `The plan is approved. Carry it out:\n\n${workPlan}`).catch((err: Error) => this.fail(l, err.message));
      this.setStatus(l, 'working', 'Starting on the plan');
      return;
    }
    if (written) {
      const { plan: picked, setup } = extractModelPick(written, this.planMenu(l));
      const { plan: workPlan, workSetup } = this.repoPick(l, picked, setup);
      l.record.workPlan = workPlan;
      l.record.workSetup = workSetup;
      this.repos.updateAgent(l.record.id, { workPlan, workSetup });
      if (this.autoStarts(l)) {
        if (l.record.autoStart) this.onJob?.({ kind: 'plan', agentId: l.record.id, plan: workPlan });
        void this.startWork(l.record.id).catch((err: Error) => this.fail(l, err.message));
        return;
      }
      this.bus.emit({ type: 'agent.updated', agent: this.view(l) });
      this.setStatus(l, 'needs_you', 'Wants to start work');
      this.bus.toast(`${l.record.name} has a plan for ${displayKey(l.record.ticketKey)} and wants to start work.`, 'needs_you', l.record.id);
      return;
    }

    // A check that couldn't be sent waits on a secret only the user can save, on their computer.
    if (l.asksForSecrets && l.missingSecrets?.length) {
      l.asksForSecrets = false;
      const names = l.missingSecrets.join(', ');
      this.setStatus(l, 'needs_you', truncateLabel(`Needs ${names}`, 46));
      this.bus.toast(`${l.record.name} needs ${names} saved to ${l.secretsFor === 'preview_type' ? 'log in to its app' : 'check its API'}.`, 'needs_you', l.record.id);
      return;
    }

    // A question keeps the buttons: they are quick ways to answer it, or to move on.
    const questionWithChoices = extractQuestionWithChoices(shown);
    const question = questionWithChoices ? null : extractQuestion(shown);
    if ((questionWithChoices || question || asking) && suggestions.length && !l.cancelling && stop !== 'cancelled') {
      l.suggestions = suggestions;
      this.bus.emit({ type: 'agent.updated', agent: this.view(l) });
    }

    // Try to parse as a question with clickable choices first

    if (questionWithChoices) {
      l.question = questionWithChoices;
      this.setStatus(l, 'needs_you', truncateLabel(questionWithChoices.title, 46));
      this.bus.emit({ type: 'agent.question', agentId: l.record.id, request: questionWithChoices });
      this.bus.toast(`${l.record.name} has a question: ${truncateLabel(questionWithChoices.title, 80)}`, 'needs_you', l.record.id);
      return;
    }

    // Fall back to plain text question detection
    if (question) {
      this.setStatus(l, 'needs_you', truncate(question, 46));
      this.bus.toast(`${l.record.name} has a question about ${displayKey(l.record.ticketKey)}.`, 'needs_you', l.record.id);
      return;
    }

    if (l.record.status === 'done') return;

    // A question without the QUESTION: line is still one the user has to answer,
    // but it does not undo a merged PR or a review: askForRecheck has just
    // set in_review, with its own bubble, for a fix that ends on one.
    if (asking && l.record.status === 'in_review') return;
    if (asking && (this.prMerged(l) || (l.record.reviewerId && this.live.has(l.record.reviewerId)))) {
      this.rest(l, 'Waiting on you');
      return;
    }
    if (asking) {
      this.setStatus(l, 'needs_you', truncate(shown.split('\n').pop()?.trim() ?? shown, 46));
      this.bus.toast(`${l.record.name} has a question about ${displayKey(l.record.ticketKey)}.`, 'needs_you', l.record.id);
      return;
    }
    // Its request_repo_switch card is what to answer.
    if (l.repoSwitch) {
      this.setStatus(l, 'needs_you', truncateLabel(`Wants to move to ${basename(l.repoSwitch.repo)}`, 46));
      return;
    }

    this.rest(l, text ? truncateLabel(text.split('\n')[0] ?? 'Waiting on you', 46) : 'Waiting on you');
    // A worker whose review is still going has not finished: the review's verdict decides its PR.
    if (l.record.autoStart && !l.cancelling && stop !== 'cancelled' && !l.record.prUrl && !l.record.reviewerId) void this.tellFinished(l);
    // Only a turn nothing else took: a question, a plan or a draft is what to answer.
    if (suggestions.length && !l.cancelling) {
      l.suggestions = suggestions;
      this.bus.emit({ type: 'agent.updated', agent: this.view(l) });
    }
  }

  /** Tells a Slack job its worker stopped with no PR, and whether a review approved the commit it stopped on. */
  private async tellFinished(l: LiveAgent): Promise<void> {
    const approvedSha = l.record.approvedSha;
    const head = approvedSha ? await this.worktreeHead(l.record) : null;
    this.onJob?.({ kind: 'finished', agentId: l.record.id, approved: !!head && head === approvedSha });
  }

  /** Drops the buttons under the last reply, which only fit the turn that offered them. */
  private clearSuggestions(l: LiveAgent): void {
    if (!l.suggestions?.length) return;
    l.suggestions = [];
    this.bus.emit({ type: 'agent.updated', agent: this.view(l) });
  }

  /**
   * Compacts a worker's context once a turn has left it past the percent set
   * in Settings, once for each time it gets there. Only a worker at rest: one
   * waiting on the user keeps its question in front of them. A session with its own
   * `compact` command is sent that, told what to keep; any other is asked for
   * a checkpoint, and endCompact() starts a fresh one on it.
   */
  private maybeCompact(l: LiveAgent): void {
    const resting: AgentStatus[] = ['idle', 'review', 'pr_merged', 'in_review'];
    if (l.compacted || l.closing || l.record.builtInPam || l.record.reviewingId) return;
    if (!resting.includes(l.record.status) || l.runner.isBusy || !l.runner.isStarted || l.queued.length) return;
    if (!compactDue(l.record.context, autoCompactFor(this.cfg, l.record.runnerMode), l.record.runnerMode)) return;
    l.compacting = l.runner.commands.some((c) => c.name === 'compact') ? 'command' : 'checkpoint';
    l.turnText = '';
    const prompt = l.compacting === 'command' ? COMPACT_PROMPT : CHECKPOINT_PROMPT;
    this.say(l.record.id, 'brief', prompt);
    this.setStatus(l, 'working', l.compacting === 'command' ? 'Compacting its context' : 'Writing a checkpoint');
    void this.startTurn(l, prompt).catch((err: Error) => {
      l.compacting = null;
      this.fail(l, err.message);
    });
  }

  /**
   * The compacting turn is over. After the session's own command the worker
   * goes back to rest; after a checkpoint it starts a fresh session in the
   * same chat, on its brief and the checkpoint. Only a compact that finished
   * counts for this crossing: one that was stopped, or a checkpoint that came
   * back empty, is tried again at the next turn's end.
   */
  private endCompact(l: LiveAgent, stop: string): void {
    const how = l.compacting;
    l.compacting = null;
    const text = this.endTurn(l);
    if (text) this.say(l.record.id, 'agent', text);
    const finished = !l.cancelling && stop !== 'cancelled' && (how === 'command' || !!text);
    const next = l.queued.shift();
    if (finished && how === 'checkpoint') {
      void this.restartOnCheckpoint(l, text, next);
      return;
    }
    if (finished) l.compacted = true;
    if (next !== undefined) {
      const from = l.record.conversationId;
      void this.startTurn(l, next.text, next.files, next.channels, next.replyTo).then(() => this.delivered(l, next, from), (err: Error) => this.undelivered(l, next, from, err));
      this.setStatus(l, 'working', 'Picking up your note');
      return;
    }
    this.rest(l, finished ? 'Compacted its context' : 'Could not compact its context');
  }

  /** Swaps a worker's full session for a fresh one, briefed with its brief and its checkpoint. */
  private async restartOnCheckpoint(l: LiveAgent, checkpoint: string, next: LiveAgent['queued'][number] | undefined): Promise<void> {
    let ready!: () => void;
    l.waking = new Promise<void>((resolve) => { ready = resolve; });
    try {
      this.setStatus(l, 'starting', 'Starting a fresh session');
      // The chat's first brief is the ticket's; the others are the office's own notes, an earlier restart's included.
      const brief = this.repos.listMessages(l.record.conversationId)
        .find((m) => m.role === 'brief' && !isHandoffNote(m) && m.text !== CHECKPOINT_PROMPT && m.text !== COMPACT_PROMPT && !isRestartPrompt(m.text))?.text ?? null;
      await l.runner.dispose().catch(() => {});
      this.stopContext(l);
      l.record.chatId = null;
      l.record.context = null;
      // A new session, with nothing in it yet, crosses the percent afresh.
      l.compacted = false;
      this.repos.updateAgent(l.record.id, { chatId: null });
      this.repos.setConversationContext(l.record.conversationId, null);
      l.runner = this.makeRunner(l.record, null);
      this.wire(l);
      const prompt = restartPrompt(brief, checkpoint);
      this.say(l.record.id, 'brief', prompt);
      if (next) l.queued.unshift(next);
      await l.runner.start();
      await this.startTurn(l, prompt);
      this.setStatus(l, 'working', 'Picking up from its checkpoint');
      this.bus.emit({ type: 'agent.updated', agent: this.view(l) });
    } catch (err) {
      this.fail(l, (err as Error).message);
    } finally {
      ready();
      l.waking = null;
    }
  }

  /**
   * Parks a worker with nothing to do.
   *
   * One with a PR open belongs at 'review' rather than 'idle', because the
   * open PR is the durable fact and 'idle' takes the Mark done button away
   * with it. Ending a turn, being stopped, and changing conversation each had
   * to learn this separately, so now none of them decides it.
   */
  private rest(l: LiveAgent, bubble: string, offerDone = true): void {
    const reviewer = l.record.reviewerId ? this.live.get(l.record.reviewerId) : undefined;
    // Merged wins over a review still going: the PR has gone in either way.
    if (this.prMerged(l)) this.setStatus(l, 'pr_merged', 'PR merged');
    else if (reviewer) this.setStatus(l, 'in_review', `${reviewer.record.name} is reviewing`);
    else if (l.record.prUrl && offerDone) this.setStatus(l, 'review', 'PR ready for review');
    else this.setStatus(l, 'idle', bubble);
  }

  /** A merged PR stays merged: going back to 'review' would say it is still waiting to go in. */
  private prMerged(l: LiveAgent): boolean {
    return !!l.mergedPrUrl && l.mergedPrUrl === l.record.prUrl;
  }

  private setStatus(l: LiveAgent, status: AgentStatus, bubble?: string): void {
    const changed = l.record.status !== status;
    const was = l.record.status;
    if (status !== 'needs_you') l.askedWhile = undefined;
    if (status !== 'needs_you') l.stallShown = false;
    else if (was === 'reviewing' || was === 'fixing_findings') l.askedWhile = was;
    l.record.status = status;
    // Kept in step with what is saved, so the event and view() drop the error
    // banner too, not just the database.
    if (status !== 'error') {
      l.record.lastError = null;
      l.record.errorType = null;
      l.record.errorAction = null;
    }
    // needs_you is either half: a request in the middle of a turn, or a
    // question at the end of one, which onTurnEnd has already set idle.
    // Review-related statuses are also idle states (waiting for review, etc.)
    const idleStatuses: AgentStatus[] = ['idle', 'review', 'pr_merged', 'error', 'done', 'awaiting_review', 'in_review'];
    // A request answered in the middle of a turn is still that turn.
    const run = l.run ?? null;
    // Not while a retry is starting: that run is only stoppable once its prompt is in.
    if (isMidTurn(status) && !l.run && !l.retiring) l.run = { id: randomUUID(), startedAt: new Date().toISOString() };
    else if (idleStatuses.includes(status)) l.run = null;
    if (changed) {
      this.repos.updateAgent(l.record.id, {
        status,
        lastError: l.record.lastError,
        errorType: l.record.errorType,
        errorAction: l.record.errorAction,
      });
    }
    if (changed || (l.run ?? null) !== run) this.publishStatus(l);
    if (bubble) this.setBubble(l, bubble);
    if (watched(status)) this.watch(l);
    else this.stopWatching(l);
    this.watchStall(l.record.reviewingId ? this.live.get(l.record.reviewingId) : l);
    if (status !== 'working' && status !== 'starting') this.clearThought(l);
    if (isMidTurn(status) || status === 'error') this.clearSuggestions(l);

    if (idleStatuses.includes(status)) {
      this.setActivity(l, 'idle');
    } else if (status !== 'needs_you' && l.record.activity === 'idle') {
      this.setActivity(l, 'thinking');
    }
    // A goal's task moves on from what its worker does (issue #72).
    if (changed && l.record.goalId != null) this.goals.onWorker(this.view(l));
  }

  private publishStatus(l: LiveAgent): void {
    this.bus.emit({
      type: 'agent.status',
      agentId: l.record.id,
      status: l.record.status,
      lastError: l.record.lastError,
      errorType: l.record.errorType,
      errorAction: l.record.errorAction,
      run: l.run ?? null,
    });
  }

  private setActivity(l: LiveAgent, activity: Activity): void {
    if (l.record.activity === activity) return;
    l.record.activity = activity;
    this.bus.emit({ type: 'agent.activity', agentId: l.record.id, activity });
  }

  /** `plain` is the bubble in everyday words, for a tool step; other bubbles are plain already. */
  private setBubble(l: LiveAgent, bubble: string, plain: string | null = null): void {
    if (l.record.bubble === bubble && (l.record.bubblePlain ?? null) === plain) return;
    l.record.bubble = bubble;
    l.record.bubblePlain = plain;
    this.repos.updateAgent(l.record.id, { bubble });
    this.bus.emit({ type: 'agent.bubble', agentId: l.record.id, bubble, plain });
  }

  private track(name: TrackingName, agent: Agent | null, extra: Partial<TrackingFact> = {}): void {
    emitTracking(this.bus, this.repos, { ...(agent ? factFromAgent(agent) : {}), ...extra, name });
  }

  /** `phase` when the caller knows it; otherwise start until the runner is up, then turn. */
  private fail(l: LiveAgent, error: string, phase?: TrackingPhase): void {
    this.toolkit.endTurn(l.record.id);
    this.toldIdentity.delete(l.record.conversationId);
    // A Stop ends the turn the way a failure would. That is the user's
    // choice, not an error: no error state, no toast, no worker_errored.
    // stop() rests the worker and tracks worker_stopped itself.
    if (l.cancelling) return;
    const classified = classifyRunnerError(l.record.runnerMode, error);
    if (classified.type === 'cancelled') {
      this.track('worker_stopped', l.record, { error: 'cancelled' });
      this.rest(l, 'Stopped. Tell me what to do next.');
      return;
    }
    if (this.moveReviewToWorkerRunner(l, classified)) return;
    if (classified.type === 'tool_unfinished' && this.carryOnAfterUnfinishedTool(l)) return;
    l.carriedOn = false;
    // Kept from the first failure, so a Retry that fails too still remembers.
    if (l.record.status !== 'error') l.failedFixing = l.record.status === 'fixing_findings';
    l.record.lastError = classified.message;
    l.record.errorType = classified.type;
    l.record.errorAction = classified.action;
    this.repos.updateAgent(l.record.id, {
      lastError: classified.message,
      errorType: classified.type,
      errorAction: classified.action,
    });
    this.setStatus(l, 'error', classified.shortMessage);
    this.bus.toast(`${l.record.name} hit an error: ${truncate(classified.message, 90)}`, 'error', l.record.id, 'worker');
    this.trackError(l.record, error, {
      result: 'error',
      error: classified.type,
      phase: phase ?? (l.runner.isStarted ? 'turn' : 'start'),
    }, { secrets: [...(l.filledSecrets ?? [])] });
  }

  /**
   * Claude ended the turn with a tool it started still open (#863). The
   * session is fine, so the worker is told the tool did not return and asked
   * to carry on, once a turn. False when that is not possible or already done.
   */
  private carryOnAfterUnfinishedTool(l: LiveAgent): boolean {
    if (l.carriedOn || l.retiring || this.live.get(l.record.id) !== l || !l.runner.isStarted || !isMidTurn(l.record.status)) return false;
    l.carriedOn = true;
    this.setBubble(l, 'Carrying on after a tool did not return');
    // Next microtask: the runner marks itself idle just after the error, which would clear the new turn's busy flag.
    const replyTo = l.replyTo ?? undefined;
    queueMicrotask(() => void this.startTurn(l, UNFINISHED_TOOL_NOTE, [], [], replyTo).catch((err: Error) => this.fail(l, err.message)));
    return true;
  }

  /**
   * What any error in the office is scrubbed of exactly: every worker's names
   * and the saved secrets of every worker's repo. Null when the saved secrets
   * cannot be read, so the caller sends no signature rather than one made
   * without them.
   */
  async errorKnown(): Promise<{ names: string[]; secrets: string[] } | null> {
    const records = [...this.live.values()].map((l) => l.record);
    const repos = [...new Set(records.flatMap((r) => (r.repoPath ? [r.repoPath] : [])))];
    try {
      const saved = await Promise.all(repos.map(async (repo) => {
        const names = this.secrets?.names(repo) ?? [];
        return names.length ? [...(await this.secrets!.values(repo, names)).values()] : [];
      }));
      return {
        names: records.flatMap(knownNames),
        secrets: [...saved.flat(), ...[...this.live.values()].flatMap((l) => [...(l.filledSecrets ?? [])])],
      };
    } catch {
      return null;
    }
  }

  /**
   * worker_errored with the error's signature: its scrubbed first line and
   * fingerprint, and the runner's version, the OS and any code it carried.
   * The repo's saved secrets and the values check_api filled in are removed
   * exactly first. When the saved ones cannot be read, the signature is left
   * out rather than made without them. The window drops the signature before
   * sending when Share error details is off.
   */
  private trackError(
    record: Agent,
    message: string,
    extra: Partial<TrackingFact>,
    known: { secrets?: readonly string[]; names?: readonly string[] } = {},
  ): void {
    const send = (secrets: readonly string[] | null) => {
      const signed = secrets ? errorSignature(message, { names: [...knownNames(record), ...(known.names ?? [])], secrets }) : null;
      this.track('worker_errored', record, {
        ...extra,
        signature: signed?.template ?? null,
        fingerprint: signed?.fingerprint ?? null,
        runnerVersion: this.cliVersions.get(record.runnerMode === 'print' ? 'acp' : record.runnerMode) ?? null,
        osVersion: osVersion(),
        errorCode: errorCode(message),
      });
    };
    const repo = record.repoPath;
    const saved = repo && this.secrets ? this.secrets.names(repo) : [];
    if (!saved.length) return send(known.secrets ?? []);
    void this.secrets!.values(repo!, saved).then(
      (values) => send([...(known.secrets ?? []), ...values.values()]),
      () => send(null),
    );
  }

  /** Sends on what the worker is thinking, at most once every THOUGHT_EVERY_MS and always the latest of it. */
  private sendThought(l: LiveAgent): void {
    const wait = (l.thoughtSentAt ?? 0) + THOUGHT_EVERY_MS - Date.now();
    if (wait > 0) {
      if (l.thoughtTimer) return;
      l.thoughtTimer = setTimeout(() => {
        l.thoughtTimer = null;
        this.sendThought(l);
      }, wait);
      l.thoughtTimer.unref();
      return;
    }
    l.thoughtSentAt = Date.now();
    this.bus.emit({ type: 'agent.thought', agentId: l.record.id, text: thoughtTail(l.thought) });
  }

  /** Sends on how full its context is, at most once every CONTEXT_EVERY_MS and always the latest. */
  private sendContext(l: LiveAgent): void {
    const wait = (l.contextSentAt ?? 0) + CONTEXT_EVERY_MS - Date.now();
    if (wait > 0) {
      if (l.contextTimer) return;
      l.contextTimer = setTimeout(() => {
        l.contextTimer = null;
        if (this.live.get(l.record.id) === l) this.sendContext(l);
      }, wait);
      l.contextTimer.unref();
      return;
    }
    l.contextSentAt = Date.now();
    this.bus.emit({ type: 'agent.updated', agent: this.view(l) });
  }

  /** Saves the last context report onto the open conversation, and sends it if it is still waiting. */
  private saveContext(l: LiveAgent): void {
    const waiting = !!l.contextTimer;
    this.stopContext(l);
    if (l.record.context === undefined) return;
    this.repos.setConversationContext(l.record.conversationId, l.record.context);
    if (waiting) this.bus.emit({ type: 'agent.updated', agent: this.view(l) });
  }

  private stopContext(l: LiveAgent): void {
    if (l.contextTimer) clearTimeout(l.contextTimer);
    l.contextTimer = null;
  }

  private clearThought(l: LiveAgent): void {
    if (l.thoughtTimer) clearTimeout(l.thoughtTimer);
    l.thoughtTimer = null;
    l.thinking = false;
    if (!l.thought) return;
    l.thought = '';
    this.bus.emit({ type: 'agent.thought', agentId: l.record.id, text: null });
  }

  /** Starts checking on a working worker, unless that is already happening. */
  private watch(l: LiveAgent): void {
    if (l.lookTimer || l.record.builtInPam) return;
    l.lookTimer = setInterval(() => void this.lookAround(l), LOOK_EVERY_MS);
    l.lookTimer.unref();
    l.stuckTimer = setInterval(() => void this.checkStuck(l), STUCK_EVERY_MS);
    l.stuckTimer.unref();
  }

  private stopWatching(l: LiveAgent): void {
    if (l.lookTimer) clearInterval(l.lookTimer);
    l.lookTimer = null;
    if (l.stuckTimer) clearInterval(l.stuckTimer);
    l.stuckTimer = null;
    this.clearCommands(l);
    this.clearStuck(l);
  }

  private clearStuck(l: LiveAgent): void {
    l.noAnswerSince = null;
    if (!l.looksStuck) return;
    l.looksStuck = null;
    this.bus.emit({ type: 'agent.updated', agent: this.view(l) });
  }

  /**
   * Whether a working worker's CLI has stopped, so the panel offers Stop and
   * retry only then rather than after a silence of any length. Gone is said
   * at once. One that is there but answers no check, only once it has been
   * long enough that a busy CLI would have answered. One that cannot be asked,
   * only after a long silence with nothing at all running under it. A check
   * that fails says nothing either way.
   */
  private async checkStuck(l: LiveAgent): Promise<void> {
    if (this.live.get(l.record.id) !== l || !watched(l.record.status)) {
      this.stopWatching(l);
      return;
    }
    if (l.checkingStuck || l.looksStuck || l.retiring) return;
    l.checkingStuck = true;
    const heard = l.lastEventAt;
    try {
      const probe = await l.runner.probe().catch(() => null);
      // Heard from, or the turn ended or was retried, while it checked.
      if (!probe || !l.stuckTimer || l.retiring || l.lastEventAt !== heard) return;
      const now = Date.now();
      let found: LooksStuck | null = null;
      if (probe.alive === false) {
        found = { reason: 'exited', since: new Date(now).toISOString() };
      } else if (probe.alive && probe.answering === 'yes') {
        l.noAnswerSince = null;
      } else if (probe.alive && probe.answering === 'no_answer') {
        l.noAnswerSince ??= now;
        if (now - l.noAnswerSince >= NO_ANSWER_STUCK_MS) found = { reason: 'no_answer', since: new Date(l.noAnswerSince).toISOString() };
      } else {
        // Silent since the turn started, for a worker not heard from in it yet.
        const quietSince = Math.max(l.lastEventAt, Date.parse(l.run?.startedAt ?? '') || 0);
        if (now - quietSince < SILENT_STUCK_MS) return;
        // Silence is no proof on its own: a long step, an agent it sent off or
        // a command under its CLI says nothing either. Only with none of them,
        // as ps finds it now; a ps that fails proves nothing.
        if (l.record.runningSince || l.runner.backgroundAgents.some(helperRunning) || l.commands?.length) return;
        const running = probe.pid ? await this.listCommands(probe.pid, CLI_SHAPES[l.runner.mode]).catch(() => null) : [];
        if (!running || running.length || !l.stuckTimer || l.retiring || l.lastEventAt !== heard) return;
        found = { reason: 'silent', since: new Date(quietSince).toISOString() };
      }
      if (!found) return;
      l.looksStuck = found;
      this.bus.emit({ type: 'agent.updated', agent: this.view(l) });
    } finally {
      l.checkingStuck = false;
    }
  }

  private watchStall(worker: LiveAgent | undefined): void {
    if (!worker) return;
    this.stopStall(worker);
    const reviewer = worker.record.reviewerId ? this.live.get(worker.record.reviewerId) : undefined;
    if (reviewer && isMidTurn(reviewer.record.status) && this.onlyStalled(worker)) {
      this.setStatus(worker, 'in_review', `${reviewer.record.name} is reviewing`);
      return;
    }
    if (!this.reviewStalled(worker)) return;
    worker.stallTimer = setTimeout(() => {
      worker.stallTimer = null;
      if (this.live.get(worker.record.id) !== worker || !this.reviewStalled(worker)) return;
      const reviewer = this.live.get(worker.record.reviewerId!)!;
      if (worker.runner.isBusy || reviewer.runner.isBusy) return;
      this.goals.reviewStuck(worker.record, `${worker.record.name}'s review stalled: ${worker.record.name} and ${reviewer.record.name} have both been idle for ${REVIEW_STALL_MS / 60_000} minutes.`);
      this.setStatus(worker, 'needs_you', 'Review stalled');
      worker.stallShown = true;
      this.bus.toast(`${worker.record.name}'s review has stalled: ${worker.record.name} and ${reviewer.record.name} have both been idle for ${REVIEW_STALL_MS / 60_000} minutes.`, 'needs_you', worker.record.id);
    }, REVIEW_STALL_MS);
    worker.stallTimer.unref();
  }

  private stopStall(l: LiveAgent): void {
    if (l.stallTimer) clearTimeout(l.stallTimer);
    l.stallTimer = null;
  }

  private onlyStalled(worker: LiveAgent): boolean {
    return !!worker.stallShown && worker.record.status === 'needs_you' && !worker.pending.length && !worker.question;
  }

  private reviewStalled(worker: LiveAgent): boolean {
    const reviewer = worker.record.reviewerId ? this.live.get(worker.record.reviewerId) : undefined;
    return worker.record.status === 'in_review' && !!reviewer && !isMidTurn(reviewer.record.status) && reviewer.record.status !== 'needs_you';
  }

  private clearCommands(l: LiveAgent): void {
    if (!l.commands?.length) return;
    l.commands = [];
    this.bus.emit({ type: 'agent.updated', agent: this.view(l) });
  }

  /** What `ps` says a CLI is running. Its own field, so a test can stand in for `ps`. */
  private listCommands = runningCommands;

  /**
   * Looks at what a silent worker has running, for the panel to show instead
   * of calling it quiet. A command sent to the background reports as done,
   * and the CLI then waits on it without a word; `ps` is the only place it
   * shows. Only while no step is running, since a running step already says
   * what the wait is for, and only once the silence has gone on a while.
   */
  private async lookAround(l: LiveAgent): Promise<void> {
    if (this.live.get(l.record.id) !== l || !watched(l.record.status)) {
      this.stopWatching(l);
      return;
    }
    if (l.looking || !l.runner.isBusy || l.record.runningSince || l.runner.backgroundAgents.length) return;
    // Once something has turned up it is kept current, whatever else is heard.
    if (!l.commands?.length && Date.now() - l.lastEventAt < LOOK_AFTER_MS) return;
    l.looking = true;
    try {
      const { pid } = await l.runner.probe();
      const found = pid ? await this.listCommands(pid, CLI_SHAPES[l.runner.mode]).catch(() => []) : [];
      // A step started, or the turn ended, while ps ran.
      if (!l.lookTimer || l.record.runningSince) return;
      const now = Date.now();
      const before = new Map((l.commands ?? []).map((c) => [c.command, c]));
      // Kept from the last look when it is the same command, so its clock does not jump by ps's rounding.
      const commands = found.map((c) => ({
        command: c.command,
        since: before.get(c.command)?.since ?? new Date(now - c.seconds * 1000).toISOString(),
        cpu: c.cpu,
      }));
      if (JSON.stringify(commands) === JSON.stringify(l.commands ?? [])) return;
      l.commands = commands;
      this.bus.emit({ type: 'agent.updated', agent: this.view(l) });
    } finally {
      l.looking = false;
    }
  }

  /** Batches stream lines on a short timer; a chatty turn is otherwise a flood. */
  private pushStream(l: LiveAgent, line: string): void {
    l.streamBatch.push(line);
    if (l.streamTimer) return;
    l.streamTimer = setTimeout(() => this.flushStream(l), 120);
    l.streamTimer.unref();
  }

  private flushStream(l: LiveAgent): void {
    if (l.streamTimer) {
      clearTimeout(l.streamTimer);
      l.streamTimer = null;
    }
    if (!l.streamBatch.length) return;
    const lines = l.streamBatch;
    l.streamBatch = [];
    this.repos.appendStream(l.record.id, lines);
    this.bus.emit({ type: 'agent.stream', agentId: l.record.id, lines });
  }

  /* ---------- commands ---------- */

  /**
   * Starts the session of an idle worker that has no `/` commands to show, so
   * the CLI lists them without the user having to send a message first. Nothing is
   * prompted and the status is left alone.
   *
   * Only a worker with a chat to load: one without has a brief still to read,
   * and wake() is what sends it.
   */
  async warmCommands(agentId: string): Promise<void> {
    const l = this.need(agentId);
    if (l.closing || l.warming || l.handoff || !l.record.chatId) return;
    if (l.runner.isStarted || l.runner.isBusy || l.record.status === 'starting' || l.record.status === 'error') return;
    if (l.runner.commands.length || l.record.commands?.length) return;

    this.attachRunner(l, l.record.chatId);
    this.wire(l);
    const runner = l.runner;
    // Started a tick later, so l.warming is set before anything it reports.
    l.warming = Promise.resolve()
      .then(() => runner.start())
      .then(() => {
        this.bus.emit({ type: 'agent.updated', agent: this.view(l) });
      })
      .catch(async (err: Error) => {
        // Nothing the user asked for, so the worker stays idle rather than going
        // red, and the next message starts it the usual way.
        console.warn(`[agents] could not start ${l.record.name} to list its commands:`, err.message);
        await runner.dispose().catch(() => {});
      })
      .finally(() => {
        l.warming = null;
      });
    await l.warming;
  }

  /** Anything about to start a session waits for warmCommands() to finish its own. */
  private async settled(l: LiveAgent): Promise<void> {
    if (l.warming) await l.warming;
  }

  /**
   * Runs a worker's checks and posts the receipt, as text for the phone and
   * the worker, and as a card for the Mac. The run is kept in memory only,
   * literal header values and all, so Run again can repeat it until a restart.
   */
  private async checkApi(l: LiveAgent, run: ApiCheckRun): Promise<string> {
    const { results, filled, echoed } = await runChecks(run, this.secretLookup(l));
    const number = this.repos.countReceipts(l.record.id) + 1;
    const text = receipt(run, results, filled, echoed, number);
    const card = receiptCard(run, results, filled, echoed, number);
    const message = this.say(l.record.id, 'agent', text, [], null, card);
    this.receiptRuns.set(message.id, { agentId: l.record.id, run });
    // Only the latest few can be run again; the rest are let go.
    for (const id of [...this.receiptRuns.keys()].slice(0, -RECEIPT_RUNS_KEPT)) this.receiptRuns.delete(id);
    l.missingSecrets = [...new Set(results.flatMap((r) => r.missing))];
    l.secretsFor = 'check_api';
    this.bus.emit({ type: 'agent.updated', agent: this.view(l) });
    return text;
  }

  /** The values for a worker's `${env:NAME}`: its repo's saved secrets, else the office's own environment. */
  private secretLookup(l: LiveAgent): SecretLookup {
    const repo = l.record.repoPath;
    return async (names) => {
      const saved = repo && this.secrets ? await this.secrets.values(repo, names) : new Map<string, string>();
      for (const name of names) if (!saved.has(name) && process.env[name] !== undefined) saved.set(name, process.env[name]!);
      l.filledSecrets = new Set([...(l.filledSecrets ?? []), ...saved.values()]);
      return saved;
    };
  }

  /** preview_start with url: opens the page, and with a merged pr and an environment name keeps it for the pull request's repo. */
  private async previewAddress(l: LiveAgent, url: string, pr: string | undefined, environment: string | undefined): Promise<{ ok: boolean; text: string }> {
    const fail = (text: string) => ({ ok: false, text });
    const address = webAddress(url);
    if (!address) {
      // Never repeated when it carries a user name or password, as the reply goes in the chat.
      if (withoutSecrets(url) !== url) return fail('That address has a user name or password in it, so it was not opened. Give the address without them, and sign in on the page instead.');
      return fail(`${url} is not an http or https address. preview_start opens web pages only.`);
    }
    if (!this.previewOpen) return fail(NO_DESKTOP);
    let kept = '';
    if (environment) {
      if (!pr) return fail('Give pr too, the merged pull request you are testing, so the environment is kept for its repo.');
      if (!this.previewEnvironment) return fail(NO_DESKTOP);
      const saved = await this.previewEnvironment(pr, environment, address);
      if ('error' in saved) return fail(saved.error);
      kept = ` It is kept as ${environment} for ${saved.repo}, to offer next time.`;
    }
    const state = this.previewOpen(l.record.id, address);
    return { ok: true, text: `Opened ${state.url} in the Preview tab in your chat.${kept} Use it with preview_snapshot, preview_click and preview_type; preview_network and preview_console read its calls and console.` };
  }

  /** preview_start with pr: runs an open pull request from its copy, or for a merged one says to ask where to test it. */
  private async previewPullRequest(l: LiveAgent, ref: string): Promise<{ ok: boolean; text: string }> {
    const fail = (text: string) => ({ ok: false, text });
    if (!this.previewPr) return fail(NO_DESKTOP);
    // Installing runs the pull request's own scripts on this computer, so the user says yes to the repo and pull request first.
    const approve = async ({ repo, number, title }: PrAsk) =>
      this.autoFor(l) || this.askInPreview(l, `Run ${repo}#${number} on this computer`, `Copy ${repo}#${number} (${title}), install its packages and run it in Preview. Installing runs its scripts on this computer.`);
    const result = await this.previewPr(l.record.id, ref, approve);
    if ('error' in result) return fail(result.error);
    if ('merged' in result) {
      const { repo, number, title, environments } = result.merged;
      const kept = Object.entries(environments);
      const offer = kept.length
        ? `Offer the places kept for ${repo} as options, and another address:\n${kept.map(([name, url]) => `- ${name}: ${url}`).join('\n')}`
        : `No places are kept for ${repo} yet, so ask for the address, such as its staging or production site.`;
      return { ok: true, text: `${repo}#${number} (${title}) is merged, so there is no open pull request to run. Ask the user where to test it, with a QUESTION: line. ${offer}\n\nThen open it with preview_start, giving url, pr and environment (a short name such as staging), so it is kept for next time.` };
    }
    const { state, title, local } = result;
    const named = state.pr ? `${state.pr.repo}#${state.pr.number} (${title}) at ${state.pr.sha.slice(0, 7)}` : ref;
    if (state.status !== 'running') return fail(state.error ?? `${named} was stopped before it started.`);
    const note = state.note ? `\n\n${state.note}` : '';
    const fix = local ? 'The repo is set up in the office on this computer, so you may offer to fix what fails.' : 'The repo is not set up in the office on this computer, so don\'t offer a fix.';
    return {
      ok: true,
      text:
        `${named} is running at ${state.url} (${state.command}), from a temporary copy, in the Preview tab in your chat.${note}\n\n` +
        `Test it against the pull request's description and any issue it links. Report pass or fail for each thing it should do, with screenshots (preview_screenshot, then share_screenshot), then offer to post the report on the pull request. ${fix}`,
    };
  }

  /**
   * One step of a worker in its own app in Preview (issue #640), which the
   * desktop app takes. A value filled in for `${env:NAME}` is kept for the
   * worker, in memory only, and masked in all it reads from Preview after:
   * snapshots, the calls a step made, preview_network and its chat lines.
   */
  private async drivePage(l: LiveAgent, op: DriveOp, args: Record<string, unknown>): Promise<{ ok: boolean; text: string }> {
    const fail = (text: string) => ({ ok: false, text });
    if (!this.previewDrive) return fail(NO_DESKTOP);
    const state = this.previewState?.(l.record.id);
    if (state?.status !== 'running' || !state.url) return fail('Your app is not running in Preview. Start it with preview_start.');

    const ask: Record<string, unknown> = {};
    if (args.tab !== undefined || op === 'tab') {
      const tab = Number(args.tab);
      if (!Number.isInteger(tab) || tab < 1) return fail('Give the number of a tab in the tab list (tab), such as 2.');
      ask.tab = tab;
    }
    if (op === 'tab' && args.close === true) {
      if (!this.autoFor(l) && !(await this.askInPreview(l, `Close tab ${String(ask.tab)} in Preview`, `Close tab ${String(ask.tab)} of its app in Preview`))) return fail(`The user said no, so tab ${String(ask.tab)} is still open.`);
      ask.close = true;
    }
    // A click by position, a last resort, at a point of the worker's last picture of the tab (issue #745).
    const byPoint = op === 'click' && args.ref === undefined && (args.x !== undefined || args.y !== undefined);
    if (byPoint) {
      const [x, y] = [Number(args.x), Number(args.y)];
      if (typeof args.x !== 'number' || typeof args.y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) return fail('Give both x and y, a point in your last screenshot in its pixels, or the number of an element in your last snapshot (ref).');
      const onTab = Number(ask.tab ?? l.pageTab ?? 1);
      if (!l.pageShot) return fail('Take a preview_screenshot first, then give a point in it.');
      if (l.pageShot.tab !== onTab) return fail(`Your last screenshot is of tab ${l.pageShot.tab}, not tab ${onTab}. Take a preview_screenshot of tab ${onTab} first.`);
      Object.assign(ask, { x, y, shot: { width: l.pageShot.width, height: l.pageShot.height } });
    } else if (op === 'click' || op === 'type' || (op === 'scroll' && args.ref !== undefined)) {
      const ref = Number(args.ref);
      if (!Number.isInteger(ref) || ref < 1) return fail('Give the number of an element in your last snapshot (ref), such as 3 for [3] button "Sign in".');
      if (!l.pageVersion) return fail('Take a preview_snapshot first, then use a number from it.');
      Object.assign(ask, { ref, version: l.pageVersion });
    }
    if (op === 'scroll') {
      if (!['up', 'down', 'top', 'bottom'].includes(String(args.to))) return fail('Give which way to scroll (to): up, down, top or bottom.');
      ask.to = args.to;
    }
    if (op === 'press') {
      const key = givenText(args.key);
      if (!key) return fail('Give the key to press (key), such as Tab, Shift+Tab or Escape.');
      ask.key = key;
    }
    let filled = 0;
    if (op === 'type') {
      if (typeof args.text !== 'string') return fail('Give what to type (text).');
      const names = [...new Set(namesIn(args.text))];
      let values = new Map<string, string>();
      try {
        if (names.length) values = await this.secretLookup(l)(names);
      } catch (e) {
        return fail(`Nothing was typed: ${(e as Error).message}`);
      }
      const missing = names.filter((n) => !values.has(n));
      if (missing.length) {
        l.missingSecrets = [...new Set([...(l.missingSecrets ?? []), ...missing])];
        l.secretsFor = 'preview_type';
        l.asksForSecrets = true;
        this.bus.emit({ type: 'agent.updated', agent: this.view(l) });
        const many = missing.length > 1;
        return fail(`${missing.join(', ')} ${many ? "aren't" : "isn't"} saved for this repo, so nothing was typed. The user is asked for ${many ? 'them' : 'it'}; end your turn, and you are told when ${many ? 'they are' : 'it is'} saved.`);
      }
      let text = fill(args.text, values);
      if (text.includes(LOGIN_PASSWORD)) {
        const site = l.pageUrl ? loginOrigin(l.pageUrl) : null;
        const login = site && l.record.repoPath && this.secrets ? await this.secrets.login(l.record.repoPath, site) : null;
        if (!site || !login) return fail(`No login is saved for ${site ?? 'this page'}, so nothing was typed. Call preview_saved_login to see the saved logins.`);
        text = text.split(LOGIN_PASSWORD).join(login.password);
        values.set(LOGIN_PASSWORD, login.password);
        ask.onlyOn = site;
      }
      l.typedSecrets ??= new Set();
      for (const value of values.values()) l.typedSecrets.add(value);
      filled = values.size;
      Object.assign(ask, { text, submit: args.submit === true });
    }
    if (op === 'goto') {
      const path = givenText(args.path);
      if (!path) return fail('Give the page to go to (path), such as /login.');
      let target: URL;
      try {
        target = new URL(path, state.url);
      } catch {
        return fail(`${path} is not an address.`);
      }
      if (target.protocol !== 'http:' && target.protocol !== 'https:') return fail(`${path} is not an http or https address. preview_goto goes to web pages only.`);
      ask.url = target.href;
    }
    const waitFor = op === 'wait' ? givenText(args.text) : undefined;
    if (op === 'wait') {
      const ms = Number(args.ms);
      const given = Number.isFinite(ms) && ms > 0;
      if (!waitFor && !given) return fail('Give the text to wait for (text), or how long to wait (ms).');
      Object.assign(ask, { ...(waitFor ? { text: waitFor } : {}), ms: Math.min(PAGE_WAIT_MS, given ? Math.round(ms) : PAGE_WAIT_MS) });
    }
    if (op === 'snapshot' && args.screenshot === true) ask.screenshot = true;

    const secrets = () => [...(l.typedSecrets ?? [])];
    const mask = (text: string) => maskSecrets(text, secrets());
    const origins = (l.pageOrigins ??= new Set());
    let result: DriveResult;
    for (;;) {
      try {
        result = await this.previewDrive({ agentId: l.record.id, url: state.url, op, args: ask, secrets: secrets(), origins: [...origins] });
        break;
      } catch (e) {
        // A site off the app: the user is asked once, as a password typed there leaves the app (issue #693).
        if (!(e instanceof OffAppError) || origins.has(e.origin)) return fail(mask((e as Error).message));
        const doing = op === 'goto' ? 'go to pages' : op === 'type' ? 'type' : op === 'press' ? 'press keys' : 'click';
        if (!this.autoFor(l) && !(await this.askInPreview(l, `Use ${e.origin} in Preview`, `Click, type and go to pages on ${e.origin}, off its app, in Preview`))) {
          return fail(`The user said no to ${e.origin}, so you can't ${doing} there. Ask them to do it in the Preview tab, or go back to your app with preview_goto.`);
        }
        origins.add(e.origin);
      }
    }
    // A picture alone leaves the last snapshot, and its numbers, as they were.
    if (op !== 'shot') l.pageVersion = result.version;
    if (op !== 'shot' && result.url) l.pageUrl = result.url;
    l.pageTab = result.tab ?? 1;
    const size = result.shot ? pngSize(result.shot) : null;
    if (size) l.pageShot = { tab: op === 'shot' && ask.tab !== undefined ? Number(ask.tab) : (result.tab ?? 1), ...size };
    this.trackPage(l, filled);

    const target = result.target || (byPoint ? `the point (${String(ask.x)}, ${String(ask.y)})` : `[${String(ask.ref)}]`);
    const way = ask.to === 'up' || ask.to === 'down' ? String(ask.to) : `to the ${String(ask.to)}`;
    const line =
      op === 'click' ? `Clicked ${target}`
      : op === 'press' ? `Pressed ${result.target || String(ask.key)}`
      : op === 'scroll' ? `Scrolled ${ask.ref ? `[${String(ask.ref)}] ` : ''}${way}`
      : op === 'type' ? `Typed ${truncateLabel(String(args.text), 60)} into ${target}${ask.submit ? ' and pressed Enter' : ''}`
      : op === 'goto' ? `Went to ${new URL(String(ask.url)).origin === new URL(state.url).origin ? callPath(String(ask.url)) : String(ask.url)}`
      : op === 'tab' ? `${ask.close ? 'Closed' : 'Switched to'} tab ${String(ask.tab)}`
      : waitFor ? `${result.found ? 'Saw' : 'Waited for'} "${truncateLabel(waitFor, 60)}"${result.found ? '' : ', not there'}`
      : null;
    if (line) this.say(l.record.id, 'tool', mask(`${PAGE_STEP}${line}`));

    const parts: string[] = [];
    if (result.opened) parts.push(`It opened tab ${result.opened}, and you are on it now.`);
    const tabs = result.tabs ?? [];
    if (op !== 'shot' && (tabs.length > 1 || op === 'snapshot' || op === 'tab')) parts.push(formatTabs(tabs, result.tab ?? 1));
    const away = result.offApp ?? (result.url ? pageOrigin(result.url) : null);
    if (op !== 'shot' && away && away !== new URL(state.url).origin) {
      parts.push(`The page is on ${away}, off your app. ${origins.has(away) || this.autoFor(l) ? 'You can click and type there.' : 'The first time you click or type there, the user is asked.'} If it is a sign-in page, call preview_saved_login; with no login saved for it, ask the user to sign in in the Preview tab, then wait for your app with preview_wait or preview_snapshot.`);
    }
    if (waitFor && !result.found) parts.push(`"${waitFor}" is not on the page after ${Number(ask.ms) / 1000} s.`);
    if (op === 'scroll' && result.scrolled === false) parts.push(`Nothing moved: it is already at the ${ask.to === 'up' || ask.to === 'top' ? 'top' : 'bottom'}.`);
    if (result.shot) {
      const [picture] = writeUploads(uploadsDir(l.record.id), [{ name: 'preview.png', mimeType: 'image/png', bytes: Buffer.from(result.shot, 'base64') }]);
      if (picture) parts.push(`Saved a picture of the page${size ? ` (${size.width}×${size.height} pixels)` : ''} at ${join(uploadsDir(l.record.id), picture.file)}. Share it with share_screenshot.`);
    } else if (op === 'shot') return fail('The page gave no picture. It may still be loading; try again.');
    if (result.snapshot) parts.push(result.snapshot);
    const calls = result.calls.map((c) => maskCall(c, secrets()));
    if (calls.length) parts.push(`Calls it made:\n\n${calls.map((c) => formatCall(c, PREVIEW_LIST_BODY)).join('\n\n')}`);
    else if (op === 'click') parts.push('It made no fetch or XHR calls.');
    const errors = result.console.filter((line) => line.level === 'error');
    if (errors.length) parts.push(`Console errors since:\n${errors.map(formatConsoleLine).join('\n')}`);
    return { ok: true, text: mask(parts.join('\n\n')) };
  }

  /**
   * Holds one of Pam's risky changes until the user answers its card, every
   * time, full auto or not (issue #821). Her own word that they agreed is not
   * enough: a mistaken or misled call would otherwise go straight through.
   */
  private askForYes(l: LiveAgent, title: string, detail: string | null): Promise<boolean> {
    const request = makePermissionRequest({ title, detail, plain: title });
    return new Promise((resolve) => {
      this.officeAsks.set(request.id, resolve);
      this.raiseHand(l, request);
    });
  }

  private savedLoginHint(l: LiveAgent): string {
    const repo = l.record.repoPath;
    if (!repo || !this.secrets?.available) return 'Logins are saved only in The Agent Office desktop app, so there are none here. Ask the user to sign in in the Preview tab.';
    if (!l.pageUrl) return 'Take a preview_snapshot of the sign-in page first, then call preview_saved_login again.';
    const site = loginOrigin(l.pageUrl);
    const logins = this.secrets.savedLogins(repo);
    const here = logins.find((login) => login.origin === site);
    if (here) {
      return `A login is saved for ${site}, with the username ${here.username ? `"${here.username}"` : '(none: type only the password)'}. Type the username as it is and the password as \${login:password} with preview_type, then send the form as a person would. The office types the saved password, only into a password field on ${site}, and you only ever see ••••••.`;
    }
    if (!logins.length) return 'No logins are saved for this repo. Ask the user to sign in in the Preview tab, and to choose Save when Preview offers it.';
    const list = logins.map((login) => `- ${login.origin}: "${login.username}"`).join('\n');
    return `No login is saved for ${site ?? l.pageUrl}. The logins saved for this repo:\n${list}\n\nWhen this page is the first step of one of them, as an email page that leads to that site's password page, type its username here and go on, then call preview_saved_login again on that site for the password. Never type \${login:password} here.`;
  }

  /** Holds a step in Preview until the user answers, every time: never a standing or session approval (issue #693). */
  private askInPreview(l: LiveAgent, title: string, plain: string): Promise<boolean> {
    const request = makePermissionRequest({ title, plain });
    return new Promise((resolve) => {
      this.officeAsks.set(request.id, resolve);
      this.raiseHand(l, request);
    });
  }

  /** The admin's count of drive sessions, steps and logins filled (issue #640): events and counts only. */
  private trackPage(l: LiveAgent, filled: number): void {
    if (!l.drovePage) {
      l.drovePage = true;
      this.track('preview_drive_started', l.record);
    }
    this.track('preview_drive_step', l.record);
    if (filled) this.track('preview_login_filled', l.record, { count: filled });
  }

  /** Run again on a receipt in the Mac's chat: the same checks, a new receipt. */
  async rerunReceipt(agentId: string, messageId: number): Promise<void> {
    const l = this.need(agentId);
    const kept = this.receiptRuns.get(messageId);
    if (!kept || kept.agentId !== agentId) throw new Error(`The office has restarted since ${l.record.name} ran these checks. Ask ${l.record.name} to run them again.`);
    await this.checkApi(l, kept.run);
  }

  /** A secret was saved for a repo: its workers that were waiting on it are told, so they run their checks again. */
  secretSaved(repo: string, name: string): void {
    for (const l of this.live.values()) {
      if (l.record.repoPath !== repo || !l.missingSecrets?.includes(name)) continue;
      l.missingSecrets = l.missingSecrets.filter((n) => n !== name);
      this.bus.emit({ type: 'agent.updated', agent: this.view(l) });
      if (l.missingSecrets.length) continue;
      const again = l.secretsFor === 'preview_type' ? 'Type it again with preview_type.' : 'Run check_api again.';
      void this.sendMessage(l.record.id, `${name} is saved for this repo now. ${again}`).catch((e: Error) => console.warn(`[secrets] ${e.message}`));
    }
  }

  /** Skip on the box that asks for secrets: it closes, and the worker carries on without them. */
  async secretsSkipped(agentId: string): Promise<void> {
    const l = this.need(agentId);
    const names = l.missingSecrets ?? [];
    if (!names.length) return;
    this.dropSecretAsk(l);
    await this.sendMessage(agentId, `${names.join(', ')} ${names.length > 1 ? 'were' : 'was'} skipped by the user. Carry on without ${names.length > 1 ? 'them' : 'it'}.`);
  }

  /** Closes the box that asks for secrets; a later check or login that still misses one opens it again. */
  private dropSecretAsk(l: LiveAgent): void {
    if (!l.missingSecrets?.length) return;
    l.missingSecrets = [];
    l.asksForSecrets = false;
    this.bus.emit({ type: 'agent.updated', agent: this.view(l) });
  }

  maskLoginPassword(repo: string, password: string): void {
    for (const l of this.live.values()) if (l.record.repoPath === repo) (l.typedSecrets ??= new Set()).add(password);
  }

  /**
   * `channels` are the ids of Slack channels picked with # in the chat box, which this message's turn may post in.
   * `fromUser` is the user typing it, not the office nudging the worker.
   */
  async sendMessage(agentId: string, text: string, uploads?: unknown, origin?: TrackingOrigin, channels: string[] = [], fromUser = false): Promise<void> {
    const l = this.need(agentId);
    this.refuseIfClosing(l);
    // The new agent's first brief carries the handoff, so it has to be written first.
    if (l.handoff) await l.handoff;
    await this.settled(l);
    this.refuseIfClosing(l);
    // Her runner was turned off mid-turn: she moves before reading this.
    await this.movePamOff(l);
    const trimmed = text.trim();
    // Asking Pam for a goal makes her goal tools hers (issue #72). Her session reads its tools as it starts, so an idle one starts again.
    if (l.record.builtInPam && fromUser && !this.pamGoals() && ASKS_FOR_GOAL.test(trimmed)) this.repos.setMeta(PAM_GOALS_KEY, '1');
    await this.refreshPamTools(l);
    const dir = uploadsDir(agentId);
    const attachments = saveUploads(dir, uploads);
    if (!trimmed && !attachments.length) return;
    l.typed = (l.typed ?? 0) + 1;
    if (l.record.builtInPam && !this.messagedPam()) this.track('pam_first_message', null, { origin });
    this.track('message_sent', l.record, { origin });
    this.toolkit.message(l.record, trimmed);
    if (attachments.length) this.track('attachment_sent', l.record, { count: attachments.length });
    const files = attachments.map((a) => ({ name: a.name, mimeType: a.mimeType, path: join(dir, a.file) }));

    // A conversation is named after the first thing said in it, which is how
    // the History menu reads as a list of subjects rather than timestamps.
    this.repos.nameConversationIfUnnamed(
      l.record.conversationId,
      firstLine(trimmed || attachments.map((a) => a.name).join(', '), 60),
    );

    if (l.record.workPlan) {
      l.record.workPlan = null;
      l.record.workSetup = null;
      this.repos.updateAgent(agentId, { workPlan: null, workSetup: null });
    }
    this.clearSuggestions(l);
    // Any reply moves on from the box that asks for secrets, as Skip does; the office's own nudges don't.
    if (fromUser) this.dropSecretAsk(l);
    // Yes or No under Pam's question about a new report is answered by the office, not by her.
    const offer = l.reportOffer;
    l.reportOffer = null;
    if (offer && !attachments.length && (trimmed === REPORT_TICKET_YES || trimmed === REPORT_TICKET_NO)) {
      l.pamNote = null;
      this.say(agentId, 'you', trimmed);
      void this.answerReportOffer(l, offer, trimmed === REPORT_TICKET_YES).catch((e: Error) => console.warn(`[reports] ${e.message}`));
      return;
    }
    // A choices card read out of the last reply is answered by any message, a suggestion's too.
    if (l.question && isTextQuestion(l.question)) {
      l.question = null;
      this.bus.emit({ type: 'agent.question', agentId, request: null });
    }

    // Workers adopted from an existing worktree, and workers restored after a
    // restart, are seated without a process. The user typing to one is as good a
    // reason to start it as pressing Resume.
    const mentioned = this.mentionedIn(agentId, trimmed);
    const picked = await this.pickedChannels(trimmed, channels);
    // A bug report link pasted in the chat: opened now, and its loop told with the message.
    const fresh = this.newReportLinks(l, trimmed);
    const reports = fresh.length
      ? `\n\n[Office note: ${await this.pickUpReports(l, fresh, 'chat')}]`
      : l.record.builtInPam ? await this.pamReportNote(trimmed) : '';
    l.refusalExplained = false;
    const prompt = this.takeIdentityNote(l) + this.takeReposNote(l) + this.takeWorktreeNote(l) + this.takePamNote(l) + trimmed + reports + this.mentionNote(mentioned) + channelNote(picked);

    if (l.waking) await l.waking;
    if (!l.runner.isStarted && !l.waking) {
      await this.wake(l, prompt, attachments, files, trimmed, picked);
      return;
    }

    // A second message sent while the first is still waking the worker would
    // otherwise start a second CLI over the first, and its "not started"
    // put a worker that is working in error.
    if (l.runner.isBusy || l.waking || l.holdingQueue) {
      // Waits above the input, not in the chat: it goes into the chat when it
      // reaches the worker, by Send now or at the turn's end.
      const waiting = { id: ++this.waitingIds, text: trimmed, attachments, createdAt: new Date().toISOString() };
      l.queued.push({ text: prompt, files, channels: picked, waiting });
      this.bus.emit({ type: 'agent.updated', agent: this.view(l) });
      return;
    }
    this.say(agentId, 'you', trimmed, attachments);
    l.turnText = '';
    await this.startTurn(l, prompt, files, picked);
    this.setStatus(l, 'working', 'Reading your message');
  }

  /**
   * A message from the line that could not start its turn: back at the front,
   * still waiting, and the worker in error. Not once the worker has moved to
   * another conversation, which dropped the line it waited in.
   */
  private undelivered(l: LiveAgent, next: LiveAgent['queued'][number], from: number, err: Error): void {
    if (l.record.conversationId !== from) return;
    l.queued.unshift(next);
    this.fail(l, err.message);
  }

  /**
   * A message that waited above the input has reached the worker, so goes into
   * the chat it was typed in, `from`, at the time it was sent. A worker moved
   * to another conversation meanwhile has it kept in the old one, not shown in
   * the new.
   */
  private delivered(l: LiveAgent, sent: LiveAgent['queued'][number], from: number): void {
    if (!sent.waiting) return;
    if (l.record.conversationId !== from) {
      this.repos.addMessage(l.record.id, from, 'you', sent.waiting.text, sent.waiting.attachments);
      return;
    }
    this.say(l.record.id, 'you', sent.waiting.text, sent.waiting.attachments);
    this.bus.emit({ type: 'agent.updated', agent: this.view(l) });
  }

  /** Starts a turn, which may post only in the Slack channels given: none, unless the owner's own message picked them. */
  private startTurn(l: LiveAgent, text: string, files?: PromptFile[], channels: SlackChannel[] = [], replyTo?: string): Promise<void> {
    l.turnChannels = channels;
    l.replyTo = replyTo ?? null;
    return l.runner.prompt(text, files);
  }

  /**
   * The Slack channels picked in the chat box that are the owner's own, and
   * still named as #name in what they sent: a chip they deleted doesn't count.
   */
  private async pickedChannels(text: string, ids: string[]): Promise<SlackChannel[]> {
    if (!ids.length || !this.slack) return [];
    const owned = await this.slack.channels().catch(() => [] as SlackChannel[]);
    return owned.filter((c) => ids.includes(c.id) && new RegExp(`(?<![\\w#-])#${escapeRegExp(c.name)}(?![\\w-])`, 'i').test(text));
  }

  /**
   * Starts a session for a seated worker that has no process, then delivers
   * the message that woke it.
   *
   * The runner is rebuilt on the stored chat id so the conversation continues
   * instead of starting over. A worker that has never been briefed gets the
   * brief first, and the message lands as the next turn.
   *
   * `shown` is what the transcript records: the user's words when the agent is told
   * more than he typed, or null when the message is already there.
   */
  private async wake(
    l: LiveAgent,
    text: string,
    attachments: Attachment[] = [],
    files: PromptFile[] = [],
    shown: string | null = text,
    channels: SlackChannel[] = [],
    replyTo?: string,
  ): Promise<void> {
    const needsBrief = (l.record.adopted || l.record.builtInPam || !!l.record.needsBrief) && !l.record.chatId;
    let said!: () => void;
    l.waking = new Promise<void>((resolve) => { said = resolve; });

    try {
      await l.runner.dispose().catch(() => {});
      this.attachRunner(l, l.record.chatId);
      l.record.lastError = null;
      l.record.errorType = null;
      l.record.errorAction = null;
      this.clearPending(l);
      l.question = null;
      l.turnText = '';
      this.wire(l);

      this.setStatus(l, 'starting', needsBrief ? 'Catching up on the ticket' : 'Waking up');

      // Both go into the transcript before the CLI boots, which takes seconds.
      // The user should see what they typed the moment they send it, not once the agent
      // is ready to read it. The brief goes first because the agent reads it
      // first.
      const brief = needsBrief
        ? this.briefFor(l.record, l.record.builtInPam ? this.pamBrief() : await this.resumePrompt(l, true))
        : null;
      if (brief) this.say(l.record.id, 'brief', brief);
      if (shown !== null) this.say(l.record.id, 'you', shown, attachments);
      said();

      try {
        await l.runner.start();

        if (brief) {
          // Queued rather than sent: onTurnEnd delivers it once the brief lands.
          // Ahead of anything sent while the worker was waking. Already in the
          // chat, so it does not wait above the input.
          l.queued.unshift({ text, files, channels, replyTo });
          await this.startTurn(l, brief);
          this.setStatus(l, 'working', 'Reading the ticket');
        } else {
          await this.startTurn(l, text, files, channels, replyTo);
          this.setStatus(l, 'working', 'Reading your message');
        }
        this.bus.emit({ type: 'agent.updated', agent: this.view(l) });
      } catch (err) {
        this.fail(l, (err as Error).message);
      }
    } finally {
      said();
      l.waking = null;
    }
  }

  async answerPermission(
    agentId: string,
    requestId: string,
    allow: boolean,
    scope: 'once' | 'session' | 'always' = 'once',
    origin?: TrackingOrigin,
  ): Promise<void> {
    const l = this.need(agentId);
    const request = l.pending.find((p) => p.id === requestId);
    if (!request) return;

    // Name what was approved. The request box disappears once it is answered,
    // so a bare "Approved." left no record of what the user had agreed to.
    const what = request.title;
    const rule = allow && scope === 'always' ? request.rule : null;
    // A call the office holds itself asks every time, whatever it carries.
    const session =
      allow && scope === 'session' && !request.alwaysAsks && !this.officeAsks.has(requestId) ? request.sessionRule ?? null : null;

    // Recorded before the answer goes back, so the next request this unblocks
    // is already covered by it.
    if (rule) {
      for (const grant of grantsFor(rule)) this.repos.addGrant(grant.key, grant.label);
      this.grants = this.repos.listGrants();
    }
    if (session) {
      l.sessionGrants ??= new Map();
      for (const grant of grantsFor(session)) l.sessionGrants.set(grant.key, grant.label);
    }

    // Taken off first, so the runner reporting it resolved has nothing to do.
    l.pending = l.pending.filter((p) => p !== request);
    // The CLI only ever hears "once". The standing part is the office's, which
    // is what keeps it revocable.
    const office = this.officeAsks.get(requestId);
    if (office) {
      this.officeAsks.delete(requestId);
      office(allow);
    } else {
      await l.runner.answerPermission(requestId, allow);
    }

    this.say(
      agentId,
      'you',
      !allow
        ? `Denied: ${what}. Find another way.`
        : rule
          ? `Approved: ${what}. Go ahead with ${rule.label} from now on.`
          : session
            ? `Approved: ${what}. Go ahead with ${session.label} for the rest of this session.`
            : `Approved: ${what}`,
    );

    // The approval just given may cover requests that arrived alongside this
    // one, and requests at other desks. Whatever is left here is the next to
    // ask about. A session approval is this worker's alone.
    if (rule || session) this.answerCovered(l);
    if (rule) for (const other of this.live.values()) if (other !== l) this.letThrough(other);
    // Named rather than 'Back to it', which overwrote the running command in
    // the bubble and the live chip with nothing at all useful — and did it at
    // the start of the one stretch where the panel has nothing else to show.
    this.showNext(l, allow ? truncateLabel(what, 46) : 'Trying another way');
    if (rule) this.publishGrants();
    else if (session) this.bus.emit({ type: 'agent.updated', agent: this.view(l) });
    this.game.onAnswer();
    this.track('permission_answered', l.record, {
      result: !allow ? 'denied' : rule ? 'always' : session ? 'session' : 'allowed',
      origin,
    });
  }

  async answerQuestion(agentId: string, requestId: string, answers: QuestionAnswers | null): Promise<void> {
    const l = this.need(agentId);
    const request = l.question;
    if (request?.id !== requestId) return;
    l.question = null;
    // A question read out of the agent's reply ended its turn, and its runner
    // never asked it, so nothing is waiting on the answer. The answer goes to
    // the agent as the user's message, the same way as anything they type. A skip
    // tells the agent nothing and leaves the worker resting.
    if (isTextQuestion(request)) {
      this.bus.emit({ type: 'agent.question', agentId, request: null });
      this.game.onAnswer();
      const said = answerText(request, answers);
      if (said) await this.sendMessage(agentId, said);
      else this.rest(l, 'Question skipped');
      return;
    }
    await l.runner.answerQuestion(requestId, answers);
    this.bus.emit({ type: 'agent.question', agentId, request: null });
    this.say(agentId, 'you', describeAnswer(request, answers));
    this.showNext(l, answers ? 'Carrying on with your answer' : 'Carrying on without an answer');
    this.game.onAnswer();
  }

  /**
   * Turns auto mode on or off. Turning it on also lets through everything
   * already waiting, so a raised hand goes down without a click.
   */
  setAutoApprove(on: boolean): void {
    this.cfg.agents.autoApprove = on;
    if (!on) return;
    for (const l of this.live.values()) {
      this.letThrough(l);
      if (l.record.workPlan && this.autoStarts(l)) void this.startWork(l.record.id).catch((err: Error) => this.fail(l, err.message));
    }
  }

  /** Sets the agent new reviewers run on, and its model; reviewers already at work keep theirs. */
  setReviewer(reviewerRunner: ReviewerRunner, reviewerModel: string): void {
    this.cfg.agents.review = { ...this.cfg.agents.review, reviewerRunner, reviewerModel };
  }

  /** Turns the "Created by The Agent Office" PR footer on or off. */
  setPrFooter(on: boolean): void {
    this.cfg.agents.prFooter = on;
  }

  /** Turns watching each new PR from the moment it opens on or off. PRs already open are left as they are. */
  setAutoWatch(on: boolean): void {
    this.cfg.prWatch.autoWatch = on;
  }

  /**
   * Adds the PR footer if the worker left it out. A failure is only logged; the PR is open either way.
   * A reviewer's reply quotes the PR it reviewed, which is not its own, so reviewers are skipped.
   */
  private async ensurePrFooter(record: Agent, prUrl: string): Promise<void> {
    if (!this.prWatcher || this.cfg.agents.prFooter === false || record.reviewingId) return;
    try {
      if ((await this.prWatcher.ensurePrFooter(prUrl, record.branch)) === 'added') {
        console.log(`[agents] Added the PR footer to ${record.name}'s PR ${prUrl}`);
      }
    } catch (err) {
      console.warn(`[agents] Could not add the PR footer to ${prUrl}: ${(err as Error).message}`);
    }
  }

  private async worktreeName(record: Agent): Promise<{ key: string; summary: string }> {
    const own = { key: displayKey(record.ticketKey), summary: record.ticketSummary };
    if (record.kind === 'ticket') return own;

    const text = record.ticketSummary;
    // Jira links end /browse/KEY, Linear links /issue/KEY/title.
    const linked = new Set([...text.matchAll(/\/(?:browse|issue)\/([A-Z][A-Z0-9]+-\d+)/gi)].map((m) => m[1]!.toUpperCase()));
    const withoutUrls = text.replace(/https?:\/\/\S+/g, ' ').trim();
    const candidates = [...linked, ...[...withoutUrls.matchAll(/\b[A-Z][A-Z0-9]+-\d+\b/g)].map((m) => m[0])];

    for (const key of new Set(candidates)) {
      const title = await this.trackerTitle(key);
      if (title) return { key, summary: title };
      if (linked.has(key)) return { key, summary: withoutUrls || key };
    }
    return { key: askWorktreeKey(own.key), summary: withoutUrls || own.summary };
  }

  /** The title of an issue in the active tracker, or null when it does not know the key. */
  private async trackerTitle(key: string): Promise<string | null> {
    try {
      const target = this.sources.resolve(ticketId(this.cfg.tracker, key));
      return (await target.source.get(target.key)).ticket.summary || null;
    } catch {
      return null;
    }
  }

  /**
   * Writes the worktree's MCP config, for print mode (which doesn't receive
   * session MCP servers) and for ACP when the factory is enabled.
   */
  private writeMcpConfig(record: Agent, worktreePath: string): void {
    if (!['acp', 'print'].includes(record.runnerMode)) return;
    const sessionHeader = { name: SESSION_HEADER, value: ensureSessionToken() };
    const mcpConfig = buildWorktreeMcpConfig({
      officeUrl: `http://127.0.0.1:${this.cfg.port}/api/mcp/office/${record.id}`,
      sessionHeader,
      // Through the office's own 8090 connection, which runs a call naming no project in the picked one.
      ...(this.cfg.agents.registerFactoryMcp && this.cfg.factory.enabled && this.cfg.factory.mcpUrl && this.cfg.factory.projectId ? {
        factoryUrl: `http://127.0.0.1:${this.cfg.port}/api/mcp/8090`,
        factoryHeaders: { [sessionHeader.name]: sessionHeader.value },
      } : {}),
    });
    writeWorktreeMcpConfig(worktreePath, mcpConfig);
  }

  /** Links the repo's skills and agents into a worktree; a failure is worth a toast, not the job. */
  private linkSkills(record: Agent, repoName: string, worktreePath: string): void {
    try {
      syncRepoSkillsToWorktree(repoName, worktreePath);
      writeAgentCopiesToWorktree(repoName, worktreePath);
    } catch (err) {
      this.bus.toast(`Could not link ${repoName}'s skills into the worktree: ${(err as Error).message}`, 'error', record.id, 'skills');
    }
  }

  async startWork(agentId: string, choice?: Partial<WorkerSetup>): Promise<void> {
    const l = this.need(agentId);
    this.refuseIfClosing(l);
    if (l.record.builtInPam) throw new HireError('Pam delegates work and never creates a worktree.');
    const { workPlan, workSetup, repoPath: ownRepo, baseBranch: ownBase } = l.record;
    if (!workPlan || l.record.branch || !ownRepo || !ownBase) {
      throw new HireError(`${l.record.name} has no plan waiting to start.`);
    }
    // The plan's REPO: line picked one of its extras: the worktree is cut
    // there instead, off that repo's own base branch, and its own repo
    // becomes an extra.
    const moveTo = workSetup?.repo && workSetup.repo !== ownRepo ? workSetup.repo : null;
    const moved = moveTo ? await this.repoBase(moveTo) : null;
    const repoPath = moved?.path ?? ownRepo;
    const baseBranch = moved?.baseBranch ?? ownBase;
    const pick = choice ?? {};
    const setup: Partial<WorkerSetup> = {
      ...(pick.permission ? { permission: pick.permission } : {}),
      ...(pick.model ? { model: pick.model } : {}),
      ...(pick.effort ? { effort: pick.effort } : {}),
    };
    checkSetup({ ...agentSetup(l.record), ...setup }, this.effortsFor(l));
    // Off the screen now, but saved until the worktree is: a restart while it
    // is being made brings Start work back rather than losing both (#718).
    l.record.workPlan = null;
    l.record.workSetup = null;
    // Approved, so the discussion is over: auto mode applies from here on.
    l.record.discuss = false;
    this.repos.updateAgent(agentId, { discuss: false });
    this.setStatus(l, 'starting', 'Setting up the worktree');
    if (setup.permission || setup.model || setup.effort) await this.updateSetup(agentId, setup);

    const existing = await this.existingWorktreeFor(l, repoPath, workPlan);
    const plan: WorktreePlan = existing
      ? {
          repoPath: expandPath(repoPath),
          repoName: basename(expandPath(repoPath)),
          worktreePath: existing.path,
          branch: existing.branch!,
          baseBranch,
        }
      : planWorktree(this.cfg, {
          repoPath,
          ...(await this.worktreeName(l.record)),
          baseBranch,
        });
    try {
      if (existing) {
        const text = `${displayKey(l.record.ticketKey)} is carrying on in ${existing.path} (${existing.branch}), not a new worktree.`;
        if (existing.locked) {
          this.bus.toast(`${text} It is locked, so another session may still be working there: check before the worker gets far.`, 'error', agentId, 'worktree');
        } else {
          this.bus.toast(text, 'info', agentId);
        }
      } else {
        // A goal's task builds on the branch of the one before it in its repo (issue #72).
        const { fetched } = await createWorktree(plan, l.record.goalId != null ? this.goals.startBranch(l.record) : null);
        if (!fetched) {
          this.bus.toast(
            `Could not reach origin for ${plan.repoName}, so ${displayKey(l.record.ticketKey)} branched off your local ${plan.baseBranch}.`,
          );
        }
      }
      this.writeMcpConfig(l.record, plan.worktreePath);
    } catch (err) {
      l.record.workPlan = workPlan;
      l.record.workSetup = workSetup ?? null;
      this.repos.updateAgent(agentId, { workPlan, workSetup: workSetup ?? null });
      this.fail(l, (err as Error).message, 'worktree');
      return;
    }
    this.linkSkills(l.record, plan.repoName, plan.worktreePath);

    l.record.worktreePath = plan.worktreePath;
    l.record.branch = plan.branch;
    l.record.baseBranch = plan.baseBranch;
    // An existing worktree is not the office's, so Mark done and Fire leave it.
    l.record.adopted = !!existing;
    if (moveTo) {
      l.record.extraRepos = [ownRepo, ...(l.record.extraRepos ?? []).filter((r) => r !== moveTo)];
      l.record.repoPath = repoPath;
    }
    this.repos.updateAgent(agentId, {
      worktreePath: plan.worktreePath,
      branch: plan.branch,
      baseBranch: plan.baseBranch,
      adopted: !!existing,
      workPlan: null,
      workSetup: null,
      ...(moveTo ? { repoPath, extraRepos: l.record.extraRepos } : {}),
    });

    const target = l.record.kind === 'ticket' ? this.sources.resolve(l.record.ticketKey) : null;
    if (target) {
      target.source.markInProgress(target.key).catch((err: Error) => {
        this.bus.toast(`Could not move ${target.key} to In Progress in ${target.source.name}: ${err.message}`, 'error', agentId, 'ticket_move');
      });
    }

    await this.settled(l);
    await l.runner.dispose().catch(() => {});
    // The old repo's servers stop; the rebuilt runner starts the new one's.
    if (moveTo) await this.userMcp.release(agentId);
    l.record.chatId = null;
    l.runner = this.makeRunner(l.record, null);
    this.clearPending(l);
    l.question = null;
    l.turnText = '';
    this.wire(l);
    this.bus.emit({ type: 'agent.updated', agent: this.view(l) });

    try {
      const brief = this.briefFor(l.record, await this.workBrief(l, workPlan));
      this.say(agentId, 'brief', brief);
      await l.runner.start();
      await this.startTurn(l, this.takeReposNote(l) + brief);
      this.setStatus(l, 'working', 'Starting on the plan');
      this.bus.emit({ type: 'agent.updated', agent: this.view(l) });
      this.track('plan_approved', l.record);
      this.track('worker_started', l.record, { result: 'in_progress' });
    } catch (err) {
      this.fail(l, (err as Error).message);
    }
  }

  /**
   * The worktree an approved plan belongs in when it already exists: the one
   * its `WORKTREE:` line names, by path or branch, or one on the head branch
   * of a pull request either that line or the user's task links to. Null means
   * make a new one.
   *
   * PR links elsewhere in the plan do not count: a worker citing a PR as an
   * example should not be moved into that PR's worktree.
   */
  private async existingWorktreeFor(l: LiveAgent, repoPath: string, workPlan: string): Promise<ExistingWorktree | null> {
    const hint = extractWorktreeHint(workPlan);
    const isUrl = !!hint && /^https?:/.test(hint);
    // A relative path is read from the repo: the worker planned from a notes
    // folder, so its own cwd says nothing about where `./wt` is.
    const path = hint && !isUrl && /^[~/.]/.test(hint) ? (hint.startsWith('.') ? resolvePath(expandPath(repoPath), hint) : hint) : null;
    const branches: string[] = hint && !isUrl && !path ? [hint] : [];

    // Only PRs on this repo: a PR elsewhere that shares a branch name with one
    // here says nothing about where this job's work lives.
    const repo = await githubRepoOf(repoPath);
    const fromPr = new Map<string, string>();
    for (const url of githubPullUrls(`${hint ?? ''}\n${this.taskOf(l)}`)) {
      if (repo && githubRepoIn(url) !== repo) continue;
      const head = await this.prHeadBranch(url);
      if (head && !fromPr.has(head)) fromPr.set(head, url);
    }
    branches.push(...fromPr.keys());
    if (!path && !branches.length) return null;

    const found = await findExistingWorktree(repoPath, { paths: path ? [path] : [], branches });
    const asked = hint ?? [...fromPr.values()].join(', ');
    if (!found) {
      if (hint) this.bus.toast(`No worktree of ${basename(repoPath)} matches ${hint}, so ${l.record.name} gets a new one.`, 'info', l.record.id);
      return null;
    }
    if (!found.branch) {
      this.bus.toast(`${found.path} has no branch checked out, so ${l.record.name} gets a new worktree.`, 'info', l.record.id);
      return null;
    }
    // Two workers in one tree would overwrite each other's edits.
    const owner = this.occupiedWorktrees(l.record.id).get(realPath(found.path));
    if (owner) {
      this.bus.toast(`${owner} is already working in ${found.path}, which ${asked} points at, so ${l.record.name} gets a new worktree.`, 'info', l.record.id);
      return null;
    }
    const pr = fromPr.get(found.branch);
    if (pr && found.branch !== hint) this.bus.toast(`${found.path} is on ${found.branch}, the head of ${pr}.`, 'info', l.record.id);
    return found;
  }

  /**
   * The real path of every worktree a seated worker is in, to that worker's
   * name, leaving out `exceptId`. Read from SQLite as well as memory, for the
   * same reason as in adoptWorktrees.
   */
  private occupiedWorktrees(exceptId?: string): Map<string, string> {
    const out = new Map<string, string>();
    for (const a of [...[...this.live.values()].map((l) => l.record), ...this.repos.listActiveAgents()]) {
      if (a.id === exceptId || !a.branch) continue;
      out.set(realPath(a.worktreePath), a.name);
    }
    return out;
  }

  /** Looks up a PR's head branch with `gh`. A method so tests can stand in for GitHub. */
  private prHeadBranch(url: string): Promise<string | null> {
    return prHeadBranch(url);
  }

  /** What the user asked for: their first message on the job, or the summary it was hired on. */
  private taskOf(l: LiveAgent): string {
    return this.repos.listMessages(l.record.conversationId).find((m) => m.role === 'you')?.text ?? l.record.ticketSummary;
  }

  declineWork(agentId: string): void {
    const l = this.need(agentId);
    if (!l.record.workPlan) return;
    l.record.workPlan = null;
    l.record.workSetup = null;
    this.repos.updateAgent(agentId, { workPlan: null, workSetup: null });
    this.rest(l, 'Waiting for your notes on the plan');
    this.bus.emit({ type: 'agent.updated', agent: this.view(l) });
    this.track('plan_declined', l.record, { result: 'plan_declined' });
  }

  /**
   * The repo a plan's `REPO:` line picks, put in its setup when it is one of
   * the worker's extras, which Start work then makes the worktree in. Naming
   * its own repo changes nothing. A repo that is not one of its own is left
   * out, and the user and the worker are both told.
   */
  private repoPick(l: LiveAgent, plan: string, setup: WorkSetup | null): { plan: string; workSetup: WorkSetup | null } {
    const own = l.record.repoPath!;
    // An agent from a repo stays in it.
    const repos = [own, ...(l.record.personaRepo ? [] : l.record.extraRepos ?? [])];
    const { plan: rest, repo, named } = extractRepoPick(plan, repos);
    if (named && !repo) {
      const why = `${named} is not one of ${andList(repos.map((r) => basename(r)))}, so the work stays in ${basename(own)}`;
      l.reposNote = `The REPO: line in your plan named ${why}.`;
      this.bus.toast(`${l.record.name}'s plan named a repo it does not read: ${why}.`, 'info', l.record.id);
    }
    if (!repo || repo === own) return { plan: rest, workSetup: setup };
    return { plan: rest, workSetup: { ...(setup ?? { model: null, effort: null }), repo } };
  }

  /** A repo on this Mac with its base branch: the one set in the picker, else the one git says is its default. */
  private async repoBase(path: string): Promise<{ path: string; baseBranch: string }> {
    const repo = await this.checkRepo(path);
    return { path: repo.path, baseBranch: (await listRepos(this.cfg)).find((r) => r.path === repo.path)?.baseBranch ?? repo.baseBranch };
  }

  /** Why a worker cannot move its worktree to one of its extras, or null when it can. */
  private cannotSwitch(record: Agent): string | null {
    if (record.builtInPam || record.helpingId || record.reviewingId) return 'Only a worker on its own job can move repos.';
    if (!record.branch || !record.repoPath) return 'You have no worktree yet. Name the repo in your plan with a REPO: line instead.';
    if (record.adopted) return `Your worktree, ${record.worktreePath}, was there before you were, so the office will not remove it.`;
    if (record.personaRepo) return `You are an agent from ${record.personaRepo}, so you stay in it.`;
    if (!record.extraRepos?.length) return 'You read no other repos. To have someone work in another repo, use request_hire.';
    if (this.helpersOf(record.id).length) return 'Your helpers work in this repo. Send them home first.';
    return null;
  }

  /**
   * What a move would throw away in the worker's worktree, or null when there
   * is nothing. A check that fails refuses too: the move deletes the worktree.
   */
  private async unsavedWork(record: Agent): Promise<string | null> {
    // Not workInProgress, which reads a failed check as a clean tree.
    const dirty = await uncommittedWork(record.worktreePath).then((files) => files.filter((f) => f !== '.cursor/mcp.json'), () => null);
    if (!dirty) return `the office could not tell whether ${record.worktreePath} has uncommitted changes.`;
    if (dirty.length) {
      const shown = dirty.slice(0, 5).join(', ') + (dirty.length > 5 ? ` and ${dirty.length - 5} more` : '');
      return `the worktree has uncommitted changes to ${shown}.`;
    }
    const ahead = await commitsAhead(record.worktreePath, record.baseBranch!).catch(() => -1);
    if (ahead < 0) return `the office could not tell whether ${record.branch} has commits of its own.`;
    if (ahead) return `${record.branch} has ${ahead === 1 ? 'a commit' : `${ahead} commits`} that ${record.baseBranch} does not.`;
    return null;
  }

  /**
   * Answers a worker's request_repo_switch. Approve moves it only while its
   * worktree has nothing to lose: no changes, and no commits past its base.
   * The worktree and branch go, a new one is made in the other repo, and the
   * runner is rebuilt there on the same chat, so the conversation carries on.
   * Its old repo becomes an extra. Otherwise the request is refused, and the
   * worker and the user are both told why. `repo`, when given, has to be the
   * one asked for, so a card for an older request cannot approve a newer one.
   */
  async answerRepoSwitch(agentId: string, approve: boolean, repo?: string): Promise<Agent> {
    const l = this.need(agentId);
    this.refuseIfClosing(l);
    const { record } = l;
    const ask = l.repoSwitch;
    if (!ask) throw new HireError(`${record.name} has not asked to move repos.`);
    if (repo !== undefined && repo !== ask.repo) throw new HireError(`${record.name} asked to move to ${ask.repo}, not ${repo}.`);
    if (approve && (record.status === 'working' || record.status === 'starting' || l.runner.isBusy || l.pending.length || l.question)) {
      throw new HireError(`${record.name} is busy. Stop the turn first, then approve the move.`);
    }
    const from = record.repoPath!;
    if (!approve) {
      l.repoSwitch = null;
      this.say(agentId, 'tool', `Staying in ${basename(from)}`);
      this.bus.emit({ type: 'agent.updated', agent: this.view(l) });
      await this.sendMessage(agentId, `The user declined your move to ${ask.repo}. Carry on in ${record.worktreePath}.`);
      return this.view(l);
    }
    const refused = this.cannotSwitch(record) ?? (await this.unsavedWork(record));
    if (refused) {
      l.repoSwitch = null;
      this.bus.emit({ type: 'agent.updated', agent: this.view(l) });
      await this.sendMessage(agentId, `Your move to ${ask.repo} was refused: ${refused} Carry on in ${record.worktreePath}, or ask the user what to do.`);
      throw new HireError(`${record.name} cannot move to ${basename(ask.repo)}: ${refused}`);
    }

    const target = await this.repoBase(ask.repo);
    const next = planWorktree(this.cfg, { repoPath: target.path, ...(await this.worktreeName(record)), baseBranch: target.baseBranch });
    this.setStatus(l, 'starting', `Moving to ${basename(target.path)}`);
    try {
      await createWorktree(next);
      this.writeMcpConfig(record, next.worktreePath);
    } catch (err) {
      l.repoSwitch = null;
      this.rest(l, 'Waiting on you');
      const why = `the office could not make a worktree in ${basename(target.path)}: ${(err as Error).message}`;
      await this.sendMessage(agentId, `Your move to ${ask.repo} failed: ${why} Carry on in ${record.worktreePath}, or ask the user what to do.`);
      throw new HireError(`${record.name} cannot move to ${basename(target.path)}: ${why}`);
    }
    this.linkSkills(record, next.repoName, next.worktreePath);

    // Kept, so the rebuilt runner resumes the same chat rather than a new one.
    const chatId = l.runner.chatId ?? record.chatId;
    await l.runner.dispose().catch(() => {});
    this.clearPending(l);
    l.question = null;
    l.turnText = '';
    l.lastTool = null;
    l.repoSwitch = null;
    // The old repo's servers stop; the rebuilt runner starts the new one's.
    await this.userMcp.release(agentId);
    // Nothing on it to lose, as checked above, so the branch goes with the worktree.
    const old = { repoPath: from, worktreePath: record.worktreePath, branch: record.branch! };
    await removeWorktree(old, { force: true })
      .then(() => run('git', ['branch', '-D', old.branch], { cwd: from }))
      .catch((err: Error) => this.bus.toast(`Could not remove ${old.worktreePath} after the move: ${err.message}`, 'error', agentId, 'worktree'));

    record.extraRepos = [from, ...(record.extraRepos ?? []).filter((r) => r !== ask.repo)];
    record.repoPath = target.path;
    record.worktreePath = next.worktreePath;
    record.branch = next.branch;
    record.baseBranch = next.baseBranch;
    record.chatId = chatId;
    this.repos.updateAgent(agentId, { repoPath: target.path, extraRepos: record.extraRepos, worktreePath: next.worktreePath, branch: next.branch, baseBranch: next.baseBranch, chatId });
    l.runner = this.makeRunner(record, chatId);
    this.wire(l);
    this.say(agentId, 'tool', `Moved to ${basename(target.path)}`);
    this.bus.emit({ type: 'agent.updated', agent: this.view(l) });

    // Everything it needs to carry on, in case the chat could not follow it to the new folder.
    await this.sendMessage(agentId, [
      `The user approved your move to ${target.path}. Your old worktree in ${basename(from)} and its branch are gone.`,
      `- Worktree: ${next.worktreePath} (this is your working directory)`,
      `- Branch: ${next.branch}, based on ${next.baseBranch}`,
      `- The job: ${displayKey(record.ticketKey)}, ${record.ticketSummary}`,
      `Carry on with the work here. ${switchStep(record.extraRepos)}`,
    ].join('\n'));
    return this.view(l);
  }

  private async workBrief(l: LiveAgent, workPlan: string): Promise<string> {
    const { worktreePath, branch, baseBranch, repoPath, ticketKey, ticketSummary } = l.record;
    const moving = this.cannotSwitch(l.record) ? '' : `\n\n${switchStep(l.record.extraRepos ?? [])}`;
    const approved = `The user approved this plan of yours. Carry it out:\n\n${workPlan}${moving}`;
    if (l.record.kind === 'ticket') {
      try {
        const target = this.sources.resolve(ticketKey);
        const detail = await target.source.get(target.key);
        return target.source.brief(detail, {
          branch,
          baseBranch: baseBranch!,
          worktreePath,
          repoPath: repoPath!,
          note: approved,
        });
      } catch {
        return `You are picking up ${displayKey(ticketKey)}: ${ticketSummary}\n\nWorktree: ${worktreePath}\nBranch: ${branch}\n\n${approved}`;
      }
    }
    const task = this.taskOf(l);
    const brief = buildAskBrief(this.cfg, {
      task,
      key: ticketKey,
      kind: l.record.kind,
      branch,
      baseBranch,
      worktreePath,
      repoPath,
      trackers: this.workerTrackers(),
    });
    return `${brief}\n\n## Your approved plan\n\n${workPlan}${moving}`;
  }

  /**
   * Whether a request can go ahead without the user: auto mode, or approvals that
   * cover it. config.json is edited by hand too, and only a real `true` turns
   * auto mode on, the same as Settings reports it.
   */
  private answerable(l: LiveAgent, request: PermissionRequest): boolean {
    if (this.officeAsks.has(request.id)) return false;
    if (request.alwaysAsks) return false;
    if (this.asksAtTheCall(l, request)) return true;
    if (this.autoFor(l)) return true;
    // Pam's one privileged action is the point of her role. The local MCP
    // endpoint verifies her id, and hire() still applies every normal limit.
    const tool = officeToolName(request.title) ?? '';
    if (l.record.builtInPam && tool === 'hire_worker') return true;
    if (l.record.builtInPam && PAM_APP_TOOLS.has(tool)) return true;
    // Messaging only posts into office chats; the endpoint enforces role, @-permission and rate limits.
    if (OFFICE_MESSAGING_TOOLS.has(tool)) return true;
    if (OFFICE_READ_TOOLS.has(tool)) return true;
    // Saving lessons is the whole of a PR study, which the user started.
    if (l.record.prStudy && (tool === 'remember' || tool === 'recall')) return true;
    // Reading its own folders needs no click, as in Claude Code: a read, a
    // search, or a command like `rg` or `git diff` that only reads them.
    // Anything that could write still asks. Research only reads, so it goes
    // ahead whatever its level; the others unless set to Ask every time.
    if (request.readOnly && (l.record.kind === 'research' || l.record.permission !== 'ask')) return true;
    if (this.grantedForSession(l, request)) return true;
    return l.record.permission !== 'ask' && this.granted(request);
  }

  /** Office-wide auto mode overrides each worker's own level. */
  private autoFor(l: LiveAgent): boolean {
    return this.cfg.agents.autoApprove === true || l.record.permission === 'auto';
  }

  /**
   * A bug job's worker that has not been put on its ticket yet (issue #574):
   * it is reproducing the bug, and only its verdict counts. A later turn's
   * "VERIFIED:" is about the fix.
   */
  private reproducing(l: LiveAgent): boolean {
    return l.record.autoStart === true && l.record.kind === 'ask' && !!l.record.branch && !l.record.builtInPam;
  }

  /** The reproducing worker's turn gave no verdict: it is asked once, then it raises its hand for the owner. */
  private askForVerdict(l: LiveAgent): void {
    if (!l.verdictAsked) {
      l.verdictAsked = true;
      void this.startTurn(l, VERDICT_NUDGE).catch((err: Error) => this.fail(l, err.message));
      this.setStatus(l, 'working', 'Reproducing the bug');
      return;
    }
    this.setStatus(l, 'needs_you', 'No verdict on the bug yet');
    this.bus.toast(`${l.record.name} has not said whether it reproduced ${displayKey(l.record.ticketKey)}.`, 'needs_you', l.record.id);
  }

  private async askForScreenshots(l: LiveAgent, prUrl: string): Promise<void> {
    const { record } = l;
    if (record.reviewingId || !record.worktreePath || !record.baseBranch || this.sharedScreenshot(record.id)) return;
    const { stdout } = await run('git', ['diff', '--name-only', `origin/${record.baseBranch}...HEAD`], {
      cwd: record.worktreePath,
      timeoutMs: 30_000,
    });
    const visible = stdout.split('\n').some((f) => VISIBLE_FILE.test(f.trim()) && !TEST_FILE.test(f.trim()));
    if (!visible || this.live.get(record.id) !== l || record.prUrl !== prUrl || this.sharedScreenshot(record.id)) return;
    await this.sendMessage(record.id, SCREENSHOT_NUDGE);
  }

  private sharedScreenshot(agentId: string): boolean {
    return this.repos.listAgentMessages(agentId).some((m) => m.role === 'agent' && m.attachments?.some((a) => a.mimeType.startsWith('image/')));
  }

  /**
   * Whether a plan starts without a click: only a job that already authorised
   * the work, automation's, a Slack job's or an approved goal's. Every other plan waits for its
   * start-work card, even on Full auto, so the model, effort and permission get
   * picked there. A Discuss hire's first plan always waits.
   */
  private autoStarts(l: LiveAgent): boolean {
    return (this.automation?.autoStarts(l.record) === true || l.record.autoStart === true || l.record.goalId != null) && !l.record.discuss;
  }

  /**
   * Puts a running worker on a ticket made for its work, as a Slack job does
   * once the bug is reproduced (issue #574): the board shows it on the ticket
   * rather than as an ask job, Mark done moves the ticket, and the tracker
   * sees it in progress. `key` carries its source prefix, as a hire's does.
   */
  attachTicket(agentId: string, ticket: { key: string; summary: string }): Agent {
    const l = this.need(agentId);
    if (l.record.builtInPam) throw new HireError('Pam is not on tickets.');
    if (l.record.kind === 'ticket') throw new HireError(`${l.record.name} is already on ${displayKey(l.record.ticketKey)}.`);
    const taken = [...this.live.values()].find((o) => o !== l && o.record.ticketKey === ticket.key);
    if (taken) throw new HireError(`${displayKey(ticket.key)} already has ${taken.record.name} on it.`);
    l.record.ticketKey = ticket.key;
    l.record.ticketSummary = ticket.summary;
    l.record.kind = 'ticket';
    this.repos.updateAgent(agentId, { ticketKey: ticket.key, ticketSummary: ticket.summary, kind: 'ticket' });
    try {
      const target = this.sources.resolve(ticket.key);
      target.source.markInProgress(target.key).catch((err: Error) => {
        this.bus.toast(`Could not move ${target.key} to In Progress in ${target.source.name}: ${err.message}`, 'error', agentId, 'ticket_move');
      });
    } catch {
      // A tracker the office cannot resolve the key for still gets the ticket on the board.
    }
    const view = this.view(l);
    this.bus.emit({ type: 'agent.updated', agent: view });
    return view;
  }

  private granted(request: PermissionRequest): boolean {
    return request.rule !== null && isCovered(request.rule, new Set(this.grants.map((g) => g.key)));
  }

  /**
   * Whether this worker's session approvals cover the request. The office's
   * standing approvals count towards it too, so `npm install && npm test` is
   * covered by a session yes to npm install and an "always" on npm test.
   */
  private grantedForSession(l: LiveAgent, request: PermissionRequest): boolean {
    if (!request.sessionRule || !l.sessionGrants?.size) return false;
    const standing = l.record.permission !== 'ask' ? this.grants.map((g) => g.key) : [];
    return isCovered(request.sessionRule, new Set([...l.sessionGrants.keys(), ...standing]));
  }

  /** Forgets what this worker was told yes to for the session. */
  clearSessionGrants(agentId: string): void {
    const l = this.need(agentId);
    if (!l.sessionGrants?.size) return;
    const labels = [...l.sessionGrants.values()];
    l.sessionGrants = undefined;
    this.say(agentId, 'you', `Ask me about ${labels.join(', ')} again.`);
    this.bus.emit({ type: 'agent.updated', agent: this.view(l) });
  }

  /**
   * Answers a request without raising a hand, but still writes it into the
   * chat. Standing approvals and auto mode are meant to save the user the click,
   * not to hide what the worker did with it.
   */
  private answerWithoutAsking(l: LiveAgent, request: PermissionRequest): void {
    const tool = officeToolName(request.title) ?? '';
    const why =
      this.asksAtTheCall(l, request)
        ? 'the office asks you when the call is made'
        : l.record.builtInPam && tool === 'hire_worker'
        ? 'Pam delegation'
        : l.record.builtInPam && PAM_APP_TOOLS.has(tool)
        ? 'help with the app'
        : OFFICE_MESSAGING_TOOLS.has(tool)
        ? 'office messaging'
        : OFFICE_READ_TOOLS.has(tool)
        ? tool === 'read_past_reviews'
          ? 'reading past PRs'
          : tool === 'read_bug_report'
          ? 'reading its bug report'
          : tool === 'replay_steps'
          ? 'replaying its bug report'
          : 'reading its own preview'
        : l.record.prStudy && (tool === 'remember' || tool === 'recall')
        ? 'PR study'
        : request.rule && l.record.permission !== 'ask' && this.granted(request)
        ? `you always allow ${request.rule.label}`
        : request.sessionRule && this.grantedForSession(l, request)
        ? 'you allowed this for this session'
        : request.readOnly && !this.autoFor(l)
          ? 'read-only'
          : this.cfg.agents.autoApprove === true
          ? 'auto mode'
          : 'full auto';
    this.say(l.record.id, 'tool', `${request.title} — ${why}`, [], request.plain ? `${request.plain} (${why})` : null);
    void l.runner.answerPermission(request.id, true).catch((err: Error) => this.fail(l, err.message));
  }

  /** Answers everything this worker is waiting on that no longer needs the user. */
  private answerCovered(l: LiveAgent): void {
    const through = l.pending.filter((p) => this.answerable(l, p));
    l.pending = l.pending.filter((p) => !through.includes(p));
    for (const p of through) this.answerWithoutAsking(l, p);
  }

  /**
   * `answerCovered` for a worker the user did not just answer. If the request in
   * front of him went, the next takes its place or the worker gets on.
   */
  private letThrough(l: LiveAgent): void {
    const shown = l.pending[0];
    if (!shown) return;
    this.answerCovered(l);
    if (l.pending[0] !== shown) this.showNext(l, truncateLabel(shown.title, 46));
  }

  /** Puts the next waiting request in front of the user, or lets the worker get on. */
  private showNext(l: LiveAgent, otherwise: string): void {
    const next = l.pending[0] ?? null;
    this.bus.emit({ type: 'agent.permission', agentId: l.record.id, request: next });
    if (next) {
      this.setStatus(l, 'needs_you', truncateLabel(next.title, 46));
    } else if (l.question) {
      this.setStatus(l, 'needs_you', truncateLabel(l.question.title, 46));
    } else {
      this.setStatus(l, l.askedWhile ?? 'working', otherwise);
    }
  }

  /** Every worker's view carries the office's approvals, so all of them change. */
  private publishGrants(): void {
    for (const l of this.live.values()) this.bus.emit({ type: 'agent.updated', agent: this.view(l) });
  }

  /**
   * Starts a fresh conversation: a new Cursor session that remembers none of
   * the last one. The old transcript stays in the table to be reopened.
   *
   * The session itself is not started here. It costs about ten seconds to
   * boot, and it should be spent when the user says something, not when they click.
   */
  async newConversation(agentId: string): Promise<void> {
    const l = this.need(agentId);
    this.refuseIfClosing(l);
    const kept = await this.parkConversation(l, null);
    this.refuseIfClosing(l);

    l.record.conversationId = this.repos.startConversation(agentId);
    l.record.chatId = null;
    this.repos.updateAgent(agentId, { conversationId: l.record.conversationId, chatId: null });
    this.changedConversation(l);

    // Rebuilt on no chat id at all, which is what makes the next message open
    // a new session rather than resume the old one.
    if (!kept) {
      l.runner = this.makeRunner(l.record, null);
      this.wire(l);
    }

    this.sendTranscript(l);
    this.rest(l, 'Clean slate. What are we doing?', false);
    this.bus.emit({ type: 'agent.updated', agent: this.view(l) });
  }

  /** Reopens an earlier conversation and carries it on where it left off. */
  async openConversation(agentId: string, conversationId: number): Promise<void> {
    const l = this.live.get(agentId);
    if (!l) {
      await this.openPreviousConversation(agentId, conversationId);
      return;
    }
    if (l.record.conversationId === conversationId) return;

    const conversation = this.repos.getConversation(agentId, conversationId);
    if (!conversation) throw new HireError('That conversation is not this worker’s.');

    this.refuseIfClosing(l);
    const kept = await this.parkConversation(l, conversation.chatId);
    this.refuseIfClosing(l);

    l.record.conversationId = conversationId;
    l.record.chatId = conversation.chatId;
    this.repos.updateAgent(agentId, { conversationId, chatId: conversation.chatId });
    this.changedConversation(l);
    // An Ask's card says what the open chat is about, as its header does.
    if (isAsk(l.record) && conversation.title) {
      l.record.ticketSummary = conversation.title;
      this.repos.updateAgent(agentId, { ticketSummary: conversation.title });
    }

    // On the conversation's own chat id, so the next message resumes that
    // session. Without one — a conversation nothing was ever said in — this
    // behaves exactly like a new one.
    const how = kept ? (conversation.chatId ? 'resumed' : 'fresh') : this.attachRunner(l, conversation.chatId);
    if (!kept) this.wire(l);

    this.sendTranscript(l);
    this.rest(
      l,
      how === 'resumed'
        ? 'Picking that thread back up'
        : 'Nothing said in this one yet',
    );
    this.bus.emit({ type: 'agent.updated', agent: this.view(l) });
  }

  /**
   * Shows an earlier chat of a previous worker. Nothing is started: they are not
   * back at a desk, so this only remembers which chat is open and sends it.
   */
  private async openPreviousConversation(agentId: string, conversationId: number): Promise<void> {
    const record = this.repos.getAgent(agentId);
    if (!record || !this.repos.isEnded(agentId)) throw new HireError('No such worker.', 'not_found');
    const conversation = this.repos.getConversation(agentId, conversationId);
    if (!conversation) throw new HireError('That conversation is not this worker’s.');

    if (record.conversationId !== conversationId) {
      this.repos.updateAgent(agentId, { conversationId, chatId: conversation.chatId });
    }
    const next = this.repos.getAgent(agentId);
    if (next) this.bus.emit({ type: 'agent.ended', agent: this.remembered(next) });
    this.bus.emit({
      type: 'agent.messages',
      agentId,
      conversationId,
      messages: this.repos.listMessages(conversationId),
    });
  }

  /**
   * Puts the current conversation down before another is picked up: stops the
   * turn, and writes the live session id onto the conversation so reopening
   * it later lands in the same Cursor chat.
   */
  private async parkConversation(l: LiveAgent, nextChatId: string | null): Promise<boolean> {
    const chatId = l.runner.chatId ?? l.record.chatId;
    if (chatId) this.repos.setConversationChatId(l.record.conversationId, chatId);

    l.queued.length = 0;
    const active = resolveRunnerMode(this.cfg);
    const reusable = l.runner.mode === active && l.record.runnerMode === active;
    const kept = reusable && (await l.runner.switchSession(nextChatId).catch(() => false));
    if (!kept) await l.runner.dispose().catch(() => {});
    this.clearPending(l);
    l.question = null;
    l.turnText = '';
    l.lastTool = null;
    return kept;
  }

  /** Replaces the panel's transcript wholesale, after the open one changes. */
  private sendTranscript(l: LiveAgent): void {
    this.bus.emit({
      type: 'agent.messages',
      agentId: l.record.id,
      conversationId: l.record.conversationId,
      messages: this.repos.listMessages(l.record.conversationId),
    });
  }

  /**
   * Sends a worker home without finishing the job. Nothing is written back to
   * 8090: firing is a decision about the user's office, not about the work order,
   * which stays exactly as it was.
   */
  async fire(agentId: string, opts: { removeWorktree: boolean }): Promise<void> {
    const l = this.need(agentId);
    this.refuseIfClosing(l);
    if (l.record.builtInPam) throw new HireError('Pam is the office manager and cannot be fired.');
    // A helper goes as it does when its lead ends it: its branch is the lead's to merge.
    if (l.record.helpingId) {
      await this.endHelper(l, 'ended');
      this.bus.toast(`${l.record.name} went home.`, 'info', l.record.helpingId);
      return;
    }
    const { name, ticketKey, repoPath, branch, worktreePath, adopted } = l.record;

    // The live session id has to be on the conversation, or Rehire would open
    // a blank chat instead of the one they were in.
    const chatId = l.runner.chatId ?? l.record.chatId;
    if (chatId) this.repos.setConversationChatId(l.record.conversationId, chatId);
    this.clearPending(l);
    this.stopContext(l);
    this.stopStall(l);
    this.stopPrWatch(l.record);
    await l.runner.dispose().catch(() => {});
    // Before its own worktree goes, so the helper branches it merged can be told apart.
    await this.endHelpersOf(l);
    await this.userMcp.release(agentId);
    this.repos.updateAgent(agentId, {
      status: 'idle',
      chatId,
      bubble: '',
      endedAt: new Date().toISOString(),
      fired: true,
    });

    if (repoPath && !branch) {
      this.bus.toast(`${name} is off ${displayKey(ticketKey)}.`, 'info', agentId);
    } else if (!opts.removeWorktree || !repoPath || !branch) {
      if (branch) console.log(`[agents] fire ${ticketKey}: kept ${worktreePath}, removal not asked for`);
      this.bus.toast(`${name} is off ${displayKey(ticketKey)}. Their work is still in ${worktreePath}.`, 'info', agentId);
    } else if (adopted) {
      // Agent Office did not create this worktree, so it is not ours to delete.
      console.log(`[agents] fire ${ticketKey}: kept ${worktreePath}, adopted`);
      this.bus.toast(`${name} is off ${displayKey(ticketKey)}. Left ${worktreePath} alone — you set that one up.`, 'info', agentId);
    } else if (!(await isBranchPushed(worktreePath, branch, l.record))) {
      // The same rule as Mark done, and the reason the dialog promises it:
      // unpushed commits are the one thing a click cannot throw away.
      console.log(`[agents] fire ${ticketKey}: kept ${worktreePath}, ${branch} has unpushed commits`);
      this.bus.toast(`${branch} has unpushed commits, so ${worktreePath} stays put.`, 'info', agentId);
    } else if (await this.removeWorkerTree('fire', l.record, agentId)) {
      this.bus.toast(`${name} is off ${displayKey(ticketKey)}, and the worktree is gone.`, 'info', agentId);
    } else {
      this.bus.toast(`${name} is off ${displayKey(ticketKey)}.`, 'info', agentId);
    }

    this.live.delete(agentId);
    this.repos.deleteReviewThreads(agentId);
    this.automation?.onWorkerLeft(agentId, 'fired');
    this.goals.onWorkerLeft(l.record);
    this.bus.emit({ type: 'agent.removed', agentId });
    const reviewed = l.record.reviewingId ? this.live.get(l.record.reviewingId) : undefined;
    if (reviewed?.record.reviewerId === agentId) this.reviewerLeft(reviewed, 'Review ended');
    await this.endReviewOf(l);
    this.track('worker_fired', { ...l.record, endedAt: new Date().toISOString() }, { result: 'fired' });
    const gone = this.repos.getAgent(agentId);
    if (gone) this.bus.emit({ type: 'agent.ended', agent: this.remembered(gone) });
    void this.drainQueue();
  }

  /**
   * Brings a previous worker back to a desk with the same name, look, setup
   * and chats. The session is not started: Resume, or the next message, picks
   * the old chat up. Switching engines is a different action.
   */
  async rehire(agentId: string): Promise<Agent> {
    const task = this.hiring.then(() => this.doRehire(agentId), () => this.doRehire(agentId));
    this.hiring = task.catch(() => undefined);
    return task;
  }

  private async doRehire(agentId: string): Promise<Agent> {
    const record = this.repos.getAgent(agentId);
    if (record?.builtInPam) throw new HireError('Pam is already permanently part of the office.');
    if (!record || (!this.repos.isFired(agentId) && record.status !== 'done')) {
      throw new HireError(record ? 'That worker is not available for rehire.' : 'No such worker.', record ? 'bad_request' : 'not_found');
    }
    if (this.live.has(agentId)) throw new HireError('That worker is already here.');
    // Its folder and branch were its lead's to merge or share, not a desk's.
    if (record.helpingId) throw new HireError(`${record.name} was a helper. Ask the worker it helped to hire a new one.`, 'bad_request');

    // Fire can remove the worktree. Putting it back at the same path, on the
    // same branch, keeps Resume on the old chat too: Claude keeps its
    // sessions by folder.
    const gone = !existsSync(record.worktreePath);
    const restoreError = gone ? await this.restoreWorkdir(record) : null;

    const rehireName = this.nameForRehire(record.name);
    const { space, deskIndex } = this.rehireSeat(record);
    const moved = space.id !== record.spaceId;

    const bubble = !gone
      ? 'Back again. Resume me?'
      : restoreError
        ? 'Back again. The worktree is gone, but the chats are here.'
        : record.branch
          ? 'Back again. I put the worktree back. Resume me?'
          : 'Back again. Resume me?';
    record.name = rehireName;
    record.deskIndex = deskIndex;
    record.spaceId = space.id;
    record.status = 'idle';
    record.bubble = bubble;
    record.endedAt = null;
    record.lastError = null;
    record.errorType = null;
    record.errorAction = null;
    record.activity = 'idle';
    record.sessionLive = false;
    record.queuedMessages = 0;
    record.waitingMessages = [];
    record.pendingPermission = null;
    record.pendingQuestion = null;
    record.runningSince = null;
    this.repos.updateAgent(agentId, {
      name: rehireName,
      deskIndex,
      spaceId: space.id,
      status: 'idle',
      bubble,
      endedAt: null,
      lastError: null,
      errorType: null,
      errorAction: null,
      fired: false,
    });

    const l: LiveAgent = {
      record,
      runner: this.makeRunner(record, null),
      queued: [],
      lastTool: null,
      pending: [],
      question: null,
      lastEventAt: 0,
      turnText: '',
      streamBatch: [],
      streamTimer: null,
      interWorkerMessages: [],
    };
    this.live.set(agentId, l);
    const agent = this.view(l);
    this.bus.emit({ type: 'agent.created', agent });
    this.sendTranscript(l);
    this.bus.toast(moved ? `${record.name} is back, in ${space.name}.` : `${record.name} is back.`, 'info', agentId);
    if (restoreError) {
      this.bus.toast(`Could not put ${record.worktreePath} back: ${restoreError}`, 'error', agentId, 'worktree');
    }
    this.track('rehire', record, { result: 'in_progress' });
    return agent;
  }

  /**
   * Where a returning worker sits: its old desk, or another, in its old
   * space; in the space the user last viewed once that one is deleted or
   * full. Refused when neither has a free desk.
   */
  private rehireSeat(record: Agent): { space: Space; deskIndex: number } {
    const old = this.repos.getSpace(record.spaceId);
    const oldDesk = old ? this.claimDesk(record.deskIndex, old.id) : -1;
    if (old && oldDesk >= 0) return { space: old, deskIndex: oldDesk };
    const viewed = this.viewedSpace();
    const deskIndex = this.freeDesk(viewed.id);
    if (deskIndex >= 0) return { space: viewed, deskIndex };
    throw new HireError(old && old.id !== viewed.id ? `${old.name} and ${viewed.name} are full.` : `${viewed.name} is full.`, 'full');
  }

  /**
   * Recreates a rehired worker's missing folder: its worktree, on the branch
   * it had, or its notes folder when it had no branch. Returns why it could
   * not, or null.
   */
  private async restoreWorkdir(record: Agent): Promise<string | null> {
    try {
      if (!record.repoPath || !record.branch) {
        mkdirSync(record.worktreePath, { recursive: true });
        return null;
      }
      const repoPath = expandPath(record.repoPath);
      await restoreWorktree({ repoPath, worktreePath: record.worktreePath, branch: record.branch });
      this.writeMcpConfig(record, record.worktreePath);
      this.linkSkills(record, basename(repoPath), record.worktreePath);
      return null;
    } catch (err) {
      return (err as Error).message;
    }
  }

  /** Rehiring should work even when a newer worker has taken the old name. */
  private nameForRehire(name: string): string {
    try {
      return this.checkName(name);
    } catch (err) {
      if (!(err instanceof HireError) || !err.message.endsWith('is already working here.')) throw err;
    }

    for (let n = 2; n < 100; n += 1) {
      const suffix = ` ${n}`;
      const candidate = `${name.slice(0, WORKER_NAME_MAX - suffix.length).trimEnd()}${suffix}`;
      try {
        return this.checkName(candidate);
      } catch (err) {
        if (!(err instanceof HireError) || !err.message.endsWith('is already working here.')) throw err;
      }
    }
    throw new HireError('Could not find a unique name for that worker.');
  }

  /**
   * Takes back a standing approval, for every worker. The next request that
   * needs it asks again. Said in the chat of whoever's panel it was taken
   * back from.
   */
  revokeGrant(agentId: string, grantId: number): void {
    this.need(agentId);
    const grant = this.grants.find((g) => g.id === grantId);
    if (!grant) return;

    this.repos.removeGrant(grantId);
    this.grants = this.repos.listGrants();
    this.say(agentId, 'you', `Ask me about ${grant.label} again.`);
    this.publishGrants();
  }

  /**
   * Gives a worker a name of the user's choosing. Names stay unique among the
   * workers in the office, since toasts and the hire list tell them apart by
   * name alone.
   */
  rename(agentId: string, name: string): Agent {
    const l = this.need(agentId);
    if (l.record.builtInPam) throw new HireError('Pam keeps her built-in name.');
    const next = this.checkName(name, agentId);
    if (next === l.record.name) return this.view(l);

    l.record.name = next;
    this.repos.updateAgent(agentId, { name: next });
    const agent = this.view(l);
    this.bus.emit({ type: 'agent.updated', agent });
    return agent;
  }

  /**
   * A typed name, tidied: spaces collapsed, not blank, not too long, and not
   * already worn by another worker (`self` is the one being renamed).
   */
  private checkName(name: string, self?: string): string {
    const next = name.replace(/\s+/g, ' ').trim();
    if (!next) throw new HireError('A worker needs a name.');
    if (next.length > WORKER_NAME_MAX) {
      throw new HireError(`Keep the name to ${WORKER_NAME_MAX} characters or fewer.`);
    }
    const clash = [...this.live.values()].find(
      (o) => o.record.id !== self && o.record.name.toLowerCase() === next.toLowerCase(),
    );
    if (clash) throw new HireError(`${clash.record.name} is already working here.`);
    return next;
  }

  /**
   * Changes a worker's permission level, model or effort. Claude Code takes
   * a new model or effort mid-session; going to full auto also lets through
   * whatever the worker is already waiting on.
   */
  async updateSetup(agentId: string, patch: Partial<WorkerSetup>): Promise<Agent> {
    const l = this.need(agentId);
    this.refuseIfClosing(l);
    const next = checkSetup({ ...agentSetup(l.record), ...patch }, this.effortsFor(l));
    // Another model has another window, so the last report no longer applies.
    if (next.model !== l.record.chosenModel && l.record.context) {
      this.stopContext(l);
      l.record.context = null;
      this.repos.setConversationContext(l.record.conversationId, null);
    }
    Object.assign(l.record, asAgentSetup(next));
    this.repos.updateAgent(agentId, asAgentSetup(next));
    await l.runner.applySetup(next).catch((err: Error) => {
      this.bus.toast(`${l.record.name} will switch when its next session starts: ${err.message}`, 'info', agentId);
    });

    // A new level can cover what it is waiting on: anything on Full auto, and
    // reads and standing approvals once it is off Ask every time.
    this.letThrough(l);
    if (this.autoFor(l) && l.record.workPlan && this.autoStarts(l)) {
      void this.startWork(agentId).catch((err: Error) => this.fail(l, err.message));
    }
    const agent = this.view(l);
    this.bus.emit({ type: 'agent.updated', agent });
    return agent;
  }

  /**
   * Switches a worker's runner engine. Only allowed when the worker is idle
   * or in error state (not mid-turn). The next Resume or message starts a
   * fresh session with the new runner.
   *
   * Switching runners starts a new conversation because different runners have
   * different capabilities and context formats.
   */
  async switchRunner(agentId: string, runnerMode: RunnerMode): Promise<Agent> {
    const l = this.need(agentId);
    this.refuseIfClosing(l);
    const { record } = l;

    // Only allow switching when not mid-turn
    if (record.status === 'working' || record.status === 'starting') {
      throw new HireError(`${record.name} is busy. Stop the turn first, then switch runners.`);
    }

    const validRunners: RunnerMode[] = ['claude', 'acp', 'copilot', 'codex'];
    if (!validRunners.includes(runnerMode)) {
      throw new HireError(`"${runnerMode}" is not a valid runner.`);
    }

    if (record.runnerMode === runnerMode) {
      return this.view(l);
    }
    this.ensureRunnerEnabled(runnerMode);

    const switching = this.switchRunnerNow(l, runnerMode);
    l.handoff = switching.then(() => {}, () => {});
    try {
      return await switching;
    } catch (err) {
      if (l.record.status === 'starting') this.rest(l, `Could not switch to ${runnerLabel(runnerMode)}`, false);
      this.bus.emit({ type: 'agent.updated', agent: this.view(l) });
      throw err;
    } finally {
      l.handoff = null;
    }
  }

  private async switchRunnerNow(l: LiveAgent, runnerMode: RunnerMode): Promise<Agent> {
    const { record } = l;
    const agentId = record.id;

    // Save the current chat id to the conversation before switching
    const chatId = l.runner.chatId ?? record.chatId;
    if (chatId) this.repos.setConversationChatId(record.conversationId, chatId);
    // Read before the switch clears them: an agent out of credits cannot write a handoff.
    const from = record.runnerMode;
    const handoffRecord = { ...record };
    const setup = this.setupFor({ permission: record.permission }, undefined, runnerMode);
    const oldConversation = record.conversationId;
    const blocked = record.status === 'error' && !!record.errorType && HANDOFF_BLOCKERS.has(record.errorType) ? (record.lastError ?? 'it is out of action') : null;

    this.setStatus(l, 'starting', `Switching to ${runnerLabel(runnerMode)}`);

    // Dispose the old runner
    await l.runner.dispose().catch(() => {});
    this.refuseIfClosing(l);
    this.clearPending(l);
    l.question = null;
    l.turnText = '';
    l.lastTool = null;

    // Update the record
    record.runnerMode = runnerMode;
    record.chosenModel = setup.model;
    record.effort = setup.effort;
    record.chatId = null; // Fresh session with the new runner
    // The new agent has never seen the work order, so its first turn gets the brief.
    record.needsBrief = true;
    record.lastError = null;
    record.errorType = null;
    record.errorAction = null;
    // The old runner's commands may not exist on the new one.
    record.commands = [];
    this.repos.updateAgent(agentId, {
      runnerMode,
      chosenModel: setup.model,
      effort: setup.effort,
      chatId: null,
      commands: [],
      needsBrief: true,
      lastError: null,
      errorType: null,
      errorAction: null,
    });

    // Start a new conversation for the new runner
    record.conversationId = this.repos.startConversation(agentId, `Switched to ${runnerLabel(runnerMode)}`);
    this.repos.updateAgent(agentId, { conversationId: record.conversationId });
    this.changedConversation(l);

    // Build a fresh runner for the new mode
    l.runner = this.makeRunner(record, null);
    this.wire(l);

    // Nothing was said yet, so there is nothing to hand off.
    if (chatId) {
      await this.writeHandoff(l, { from, to: runnerMode, chatId, conversationId: oldConversation, blocked, record: handoffRecord });
    }

    this.rest(l, `Switched to ${runnerLabel(runnerMode)} in a new chat. Resume to brief it on the work order.`, false);
    this.bus.emit({ type: 'agent.updated', agent: this.view(l) });
    this.sendTranscript(l);
    this.bus.toast(`${record.name} switched to ${runnerLabel(runnerMode)}.`, 'info', agentId);

    return this.view(l);
  }

  /**
   * After an agent is turned off in Settings. Pam keeps the runner she has,
   * not the office default, so one turned off would strand her: she moves to
   * the default. Workers stay on theirs until the user switches them.
   */
  async moveOffRunner(): Promise<void> {
    const l = this.live.get(PAM_ID);
    if (l) await this.movePamOff(l);
  }

  /**
   * Moves Pam to the default if her runner is turned off. Mid-turn she stays
   * put, and moves before the next message reaches her.
   */
  private async movePamOff(l: LiveAgent): Promise<void> {
    const { record } = l;
    const choice: RunnerChoice = record.runnerMode === 'print' ? 'acp' : record.runnerMode;
    if (!record.builtInPam || enabledRunners(this.cfg).includes(choice)) return;
    if (record.status === 'working' || record.status === 'starting' || l.runner.isBusy || l.waking) return;
    const to = resolveRunnerChoice(this.cfg);
    // No agent is on to move to: she stays, as a worker would.
    if (to === choice || !enabledRunners(this.cfg).includes(to)) return;
    await this.switchRunner(record.id, to);
  }

  /**
   * Changes the repos a worker reads, on the same chat, so the conversation
   * carries on. `primary` is its own repo (null for none, which only research
   * can do; left out to keep it) and `extra` the ones it reads beside it.
   *
   * Only before it has a branch: after that its worktree and PR are cut from
   * the primary, and the runner no longer opens the extras anyway. The runner
   * is rebuilt on the new folders, which also re-links the new primary's
   * skills and reads its MCP servers. The thread shows the change, and the
   * agent is told at the front of the next message.
   */
  async setRepos(agentId: string, req: { primary?: string | null; extra: string[] }): Promise<Agent> {
    const l = this.need(agentId);
    this.refuseIfClosing(l);
    const { record } = l;
    if (record.builtInPam) throw new HireError('Pam works at reception without a repo. Hire a worker to read one.');
    if (record.reviewingId) throw new HireError(`${record.name} is reviewing and reads the work under review only.`);
    if (record.helpingId) throw new HireError(`${record.name} is a helper and works in its lead's repo only.`);
    if (record.branch) {
      throw new HireError(`${record.name} has a branch in ${basename(record.repoPath ?? record.worktreePath)}. Mark it done or fire it before changing repos.`);
    }
    // Waiting on the user's answer is still mid-turn: rebuilding the runner would drop the turn.
    if (record.status === 'working' || record.status === 'starting' || l.runner.isBusy || l.pending.length || l.question) {
      throw new HireError(`${record.name} is busy. Stop the turn first, then change repos.`);
    }
    if (record.workPlan) {
      throw new HireError(`${record.name}'s plan is waiting for you, and it was written for ${basename(record.repoPath ?? '')}. Approve or decline it before changing repos.`);
    }

    const picked = req.primary?.trim() ? await this.checkRepo(req.primary.trim()) : null;
    const primary = req.primary === undefined ? record.repoPath : (picked?.path ?? null);
    if (!primary && record.kind !== 'research') {
      throw new HireError(`${record.name} needs a repo to work in. Pick another one rather than none.`);
    }
    if (record.personaRepo && basename(primary ?? '') !== record.personaRepo) {
      throw new HireError(`${record.name} is an agent from ${record.personaRepo}, so ${record.personaRepo} stays its repo.`);
    }
    const extra = this.extraReposFor({ extraRepos: req.extra }, primary);

    const newPrimary = primary !== record.repoPath;
    const before = record.extraRepos ?? [];
    if (!newPrimary && extra.length === before.length && extra.every((r, i) => r === before[i])) return this.view(l);
    // The base branch set for the repo in the picker, else the one git says is its default.
    const baseBranch = picked ? ((await listRepos(this.cfg)).find((r) => r.path === picked.path)?.baseBranch ?? picked.baseBranch) : null;
    if (picked && newPrimary) await this.rememberIfNew(picked, picked.baseBranch);

    // Kept, so the rebuilt runner resumes the same chat rather than a new one.
    this.refuseIfClosing(l);
    const chatId = l.runner.chatId ?? record.chatId;
    await l.runner.dispose().catch(() => {});
    this.clearPending(l);
    l.question = null;
    l.turnText = '';
    l.lastTool = null;
    // The old repo's servers stop; the rebuilt runner starts the new one's.
    if (newPrimary) await this.userMcp.release(agentId);

    record.repoPath = primary;
    // A new repo's work is cut from its own default branch, not the old one's.
    if (newPrimary) record.baseBranch = baseBranch;
    record.extraRepos = extra;
    record.chatId = chatId;
    this.repos.updateAgent(agentId, { repoPath: record.repoPath, baseBranch: record.baseBranch, extraRepos: extra, chatId });

    l.runner = this.makeRunner(record, chatId);
    this.wire(l);

    this.say(agentId, 'tool', reposLine(record));
    l.reposNote = reposNote(record);
    this.bus.emit({ type: 'agent.updated', agent: this.view(l) });
    return this.view(l);
  }

  private takeIdentityNote(l: LiveAgent): string {
    const [rule] = whoYouWorkFor();
    if (!rule || ((l.record.adopted || !!l.record.needsBrief) && !l.record.chatId)) return '';
    const { conversationId } = l.record;
    if (this.toldIdentity.get(conversationId) === rule) return '';
    this.toldIdentity.set(conversationId, rule);
    const messages = this.repos.listMessages(conversationId);
    const latest = messages.map((m) => m.role === 'brief' && m.text.includes(WORK_FOR)).lastIndexOf(true);
    const answered = messages.slice(latest + 1).some((m) => m.role === 'agent' || m.role === 'tool');
    if (latest >= 0 && messages[latest]!.text.includes(rule) && answered) return '';
    this.say(l.record.id, 'brief', rule);
    return `${rule}\n\n`;
  }

  /** The note about changed repos, once, for the message about to go to the agent. */
  private takeReposNote(l: LiveAgent): string {
    const note = l.reposNote;
    l.reposNote = null;
    return note ? `${note}\n\n` : '';
  }

  /** Why an edit was refused, once, for the message about to go to the agent. Dropped once it has a worktree, where it would no longer be true. */
  private takeWorktreeNote(l: LiveAgent): string {
    const note = l.worktreeNote;
    l.worktreeNote = null;
    return note && !l.record.branch ? `${note}\n\n` : '';
  }

  private takePamNote(l: LiveAgent): string {
    const note = l.pamNote;
    l.pamNote = null;
    return (note ? `${note}\n\n` : '') + this.pamBriefUpdate(l) + this.pamGoalsUpdate(l);
  }

  /**
   * PAM_FEEDBACK_RULE, once, for a chat of Pam's begun before it was in her
   * brief: a chat under way resumes, and is never briefed again. A new chat
   * gets the whole brief with the rule in it, so it is only marked told.
   */
  private pamBriefUpdate(l: LiveAgent): string {
    if (!l.record.builtInPam) return '';
    const chat = String(l.record.conversationId);
    if (this.repos.getMeta(PAM_FEEDBACK_RULE_KEY) === chat) return '';
    this.repos.setMeta(PAM_FEEDBACK_RULE_KEY, chat);
    return l.record.chatId ? `[Office note: your instructions gained this since your chat began:\n${PAM_FEEDBACK_RULE}]\n\n` : '';
  }

  /* ---------- bug report links (issue #607) ---------- */

  /** The bug reports this worker was given, in its brief or the user's messages, oldest first. */
  private reportLinksOf(l: LiveAgent): ReportLink[] {
    const given = this.repos.listMessages(l.record.conversationId).filter((m) => m.role === 'brief' || m.role === 'you');
    return findReportLinks(given.map((m) => m.text).join('\n'));
  }

  /** Report links in `text` the worker has not been given before. */
  private newReportLinks(l: LiveAgent, text: string): ReportLink[] {
    if (l.record.builtInPam) return [];
    const known = new Set(this.reportLinksOf(l).map((r) => r.id));
    return findReportLinks(text).filter((r) => !known.has(r.id));
  }

  /**
   * An issue report link pasted to Pam: she does not open it, she asks which
   * repo it is for and hires a worker there with the link, who opens it.
   */
  private async pamReportNote(text: string): Promise<string> {
    const links = findReportLinks(text);
    if (!links.length) return '';
    const repos = await listRepos(this.cfg);
    const choices = repos.map((r, i) => `(${String.fromCharCode(97 + i)}) ${r.name}: ${r.path}`).join('\n');
    const ask = repos.length
      ? `Unless the message already says which repo, ask which one with a QUESTION: line and these choices, one per line:\n${choices}`
      : 'No repos are on this Mac yet, so ask for the owner/repo to clone.';
    const password = 'A report may be locked with a password: the office asks for it on the report\'s card in this chat. Never ask for it in your reply, and never pass it on.';
    const ticket = 'If they want a ticket made from it rather than a fix, as QA usually does, call draft_ticket_from_report with the link instead: it shows a draft card here, which they file themselves. Never ask them for a repo for that.';
    return `\n\n[Office note: The user pasted ${links.length === 1 ? 'an issue report link' : `${links.length} issue report links`}. Do not open ${links.length === 1 ? 'it' : 'them'} yourself. ${ticket} To have it fixed: ${ask}\nThen call hire_worker with that repo and a task that keeps each link whole, with its #key: ${links.map((r) => r.url).join(' ')}. The worker opens the report. ${password}]`;
  }

  /** What a worker is told about reports it was just given: each one opened, locked, or why it could not be. */
  private async pickUpReports(l: LiveAgent, links: ReportLink[], where: 'ticket' | 'chat' | 'pam', ticket: string | null = null): Promise<string> {
    const parts: string[] = [];
    // Pam passes on what the user pasted to her, so the worker hears it as the user's.
    const said = where === 'pam' ? 'chat' : where;
    for (const link of links.slice(0, 3)) {
      try {
        const password = ticket === null ? null : ticketPassword(ticket, link);
        parts.push(reportBrief(password ? await this.unlockReport(link, password) : await this.bugReports.get(link), link, said));
        this.track('report_picked_up', l.record, { choice: where });
      } catch (err) {
        if (err instanceof PasswordError && !err.given) {
          l.reportLocked = true;
          parts.push(lockedBrief(link, said));
          continue;
        }
        parts.push(`The issue report ${link.url} could not be opened: ${(err as Error).message} Tell the user, and work from what the ${where === 'ticket' ? 'ticket' : 'message'} says.`);
      }
    }
    return parts.join('\n\n');
  }

  private async unlockReport(link: ReportLink, password: string): Promise<Report> {
    try {
      const report = await this.bugReports.unlock(link, password);
      this.bus.emit({ type: 'report.unlocked', url: link.url });
      return report;
    } catch (err) {
      if (err instanceof PasswordError) return this.bugReports.get(link);
      throw err;
    }
  }

  /** The web viewer's "Open in The Agent Office" brought a report here. */
  reportOpened(): void {
    this.track('report_opened_in_office', null);
  }

  /** The user filed the ticket on one of Pam's draft cards: the card keeps its key and link, and Pam hears so. */
  ticketFiled(messageId: number, filed: FiledReportTicket): void {
    const message = this.repos.getMessage(PAM_ID, messageId);
    if (!message?.ticket) return;
    const ticket = { ...message.ticket, filed };
    this.repos.setMessageTicket(PAM_ID, messageId, ticket);
    this.bus.emit({ type: 'agent.message', message: { ...message, ticket } });
    const pam = this.live.get(PAM_ID);
    if (pam) pam.pamNote = `[Office note: the user filed the ticket from your draft as ${filed.key}: ${filed.url}]`;
  }

  /** The user entered a locked report's password: each worker waiting on it hears so and carries on. */
  reportUnlocked(link: ReportLink): void {
    for (const l of this.live.values()) {
      if (!l.reportLocked || l.record.builtInPam || !this.reportLinksOf(l).some((r) => r.id === link.id)) continue;
      l.reportLocked = false;
      void this.promptWith(l, `[Office note: The user entered the password for the issue report ${link.url}. read_bug_report and replay_steps open it now: carry on with it. Never write the password anywhere.]`).catch(() => undefined);
    }
  }

  /**
   * After a replay: whether the tester's failing calls showed the bug again,
   * and once they had, whether the fix passed. A report without failing calls
   * gives no verdict here: only the worker can tell what its notes ask for.
   */
  private replayed(l: LiveAgent, result: Parameters<typeof reproduced>[0]): void {
    const shows = reproduced(result);
    if (shows === null) return;
    // A replay is the reproduce step's verdict, as a VERIFIED: line is (issue #574).
    const again = result.calls.filter((c) => c.again).map((c) => c.call);
    const verdict = { ok: shows, what: shows ? `The issue report's replay reproduced it: ${again.join('; ')} failed again` : "The issue report's replay did not reproduce it: its failing calls didn't fail." };
    // A Slack bug job's worker gives it at the end of its turn, where it rests or raises its hand; anyone else's first replay gives it now.
    if (this.reproducing(l)) l.replayVerdict = verdict;
    else if (!l.reportReplayed) this.onJob?.({ kind: 'verified', agentId: l.record.id, ...verdict });
    l.reportReplayed = true;
    if (shows) {
      l.reportReproduced = true;
      this.track('replay_reproduced', l.record, { choice: 'reproduced' });
    } else if (l.reportReproduced && fixPassed(result)) {
      this.track('replay_fix_passed', l.record);
    } else if (!l.reportReproduced) {
      this.track('replay_reproduced', l.record, { choice: 'not_reproduced' });
    }
  }

  /**
   * Leaves a handoff at the top of a switched worker's new chat, for the new
   * agent's first brief: the old agent's own, asked for on its old chat, or a
   * recap of that chat when it cannot answer.
   */
  private async writeHandoff(
    l: LiveAgent,
    h: { from: RunnerMode; to: RunnerMode; chatId: string; conversationId: number; blocked: string | null; record: Agent },
  ): Promise<void> {
    let why = h.blocked;
    let text: string | null = null;
    if (!why) {
      this.setStatus(l, 'starting', `Writing a handoff for ${runnerLabel(h.to)}`);
      this.bus.emit({ type: 'agent.updated', agent: this.view(l) });
      try {
        text = (await this.askHandoff(h.record, h.from, h.chatId, handoffPrompt(h.to))).trim() || null;
        if (!text) why = `${runnerLabel(h.from)} sent back an empty one`;
      } catch (err) {
        why = (err as Error).message;
        console.error(`[agents] ${l.record.name}'s handoff from ${h.from} failed:`, why);
      }
    }
    const note = text
      ? handoffNote(h.from, text)
      : recapNote(this.repos.listMessages(h.conversationId), h.from, l.record.name, why ?? 'it did not answer');
    if (note) this.say(l.record.id, 'brief', note);
  }

  /** Asks the old agent, read only and on its own chat, for the handoff. A seam for the tests. */
  private async askHandoff(record: Agent, mode: RunnerMode, chatId: string, prompt: string): Promise<string> {
    const session = await openSession(this.cfg, mode, {
      resume: { workdir: record.worktreePath, chatId },
      model: record.chosenModel,
      effort: record.effort,
      permission: 'ask',
      timeoutMs: HANDOFF_TIMEOUT_MS,
    });
    try {
      return await session.ask(prompt);
    } finally {
      // The folder is the worker's worktree, not a scratch folder.
      await session.close({ keepFolder: true });
    }
  }

  /** Changes what a worker wears. Anything not in the patch stays as it was. */
  updateLook(agentId: string, patch: Partial<WorkerLook>): Agent {
    const l = this.need(agentId);
    for (const [key, value] of Object.entries(patch)) {
      const choices = LOOK_CHOICES[key as keyof WorkerLook] as ReadonlyArray<{ value: string }> | undefined;
      if (!choices) throw new HireError(`"${key}" is not part of a worker's look.`);
      if (!choices.some((c) => c.value === value)) throw new HireError(`"${String(value)}" is not a ${key} choice.`);
    }
    l.record.look = cleanLook({ ...l.record.look, ...patch });
    this.repos.updateAgent(agentId, { look: l.record.look });
    const agent = this.view(l);
    this.bus.emit({ type: 'agent.updated', agent });
    return agent;
  }

  /** What a new hire starts as: the hire's own choices, then its agent's defaults from Settings. */
  private setupFor(req: Partial<WorkerSetup>, persona?: WorkerSetup, mode: RunnerMode = resolveRunnerMode(this.cfg)): WorkerSetup {
    const d = persona ?? { permission: this.cfg.agents.permission, ...runnerDefault(this.cfg, mode) };
    return checkSetup(this.fillSetup({
      permission: req.permission ?? d.permission ?? 'standard',
      model: req.model ?? d.model,
      effort: req.effort ?? d.effort,
    }, mode), this.menuFor(mode).efforts);
  }

  fillSetup<T extends RunnerSetup>(setup: T, mode: RunnerMode, menu: ModelMenu | null = this.knownMenu(mode)): T {
    const d = runnerDefault(this.cfg, mode);
    const filled = { model: setup.model ?? d.model, effort: setup.effort ?? d.effort };
    return { ...setup, ...(menu ? concreteSetup(filled, menu) : filled) };
  }

  /** An agent's models and efforts: its own once a check has asked, else Claude Code's. */
  menuFor(mode: RunnerMode): ModelMenu {
    const id: RunnerChoice = mode === 'print' ? 'acp' : mode;
    return this.menus.get(id) ?? (id === resolveRunnerChoice(this.cfg) ? this.modelMenu : CLAUDE_MODEL_MENU);
  }

  private planMenu(l: LiveAgent): ModelMenu | null {
    return this.knownMenu(l.record.runnerMode) ?? l.runner.menu;
  }

  private effortsFor(l: LiveAgent): SetupChoice[] {
    return [...this.modelMenu.efforts, ...(this.planMenu(l)?.efforts ?? [])];
  }

  private knownMenu(mode: RunnerMode): ModelMenu | null {
    const id: RunnerChoice = mode === 'print' ? 'acp' : mode;
    return this.menus.get(id) ?? (id === 'claude' || id === 'acp' ? CLAUDE_MODEL_MENU : null);
  }

  /**
   * Cancels the turn in flight. The process and the session live on, so the
   * next message carries the same conversation rather than starting over.
   */
  async stop(agentId: string): Promise<void> {
    const l = this.need(agentId);
    // Some runners end the turn before cancel() returns.
    l.cancelling = true;
    try {
      await l.runner.cancel();
    } finally {
      l.cancelling = false;
    }
    if (l.pending.length) {
      this.clearPending(l);
      this.bus.emit({ type: 'agent.permission', agentId, request: l.pending[0] ?? null });
    }
    this.clearSuggestions(l);
    this.rest(l, 'Stopped. Tell me what to do next.');
    this.track('worker_stopped', l.record, { error: 'cancelled' });
    this.keepHandUp(l);
  }

  /**
   * Send now, under a message typed mid-turn. A runner that can be steered
   * reads it in the turn in flight. Any other turn is stopped, as Stop does,
   * and it starts the next one alone. It goes into the chat once it is sent;
   * the rest wait in line for the turn after. One at a
   * time: a second click waits for the first to be done, and finds the worker
   * as that left it.
   */
  async sendQueuedNow(agentId: string, messageId: number): Promise<void> {
    const l = this.need(agentId);
    const run = (l.sendingNow ?? Promise.resolve()).then(() => this.sendOneNow(agentId, messageId));
    l.sendingNow = run.catch(() => undefined);
    return run;
  }

  /** Remove, beside Send now: the message leaves the line unsent, and never goes into the chat. */
  removeQueued(agentId: string, messageId: number): void {
    const l = this.need(agentId);
    const at = l.queued.findIndex((m) => m.waiting?.id === messageId);
    if (at < 0) throw new Error(`That message is not waiting for ${l.record.name}.`);
    l.queued.splice(at, 1);
    this.bus.emit({ type: 'agent.updated', agent: this.view(l) });
  }

  private async sendOneNow(agentId: string, messageId: number): Promise<void> {
    const l = this.need(agentId);
    if (!l.runner.isBusy) throw new Error(`${l.record.name} is not in the middle of a turn.`);
    const from = l.record.conversationId;
    const at = l.queued.findIndex((m) => m.waiting?.id === messageId);
    if (at < 0) throw new Error(`That message is not waiting for ${l.record.name}.`);
    const next = l.record.status === 'fixing_findings' ? 'fixing_findings' : 'working';
    const ahead = l.queued.slice(0, at);
    const picked = l.queued.splice(at, 1)[0]!;
    // Back where it was: behind those that were ahead of it and are still waiting, which leave from the front.
    // Not into another conversation's line, if the worker has moved since.
    const putBack = () => {
      if (l.record.conversationId !== from) return;
      l.queued.splice(l.queued.filter((m) => ahead.includes(m)).length, 0, picked);
      this.bus.emit({ type: 'agent.updated', agent: this.view(l) });
    };
    this.bus.emit({ type: 'agent.updated', agent: this.view(l) });

    if (l.runner.canSteer) {
      let taken: boolean;
      try {
        taken = await l.runner.steer(picked.text, picked.files);
      } catch (err) {
        putBack();
        throw err;
      }
      if (taken) {
        this.delivered(l, picked, from);
        l.turnChannels = [...(l.turnChannels ?? []), ...(picked.channels ?? [])];
        return;
      }
      // The turn ended before it could join it. Another in line may have
      // started the next turn; if not, with it out of line, nothing did, and it
      // starts the next turn, as it would have.
      if (l.runner.isBusy) {
        putBack();
        return;
      }
    } else {
      // The turn Stop ends would start the next message in line, and a message
      // typed while it stops could start one of its own. Both wait instead, for
      // the turn after this one.
      l.holdingQueue = true;
      try {
        await this.stop(agentId);
      } catch (err) {
        putBack();
        throw err;
      } finally {
        l.holdingQueue = false;
      }
      // Moved to another conversation while it stopped: that dropped the line, this one with it.
      if (this.live.get(agentId) !== l || l.record.conversationId !== from) return;
    }
    l.turnText = '';
    try {
      await this.startTurn(l, this.takeWorktreeNote(l) + picked.text, picked.files, picked.channels);
    } catch (err) {
      putBack();
      throw err;
    }
    this.delivered(l, picked, from);
    this.setStatus(l, next, 'Picking up your note');
  }

  /**
   * Stop now, for automation: kills the worker's CLI and everything under it
   * while that pid is still the worker's (its command line is checked just
   * before, so a recycled pid is never signalled), then cancels the turn and
   * parks it. It stays at its desk, and nothing it left behind is committed
   * or pushed by the office while the repo is stopped.
   */
  async stopNow(agentId: string): Promise<void> {
    const l = this.live.get(agentId);
    if (!l) return;
    const probe = await l.runner.probe().catch(() => ({ pid: null }));
    const command = probe.pid ? await commandOf(probe.pid) : null;
    // The CLI exiting on this SIGTERM is the stop, not an error; stop() clears it.
    l.cancelling = true;
    if (probe.pid && command) await killTree(probe.pid, 'SIGTERM', command).catch(() => undefined);
    await this.stop(agentId).catch(() => undefined);
    this.setStatus(l, 'idle', 'Stopped: automation for this repo was stopped.');
  }

  /**
   * A PR the office opened for a worker's verified commit: linked like one the
   * worker opened itself, and watched, so CI failures come back to it.
   */
  linkPr(agentId: string, prUrl: string): void {
    const l = this.live.get(agentId);
    if (!l) return;
    l.record.prUrl = prUrl;
    l.record.prOwned = true;
    l.prCheckError = null;
    this.repos.updateAgent(agentId, { prUrl, prOwned: true });
    this.setReviewStopped(l, false);
    this.track('pr_opened', l.record);
    this.followPr(l, prUrl);
    this.setStatus(l, 'review', 'PR ready for review');
  }

  /** Whether any worker at a desk is on this ticket. */
  hasWorkerOn(ticketKey: string): boolean {
    return [...this.live.values()].some((l) => l.record.ticketKey === ticketKey);
  }

  /**
   * Check status, on a worker that has gone quiet: whether its CLI is still
   * there, whether it answers, and what it has running. Only ever a report.
   * Nothing here cancels, prompts, restarts or fails the worker, because a
   * check that times out is not proof of anything: the CLI may just be busy.
   * Stop and retry is the separate way to act on what it finds.
   */
  async checkStatus(agentId: string): Promise<StatusCheck> {
    const l = this.need(agentId);
    const { name, status } = l.record;
    if (!isMidTurn(status)) {
      return { verdict: 'idle', text: `${name} is not in the middle of anything.` };
    }
    const runner = runnerLabel(l.record.runnerMode);

    let probe;
    try {
      probe = await l.runner.probe();
    } catch (err) {
      // Permission denied and the like say nothing about the CLI itself.
      return { verdict: 'unknown', text: `Status could not be confirmed: the office could not check on ${name}'s CLI (${(err as Error).message}).` };
    }
    if (probe.alive === false) {
      return { verdict: 'exited', text: `${name}'s CLI has exited unexpectedly. Stop and retry picks the conversation back up.` };
    }
    if (probe.alive === null) {
      return status === 'starting'
        ? { verdict: 'unsupported', text: `Status could not be confirmed: ${name} is still getting set up and has not started its CLI yet.` }
        : { verdict: 'unsupported', text: `Status could not be confirmed: ${runner} gives the office no way to check on ${name}.` };
    }
    if (probe.answering === 'no_answer') {
      return { verdict: 'no_answer', text: `${name}'s CLI is running but didn't answer the check. It may still be busy.` };
    }

    const helpers = l.runner.backgroundAgents.filter(helperRunning);
    if (helpers.length) {
      const which = `${helpers.length === 1 ? 'a background agent' : `${helpers.length} background agents`}: ${helpers.map((h) => h.name).join('; ')}`;
      return {
        verdict: 'helpers_running',
        text: l.runner.waitingOnAgents
          ? `Background agents are running. ${name} is waiting on ${which}.`
          : `Background agents are running. ${name} started ${which}.`,
      };
    }
    if (probe.answering === null) {
      return { verdict: 'unsupported', text: `${name}'s CLI is running, but ${runner} cannot be asked whether it is responding, so status could not be confirmed.` };
    }
    const running = probe.pid ? await this.listCommands(probe.pid, CLI_SHAPES[l.runner.mode]).catch(() => []) : [];
    return {
      verdict: 'responding',
      text: running.length
        ? `The process is responding; progress isn't confirmed. ${running.map(describeCommand).join('. ')}.`
        : `The process is responding; progress isn't confirmed.`,
    };
  }

  /**
   * Stop and retry, once the user has confirmed it: ends the turn named by `runId`,
   * the CLI and anything it was running in the background with it, and picks
   * the same conversation back up. Does nothing for a turn that has already
   * ended or been replaced, or that a first request is already retrying, so
   * a second click or a late request cannot interrupt the run after it.
   */
  async stopAndRetry(agentId: string, runId: string): Promise<{ retried: boolean }> {
    const l = this.need(agentId);
    if (l.retiring || !l.run || l.run.id !== runId || !isMidTurn(l.record.status)) return { retried: false };
    // Claimed before anything is awaited, so a request alongside finds it gone.
    // Until the retry's prompt is in there is no run to stop, and the old
    // runner's own end, an error or a turn end, is not the worker's.
    const old = l.runner;
    l.retiring = old;
    l.run = null;
    this.publishStatus(l);
    this.clearStuck(l);
    // A fixer goes back to fixing, so its turn end still asks for the re-check.
    if (l.record.status === 'fixing_findings') l.restartedFixing = true;
    try {
      // Its agents and commands too: the CLI is not their process group's
      // leader, so disposing of it alone would leave them writing to the
      // worktree. Only while the pid still runs the CLI's command line.
      const probe = await old.probe().catch(() => ({ pid: null }));
      const command = probe.pid ? await commandOf(probe.pid) : null;
      if (probe.pid && command) await killTree(probe.pid, 'SIGTERM', command).catch(() => undefined);
      await this.resume(agentId);
    } finally {
      l.retiring = null;
      // resume() leaves a worker that would not start in error, with no run.
      if (isMidTurn(l.record.status) && !l.run) {
        l.run = { id: randomUUID(), startedAt: new Date().toISOString() };
        this.publishStatus(l);
      }
    }
    return { retried: true };
  }

  /** Rebuilds the runner on the stored chat id after a crash or a restart. */
  async resume(agentId: string): Promise<void> {
    const l = this.need(agentId);
    this.refuseIfClosing(l);
    if (l.handoff) await l.handoff;
    await this.settled(l);
    this.refuseIfClosing(l);
    // Decided before start(), which populates the chat id.
    const fresh = (l.record.adopted || !!l.record.needsBrief) && !l.record.chatId;
    const interrupted = !l.runner.isStarted || l.record.status === 'error';
    // Back to its reviewer's findings, so the end of the turn still asks for the re-check.
    const fixing = !!l.record.reviewerId &&
      ((l.record.status === 'error' && !!l.failedFixing) || !!l.restartedFixing);
    const replyTo = l.replyTo ?? undefined;
    await l.runner.dispose().catch(() => {});

    this.attachRunner(l, l.record.chatId);
    l.record.lastError = null;
    l.record.errorType = null;
    l.record.errorAction = null;
    this.clearPending(l);
    l.question = null;
    l.turnText = '';
    this.wire(l);

    try {
      await l.runner.start();
      if (fixing) this.setStatus(l, 'fixing_findings', 'Fixing review findings');
      // A reviewer is never just working, as promptWith() has it too.
      else if (l.record.reviewingId) this.setStatus(l, 'reviewing', 'Picking the review back up');
      else this.setStatus(l, 'working', 'Picking up where I left off');
      // Only now: if start() failed, a Retry still has to go back to fixing.
      l.restartedFixing = false;
      const prompt = fresh
        ? this.briefFor(l.record, await this.resumePrompt(l, true, interrupted))
        : await this.resumePrompt(l, false, interrupted);
      const identity = fresh ? '' : this.takeIdentityNote(l);
      // Only a fresh one is a brief. The nudge is a line long, and it is how
      // the chat says why the worker started again.
      this.say(l.record.id, fresh ? 'brief' : 'you', prompt);
      await this.startTurn(l, identity + prompt, [], [], replyTo);
      this.bus.emit({ type: 'agent.updated', agent: this.view(l) });
      this.track('resume', l.record, { result: 'success' });
    } catch (err) {
      this.fail(l, (err as Error).message, 'resume');
    }
  }

  /**
   * Picks back up the workers a restart cut off mid-turn, and the ones that
   * crashed in a way a fresh process can get past. One at a time, and only
   * while there are desks free, so a big office does not stampede the CLI.
   */
  async resumeCrashed(): Promise<void> {
    const ids = [...new Set([...this.interrupted, ...this.repos.listRetryableErroredAgents()])];
    this.interrupted = [];
    if (!this.cfg.agents.resumeOnStart) return;
    const resumed: Agent[] = [];
    for (const id of ids) {
      if (this.closing || !this.deskFree()) break;
      const l = this.live.get(id);
      if (!l || l.record.builtInPam) continue;
      if (this.automation && !this.automation.mayResume(l.record)) continue;
      // A plan with no worktree is not carried on: an automatic job starts it
      // again, and any other waits for Start work.
      if (l.record.workPlan && !l.record.branch) {
        if (this.autoStarts(l)) await this.startWork(id).catch((err: Error) => this.fail(l, err.message));
        continue;
      }
      console.log(`[agents] resuming ${l.record.name} (${l.record.ticketKey}) after the restart`);
      await this.resume(id);
      // resume() leaves one that would not start in `error`, with its own toast.
      if (l.record.status !== 'error') resumed.push(l.record);
    }
    const [only] = resumed;
    if (resumed.length === 1 && only) this.bus.toast(`Picked ${only.name} back up where they left off.`, 'info', only.id);
    else if (resumed.length) this.bus.toast(`Picked ${resumed.length} workers back up where they left off.`, 'info');
  }

  /**
   * An agent resuming its own chat only needs a nudge. A worker that has never
   * been briefed, or was just switched to another agent, gets the full ticket
   * plus whatever is already in the worktree.
   *
   * `fresh` has to be decided before the session is started: starting it emits
   * a chat id, so by the time this runs the record can no longer tell us
   * whether there was a conversation to resume.
   */
  private async resumePrompt(l: LiveAgent, fresh: boolean, interrupted = true): Promise<string> {
    if (!fresh && l.record.reviewingId) {
      return 'You were interrupted in the middle of your review. Look over the changes again, do not edit them, then finish the review with one call to the office `send_findings` tool, with the full requirements checklist.';
    }
    // Read only, as makeRunner() has it, so there is no worktree to re-read (#718).
    if (!fresh && l.record.repoPath && !l.record.branch) {
      return interrupted ? `You were interrupted. Pick up where you left off. ${noWorktreeYet(l.record)}` : `Carry on. ${noWorktreeYet(l.record)}`;
    }
    if (!fresh) {
      return interrupted
        ? 'You were interrupted. Re-read your worktree to see where you got to, then carry on with the work order.'
        : 'Carry on with the work order.';
    }

    const { worktreePath, baseBranch, branch } = l.record;
    // What the agent before it left, when this worker was switched.
    const handoff = findHandoff(this.repos.listMessages(l.record.conversationId));
    if (!branch || !baseBranch) {
      // A repo-less researcher has no diff and no ticket to re-read.
      const carryOn = `Carry on with ${displayKey(l.record.ticketKey)}: ${l.record.ticketSummary}\n\nYour notes are in ${worktreePath}.`;
      return handoff ? `${carryOn}\n\nAnother coding agent worked on this before you. You do not have its conversation, but here is what it left you.\n\n${handoff}` : carryOn;
    }

    let changed: string;
    try {
      changed = await diffStatAgainstBase(worktreePath, baseBranch);
    } catch {
      changed = 'Could not read the diff; run `git status` yourself before you start.';
    }

    const note = [
      l.record.adopted
        ? 'This work was started before you arrived, by hand rather than by an agent.'
        : handoff
          ? `This work was started before you arrived, by another coding agent. You do not have its conversation, but here is what it left you.\n\n${handoff}\n`
          : 'This work was started before you arrived, by another coding agent. You do not have its conversation.',
      'The worktree already exists and may hold uncommitted changes.',
      '',
      changed,
      '',
      'Read those files and `git log ' + baseBranch + '..' + branch + '` before you touch anything,',
      'then continue the work order. Do not revert or rewrite existing work unless it is wrong.',
    ].join('\n');

    try {
      const target = this.sources.resolve(l.record.ticketKey);
      const detail = await target.source.get(target.key);
      return target.source.brief(detail, {
        branch,
        baseBranch,
        worktreePath,
        repoPath: l.record.repoPath ?? worktreePath,
        note,
      });
    } catch {
      // 8090 unreachable: the worktree contents are still enough to carry on.
      return `You are picking up ${displayKey(l.record.ticketKey)}: ${l.record.ticketSummary}\n\nWorktree: ${worktreePath}\n\n${note}`;
    }
  }

  /**
   * Mark done: write the PR link and a summary back to 8090, award the XP,
   * then free the desk. The worktree only goes away once its branch is pushed.
   */
  async markDone(agentId: string): Promise<void> {
    const l = this.need(agentId);
    if (l.record.builtInPam) throw new HireError('Pam stays at reception and delegates work instead of being marked done.');
    if (l.closing) throw new HireError(`${l.record.name} is already being marked done.`);
    l.closing = true;
    this.bus.emit({ type: 'agent.updated', agent: this.view(l) });
    const { ticketKey, ticketSummary, prUrl } = l.record;

    const summary = this.lastAgentMessage(agentId);
    let trackerError: string | null = null;
    // Only a work order has somewhere in 8090 to move to.
    if (l.record.kind === 'ticket') {
      this.say(agentId, 'tool', `Moving ${displayKey(ticketKey)} to review in the tracker`);
      try {
        const target = this.sources.resolve(ticketKey);
        await target.source.markDone(target.key, {
          prUrl,
          summary: summary ? `The Agent Office: ${l.record.name} finished this.\n\n${summary}` : null,
        });
      } catch (err) {
        trackerError = (err as Error).message;
        this.say(agentId, 'tool', `Could not move ${displayKey(ticketKey)} in the tracker: ${trackerError}`);
      }
    }

    this.game.onDone({
      ticketKey,
      title: ticketSummary,
      points: 0, // filled in by Game from the XP table
      prUrl,
      doneAt: new Date().toISOString(),
    });
    this.track('work_completed', l.record, { result: 'done', hasPr: Boolean(prUrl) });

    this.setStatus(l, 'done', 'Posting a win');
    if (trackerError) {
      this.bus.toast(`${l.record.name} is done, but ${displayKey(ticketKey)} could not be moved in the tracker: ${trackerError}`, 'error', agentId, 'ticket_move');
    } else {
      this.bus.toast(
        l.record.kind === 'ticket' ? `${displayKey(ticketKey)} is in Review. Nice.` : `${l.record.name} finished that one. Nice.`,
        'done',
        agentId,
      );
    }

    this.stopPrWatch(l.record);
    this.stopStall(l);
    this.say(agentId, 'tool', `Stopping ${l.record.name}`);
    await l.runner.dispose().catch(() => {});
    await this.endHelpersOf(l);
    this.repos.updateAgent(agentId, { status: 'done', endedAt: new Date().toISOString() });

    const { repoPath, branch, worktreePath } = l.record;
    try {
      if (!repoPath || !branch) {
        // A researcher's notes are the deliverable, so they stay put.
        this.say(agentId, 'tool', `Keeping the notes in ${worktreePath}`);
        this.bus.toast(`${l.record.name}'s notes are in ${worktreePath}.`, 'info', agentId);
      } else if (l.record.adopted) {
        // Agent Office did not create this worktree, so it is not ours to delete.
        console.log(`[agents] done ${ticketKey}: kept ${worktreePath}, adopted`);
        this.say(agentId, 'tool', `Keeping ${worktreePath}, which you set up`);
        this.bus.toast(`Left ${worktreePath} in place — you set that one up.`, 'info', agentId);
      } else {
        this.say(agentId, 'tool', `Checking ${branch} is pushed`);
        if (await isBranchPushed(worktreePath, branch, l.record)) {
          this.say(agentId, 'tool', `Removing ${worktreePath}`);
          await this.removeWorkerTree('done', l.record, agentId);
        } else {
          console.log(`[agents] done ${ticketKey}: kept ${worktreePath}, ${branch} has unpushed commits`);
          this.say(agentId, 'tool', `Keeping ${worktreePath}: ${branch} has unpushed commits`);
          this.bus.toast(
            `${l.record.branch} has unpushed commits, so ${l.record.name}'s worktree stays put.`,
            'info',
            agentId,
          );
        }
      }
    } catch (err) {
      this.say(agentId, 'tool', `Could not clean up ${worktreePath}: ${(err as Error).message}`);
    }

    this.say(agentId, 'tool', 'Freeing the desk');
    await this.userMcp.release(agentId).catch((err: Error) => {
      console.log(`[agents] done ${ticketKey}: could not release its MCP servers, ${err.message}`);
    });
    this.live.delete(agentId);
    this.repos.deleteReviewThreads(agentId);
    this.automation?.onWorkerLeft(agentId, 'done');
    this.goals.onWorkerLeft(l.record);
    this.bus.emit({ type: 'agent.removed', agentId });
    const reviewed = l.record.reviewingId ? this.live.get(l.record.reviewingId) : undefined;
    if (reviewed?.record.reviewerId === agentId) this.reviewerLeft(reviewed, 'Review ended');
    await this.endReviewOf(l);
    const finished =this.repos.getAgent(agentId);
    if (finished) this.bus.emit({ type: 'agent.ended', agent: this.remembered(finished) });
    this.game.publish();
    void this.drainQueue();
  }

  private refuseIfClosing(l: LiveAgent): void {
    if (l.closing) throw new HireError(closingText(l));
  }

  private lastAgentMessage(agentId: string): string | null {
    const l = this.live.get(agentId);
    if (!l) return null;
    const messages = this.repos.listMessages(l.record.conversationId).filter((m) => m.role === 'agent');
    return messages.at(-1)?.text ?? null;
  }

  /** Removes a worker's pushed worktree, saying why when it stays. True once it is gone. */
  private async removeWorkerTree(why: 'fire' | 'done', record: Agent, agentId: string): Promise<boolean> {
    const { repoPath, worktreePath, branch, baseBranch, prUrl, ticketKey } = record;
    try {
      await removeWorktree({ repoPath: repoPath!, worktreePath, branch: branch!, baseBranch, prUrl });
      console.log(`[agents] ${why} ${ticketKey}: removed ${worktreePath}`);
      return true;
    } catch (err) {
      console.log(`[agents] ${why} ${ticketKey}: kept ${worktreePath}, ${(err as Error).message}`);
      if (why === 'done') this.say(agentId, 'tool', `Keeping ${worktreePath}: ${(err as Error).message}`);
      this.bus.toast(`Left ${worktreePath} in place: ${(err as Error).message}`, 'info', agentId);
      return false;
    }
  }

  private async drainQueue(): Promise<void> {
    while (!this.closing && this.hireQueue.length && this.runningCount() < this.cfg.agents.maxConcurrent) {
      const next = this.hireQueue.shift();
      if (!next) break;
      this.bus.emit({ type: 'queue.update', queue: this.queueView() });
      const { onHired, fromPam, goalId, stillWanted, onDropped, ...req } = next;
      // Its goal was paused, cancelled or changed while it waited: nobody is seated for it.
      if (stillWanted && !stillWanted()) {
        onDropped?.(null);
        continue;
      }
      // Tracked, as a hire from the queue is not in the hire line a closing office waits for.
      const seating = this.doHire(req, { ...(fromPam ? { fromPam } : {}), ...(goalId != null ? { goalId, stillWanted } : {}) })
        .then(async (hired) => void (await onHired?.(hired)));
      this.queueHires.add(seating);
      try {
        await seating;
      } catch (err) {
        // Its goal stopped wanting it as it was seated, so nobody was started: it is dropped, not failed.
        if (err instanceof HireError && err.reason === 'withdrawn') {
          onDropped?.(null);
          continue;
        }
        this.bus.toast(`Could not start ${next.ticketKey ? displayKey(next.ticketKey) : 'that job'}: ${(err as Error).message}`, 'error', null, 'ticket_start');
        onDropped?.((err as Error).message);
      } finally {
        this.queueHires.delete(seating);
      }
    }
  }

  /** Drops a goal's hires waiting at the door, as it is paused, cancelled or changed (issue #72). Each hears it through onDropped. */
  private unqueueGoal(goalId: number): void {
    const dropped = this.hireQueue.filter((q) => q.goalId === goalId);
    if (!dropped.length) return;
    this.hireQueue.splice(0, this.hireQueue.length, ...this.hireQueue.filter((q) => q.goalId !== goalId));
    this.bus.emit({ type: 'queue.update', queue: this.queueView() });
    for (const q of dropped) q.onDropped?.(null);
  }

  /**
   * Opens the agent's worktree in Cursor, VS Code or a JetBrains IDE.
   *
   * This is what the worker panel's button does instead of showing a terminal:
   * the raw stream is a poor substitute for the editor the agent is working in.
   */
  async openInEditor(agentId: string, editor: Editor): Promise<{ command: string; path: string }> {
    const l = this.need(agentId);
    const path = l.record.worktreePath;

    // The path comes from SQLite, so re-check it against config before handing
    // it to a launcher.
    if (!isInside(this.cfg.worktrees.root, path)) {
      throw new Error(`${path} is outside the configured worktree root; refusing to open it.`);
    }
    if (!existsSync(path)) {
      throw new Error(`${path} is gone. The worktree may have been cleaned up already.`);
    }

    const launched = await launchEditor(editor, this.cfg.editors[editor], path);

    this.bus.toast(`Opened ${displayKey(l.record.ticketKey)} in ${EDITOR_NAMES[editor]}.`, 'info', agentId);
    this.track('ide_opened', l.record, { choice: editor });
    return { command: launched.command, path };
  }

  streamLog(agentId: string): string[] {
    this.need(agentId);
    return this.repos.listStream(agentId);
  }

  /** Checks the default agent for new hires, for the lights and the model menu. */
  async checkAgentCli(): Promise<CliCheck> {
    return this.checkRunner(resolveRunnerChoice(this.cfg));
  }

  /**
   * Checks one coding agent is installed and signed in. Only an agent that is
   * on is asked for its models, for its dropdowns in Settings: Copilot,
   * Codex and Cursor have to open a session for that.
   */
  async checkRunner(mode: RunnerChoice): Promise<CliCheck> {
    const isDefault = mode === resolveRunnerChoice(this.cfg);
    const withMenu = isDefault || enabledRunners(this.cfg).includes(mode);
    const check = this.inspectAgentCli(mode, withMenu);
    this.cliChecks.set(mode, check);
    const result = await check;
    const version = versionOf(result.version);
    if (version) this.cliVersions.set(mode, version);
    if (isDefault) this.modelMenu = result.modelMenu;
    if (result.ok && result.hasMenu) this.menus.set(mode, result.modelMenu);
    this.onCliChecked?.(mode, result);
    return result;
  }

  /** Checks all four agents at once, for Settings. */
  async checkAllRunners(): Promise<Record<RunnerChoice, CliCheck>> {
    const results = await Promise.all(RUNNER_CHOICES.map(async (mode) => [mode, await this.checkRunner(mode)] as const));
    return Object.fromEntries(results) as Record<RunnerChoice, CliCheck>;
  }

  /** Refuses an agent the user turned off in Settings. */
  private ensureRunnerEnabled(mode: RunnerMode): void {
    const choice: RunnerChoice = mode === 'print' ? 'acp' : mode;
    if (!enabledRunners(this.cfg).includes(choice)) {
      throw new HireError(`${runnerLabel(choice)} is turned off. Turn it on in Settings → Coding agents, or pick another agent.`);
    }
  }

  private async ensureCliReady(mode: RunnerMode = resolveRunnerMode(this.cfg)): Promise<void> {
    const choice: RunnerChoice = mode === 'print' ? 'acp' : mode;
    const pending = this.cliChecks.get(choice);
    if (!pending) return;
    let cli = await pending;
    if (!cli.ok) cli = await this.checkRunner(choice);
    if (!cli.ok) throw new HireError(cli.error ?? `${runnerLabel(choice)} is not available.`);
  }

  private async inspectAgentCli(mode: RunnerChoice, withMenu: boolean): Promise<CliCheck> {
    const [cli, ...args] =
      mode === 'claude' ? [process.execPath, CLAUDE_ACP, '--cli'] :
      mode === 'copilot' ? [process.execPath, COPILOT_CLI] :
      mode === 'codex' ? [process.execPath, CODEX_ACP] :
      ['agent'];
    try {
      const { stdout } = await run(cli!, [...args, '--version'], { timeoutMs: 15_000 });
      const version = stdout.trim().split('\n')[0] ?? null;
      if (mode === 'claude') {
        const loggedIn = await run(process.execPath, [CLAUDE_ACP, '--cli', 'auth', 'status'], { timeoutMs: 15_000 }).then(
          (status) => (JSON.parse(status.stdout) as { loggedIn?: boolean }).loggedIn === true,
          () => false,
        );
        if (!loggedIn) {
          return { ok: false, version, error: signInHint(mode), modelMenu: CLAUDE_MODEL_MENU };
        }
      }
      if (mode === 'codex') {
        const loggedIn = await run(process.execPath, [CODEX_ACP, 'cli', 'login', 'status'], { timeoutMs: 15_000 }).then(
          () => true,
          () => false,
        );
        if (!loggedIn) {
          return { ok: false, version, error: signInHint(mode), modelMenu: CLAUDE_MODEL_MENU };
        }
      }
      // Claude Code's list is the office's own; its session only names them and says what Default comes to, and missing that is no failure.
      // Cursor that cannot say its models keeps Claude Code's list, as before it was asked, unless it failed because it is not signed in: `agent --version` works without a login.
      let cursorSignedOut = false;
      const modelMenu =
        !withMenu ? CLAUDE_MODEL_MENU :
        mode === 'claude' ? await this.askModelMenu(mode).then((own) => namedModels(CLAUDE_MODEL_MENU, own), () => CLAUDE_MODEL_MENU) :
        mode === 'acp' ? await this.askModelMenu(mode).then((own) => (own.models.length ? own : CLAUDE_MODEL_MENU), (err: Error) => {
          cursorSignedOut = classifyRunnerError(mode, err.message).type === 'auth';
          return CLAUDE_MODEL_MENU;
        }) :
        await this.askModelMenu(mode);
      if (cursorSignedOut) return { ok: false, version, error: signInHint(mode), modelMenu: CLAUDE_MODEL_MENU };
      return { ok: true, version, error: null, modelMenu, hasMenu: withMenu };
    } catch (err) {
      return { ok: false, version: null, error: explainRunnerError(mode, (err as Error).message), modelMenu: CLAUDE_MODEL_MENU };
    }
  }

  private async askModelMenu(mode: RunnerChoice): Promise<ModelMenu> {
    const dir = mkdtempSync(join(tmpdir(), 'agent-office-models-'));
    const opts = { worktreePath: dir };
    const agent = mode === 'claude' ? claudeAgent(opts) : mode === 'copilot' ? copilotAgent(opts) : mode === 'codex' ? codexAgent(opts) : cursorAgent(opts);
    const runner = new AcpRunner(opts, agent);
    try {
      await runner.start();
      return runner.modelMenu();
    } catch (err) {
      throw new Error(`${runnerLabel(mode)} could not open a session: ${(err as Error).message}`);
    } finally {
      await runner.dispose().catch(() => {});
      rmSync(dir, { recursive: true, force: true });
    }
  }

  async shutdown(): Promise<void> {
    this.closing = true;
    // Hires under way finish first, while this account's database is still the one open,
    // so nothing of theirs is written into the next account's; no new one starts.
    await this.goals.stop();
    await Promise.all([this.hiring, ...this.queueHires]);
    this.stopPrWatcher();
    await Promise.all(
      [...this.live.values()].map(async (l) => {
        this.flushStream(l);
        this.clearPending(l);
        await l.runner.dispose().catch(() => {});
      }),
    );
    await this.userMcp.closeAll();
    this.live.clear();
    this.toolkit.reset();
  }

  /** Drops the old account's live workers and restores the newly selected account. */
  async switchAccount(): Promise<void> {
    await this.shutdown();
    this.restoreAccount();
  }

  restoreAccount(): void {
    this.hireQueue.length = 0;
    this.grants = this.repos.listGrants();
    // This account's Toolkit, read afresh, for its own database.
    this.toolkit.reset();
    this.closing = false;
    this.restoreFromDb();
  }

  private need(agentId: string): LiveAgent {
    const l = this.live.get(agentId);
    if (!l) throw this.notSeated(agentId);
    return l;
  }

  /** Why a worker isn't at a desk, in words the panel can show: switching accounts, gone by name, or an id never seen. */
  private notSeated(agentId: string): HireError {
    if (this.closing) return new HireError('The office is still opening your account. Try again in a moment.', 'not_found');
    const gone = this.repos.getAgent(agentId);
    if (gone) return new HireError(`${gone.name} has left the office.`, 'not_found');
    return new HireError(`No agent ${agentId} is at a desk.`, 'not_found');
  }

  /**
   * Handles PR watcher events. A worker whose PR is watched is at a desk, and
   * is sent the problems to fix.
   */
  private async handlePrEvent(event: PrEvent | PrClosedEvent): Promise<void> {
    // Handle closed PRs
    if (!('problems' in event)) {
      const closedEvent = event as PrClosedEvent;
      const worker = this.repos.getAgent(closedEvent.agentId);
      if (closedEvent.merged && worker) {
        const live = this.live.get(closedEvent.agentId);
        // One the office merged itself has already been announced (issue #574).
        if (live?.mergedPrUrl === closedEvent.prUrl) return;
        if (live && live.record.prUrl === closedEvent.prUrl) {
          live.mergedPrUrl = closedEvent.prUrl;
          this.setStatus(live, 'pr_merged', 'PR merged');
        }
        this.bus.toast(`${worker.name}'s PR was merged.`, 'done', closedEvent.agentId);
        this.onJob?.({ kind: 'merge', agentId: closedEvent.agentId, prUrl: closedEvent.prUrl, merged: true, squash: false, reason: 'Merged.' });
      }
      return;
    }

    const prEvent = event as PrEvent;
    const { agentId, agentName, prUrl, branch, problems } = prEvent;
    // Turned off, the worker left, or it moved to another PR, while the poll ran.
    const watching = this.live.get(agentId)?.record;
    if (!watching?.prWatch?.on || watching.prUrl !== prUrl) return;

    try {
      await this.sendMessage(agentId, prFixMessage(problems, branch, await this.pushLessons(agentId)));
      this.noteReviewThreads(agentId, problems);
      this.onJob?.({ kind: 'problems', agentId, problems, sent: true });
    } catch (err) {
      console.warn(`PR watcher: failed to message ${agentName}:`, (err as Error).message);
    }
  }

  /**
   * Keeps the review threads a worker was just sent, until it leaves its desk.
   * `remember` credits a review lesson only to one of these, so a worker can't
   * put words under a reviewer's name.
   */
  private noteReviewThreads(agentId: string, problems: PrProblem[]): void {
    this.repos.addReviewThreads(agentId, problems.flatMap((p) => (p.kind === 'review' ? p.threads : [])));
  }

  /* ---------- goals (issue #72) ---------- */

  /** Whether Pam is the office manager: the office has a goal, or the user asked her about one. Until then her brief and tools are as they were. */
  private pamGoals(): boolean {
    return this.repos.hasGoals() || this.repos.getMeta(PAM_GOALS_KEY) === '1';
  }

  /** Pam's brief for a new chat: the goal part only once she is the office manager. */
  private pamBrief(): string {
    return this.pamGoals() ? `${PAM_BRIEF}\n\n${pamGoalsBrief(this.cfg.goals.maxTasks)}` : PAM_BRIEF;
  }

  /** pamGoalsBrief, once, for a chat of Pam's begun before she became the office manager; a new chat has it in its brief. */
  private pamGoalsUpdate(l: LiveAgent): string {
    if (!l.record.builtInPam || !this.pamGoals()) return '';
    const chat = String(l.record.conversationId);
    if (this.repos.getMeta(PAM_GOALS_CHAT_KEY) === chat) return '';
    this.repos.setMeta(PAM_GOALS_CHAT_KEY, chat);
    return l.record.chatId ? `[Office note: your instructions gained this:\n${pamGoalsBrief(this.cfg.goals.maxTasks)}]\n\n` : '';
  }

  /** Pam's session listed its tools before she had the goal ones, so it has to start again to see them. */
  private pamToolsStale(l: LiveAgent): boolean {
    return l.record.builtInPam && l.goalTools === false && this.pamGoals();
  }

  /** Ends Pam's idle session, so the next message wakes her on the same chat with the goal tools listed. */
  private async refreshPamTools(l: LiveAgent): Promise<void> {
    if (!this.pamToolsStale(l) || !l.runner.isStarted || l.runner.isBusy || l.waking) return;
    await l.runner.dispose().catch(() => {});
    this.attachRunner(l, l.record.chatId);
    this.wire(l);
  }

  /** A message that waited for Pam's turn to end, read by a fresh session on the same chat that lists her goal tools. */
  private async rewakePam(l: LiveAgent, next: LiveAgent['queued'][number]): Promise<void> {
    await this.wake(l, next.text, next.waiting?.attachments ?? [], next.files, next.waiting?.text ?? null, next.channels ?? [], next.replyTo);
  }

  /** Adds to what Pam is told with the user's next message. */
  private addPamNote(text: string): void {
    const pam = this.live.get(PAM_ID);
    if (pam) pam.pamNote = pam.pamNote ? `${pam.pamNote}\n${text}` : text;
  }

  /** The office's news about goals, in Pam's chat in her name, and told to her with the user's next message. */
  private tellPamAboutGoals(text: string): void {
    const pam = this.live.get(PAM_ID);
    if (!pam) return;
    this.say(PAM_ID, 'agent', text);
    this.addPamNote(`[Office note: the office posted this in your chat about missions:\n${text}]`);
    this.leaveNote(pam);
  }

  /** Pam's plan card: a line in her chat that the app draws from the goal itself, as it stands. */
  private showPlan(goal: Goal): void {
    const pam = this.live.get(PAM_ID);
    if (!pam) return;
    const count = `${goal.tasks.length} task${goal.tasks.length === 1 ? '' : 's'}`;
    const message = this.repos.addMessage(PAM_ID, pam.record.conversationId, 'agent', `Plan for "${goal.title}": ${count}.`, [], null, null, null, null, goal.id);
    this.bus.emit({ type: 'agent.message', message });
  }

  /**
   * A plan Pam gave, read and with each task's repo found among the office's
   * own or the plan's new ones, plus why any of them could never merge itself.
   */
  private async checkPlan(args: Record<string, unknown>): Promise<{ plan: Plan; repos: string[]; warnings: string[]; newRepos: GoalNewRepo[] }> {
    const plan = readPlan(args, this.cfg.goals.maxTasks);
    const newRepos = await this.planNewRepos(plan);
    const repos: string[] = [];
    for (const [i, task] of plan.tasks.entries()) {
      const made = newRepos.find((r) => basename(r.path).toLowerCase() === task.repo.toLowerCase());
      const found = made ?? (task.repo === GLOBAL_REPO ? { error: 'Use list_repos to see them.' } : await this.memoryRepo(task.repo));
      if ('error' in found) throw new GoalError(`Task #${i + 1}'s repo ${task.repo} is not one of the office's repos. ${found.error}`);
      repos.push(found.path);
    }
    // Two names can be one repo, as its name and its path: its number order counts for both.
    refuseLoop(plan.tasks.map((t, i) => ({ after: t.after, repo: repos[i]! })));
    const fresh = newRepos.map((r) => r.path);
    const warnings = await this.mergeReadiness([...new Set(repos)].filter((p) => !fresh.includes(p)));
    for (const r of newRepos) warnings.push(`${basename(r.path)} is new, with no CI checks yet, so its PR needs a person to merge it.`);
    return { plan, repos, warnings, newRepos };
  }

  /**
   * The plan's new repos, each with its owner on GitHub and where it goes on
   * this Mac. Refuses one the office has already, one whose folder is taken,
   * or one GitHub has, and any while gh isn't signed in to make them.
   */
  private async planNewRepos(plan: Plan): Promise<GoalNewRepo[]> {
    if (!plan.newRepos.length) return [];
    const known = await listRepos(this.cfg);
    const root = cloneRoot(this.cfg);
    let login: string | null | undefined;
    const made: GoalNewRepo[] = [];
    for (const r of plan.newRepos) {
      if (known.some((k) => k.name.toLowerCase() === r.name.toLowerCase())) throw new GoalError(`The office already has a repo called ${r.name}. Name it as its tasks' repo, and leave it out of new_repos.`);
      const path = join(root, r.name);
      if (existsSync(path)) throw new GoalError(`${path} is already on this Mac. Pick another name for the new repo, or ask the user to add that folder to the office.`);
      if (login === undefined) login = r.owner ? null : await this.repoMaker.login();
      const owner = r.owner ?? login;
      if (!owner) throw new GoalError(`Making ${r.name} needs GitHub, and the office's gh is not signed in. Ask the user to sign in with gh, or use a repo the office has.`);
      const github = `${owner}/${r.name}`;
      if (await this.repoMaker.exists(github)) throw new GoalError(`${github} is already on GitHub. Pick another name, or ask the user to add that repo to the office first.`);
      made.push({ github, path });
    }
    return made;
  }

  /**
   * Why a goal's PRs in each repo could never merge themselves, found as its
   * plan is proposed so the card says so before anyone approves it: reviews or
   * PR watching off, the repo's automation stopped, not on GitHub, no approval
   * policy, no CI checks, or a branch that needs a person's approving review.
   * Whatever GitHub doesn't answer is left out rather than guessed.
   */
  private async mergeReadiness(paths: string[]): Promise<string[]> {
    const warnings: string[] = [];
    if (!this.cfg.agents.review.enabled) warnings.push('Reviews are off in Settings, so no PR is ever approved to merge itself.');
    // Its goal PRs are still watched to see them merge (goalMergeWatcher), so merged by hand they carry the goal on.
    if (!this.cfg.prWatch.enabled) warnings.push('PR watching is turned off for this office, so it never merges a PR itself. Merge each one by hand: the office still sees it merge, and the mission carries on.');
    const known = await listRepos(this.cfg);
    for (const path of paths) {
      const name = basename(path);
      const base = known.find((r) => samePath(r.path, path))?.baseBranch || 'main';
      if (repoAutomation(this.cfg, path).stopped) {
        warnings.push(`${name}: automation is stopped for this repo, so its PR needs a person to merge it.`);
        continue;
      }
      const github = await githubRepoOf(path);
      if (!github) {
        warnings.push(`${name} isn't on GitHub, so its PR needs a person to merge it.`);
        continue;
      }
      const policy = await run('git', ['cat-file', '-e', `origin/${base}:${POLICY_FILE}`], { cwd: path, timeoutMs: 30_000 })
        .catch(() => run('git', ['cat-file', '-e', `${base}:${POLICY_FILE}`], { cwd: path, timeoutMs: 30_000 }))
        .then(() => true, () => false);
      if (!policy) warnings.push(`${name} has no ${POLICY_FILE} on ${base}, so its PR needs a person to merge it.`);
      const api = this.github?.api;
      if (!api) continue;
      const ask = <T>(p: string): Promise<T | null> => api.fetch<T>(p).catch(() => null);
      const at = encodeURIComponent(base);
      const [workflows, runs, statuses, protection, rules] = await Promise.all([
        ask<{ total_count?: number }>(`/repos/${github}/actions/workflows?per_page=1`),
        ask<{ total_count?: number }>(`/repos/${github}/commits/${at}/check-runs?per_page=1`),
        ask<{ total_count?: number }>(`/repos/${github}/commits/${at}/status`),
        ask<{ required_pull_request_reviews?: { required_approving_review_count?: number } }>(`/repos/${github}/branches/${at}/protection`),
        ask<Array<{ type?: string; parameters?: { required_approving_review_count?: number } }>>(`/repos/${github}/rules/branches/${at}`),
      ]);
      if (workflows && runs && statuses && !workflows.total_count && !runs.total_count && !statuses.total_count) {
        warnings.push(`${name} has no CI checks, so its PR needs a person to merge it.`);
      }
      const reviews = [
        protection?.required_pull_request_reviews?.required_approving_review_count ?? 0,
        ...(Array.isArray(rules) ? rules : []).filter((r) => r.type === 'pull_request').map((r) => r.parameters?.required_approving_review_count ?? 0),
      ];
      if (Math.max(...reviews) > 0) warnings.push(`${name}'s ${base} branch needs a person's approving review before anything merges.`);
    }
    return warnings;
  }

  /** Pam's goal tools but goal_status, in words for her. */
  private async goalTool(name: string, args: Record<string, unknown>): Promise<string> {
    const id = typeof args.goal_id === 'string' ? Number(args.goal_id) : args.goal_id;
    switch (name) {
      case 'propose_plan': {
        const { plan, repos, warnings, newRepos } = await this.checkPlan(args);
        const goal = this.goals.propose(plan, repos, warnings, newRepos);
        this.showPlan(goal);
        const making = newRepos.length ? ` Approving it makes ${newRepos.map((r) => r.github).join(' and ')}, private on GitHub.` : '';
        const warned = warnings.length ? ` Its card warns: ${warnings.join(' ')}` : '';
        return `Mission ${goal.id} is proposed. Its plan is in your chat as a card with Approve and start, Edit and Discard, and nothing starts until the user approves it.${making}${warned}`;
      }
      case 'update_plan': {
        const { plan, repos, warnings, newRepos } = await this.checkPlan(args);
        const goal = this.goals.update(id as number, plan, repos, warnings, newRepos);
        this.showPlan(goal);
        return `Mission ${goal.id}'s plan changed. Its card is in your chat again, waiting for the user to approve it.`;
      }
      case 'start_ready_tasks': {
        const goal = this.goals.get(id);
        if (goal.state !== 'running') throw new GoalError(`Mission ${goal.id} is not running, so nothing starts.`);
        const said = await this.goals.startReady(goal.id);
        return said.length ? said.join('\n') : 'No task is ready to start: each one has started, or waits on a PR that has not merged.';
      }
      case 'retry_task': {
        const n = typeof args.task === 'string' ? Number(args.task) : args.task;
        const task = (await this.goals.pamRetry(id, n)).tasks.find((t) => t.n === n)!;
        return `Retried task #${task.n} ${task.title}. It is now ${GOAL_TASK_STATE_LABELS[task.state].toLowerCase()}.`;
      }
      case 'pause_goal':
        return `Mission ${this.goals.pause(id).id} is paused: no task starts and no PR of it merges itself until it is resumed.`;
      case 'resume_goal':
        return `Mission ${this.goals.resume(id).id} is running again.`;
      default:
        return `Mission ${this.goals.cancel(id).id} is cancelled. Its workers stay at their desks.`;
    }
  }

  /**
   * A goal message from the app (issue #72): a step on a whole goal, or Retry,
   * Skip or Count it as reviewed on one of its tasks. Refuses one that names no goal, no task, or a
   * type the office doesn't know.
   */
  async goalMessage(message: unknown): Promise<Goal> {
    const m = (message && typeof message === 'object' ? message : {}) as Record<string, unknown>;
    const step = GOAL_STEPS.find((s) => m.type === `goal.${s}`);
    if (!step && m.type !== 'goal.task.action') throw new GoalError(`type must be ${GOAL_STEPS.map((s) => `goal.${s}`).join(', ')} or goal.task.action.`);
    if (!Number.isInteger(m.goalId)) throw new GoalError('goalId must be a goal number.');
    if (step === 'approve') await this.makeNewRepos(m.goalId);
    if (step) return this.goalAction(m.goalId, step);
    if (!Number.isInteger(m.n)) throw new GoalError('n must be a task number.');
    return this.goalTaskAction(m.goalId, m.n, m.action);
  }

  /** The user's step on a goal, from its card or the Goals tab; Pam hears of it with the next message. */
  goalAction(id: unknown, action: GoalStep): Goal {
    const goal = this.goals[action](id);
    const did = { approve: 'approved', discard: 'discarded', pause: 'paused', resume: 'resumed', cancel: 'cancelled', remove: 'removed' }[action];
    this.addPamNote(`[Office note: the user ${did} mission ${goal.id}, "${goal.title}".]`);
    return goal;
  }

  /**
   * Makes the new repos of a plan the user is approving (issue #72), before
   * any task starts: each private on GitHub, with a README to branch from, and
   * on this Mac among the office's repos. Nothing is made for a plan that
   * can't be approved now, and one Pam changed meanwhile waits for the user to
   * look at it again.
   */
  private async makeNewRepos(id: unknown): Promise<void> {
    const goal = this.goals.approvable(id);
    const planOf = (g: Goal) => JSON.stringify([g.title, g.newRepos, g.tasks.map((t) => [t.title, t.repo, t.brief, t.after, t.size])]);
    const approved = planOf(goal);
    const making = this.makingRepos.get(goal.id) ?? (async () => {
      for (const repo of goal.newRepos) await this.makeNewRepo(repo);
    })();
    this.makingRepos.set(goal.id, making);
    try {
      await making;
    } finally {
      this.makingRepos.delete(goal.id);
    }
    if (planOf(this.goals.get(goal.id)) !== approved) throw new GoalError(`Mission ${goal.id}'s plan changed as you approved it. Look over its card, and approve it again.`);
  }

  /** One new repo, made on GitHub unless it is on this Mac already, cloned, and added to the office's repos. */
  private async makeNewRepo(repo: GoalNewRepo): Promise<void> {
    if (!existsSync(join(repo.path, '.git'))) {
      if (join(cloneRoot(this.cfg), basename(repo.path)) !== repo.path) {
        throw new GoalError(`New repos now go to ${cloneRoot(this.cfg)}, not where this plan put ${basename(repo.path)}. Ask Pam to update the plan, then approve it.`);
      }
      try {
        await this.repoMaker.create(repo.github);
      } catch (err) {
        throw new GoalError(`${repo.github} couldn't be made on GitHub: ${(err as Error).message}`);
      }
      try {
        await cloneRepo(this.cfg, repo.github);
      } catch (err) {
        throw new GoalError(`${repo.github} is made on GitHub, but couldn't be put on this Mac: ${(err as Error).message} Approve again to try once more.`);
      }
    }
    const made = await describeRepo(repo.path);
    const rule = { path: made.path, baseBranch: made.baseBranch };
    rememberRepo(rule);
    if (!this.cfg.repos.known.some((r) => expandPath(r.path) === made.path)) this.cfg.repos.known = [...this.cfg.repos.known, rule];
    forgetRepoCache();
  }

  /** Retry, Skip or Count it as reviewed on one of a goal's tasks, from the Goals tab. */
  async goalTaskAction(id: unknown, n: unknown, action: unknown): Promise<Goal> {
    const goal = await this.goals.taskAction(id, n, action as GoalTaskAction);
    this.addPamNote(`[Office note: the user chose ${String(action)} on task #${String(n)} of mission ${goal.id}, "${goal.title}".]`);
    return goal;
  }

  /**
   * A goal worker finished a task with no PR of its own (issue #72): the task
   * is done, and the worker is marked done, its branch kept for the next task
   * in its repo. False for any other worker.
   */
  private finishGoalTask(l: LiveAgent): boolean {
    if (!this.goals.taskDone(l.record)) return false;
    this.say(l.record.id, 'tool', 'Its part of the mission is done: the next task in this repo builds on its branch.');
    void this.markDone(l.record.id).catch((err: Error) => console.warn(`[goals] Could not mark ${l.record.name} done: ${err.message}`));
    return true;
  }

  /** Hires for what is ready in every running goal, once the account is open. */
  startGoals(): Promise<void> {
    return this.goals.startAll();
  }

  /** goal_status, for the phone and Slack. */
  goalStatus(id?: number): string {
    return this.goals.status(id);
  }

  /* ---------- Pam's introduction and PR studies (issue #602) ---------- */

  /** Whether the user ever wrote to Pam, in any of her chats. */
  messagedPam(): boolean {
    return this.repos.hasUserMessage(PAM_ID);
  }

  /** Whether Pam can introduce herself now: she is at reception, and the user has never written to her. */
  canIntroducePam(): boolean {
    return this.live.has(PAM_ID) && !this.messagedPam();
  }

  /**
   * Pam's one-time introduction once the first-day tour is over. The caller
   * holds the once-only gate. Nothing moves the user out of the chat they
   * are in: Pam's bubble says she left a note, until her chat is opened.
   */
  async introducePam(): Promise<void> {
    const l = this.live.get(PAM_ID);
    if (!l) return;
    const first = [...this.live.values()].map((w) => w.record).filter((r) => !r.builtInPam).sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0];
    const study = await this.studyOffer(first?.repoPath ?? null);
    const text = pamIntro(first?.name ?? null, !!study);
    this.say(PAM_ID, 'agent', text);
    l.suggestions = [study ? PR_STUDY_CHIP : PAM_INTRO_CHIPS[0], PAM_INTRO_CHIPS[1]];
    l.pamNote = `[Office note: before this message, the office posted this introduction in your chat for you:\n${text}${study ? `\n${studyNote(study)}` : ''}]`;
    this.leaveNote(l);
    this.track('pam_intro_sent', null);
  }

  /**
   * A ticket draft from an issue report, posted in Pam's chat as a card the
   * user files themselves: a model's from the report, or `given` when the
   * user asked for changes. Never one holding the report's password.
   */
  private async draftReportTicket(l: LiveAgent, link: ReportLink, given: TicketDraft | null): Promise<{ kind: 'drafted' | 'unavailable' | 'no_tracker' | 'password' | 'locked' } | { kind: 'failed'; error: string }> {
    if (!this.reportTickets) return { kind: 'unavailable' };
    if (!(await this.reportTickets.targets()).targets.length) return { kind: 'no_tracker' };
    try {
      const draft = given ? { ...given, description: withReportLink(given.description, link.url) } : await this.reportTickets.draft(link);
      if (holdsPassword(`${draft.title}\n${draft.description}`, await this.bugReports.passwords.get(link.id))) return { kind: 'password' };
      const text = `Ticket draft from the issue report: ${draft.title}\n\nCheck it on the card, change anything there, and press File ticket.`;
      this.say(l.record.id, 'agent', text, [], null, null, { link: link.url, draft, filed: null });
      return { kind: 'drafted' };
    } catch (e) {
      if (e instanceof PasswordError) return { kind: 'locked' };
      return { kind: 'failed', error: (e as Error).message };
    }
  }

  /**
   * The Chrome reporter on this computer just made a report (issue #699): Pam
   * asks, unprompted, whether to draft a ticket from it, with Yes and No. Its
   * password is in the locked store already, never in her chat.
   */
  offerReportTicket(link: ReportLink, report: Report): void {
    const l = this.live.get(PAM_ID);
    if (!l) return;
    const origin = reportOrigin(report);
    const site = origin ? new URL(origin).host : 'a web page';
    const words = openingWords(report.items[0]?.note ?? '');
    this.say(PAM_ID, 'agent', `You just reported an issue on ${site}${words ? `: ${words}` : ''}. Should I create an issue for this report?`);
    l.reportOffer = link;
    l.suggestions = [REPORT_TICKET_YES, REPORT_TICKET_NO];
    l.pamNote = `[Office note: before this message, the office asked in your chat whether to draft a ticket from the issue report the user just made with the Chrome reporter: ${link.url}. If they want one, call draft_ticket_from_report with that link, whole. Its password is saved on this computer; never ask for it.]`;
    this.leaveNote(l);
  }

  /** Yes or No on Pam's question about a new report: Yes drafts the ticket card here, with no turn of hers; No does nothing more. */
  private async answerReportOffer(l: LiveAgent, link: ReportLink, yes: boolean): Promise<void> {
    if (!yes) return;
    this.say(l.record.id, 'tool', 'Drafting a ticket from the report');
    const drafted = await this.draftReportTicket(l, link, null);
    if (drafted.kind === 'drafted') {
      l.pamNote = `[Office note: on the user's Yes, the office drafted a ticket from the issue report ${link.url} and showed it in your chat as a card with a File ticket button. You never file it yourself.]`;
      return;
    }
    const why = {
      unavailable: 'Tickets can\'t be made here.',
      no_tracker: 'No tracker is connected to take it. Connect Jira, Linear, GitHub Issues or 8090 in [Tickets from](office://settings/ticket-source), then ask me again.',
      password: 'The draft had the report\'s password in it, so I left it out. Ask me again.',
      locked: 'The report is locked. Enter its password on its card, then ask me again.',
      failed: `The draft couldn't be made: ${drafted.kind === 'failed' ? drafted.error : ''}`,
    }[drafted.kind];
    this.say(l.record.id, 'agent', why);
  }

  /**
   * Pam offers once to study a repo added after her introduction, when it is
   * on GitHub and has no lessons yet. Without an account here that reads it,
   * she says to connect GitHub first, and no one is hired.
   */
  async offerPrStudy(path: string): Promise<void> {
    const l = this.live.get(PAM_ID);
    if (!l || !this.repos.onboardingDone('pam_intro')) return;
    const repo = await this.studyRepo(path);
    if (!repo?.github || repo.lessons > 0) return;
    if (!this.repos.completeOnboardingReward(studyGate(repo.github), () => {})) return;
    if (!repo.readable) {
      this.say(PAM_ID, 'agent', `You added ${repo.name}. I can have someone read its last ${PAST_REVIEWS_DEFAULT} merged PRs and pick up the rules your reviewers keep repeating, once GitHub is connected for it: [connect GitHub first](office://settings/repos).`);
    } else {
      this.say(PAM_ID, 'agent', `You added ${repo.name}. Want me to have someone read its last ${PAST_REVIEWS_DEFAULT} merged PRs and pick up the rules your reviewers keep repeating? It uses your agent's tokens.`);
      l.suggestions = [PR_STUDY_CHIP];
      l.pamNote = `[Office note: before this message, the office offered in your chat to study ${repo.name}'s past PRs. ${studyNote(repo)}]`;
      this.track('pr_study_offered', null);
    }
    this.leaveNote(l);
  }

  /** The user opened Pam's chat, on the Mac or the phone: the note she left is read. */
  pamOpened(): void {
    const l = this.live.get(PAM_ID);
    if (!l || l.record.bubble !== PAM_NOTE_BUBBLE) return;
    l.record.bubble = 'At reception';
    this.repos.updateAgent(PAM_ID, { bubble: l.record.bubble });
    this.bus.emit({ type: 'agent.updated', agent: this.view(l) });
    if (this.repos.completeOnboardingReward('pam_chat_opened', () => {})) this.track('pam_chat_opened', null);
  }

  /** Where a repo stands for a PR study, for the Memory panel: on GitHub, readable here, and its lessons. */
  async prStudyStatus(path: string): Promise<{ github: string | null; readable: boolean; lessons: number }> {
    const repo = await this.studyRepo(path);
    return { github: repo?.github ?? null, readable: repo?.readable ?? false, lessons: repo?.lessons ?? this.repos.memory.countForRepo(path) };
  }

  /**
   * Hires a read-only worker in a repo to learn the rules its reviewers
   * repeat, from its last merged PRs. Refused, with no one hired, for a repo
   * that is not on GitHub or that no account here can read.
   */
  async studyPastReviews(repoRef: string, prs?: unknown): Promise<Agent> {
    const path = await this.resolveHireRepo(repoRef);
    const repo = await this.studyRepo(path);
    if (!repo?.github) throw new HireError(`${basename(path)} is not on GitHub, so there are no PRs to read.`);
    if (!repo.readable) throw new HireError(`No GitHub account here can read ${repo.github}. Connect GitHub first in [Repos](office://settings/repos).`);
    const limit = pastReviewsLimit(prs);
    // Studied once is offered no more, whether or not the hire waits in the queue.
    this.repos.completeOnboardingReward(studyGate(repo.github), () => {});
    const pam = this.live.get(PAM_ID);
    if (pam) pam.pamNote = null;
    const hired = await this.hire({ task: prStudyTask(limit), kind: 'research', repo: path, prStudy: limit });
    this.track('pr_study_started', hired, { count: limit });
    return hired;
  }

  /**
   * Once a study has read its last page, the turn that ends after says how it
   * went: the lessons saved. Counts start at 1, so a study that saved none is
   * a 'failure' with count 1.
   */
  private reportStudy(l: LiveAgent): void {
    if (!l.record.prStudy || l.studyReported || !l.studyRead || l.cancelling) return;
    l.studyReported = true;
    const lessons = this.repos.workerUsage(l.record.id).memoriesAdded.length;
    this.track('pr_study_finished', l.record, lessons ? { count: lessons, result: 'success' } : { count: 1, result: 'failure' });
  }

  /** The repo the introduction offers to study: the first worker's, else any, on GitHub, readable here, with no lessons. */
  private async studyOffer(prefer: string | null): Promise<StudyRepo | null> {
    if (!this.github) return null;
    const accounts = await this.github.accounts().catch(() => [] as RepoGitHubAccounts[]);
    const fits = accounts
      .map((a) => toStudyRepo(a, this.repos.memory.countForRepo(a.path)))
      .filter((r) => r.github && r.readable && r.lessons === 0 && !this.repos.onboardingDone(studyGate(r.github)));
    const repo = fits.find((r) => prefer && samePath(r.path, prefer)) ?? fits[0] ?? null;
    if (repo) {
      this.repos.completeOnboardingReward(studyGate(repo.github!), () => {});
      this.track('pr_study_offered', null);
    }
    return repo;
  }

  private async studyRepo(path: string): Promise<StudyRepo | null> {
    if (!this.github) return null;
    const accounts = await this.github.accounts().catch(() => [] as RepoGitHubAccounts[]);
    const found = accounts.find((a) => samePath(a.path, path));
    return found ? toStudyRepo(found, this.repos.memory.countForRepo(found.path)) : null;
  }

  /** Pam's bubble says she left a note, until her chat is opened. */
  private leaveNote(l: LiveAgent): void {
    l.record.bubble = PAM_NOTE_BUBBLE;
    this.repos.updateAgent(PAM_ID, { bubble: PAM_NOTE_BUBBLE });
    this.bus.emit({ type: 'agent.updated', agent: this.view(l) });
  }

  /** A line in Pam's chat about something the office did outside it, such as a Slack thread she answered. */
  notePam(text: string): void {
    if (this.live.get(PAM_ID)) this.say(PAM_ID, 'agent', text);
  }

  /** A status line in a worker's chat about something the office did for it, such as a step posted in its Slack thread (issue #574). */
  noteWorker(agentId: string, text: string): void {
    if (this.live.get(agentId)) this.say(agentId, 'tool', text);
  }

  /** Pam tells the user the day's timelapse has finished rendering, in her chat and as a toast. */
  announceDayReady(): boolean {
    if (!this.live.get(PAM_ID)) return false;
    const report = 'Your day is ready.';
    this.say(PAM_ID, 'agent', report);
    this.bus.toast(report, 'info', PAM_ID);
    return true;
  }
}

export interface CliCheck {
  ok: boolean;
  version: string | null;
  error: string | null;
  modelMenu: ModelMenu;
  /** Whether the check asked the agent for its models, rather than falling back to Claude Code's. */
  hasMenu?: boolean;
}

const closingText = (l: LiveAgent): string => `${l.record.name} is being marked done.`;

/** What a worker hears once its work may go up as a PR. */
const OPEN_PR_NOW = 'Push your branch and open the PR now, then print its link on its own line.';

export class HireError extends Error {
  constructor(
    message: string,
    readonly reason: 'full' | 'queued' | 'not_found' | 'bad_request' | 'withdrawn' = 'bad_request',
  ) {
    super(message);
    this.name = 'HireError';
  }
}

/**
 * The office's own models, named the way the session names them ("Sonnet
 * 5.5" rather than "Sonnet"), with Default's hint saying what it comes to
 * ("Opus 5.5"), so the hire cards can say which model a worker gets, and
 * Default effort's hint the level it comes to ("Medium"). A model the
 * session does not offer keeps the office's name.
 */
export function namedModels(office: ModelMenu, own: ModelMenu): ModelMenu {
  const models = office.models.map((m) => {
    const theirs = own.models.find((t) => t.value === m.value);
    return theirs ? { ...m, label: theirs.label } : m;
  });
  const startedOn = own.startedOn ? { ...own.startedOn } : undefined;
  return !startedOn && models.every((m, i) => m === office.models[i]) ? office : { ...office, models, ...(startedOn ? { startedOn } : {}) };
}

function modelProvider(menu: ModelMenu | null, chosen: string | null, runner: RunnerMode): 'claude' | 'openai' | 'xai' | null {
  if (runner === 'claude' || runner === 'acp' || runner === 'print') return 'claude';
  if (runner === 'codex') return 'openai';
  const model = chosen ?? menu?.startedOn?.model ?? null;
  const choice = menu?.models.find((m) => m.value === model);
  const name = `${model ?? ''} ${choice?.label ?? ''}`.toLowerCase();
  if (/claude|fable|opus|sonnet|haiku/.test(name)) return 'claude';
  if (/gpt|openai|astra|sol|terra|luna/.test(name)) return 'openai';
  if (/grok|xai|x\.ai/.test(name)) return 'xai';
  return null;
}

function reviewerModelOffered(runner: RunnerMode, menu: ModelMenu): boolean {
  if (runner !== 'codex' && runner !== 'copilot') return true;
  const wanted = runner === 'codex' ? 'sol' : 'grok';
  return menu.models.some((m) => `${m.value ?? ''} ${m.label}`.toLowerCase().includes(wanted));
}

/**
 * Rejects a level, model or effort the office does not know, so a bad value
 * fails at the click rather than inside Claude Code later on.
 */
export function checkSetup(setup: WorkerSetup, efforts: ReadonlyArray<SetupChoice> = EFFORT_CHOICES): WorkerSetup {
  if (!PERMISSION_LEVELS.some((p) => p.value === setup.permission)) {
    throw new HireError(`"${setup.permission}" is not a permission level.`);
  }
  const model = setup.model?.trim() || null;
  const effort = setup.effort?.trim() || null;
  if (effort && ![...EFFORT_CHOICES, ...efforts].some((e) => e.value === effort)) {
    throw new HireError(`"${effort}" is not an effort level.`);
  }
  // Ids such as claude-sonnet-5 are allowed as well as the aliases, so a model
  // set by hand in config.json still works, and Cursor's, such as
  // claude-opus-5-5[context=300k,effort=medium].
  if (model && !/^[a-z0-9][a-z0-9.\-[\]=,]*$/i.test(model)) {
    throw new HireError(`"${model}" is not a model name.`);
  }
  return { permission: setup.permission, model, effort: model && NO_EFFORT_MODELS.has(model) ? null : effort };
}

/** The persona's instructions as the brief's last section, so they read as the worker's role. */
function withRole(record: Agent, brief: string): string {
  return record.instructions ? `${brief}\n\n## Your role\n\n${record.instructions}` : brief;
}

/** Added to every brief while the office is in Plain mode. */
export const PLAIN_AUDIENCE = [
  '## Who reads your messages',
  '',
  "The people following your work here don't read code. Write every message for them: say what you are doing and why in everyday words, name screens and features rather than files and functions, and keep code and commands out of your messages unless someone asks for them. Mention a file only when it helps them, and then as a link. Your work itself stays as precise as ever.",
].join('\n');

export const MESSAGE_LINKS = [
  '## Links in your messages',
  '',
  'The office turns the files and web addresses in your messages into links people can click, but only when they are written one of these ways. Write a file in code style (`src/app.ts`, `src/app.ts:42`) or as a named link ([the settings screen](src/settings.ts), or [notes](</path/with spaces/notes.md>) when the path has spaces). Give the full path for any file outside your own folder. Write a web address as a named link, such as [the pull request](https://github.com/org/repo/pull/12). Folders never become links.',
].join('\n');

/** Tells a worker when to use the office's `recall` and `remember` tools; without it they rarely do. */
export const OFFICE_MEMORY = [
  '## Office memory',
  '',
  "The office keeps lessons about this repo from earlier workers. Call `recall` before you touch unfamiliar or fragile code, or when you hit an unexpected error, and always before you ask the user how to do something or tell them you're blocked. Earlier workers may have already saved the answer. Call `remember` when you find a repo convention or gotcha, or when the user corrects you on something that applies beyond this ticket. When the office sends you review comments on your PR, save any that state a rule for the repo with the comment's link as `thread_url`. Don't save facts that only matter to this ticket.",
].join('\n');

/** Pam's office memory section: she sits in no repo, so she searches them all and names one to save to. */
export const PAM_MEMORY = [
  '## Office memory',
  '',
  "The office keeps lessons workers learned about each repo. When the user asks about past work or history, call `recall`: leave out `repo` to search every repo, or name one. Call `remember` to save a lesson that applies beyond one task, such as a convention, a gotcha or a correction from the user, and always pass `repo`, a name or path from list_repos. Don't save facts that only matter to one task.",
].join('\n');

/** What a reviewer checks, beyond the requirements checklist (issue #512). */
export const REVIEWER_TASK = [
  '## Your task',
  '',
  '1. Check that the work covers every requirement and acceptance criterion above',
  '2. Review the diff for correctness and security. When a signature, return value or behavior changes, read its callers outside the diff too',
  '3. Check that tests were added or updated appropriately, and look for leftover debug code or hardcoded values',
  "4. Standards: look for the repo's own rules (`AGENTS.md`, `CLAUDE.md`, `CONTRIBUTING.md`, any coding-standards doc) and report each breach, citing the file and the rule. Skip what a linter or type check already enforces",
  '5. Scope: report behavior in the diff that no requirement asks for, as a `warning` finding',
  '6. Security (issue #654): secrets, tokens or keys in code, config, logs or fixtures; sign-in, permission or access changes and who can now do what; new network calls, where they go and what they send; SQL and migrations (injection, data loss, locking); and anything the product promises users about privacy. Each problem is a finding starting with `Security:`',
  '',
  'Every `error` or `warning` message names a concrete case: the input or situation that goes wrong. If you cannot name one, leave the finding out.',
  'Keep spec and standards apart: requirement gaps go in the checklist, and each standards or scope finding starts its message with `Standards:` or `Scope:`, so a clean checklist never hides a standards problem, or the reverse.',
].join('\n');

/** Codex can turn a blocking question into choices instead of ending on plain text. */
export const CODEX_QUESTIONS = [
  '## Asking the user a question',
  '',
  'Whenever you need the user to answer before you can continue, use `request_user_input` and wait for the answer so the office shows clickable choices. This includes asking whether to install something or run or authorize a command. Do not ask a blocking question only in prose or only with a `QUESTION:` line. If a tool itself raises an approval prompt, use that prompt instead of asking the same question separately.',
].join('\n');

/** "Frontend Engineer - Ada". See autoWorkerName. */
export function personaName(base: string, taken: Iterable<string>, random: () => number = Math.random): string {
  return autoWorkerName(base, taken, random);
}

/**
 * Checks a list of personas from Settings: names present, short enough to
 * number and unique, and a setup and look the office knows. Ids are kept
 * when given and made from the name when not.
 */
export function checkPersonas(list: unknown, efforts: ReadonlyArray<SetupChoice> = EFFORT_CHOICES): Persona[] {
  if (!Array.isArray(list)) throw new HireError('Agents must be a list.');
  const seen = new Set<string>();
  const ids = new Set<string>();
  return list.map((raw) => {
    const p = (raw ?? {}) as Partial<Persona>;
    const name = typeof p.name === 'string' ? p.name.replace(/\s+/g, ' ').trim() : '';
    if (!name) throw new HireError('Every agent needs a name.');
    if (name.length > PERSONA_NAME_MAX) {
      throw new HireError(`"${name}" is too long. Keep agent names to ${PERSONA_NAME_MAX} characters.`);
    }
    if (seen.has(name.toLowerCase())) throw new HireError(`There are two agents called "${name}".`);
    seen.add(name.toLowerCase());

    const setup = checkSetup(
      {
        permission: p.permission ?? 'standard',
        model: p.model ?? null,
        effort: p.effort ?? null,
      },
      efforts,
    );
    let id = typeof p.id === 'string' && /^[a-z0-9-]{1,40}$/.test(p.id) ? p.id : slug(name);
    while (ids.has(id)) id = `${id}-2`;
    ids.add(id);
    const description = typeof p.description === 'string' ? p.description.replace(/\s+/g, ' ').trim() : '';
    if (description.length > PERSONA_DESCRIPTION_MAX) {
      throw new HireError(`${name}'s description is too long. Keep it to ${PERSONA_DESCRIPTION_MAX} characters.`);
    }
    return {
      id,
      name,
      ...setup,
      look: cleanLook(p.look),
      instructions: typeof p.instructions === 'string' ? p.instructions.trim() : '',
      ...(description ? { description } : {}),
    };
  });
}

function slug(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'persona';
}

/** What a worker is sent to fix its PR: every problem, then the branch to push to, then `pushLessons` (see AgentManager.pushLessons). */
export function prFixMessage(problems: PrProblem[], branch: string | null, pushLessons = ''): string {
  const problemDesc = problems.map(describeProblem).join('\n\n');
  const branchNote = branch ? `\n\nBranch: \`${branch}\`` : '';
  const lessons = reviewLessonNote(problems.flatMap((p) => (p.kind === 'review' ? p.threads : [])));
  const lessonNote = lessons ? `\n\n${lessons}` : '';
  return `Your PR needs attention:\n\n${problemDesc}${branchNote}\n\nPlease fix this and push to the same branch. ${workerMarkRule()}${lessonNote}${pushLessons}`;
}

/** "PR #123", for the PR watch's toasts and errors. */
function prName(prUrl: string): string {
  const n = parsePrUrl(prUrl)?.number;
  return n ? `PR #${n}` : 'The PR';
}

/** A worker's PR watch while it is off. */
function offPrWatch(): PrWatchStatus {
  return { on: false, checking: false, lastCheckedAt: null, lastResult: null };
}

/**
 * Whether a worker's PR is its own, so it can be watched. A PR linked in an
 * Ask worker's reply or a reviewer's is someone else's, and they have no
 * branch of their own or are reviewing.
 */
export function ownsPr(record: Agent): boolean {
  return !!record.prUrl && !!record.branch && !record.reviewingId && !record.builtInPam;
}

/** Whether a worker said its committed work is ready for the review before its PR. */
export function saysReadyForReview(text: string): boolean {
  return text.split('\n').some((line) => line.trim().startsWith(READY_FOR_REVIEW));
}

/** "a, b and c". */
function listPhrases(phrases: string[]): string {
  if (phrases.length <= 1) return phrases[0] ?? '';
  return `${phrases.slice(0, -1).join(', ')} and ${phrases[phrases.length - 1]}`;
}

/** What a PR has, as the end of "found ___" in the worker's watch status. */
function problemNoun(problem: PrProblem): string {
  switch (problem.kind) {
    case 'failed_check':
      return `a failed check, "${problem.checkName}"`;
    case 'conflict':
      return 'merge conflicts';
    case 'review':
      if (!problem.comments) return 'a "changes requested" review';
      return problem.comments === 1 ? 'a new review comment' : `${problem.comments} new review comments`;
  }
}

function describeAnswer(request: QuestionRequest, answers: QuestionAnswers | null): string {
  return answerText(request, answers) ?? `Skipped: ${request.title}`;
}

/** What the user picked or wrote, under the question's title; null when they gave no answer. */
function answerText(request: QuestionRequest, answers: QuestionAnswers | null): string | null {
  if (!answers) return null;
  const lines = request.questions.flatMap((q) => {
    const answer = answers[q.key];
    const labels = (answer?.picks ?? []).map((p) => q.options.find((o) => o.value === p)?.label ?? p);
    const other = answer?.other?.trim();
    const said = [...labels, ...(other ? [other] : [])].join(', ');
    if (!said) return [];
    return [request.questions.length > 1 ? `${q.header ?? q.text ?? q.key}: ${said}` : said];
  });
  return lines.length ? `${request.title}\n${lines.join('\n')}` : null;
}

/** The end of a thought, on one line, from a word boundary; null when there is none. */
function thoughtTail(thought: string | undefined): string | null {
  const flat = (thought ?? '').replace(/\*\*/g, '').replace(/\s+/g, ' ').trim();
  if (flat.length <= THOUGHT_TAIL) return flat || null;
  const tail = flat.slice(-THOUGHT_TAIL);
  const space = tail.indexOf(' ');
  return `…${space > 0 && space < 40 ? tail.slice(space + 1) : tail}`;
}
