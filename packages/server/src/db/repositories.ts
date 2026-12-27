import type { Database } from 'better-sqlite3';
import {
  cleanLook,
  lastSaid,
  type Idea,
  type IdeaLane,
  type TrackerId,
  type TicketDraft,
  QUESTS,
  PERMISSION_LEVELS,
  STREAM_LOG_LIMIT,
  levelForXp,
  xpForLevel,
  xpToNext,
  type Agent,
  type AgentKind,
  type AgentStatus,
  type DayWorker,
  type DoneEntry,
  type GameState,
  type OfficeDay,
  type OfficeEvent,
  type OfficeEventKind,
  type ContextUsage,
  type Conversation,
  type Grant,
  type HelperMode,
  type HintId,
  type Message,
  type Onboarding,
  type QuestId,
  type ApiReceipt,
  type ReportTicketCard,
  type FeedbackDraft,
  type Goal,
  type GoalNewRepo,
  type GoalState,
  type GoalTask,
  type GoalTaskSize,
  type GoalTaskState,
  type Attachment,
  type MessageRole,
  type PermissionLevel,
  type RunnerMode,
  type SlashCommand,
  type SourceId,
  type Ticket,
  type ToolkitKind,
  type ToolkitUsageInfo,
  type MemoryUseHow,
  type AutoClaim,
  type AutomationRun,
  type AutomationStage,
  type CoverageRow,
  type CoverageState,
  type FindingClass,
  type QaFinding,
  type Space,
  type SpaceHire,
  type WorkerUsage,
  type WorkSetup,
  TOOLKIT_USAGE_DAYS,
} from '../protocol.js';
import { localDay } from '../game/index.js';
import { MemoryStore } from '../memory/store.js';

/** How many local days of Toolkit usage are kept. */
const TOOLKIT_USAGE_KEEP_DAYS = 90;

interface TicketRow {
  key: string;
  source: SourceId;
  summary: string;
  description: string | null;
  type: string | null;
  status: string | null;
  phase: string | null;
  points: number | null;
  url: string | null;
  assignees: string;
  assigned_to_me: number | null;
  repo: string | null;
  raw_json: string | null;
  fetched_at: string;
}

interface AgentRow {
  id: string;
  built_in_pam: number;
  ticket_key: string;
  ticket_summary: string;
  name: string;
  desk_index: number;
  space_id: string;
  status: string;
  bubble: string;
  repo_path: string;
  extra_repos: string;
  worktree_path: string;
  branch: string;
  base_branch: string;
  chat_id: string | null;
  pr_url: string | null;
  runner_mode: string;
  adopted: number;
  needs_brief: number;
  pr_owned: number;
  discuss: number;
  pr_watch: number;
  commands: string;
  kind: string;
  work_plan: string | null;
  work_setup: string | null;
  permission: string;
  model: string | null;
  effort: string | null;
  look: string | null;
  persona: string | null;
  persona_repo: string | null;
  instructions: string | null;
  conversation_id: number;
  last_error: string | null;
  error_type: string | null;
  error_action: string | null;
  created_at: string;
  ended_at: string | null;
  reviewer_id: string | null;
  reviewing_id: string | null;
  review_rounds: number;
  auto_start: number;
  pr_study: number | null;
  helping_id: string | null;
  helper_mode: string | null;
  helper_owns: string | null;
  approved_sha: string | null;
  review_stopped: number;
  goal_id: number | null;
}

function toTicket(row: TicketRow): Ticket {
  let assignees: string[] = [];
  try {
    const parsed = JSON.parse(row.assignees);
    if (Array.isArray(parsed)) assignees = parsed.filter((a): a is string => typeof a === 'string');
  } catch {
    // A malformed cache row should not stop the board from rendering.
  }
  return {
    key: row.key,
    source: row.source,
    summary: row.summary,
    description: row.description,
    type: row.type,
    status: row.status,
    phase: row.phase,
    points: row.points,
    url: row.url,
    assignees,
    assignedToMe: row.assigned_to_me === null ? null : row.assigned_to_me === 1,
    repo: row.repo,
    fetchedAt: row.fetched_at,
  };
}

function toMessage(r: unknown): Message {
  const row = r as {
    id: number; agent_id: string; conversation_id: number;
    role: string; text: string; attachments: string | null; plain: string | null; receipt: string | null; ticket: string | null; feedback: string | null; goal_id: number | null; created_at: string;
  };
  return {
    id: row.id,
    agentId: row.agent_id,
    conversationId: row.conversation_id,
    role: row.role as MessageRole,
    text: row.text,
    ...(row.plain ? { plain: row.plain } : {}),
    ...(row.attachments ? { attachments: JSON.parse(row.attachments) as Attachment[] } : {}),
    ...(row.receipt ? { receipt: JSON.parse(row.receipt) as ApiReceipt } : {}),
    ...(row.ticket ? { ticket: JSON.parse(row.ticket) as ReportTicketCard } : {}),
    ...(row.feedback ? { feedback: JSON.parse(row.feedback) as FeedbackDraft } : {}),
    ...(row.goal_id != null ? { goalId: row.goal_id } : {}),
    createdAt: row.created_at,
  };
}

interface SpaceRow {
  id: string;
  name: string;
  style: string | null;
  sort: number;
  hire: string | null;
}

function toSpace({ hire, ...space }: SpaceRow): Space {
  // A model and effort saved by an older office are left out, so no card starts on them.
  const { model: _model, effort: _effort, ...kept } = hire ? (JSON.parse(hire) as SpaceHire & { model?: string; effort?: string }) : {};
  return { ...space, ...(Object.keys(kept).length ? { hire: kept } : {}) };
}

/** Ideas with the Slack thread each came from, if one did. */
const IDEA_SELECT = 'SELECT ideas.*, slack_threads.url AS slack_url FROM ideas LEFT JOIN slack_threads ON slack_threads.idea_id = ideas.id';

/** The Slack thread an idea came from, and the follow-ups posted in it. */
export interface SlackThreadLink {
  ideaId: number;
  team: string;
  channel: string;
  threadTs: string;
  /** The thread's permalink. */
  url: string | null;
  /** Follow-ups posted there, by kind: pr, done, failed. */
  posted: string[];
}

interface IdeaRow {
  id: number;
  title: string;
  notes: string;
  lane: string;
  archived: number;
  repos: string;
  attachments: string;
  draft: string | null;
  planner_id: string | null;
  worker_id: string | null;
  ticket_source: string | null;
  ticket_key: string | null;
  ticket_url: string | null;
  ticket_closed_at: string | null;
  created_at: string;
  updated_at: string;
  /** From slack_threads, joined in. */
  slack_url: string | null;
}

function toIdea(row: IdeaRow): Idea {
  const attachments = safeJson(row.attachments);
  return {
    id: row.id,
    title: row.title,
    notes: row.notes,
    lane: row.lane as IdeaLane,
    archived: row.archived === 1,
    repos: stringList(row.repos),
    attachments: Array.isArray(attachments) ? (attachments as Attachment[]) : [],
    draft: row.draft ? (safeJson(row.draft) as TicketDraft | null) : null,
    plannerId: row.planner_id,
    workerId: row.worker_id,
    ticketSource: row.ticket_source as TrackerId | null,
    ticketKey: row.ticket_key,
    ticketUrl: row.ticket_url,
    ticketClosedAt: row.ticket_closed_at,
    slackUrl: row.slack_url ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toAgent(row: AgentRow): Agent {
  return {
    id: row.id,
    builtInPam: row.built_in_pam === 1,
    ticketKey: row.ticket_key,
    ticketSummary: row.ticket_summary,
    name: row.name,
    deskIndex: row.desk_index,
    spaceId: row.space_id,
    status: row.status as AgentStatus,
    bubble: row.bubble,
    // These three columns are NOT NULL from the first migration, so "no repo"
    // is stored as empty and mapped back here rather than rebuilding the table.
    repoPath: row.repo_path || null,
    extraRepos: stringList(row.extra_repos),
    worktreePath: row.worktree_path,
    branch: row.branch || null,
    baseBranch: row.base_branch || null,
    chatId: row.chat_id,
    prUrl: row.pr_url,
    runnerMode: row.runner_mode as RunnerMode,
    model: null,
    adopted: row.adopted === 1,
    needsBrief: row.needs_brief === 1,
    prOwned: row.pr_owned === 1,
    discuss: row.discuss === 1,
    prWatch: { on: row.pr_watch === 1, checking: false, lastCheckedAt: null, lastResult: null },
    commands: commandList(row.commands),
    kind: row.kind as AgentKind,
    workPlan: row.work_plan,
    workSetup: row.work_setup ? workSetupOf(safeJson(row.work_setup)) : null,
    permission: row.permission as PermissionLevel,
    chosenModel: row.model,
    effort: row.effort,
    look: cleanLook(row.look ? safeJson(row.look) : null),
    persona: row.persona,
    personaRepo: row.persona_repo,
    instructions: row.instructions,
    pendingPermission: null, // in-memory only; a request dies with its process
    pendingQuestion: null,
    suggestions: [],
    grants: [], // loaded separately, by whoever seats the agent
    conversationId: row.conversation_id,
    conversations: [],
    queuedMessages: 0,
    waitingMessages: [],
    sessionLive: false,
    runningSince: null,
    activity: 'idle',
    lastError: row.last_error,
    errorType: row.error_type as Agent['errorType'],
    errorAction: row.error_action as Agent['errorAction'],
    createdAt: row.created_at,
    endedAt: row.ended_at,
    reviewerId: row.reviewer_id,
    reviewingId: row.reviewing_id,
    reviewRounds: row.review_rounds,
    ...(row.auto_start === 1 ? { autoStart: true } : {}),
    ...(row.pr_study ? { prStudy: row.pr_study } : {}),
    ...(row.helping_id ? { helpingId: row.helping_id, helperMode: row.helper_mode as HelperMode, helperOwns: row.helper_owns } : {}),
    ...(row.approved_sha ? { approvedSha: row.approved_sha } : {}),
    ...(row.review_stopped === 1 ? { reviewStopped: true } : {}),
    ...(row.goal_id != null ? { goalId: row.goal_id } : {}),
  };
}

interface GoalRow {
  id: number;
  title: string;
  state: string;
  warnings: string;
  new_repos: string;
  removed: number;
  created_at: string;
  updated_at: string;
}

interface GoalTaskRow {
  goal_id: number;
  n: number;
  title: string;
  repo: string;
  brief: string;
  after: string;
  size: string | null;
  state: string;
  reason: string | null;
  agent_id: string | null;
  pr_url: string | null;
  review_stuck: number;
}

function toGoalTask(row: GoalTaskRow): GoalTask {
  return {
    n: row.n,
    title: row.title,
    repo: row.repo,
    brief: row.brief,
    after: numberList(row.after),
    size: row.size as GoalTaskSize | null,
    state: row.state as GoalTaskState,
    reason: row.reason,
    agentId: row.agent_id,
    prUrl: row.pr_url,
    ...(row.review_stuck ? { reviewStuck: true } : {}),
  };
}

/** Where a Slack job stands (issue #574), from the owner's mention to the merge. */
export type SlackJobStage = 'pending_repo' | 'reading' | 'reproducing' | 'ticket' | 'working' | 'pr' | 'merged' | 'unconfirmed' | 'stopped';

/** A step's post that the relay has not yet said it took, kept so a reconnect or restart sends it again with the same id. */
export interface PendingSlackPost {
  text: string;
  /** Pictures the worker shared, as the files in its uploads folder. */
  files: Attachment[];
  /** Repo names the post may carry, since the owner's workspace covers them. */
  allowRepos: string[];
  /** Times Slack has turned it down so far. */
  tries?: number;
}

/**
 * A bug-fix job the office took on from a Slack thread (issue #574): the
 * thread, the idea and worker it became, the repo, where it stands, and which
 * steps Pam has posted there by id, so nothing is posted twice.
 */
export interface SlackJobRecord {
  id: string;
  team: string;
  channel: string;
  threadTs: string;
  ideaId: number | null;
  agentId: string | null;
  repo: string | null;
  kind: 'bug' | 'feature';
  stage: SlackJobStage;
  ticketKey: string | null;
  ticketUrl: string | null;
  /** The first name of whoever reported it, for the ticket. */
  reporter: string;
  /** The repos Pam offered when she asked which one, by path. */
  candidates: string[];
  /** Step ids the relay said it posted. */
  posted: string[];
  pending: Record<string, PendingSlackPost>;
  /** How many of a repeatable step, such as a round of checks, have been posted. */
  counters: Record<string, number>;
  createdAt: string;
  updatedAt: string;
  /** When a job waiting on the owner's repo answer gives up. */
  expiresAt: string | null;
}

interface SlackJobRow {
  id: string;
  team: string;
  channel: string;
  thread_ts: string;
  idea_id: number | null;
  agent_id: string | null;
  repo: string | null;
  kind: string;
  stage: string;
  ticket_key: string | null;
  ticket_url: string | null;
  reporter: string;
  candidates: string;
  posted: string;
  pending: string;
  counters: string;
  created_at: string;
  updated_at: string;
  expires_at: string | null;
}

function toSlackJob(row: SlackJobRow): SlackJobRecord {
  const pending = safeJson(row.pending);
  const counters = safeJson(row.counters);
  return {
    id: row.id,
    team: row.team,
    channel: row.channel,
    threadTs: row.thread_ts,
    ideaId: row.idea_id,
    agentId: row.agent_id,
    repo: row.repo,
    kind: row.kind === 'feature' ? 'feature' : 'bug',
    stage: row.stage as SlackJobStage,
    ticketKey: row.ticket_key,
    ticketUrl: row.ticket_url,
    reporter: row.reporter,
    candidates: stringList(row.candidates),
    posted: stringList(row.posted),
    pending: pending && typeof pending === 'object' && !Array.isArray(pending) ? (pending as Record<string, PendingSlackPost>) : {},
    counters: counters && typeof counters === 'object' && !Array.isArray(counters) ? (counters as Record<string, number>) : {},
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    expiresAt: row.expires_at,
  };
}

export class Repositories {
  /** The office memory store for this database. */
  readonly memory: MemoryStore;
  /** Automatic QA and Auto-development's durable state. */
  readonly automation: AutomationStore;

  constructor(private db: Database) {
    this.memory = new MemoryStore(db);
    this.automation = new AutomationStore(db);
  }

  /** Counts account switches, so work started on one account can tell it must not write to the next. */
  generation = 0;

  /** Switches the active account database after all live work has stopped. */
  switchDatabase(next: Database): void {
    const previous = this.db;
    this.db = next;
    this.generation++;
    // Recreate memory store with new database
    (this as { memory: MemoryStore }).memory = new MemoryStore(next);
    (this as { automation: AutomationStore }).automation = new AutomationStore(next);
    previous.close();
  }

  /* ---------- tickets ---------- */

  /** Replaces the cached board in one transaction so a failed poll can't half-write it. */
  replaceTickets(source: SourceId, tickets: Ticket[], rawByKey: Map<string, unknown> = new Map()): void {
    const insert = this.db.prepare<[
      string, SourceId, string, string | null, string | null, string | null, string | null,
      number | null, string | null, string, number | null, string | null, string | null, string,
    ]>(`
      INSERT INTO tickets (key, source, summary, description, type, status, phase, points, url, assignees, assigned_to_me, repo, raw_json, fetched_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    this.db.transaction(() => {
      this.db.prepare('DELETE FROM tickets WHERE source = ?').run(source);
      for (const t of tickets) {
        const raw = rawByKey.get(t.key);
        insert.run(
          t.key, source, t.summary, t.description, t.type, t.status, t.phase, t.points, t.url,
          JSON.stringify(t.assignees), t.assignedToMe === null ? null : Number(t.assignedToMe),
          t.repo, raw === undefined ? null : JSON.stringify(raw),
          t.fetchedAt,
        );
      }
    })();
  }

  listTickets(): Ticket[] {
    return this.db.prepare('SELECT * FROM tickets ORDER BY key').all().map((r) => toTicket(r as TicketRow));
  }

  getTicket(key: string): Ticket | null {
    const row = this.db.prepare('SELECT * FROM tickets WHERE key = ?').get(key);
    return row ? toTicket(row as TicketRow) : null;
  }

  /* ---------- agents ---------- */

  /**
   * The next free `ASK-n` key for an ad-hoc job.
   *
   * Derived from the rows rather than a stored counter, so it survives a
   * restart without a migration. Finished agents keep their rows, so numbers
   * are never handed out twice.
   */
  nextAskNumber(): number {
    const rows = this.db
      .prepare("SELECT ticket_key FROM agents WHERE ticket_key LIKE 'ASK-%'")
      .all() as Array<{ ticket_key: string }>;
    let max = 0;
    for (const r of rows) {
      const n = Number(/^ASK-(\d+)$/.exec(r.ticket_key)?.[1] ?? 0);
      if (n > max) max = n;
    }
    return max + 1;
  }

  insertAgent(a: Agent): void {
    this.db.prepare(`
      INSERT INTO agents (id, built_in_pam, ticket_key, ticket_summary, name, desk_index, space_id, status, bubble,
                          repo_path, extra_repos, worktree_path, branch, base_branch, chat_id, pr_url,
                          runner_mode, adopted, discuss, kind, work_plan, work_setup, permission, model, effort, look, persona, persona_repo, instructions,
                          conversation_id, last_error, error_type, error_action, reviewer_id, reviewing_id, review_rounds,
                          auto_start, pr_study, helping_id, helper_mode, helper_owns, goal_id, created_at, ended_at)
      VALUES (@id, @built_in_pam, @ticket_key, @ticket_summary, @name, @desk_index, @space_id, @status, @bubble,
              @repo_path, @extra_repos, @worktree_path, @branch, @base_branch, @chat_id, @pr_url,
              @runner_mode, @adopted, @discuss, @kind, @work_plan, @work_setup, @permission, @model, @effort, @look, @persona, @persona_repo, @instructions,
              @conversation_id, @last_error, @error_type, @error_action, @reviewer_id, @reviewing_id, @review_rounds,
              @auto_start, @pr_study, @helping_id, @helper_mode, @helper_owns, @goal_id, @created_at, @ended_at)
    `).run({
      id: a.id,
      built_in_pam: a.builtInPam ? 1 : 0,
      ticket_key: a.ticketKey,
      ticket_summary: a.ticketSummary,
      name: a.name,
      desk_index: a.deskIndex,
      space_id: a.spaceId,
      status: a.status,
      bubble: a.bubble,
      repo_path: a.repoPath ?? '',
      extra_repos: JSON.stringify(a.extraRepos ?? []),
      worktree_path: a.worktreePath,
      branch: a.branch ?? '',
      base_branch: a.baseBranch ?? '',
      chat_id: a.chatId,
      pr_url: a.prUrl,
      runner_mode: a.runnerMode,
      adopted: a.adopted ? 1 : 0,
      discuss: a.discuss ? 1 : 0,
      kind: a.kind,
      work_plan: a.workPlan,
      work_setup: a.workSetup ? JSON.stringify(a.workSetup) : null,
      permission: a.permission,
      model: a.chosenModel,
      effort: a.effort,
      look: JSON.stringify(a.look),
      persona: a.persona,
      persona_repo: a.personaRepo ?? null,
      instructions: a.instructions,
      conversation_id: a.conversationId,
      last_error: a.lastError,
      error_type: a.errorType ?? null,
      error_action: a.errorAction ?? null,
      reviewer_id: a.reviewerId ?? null,
      reviewing_id: a.reviewingId ?? null,
      review_rounds: a.reviewRounds ?? 0,
      auto_start: a.autoStart ? 1 : 0,
      pr_study: a.prStudy ?? null,
      helping_id: a.helpingId ?? null,
      helper_mode: a.helperMode ?? null,
      helper_owns: a.helperOwns ?? null,
      goal_id: a.goalId ?? null,
      created_at: a.createdAt,
      ended_at: a.endedAt,
    });
  }

  updateAgent(
    id: string,
    patch: Partial<
      Pick<
        Agent,
        | 'name'
        | 'ticketSummary'
        | 'permission'
        | 'chosenModel'
        | 'effort'
        | 'look'
        | 'status'
        | 'bubble'
        | 'chatId'
        | 'prUrl'
        | 'lastError'
        | 'errorType'
        | 'errorAction'
        | 'endedAt'
        | 'deskIndex'
        | 'spaceId'
        | 'runnerMode'
        | 'conversationId'
        | 'workPlan'
        | 'workSetup'
        | 'worktreePath'
        | 'branch'
        | 'baseBranch'
        | 'repoPath'
        | 'extraRepos'
        | 'adopted'
        | 'needsBrief'
        | 'prOwned'
        | 'discuss'
        | 'commands'
        | 'reviewerId'
        | 'reviewingId'
        | 'reviewRounds'
        | 'approvedSha'
        | 'reviewStopped'
        | 'ticketKey'
        | 'kind'
        | 'autoStart'
      >
    > & { fired?: boolean; prWatchOn?: boolean },
  ): void {
    const columns: Record<string, string> = {
      name: 'name',
      ticketKey: 'ticket_key',
      ticketSummary: 'ticket_summary',
      kind: 'kind',
      autoStart: 'auto_start',
      permission: 'permission',
      chosenModel: 'model',
      effort: 'effort',
      look: 'look',
      status: 'status',
      bubble: 'bubble',
      chatId: 'chat_id',
      prUrl: 'pr_url',
      lastError: 'last_error',
      errorType: 'error_type',
      errorAction: 'error_action',
      endedAt: 'ended_at',
      fired: 'fired',
      deskIndex: 'desk_index',
      spaceId: 'space_id',
      runnerMode: 'runner_mode',
      conversationId: 'conversation_id',
      workPlan: 'work_plan',
      workSetup: 'work_setup',
      worktreePath: 'worktree_path',
      branch: 'branch',
      baseBranch: 'base_branch',
      repoPath: 'repo_path',
      extraRepos: 'extra_repos',
      adopted: 'adopted',
      needsBrief: 'needs_brief',
      prOwned: 'pr_owned',
      discuss: 'discuss',
      prWatchOn: 'pr_watch',
      commands: 'commands',
      reviewerId: 'reviewer_id',
      reviewingId: 'reviewing_id',
      reviewRounds: 'review_rounds',
      approvedSha: 'approved_sha',
      reviewStopped: 'review_stopped',
    };
    const notNull = new Set(['branch', 'baseBranch', 'repoPath']);
    const sets: string[] = [];
    const values: Array<string | number | null> = [];
    for (const [key, value] of Object.entries(patch)) {
      const column = columns[key];
      if (!column) continue;
      sets.push(`${column} = ?`);
      // The look, the commands and the extra repos are object-valued, stored as JSON.
      const stored = key === 'look' || (key === 'workSetup' && value) ? JSON.stringify(value) : key === 'commands' || key === 'extraRepos' ? JSON.stringify(value ?? []) : key === 'fired' || key === 'adopted' || key === 'needsBrief' || key === 'prOwned' || key === 'discuss' || key === 'prWatchOn' || key === 'autoStart' || key === 'reviewStopped' ? (value ? 1 : 0) : value;
      values.push((stored as string | number | null) ?? (notNull.has(key) ? '' : null));
    }
    if (!sets.length) return;
    this.db.prepare(`UPDATE agents SET ${sets.join(', ')} WHERE id = ?`).run(...values, id);
  }

  /** Live agents only: anything still holding a desk. */
  listActiveAgents(): Agent[] {
    return this.db
      .prepare('SELECT * FROM agents WHERE ended_at IS NULL AND fired = 0 ORDER BY created_at')
      .all()
      .map((r) => toAgent(r as AgentRow));
  }

  builtInPam(): Agent | null {
    const row = this.db.prepare('SELECT * FROM agents WHERE built_in_pam = 1 LIMIT 1').get();
    return row ? toAgent(row as AgentRow) : null;
  }

  /** Every worker who has left the floor, newest first. */
  listEndedAgents(): Agent[] {
    return this.db
      .prepare('SELECT * FROM agents WHERE ended_at IS NOT NULL ORDER BY ended_at DESC')
      .all()
      .map((r) => toAgent(r as AgentRow));
  }

  /** The branches of a lead's split helpers that have left, which go once the lead has merged them. */
  helperBranches(leadId: string): string[] {
    return (this.db
      .prepare("SELECT branch FROM agents WHERE helping_id = ? AND helper_mode = 'split' AND ended_at IS NOT NULL AND branch <> ''")
      .all(leadId) as Array<{ branch: string }>).map((r) => r.branch);
  }

  isEnded(id: string): boolean {
    const row = this.db.prepare('SELECT ended_at FROM agents WHERE id = ?').get(id) as { ended_at: string | null } | undefined;
    return row?.ended_at !== null && row?.ended_at !== undefined;
  }

  isFired(id: string): boolean {
    const row = this.db.prepare('SELECT fired FROM agents WHERE id = ?').get(id) as { fired: number } | undefined;
    return row?.fired === 1;
  }

  /** The worktree of every worker still fired, so adoption leaves them be. */
  listFiredWorktreePaths(): string[] {
    return (this.db
      .prepare("SELECT DISTINCT worktree_path FROM agents WHERE fired = 1 AND worktree_path <> ''")
      .all() as { worktree_path: string }[]).map((r) => r.worktree_path);
  }

  /* ---------- spaces ---------- */

  /** In the order the space strip shows them. */
  listSpaces(): Space[] {
    return (this.db.prepare('SELECT id, name, style, sort, hire FROM spaces ORDER BY sort, created_at').all() as SpaceRow[]).map(toSpace);
  }

  getSpace(id: string): Space | null {
    const row = this.db.prepare('SELECT id, name, style, sort, hire FROM spaces WHERE id = ?').get(id) as SpaceRow | undefined;
    return row ? toSpace(row) : null;
  }

  insertSpace(space: Space): void {
    this.db
      .prepare('INSERT INTO spaces (id, name, style, sort, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(space.id, space.name, space.style, space.sort, new Date().toISOString());
  }

  updateSpace(id: string, patch: Partial<Pick<Space, 'name' | 'style'>>): void {
    if ('name' in patch) this.db.prepare('UPDATE spaces SET name = ? WHERE id = ?').run(patch.name, id);
    if ('style' in patch) this.db.prepare('UPDATE spaces SET style = ? WHERE id = ?').run(patch.style ?? null, id);
  }

  /** A space's hire settings in full, as saved; null for the defaults. */
  setSpaceHire(id: string, hire: SpaceHire | null): void {
    this.db.prepare('UPDATE spaces SET hire = ? WHERE id = ?').run(hire ? JSON.stringify(hire) : null, id);
  }

  /** Puts the spaces in the order given. */
  reorderSpaces(ids: string[]): void {
    const set = this.db.prepare('UPDATE spaces SET sort = ? WHERE id = ?');
    this.db.transaction(() => ids.forEach((id, i) => set.run(i, id)))();
  }

  deleteSpace(id: string): void {
    this.db.prepare('DELETE FROM spaces WHERE id = ?').run(id);
  }

  /** Every space drawn in one style switched to another, as when a generated office is deleted. True when any was. */
  restyleSpaces(from: string, to: string): boolean {
    return this.db.prepare('UPDATE spaces SET style = ? WHERE style = ?').run(to, from).changes > 0;
  }

  /* ---------- ideas ---------- */

  listIdeas(): Idea[] {
    return (this.db.prepare(`${IDEA_SELECT} ORDER BY ideas.updated_at DESC, ideas.id DESC`).all() as IdeaRow[]).map(toIdea);
  }

  getIdea(id: number): Idea | null {
    const row = this.db.prepare(`${IDEA_SELECT} WHERE ideas.id = ?`).get(id);
    return row ? toIdea(row as IdeaRow) : null;
  }

  insertIdea(title: string, notes: string, repos: string[] = []): Idea {
    const now = new Date().toISOString();
    const { lastInsertRowid } = this.db
      .prepare('INSERT INTO ideas (title, notes, repos, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
      .run(title, notes, JSON.stringify(repos), now, now);
    return this.getIdea(Number(lastInsertRowid))!;
  }

  /** Changes the given fields and stamps the idea as updated. */
  updateIdea(
    id: number,
    patch: Partial<
      Pick<Idea, 'title' | 'notes' | 'lane' | 'archived' | 'repos' | 'attachments' | 'draft' | 'plannerId' | 'workerId' | 'ticketSource' | 'ticketKey' | 'ticketUrl' | 'ticketClosedAt'>
    >,
  ): Idea | null {
    const columns: Record<string, string> = {
      title: 'title',
      notes: 'notes',
      lane: 'lane',
      archived: 'archived',
      repos: 'repos',
      attachments: 'attachments',
      draft: 'draft',
      plannerId: 'planner_id',
      workerId: 'worker_id',
      ticketSource: 'ticket_source',
      ticketKey: 'ticket_key',
      ticketUrl: 'ticket_url',
      ticketClosedAt: 'ticket_closed_at',
    };
    // Kept as JSON; a draft can also be cleared to null.
    const json = new Set(['repos', 'attachments', 'draft']);
    const sets: string[] = ['updated_at = ?'];
    const values: Array<string | number | null> = [new Date().toISOString()];
    for (const [key, value] of Object.entries(patch)) {
      const column = columns[key];
      if (!column || value === undefined) continue;
      sets.push(`${column} = ?`);
      values.push(key === 'archived' ? (value ? 1 : 0) : json.has(key) ? (value ? JSON.stringify(value) : null) : (value as string | null));
    }
    this.db.prepare(`UPDATE ideas SET ${sets.join(', ')} WHERE id = ?`).run(...values, id);
    return this.getIdea(id);
  }

  /* ---------- Slack threads (issue #546) ---------- */

  addSlackThread(ideaId: number, thread: Omit<SlackThreadLink, 'ideaId' | 'posted'>): void {
    this.db
      .prepare('INSERT OR REPLACE INTO slack_threads (idea_id, team, channel, thread_ts, url, posted, posted_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(ideaId, thread.team, thread.channel, thread.threadTs, thread.url, '[]', new Date().toISOString());
  }

  slackThread(ideaId: number): SlackThreadLink | null {
    const row = this.db.prepare('SELECT * FROM slack_threads WHERE idea_id = ?').get(ideaId) as
      | { idea_id: number; team: string; channel: string; thread_ts: string; url: string | null; posted: string }
      | undefined;
    return row ? { ideaId: row.idea_id, team: row.team, channel: row.channel, threadTs: row.thread_ts, url: row.url, posted: stringList(row.posted) } : null;
  }

  /** Records a follow-up posted in an idea's thread. */
  markSlackPosted(ideaId: number, kind: string): void {
    const thread = this.slackThread(ideaId);
    if (!thread || thread.posted.includes(kind)) return;
    this.db.prepare('UPDATE slack_threads SET posted = ? WHERE idea_id = ?').run(JSON.stringify([...thread.posted, kind]), ideaId);
  }

  /* ---------- Slack jobs (issue #574) ---------- */

  insertSlackJob(job: SlackJobRecord): void {
    this.db
      .prepare(`
        INSERT INTO slack_jobs (id, team, channel, thread_ts, idea_id, agent_id, repo, kind, stage, ticket_key, ticket_url, reporter,
                                candidates, posted, pending, counters, created_at, updated_at, expires_at)
        VALUES (@id, @team, @channel, @thread_ts, @idea_id, @agent_id, @repo, @kind, @stage, @ticket_key, @ticket_url, @reporter,
                @candidates, @posted, @pending, @counters, @created_at, @updated_at, @expires_at)
      `)
      .run({
        id: job.id,
        team: job.team,
        channel: job.channel,
        thread_ts: job.threadTs,
        idea_id: job.ideaId,
        agent_id: job.agentId,
        repo: job.repo,
        kind: job.kind,
        stage: job.stage,
        ticket_key: job.ticketKey,
        ticket_url: job.ticketUrl,
        reporter: job.reporter,
        candidates: JSON.stringify(job.candidates),
        posted: JSON.stringify(job.posted),
        pending: JSON.stringify(job.pending),
        counters: JSON.stringify(job.counters),
        created_at: job.createdAt,
        updated_at: job.updatedAt,
        expires_at: job.expiresAt,
      });
  }

  /** Writes a job back whole: it is small, and every change to it goes through one place. */
  saveSlackJob(job: SlackJobRecord): void {
    this.db
      .prepare(`
        UPDATE slack_jobs SET idea_id = ?, agent_id = ?, repo = ?, kind = ?, stage = ?, ticket_key = ?, ticket_url = ?, reporter = ?,
                              candidates = ?, posted = ?, pending = ?, counters = ?, updated_at = ?, expires_at = ?
        WHERE id = ?
      `)
      .run(
        job.ideaId,
        job.agentId,
        job.repo,
        job.kind,
        job.stage,
        job.ticketKey,
        job.ticketUrl,
        job.reporter,
        JSON.stringify(job.candidates),
        JSON.stringify(job.posted),
        JSON.stringify(job.pending),
        JSON.stringify(job.counters),
        new Date().toISOString(),
        job.expiresAt,
        job.id,
      );
  }

  getSlackJob(id: string): SlackJobRecord | null {
    const row = this.db.prepare('SELECT * FROM slack_jobs WHERE id = ?').get(id) as SlackJobRow | undefined;
    return row ? toSlackJob(row) : null;
  }

  /** The newest job in a thread, so the owner's next mention there can answer it. */
  slackJobByThread(team: string, channel: string, threadTs: string): SlackJobRecord | null {
    const row = this.db
      .prepare('SELECT * FROM slack_jobs WHERE team = ? AND channel = ? AND thread_ts = ? ORDER BY created_at DESC LIMIT 1')
      .get(team, channel, threadTs) as SlackJobRow | undefined;
    return row ? toSlackJob(row) : null;
  }

  slackJobByAgent(agentId: string): SlackJobRecord | null {
    const row = this.db.prepare('SELECT * FROM slack_jobs WHERE agent_id = ? ORDER BY created_at DESC LIMIT 1').get(agentId) as SlackJobRow | undefined;
    return row ? toSlackJob(row) : null;
  }

  /** Every job still going: not merged, stopped or past its wait. */
  listOpenSlackJobs(): SlackJobRecord[] {
    return (this.db.prepare("SELECT * FROM slack_jobs WHERE stage NOT IN ('merged', 'stopped') ORDER BY created_at").all() as SlackJobRow[]).map(toSlackJob);
  }

  /* ---------- goals (issue #72) ---------- */

  /** Saves a new goal with its tasks, and returns it with its id. */
  insertGoal(goal: Omit<Goal, 'id' | 'removed' | 'createdAt' | 'updatedAt'>): Goal {
    const now = new Date().toISOString();
    const id = this.db.transaction(() => {
      const info = this.db
        .prepare('INSERT INTO goals (title, state, warnings, new_repos, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(goal.title, goal.state, JSON.stringify(goal.warnings), JSON.stringify(goal.newRepos), now, now);
      const id = Number(info.lastInsertRowid);
      this.writeGoalTasks(id, goal.tasks);
      return id;
    })();
    return { ...goal, id, removed: false, createdAt: now, updatedAt: now };
  }

  /** Writes a goal back whole, tasks and all: it is small, and every change to it goes through one place. */
  saveGoal(goal: Goal): Goal {
    const updatedAt = new Date().toISOString();
    this.db.transaction(() => {
      this.db
        .prepare('UPDATE goals SET title = ?, state = ?, warnings = ?, new_repos = ?, removed = ?, updated_at = ? WHERE id = ?')
        .run(goal.title, goal.state, JSON.stringify(goal.warnings), JSON.stringify(goal.newRepos), goal.removed ? 1 : 0, updatedAt, goal.id);
      this.db.prepare('DELETE FROM goal_tasks WHERE goal_id = ?').run(goal.id);
      this.writeGoalTasks(goal.id, goal.tasks);
    })();
    return { ...goal, updatedAt };
  }

  private writeGoalTasks(goalId: number, tasks: GoalTask[]): void {
    const insert = this.db.prepare(`
      INSERT INTO goal_tasks (goal_id, n, title, repo, brief, after, size, state, reason, agent_id, pr_url, review_stuck)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const t of tasks) insert.run(goalId, t.n, t.title, t.repo, t.brief, JSON.stringify(t.after), t.size, t.state, t.reason, t.agentId, t.prUrl, t.reviewStuck ? 1 : 0);
  }

  getGoal(id: number): Goal | null {
    const row = this.db.prepare('SELECT * FROM goals WHERE id = ?').get(id) as GoalRow | undefined;
    return row ? this.toGoal(row) : null;
  }

  /** Goals newest first, those in `states` only when given, the first `limit` only when given. */
  listGoals(states?: readonly GoalState[], limit = -1): Goal[] {
    const rows = (states
      ? this.db.prepare(`SELECT * FROM goals WHERE state IN (${states.map(() => '?').join(', ')}) ORDER BY id DESC LIMIT ?`).all(...states, limit)
      : this.db.prepare('SELECT * FROM goals ORDER BY id DESC LIMIT ?').all(limit)) as GoalRow[];
    return rows.map((row) => this.toGoal(row));
  }

  /** Whether this office has ever had a goal, so Pam's goal tools and brief are hers. */
  hasGoals(): boolean {
    return !!this.db.prepare('SELECT 1 FROM goals LIMIT 1').get();
  }

  private toGoal(row: GoalRow): Goal {
    const tasks = (this.db.prepare('SELECT * FROM goal_tasks WHERE goal_id = ? ORDER BY n').all(row.id) as GoalTaskRow[]).map(toGoalTask);
    return {
      id: row.id,
      title: row.title,
      state: row.state as GoalState,
      tasks,
      warnings: stringList(row.warnings),
      newRepos: newRepoList(row.new_repos),
      removed: row.removed === 1,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  /** Every message a worker has had, across its conversations, oldest first. */
  listAgentMessages(agentId: string): Message[] {
    return this.db.prepare('SELECT * FROM messages WHERE agent_id = ? ORDER BY id').all(agentId).map(toMessage);
  }

  getAgent(id: string): Agent | null {
    const row = this.db.prepare('SELECT * FROM agents WHERE id = ?').get(id);
    return row ? toAgent(row as AgentRow) : null;
  }

  findActiveAgentByTicket(key: string): Agent | null {
    const row = this.db.prepare('SELECT * FROM agents WHERE ticket_key = ? AND ended_at IS NULL').get(key);
    return row ? toAgent(row as AgentRow) : null;
  }

  /**
   * A process never survives a restart, so anything mid-flight comes back as
   * 'idle' with its chat id intact, ready for Resume.
   */
  demoteRunningAgentsOnBoot(): Array<{ id: string; status: AgentStatus }> {
    const running = "('starting','working','needs_you','reviewing','fixing_findings')";
    const rows = this.db
      .prepare(`SELECT id, status FROM agents WHERE ended_at IS NULL AND status IN ${running} ORDER BY created_at`)
      .all() as Array<{ id: string; status: AgentStatus }>;
    if (rows.length) {
      this.db.prepare(`
        UPDATE agents SET status = 'idle', bubble = 'Stopped when the office closed. Resume me?'
        WHERE ended_at IS NULL AND status IN ${running}
      `).run();
    }
    return rows;
  }

  /**
   * Workers left in `error` by something a fresh process can get past: a crash,
   * a dropped connection, a busy service. Sign-in, quota, a missing CLI or a
   * model that is not there would fail again, so they wait for the user.
   */
  listRetryableErroredAgents(): string[] {
    return (this.db
      .prepare(`
        SELECT id FROM agents
        WHERE ended_at IS NULL AND fired = 0 AND built_in_pam = 0 AND status = 'error'
          AND error_type IN ('process','connection','overloaded','rate_limit')
        ORDER BY created_at
      `)
      .all() as Array<{ id: string }>).map((r) => r.id);
  }

  /* ---------- standing approvals ---------- */

  /** The office's, shared by every worker. */
  listGrants(): Grant[] {
    return this.db
      .prepare('SELECT * FROM grants ORDER BY id')
      .all()
      .map((r) => {
        const row = r as { id: number; rule_key: string; label: string; created_at: string };
        return { id: row.id, key: row.rule_key, label: row.label, createdAt: row.created_at };
      });
  }

  /** Idempotent: granting the same rule twice leaves the first one in place. */
  addGrant(key: string, label: string): void {
    this.db
      .prepare(
        `INSERT INTO grants (rule_key, label, created_at) VALUES (?, ?, ?)
         ON CONFLICT (rule_key) DO NOTHING`,
      )
      .run(key, label, new Date().toISOString());
  }

  removeGrant(id: number): void {
    this.db.prepare('DELETE FROM grants WHERE id = ?').run(id);
  }

  /* ---------- PR watching ---------- */

  /** The PR watcher's saved watch of a PR, as the JSON it wrote. */
  getPrWatch(prUrl: string): string | null {
    const row = this.db.prepare('SELECT state FROM pr_watches WHERE pr_url = ?').get(prUrl) as { state: string } | undefined;
    return row?.state ?? null;
  }

  savePrWatch(prUrl: string, state: string): void {
    this.db
      .prepare(
        `INSERT INTO pr_watches (pr_url, state, updated_at) VALUES (?, ?, ?)
         ON CONFLICT (pr_url) DO UPDATE SET state = excluded.state, updated_at = excluded.updated_at`,
      )
      .run(prUrl, state, new Date().toISOString());
  }

  deletePrWatch(prUrl: string): void {
    this.db.prepare('DELETE FROM pr_watches WHERE pr_url = ?').run(prUrl);
  }

  /** Forgets every saved watch but those of these PRs. */
  keepPrWatches(prUrls: string[]): void {
    const keep = new Set(prUrls);
    const drop = this.db.prepare('DELETE FROM pr_watches WHERE pr_url = ?');
    for (const url of this.db.prepare('SELECT pr_url FROM pr_watches').pluck().all() as string[]) {
      if (!keep.has(url)) drop.run(url);
    }
  }

  /** Whether the user ever wrote to this agent, in any of its chats. */
  hasUserMessage(agentId: string): boolean {
    return !!this.db.prepare("SELECT 1 FROM messages WHERE agent_id = ? AND role = 'you' LIMIT 1").get(agentId);
  }

  /** Who left a review comment the office sent this worker, found by the comment's link. */
  reviewThreadReviewer(agentId: string, url: string): string | null {
    return (this.db.prepare('SELECT reviewer FROM review_threads WHERE agent_id = ? AND url = ?').pluck().get(agentId, url) as string | undefined) ?? null;
  }

  addReviewThreads(agentId: string, threads: Array<{ reviewer: string; url: string }>): void {
    const add = this.db.prepare(
      `INSERT INTO review_threads (agent_id, url, reviewer) VALUES (?, ?, ?)
       ON CONFLICT (agent_id, url) DO UPDATE SET reviewer = excluded.reviewer`,
    );
    for (const t of threads) add.run(agentId, t.url, t.reviewer);
  }

  deleteReviewThreads(agentId: string): void {
    this.db.prepare('DELETE FROM review_threads WHERE agent_id = ?').run(agentId);
  }

  /* ---------- conversations ---------- */

  /** Newest first, which is the order the History menu wants them in. */
  listConversations(agentId: string): Conversation[] {
    return this.db
      .prepare(`
        SELECT c.*, (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.id) AS n
        FROM conversations c WHERE c.agent_id = ? ORDER BY c.id DESC
      `)
      .all(agentId)
      .map((r) => {
        const row = r as { id: number; chat_id: string | null; title: string; created_at: string; n: number };
        return {
          id: row.id,
          chatId: row.chat_id,
          title: row.title,
          messageCount: row.n,
          createdAt: row.created_at,
        };
      });
  }

  startConversation(agentId: string, title = ''): number {
    const info = this.db
      .prepare('INSERT INTO conversations (agent_id, chat_id, title, created_at) VALUES (?, NULL, ?, ?)')
      .run(agentId, title, new Date().toISOString());
    return Number(info.lastInsertRowid);
  }

  getConversation(agentId: string, id: number): Conversation | null {
    return this.listConversations(agentId).find((c) => c.id === id) ?? null;
  }

  /**
   * Remembers the Cursor session behind a conversation, so reopening it later
   * resumes that chat rather than starting a blank one.
   */
  setConversationChatId(id: number, chatId: string | null): void {
    this.db.prepare('UPDATE conversations SET chat_id = ? WHERE id = ?').run(chatId, id);
  }

  /** How full a conversation's context was at its last report, or null. */
  conversationContext(id: number): ContextUsage | null {
    const row = this.db.prepare('SELECT context FROM conversations WHERE id = ?').get(id) as { context: string | null } | undefined;
    return row?.context ? (JSON.parse(row.context) as ContextUsage) : null;
  }

  setConversationContext(id: number, context: ContextUsage | null): void {
    this.db.prepare('UPDATE conversations SET context = ? WHERE id = ?').run(context ? JSON.stringify(context) : null, id);
  }

  /** Set once, from the first thing the user says in a conversation. An Ask's is renamed later. */
  nameConversationIfUnnamed(id: number, title: string): void {
    this.db.prepare("UPDATE conversations SET title = ? WHERE id = ? AND title = ''").run(title, id);
  }

  /** An Ask's conversation, renamed as it becomes clear what it is about. */
  renameConversation(id: number, title: string): void {
    this.db.prepare('UPDATE conversations SET title = ? WHERE id = ?').run(title, id);
  }

  /* ---------- messages ---------- */

  addMessage(
    agentId: string,
    conversationId: number,
    role: MessageRole,
    text: string,
    attachments: Attachment[] = [],
    plain: string | null = null,
    receipt: ApiReceipt | null = null,
    ticket: ReportTicketCard | null = null,
    feedback: FeedbackDraft | null = null,
    goalId: number | null = null,
  ): Message {
    const createdAt = new Date().toISOString();
    const info = this.db
      .prepare('INSERT INTO messages (agent_id, conversation_id, role, text, attachments, plain, receipt, ticket, feedback, goal_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(agentId, conversationId, role, text, attachments.length ? JSON.stringify(attachments) : null, plain, receipt ? JSON.stringify(receipt) : null, ticket ? JSON.stringify(ticket) : null, feedback ? JSON.stringify(feedback) : null, goalId, createdAt);
    return {
      id: Number(info.lastInsertRowid),
      agentId,
      conversationId,
      role,
      text,
      ...(plain ? { plain } : {}),
      ...(attachments.length ? { attachments } : {}),
      ...(receipt ? { receipt } : {}),
      ...(ticket ? { ticket } : {}),
      ...(feedback ? { feedback } : {}),
      ...(goalId != null ? { goalId } : {}),
      createdAt,
    };
  }

  /** Replaces a message's ticket card, as when its ticket is filed. */
  setMessageTicket(agentId: string, id: number, ticket: ReportTicketCard): void {
    this.db.prepare('UPDATE messages SET ticket = ? WHERE agent_id = ? AND id = ?').run(JSON.stringify(ticket), agentId, id);
  }

  /** How many check_api receipts are in the worker's chats, for the next one's number. */
  countReceipts(agentId: string): number {
    return (this.db.prepare('SELECT COUNT(*) AS n FROM messages WHERE agent_id = ? AND receipt IS NOT NULL').get(agentId) as { n: number }).n;
  }

  /** One message of a worker's, or null. */
  getMessage(agentId: string, id: number): Message | null {
    const row = this.db.prepare('SELECT * FROM messages WHERE agent_id = ? AND id = ?').get(agentId, id);
    return row ? toMessage(row) : null;
  }

  listMessages(conversationId: number): Message[] {
    return this.db
      .prepare('SELECT * FROM messages WHERE conversation_id = ? ORDER BY id')
      .all(conversationId)
      .map(toMessage);
  }

  /**
   * A worker's last words in a conversation, as lastSaid reads them from the
   * whole history: from their newest message with any words in it, so a reply
   * that is only a picture or blank leaves the one before it. '' before any.
   */
  lastSaidIn(conversationId: number): string {
    const rows = this.db.prepare("SELECT agent_id, text FROM messages WHERE conversation_id = ? AND role = 'agent' ORDER BY id DESC").iterate(conversationId) as Iterable<{ agent_id: string; text: string }>;
    for (const row of rows) {
      const said = lastSaid([{ role: 'agent', agentId: row.agent_id, text: row.text }]).get(row.agent_id);
      if (said) return said;
    }
    return '';
  }

  /**
   * Messages for every live agent, for the first-paint snapshot — but only
   * from the conversation each one has open. An earlier conversation is
   * fetched on demand, since there is no telling how many there are.
   */
  listMessagesForActiveAgents(): Message[] {
    return this.db
      .prepare(`
        SELECT m.* FROM messages m
        JOIN agents a ON a.id = m.agent_id AND a.conversation_id = m.conversation_id
        WHERE a.ended_at IS NULL ORDER BY m.id
      `)
      .all()
      .map(toMessage);
  }

  /* ---------- stream log ---------- */

  appendStream(agentId: string, lines: string[]): void {
    if (!lines.length) return;
    const next = (this.db
      .prepare('SELECT COALESCE(MAX(seq), 0) AS m FROM stream_log WHERE agent_id = ?')
      .get(agentId) as { m: number }).m;
    const insert = this.db.prepare('INSERT INTO stream_log (agent_id, seq, line) VALUES (?, ?, ?)');
    this.db.transaction(() => {
      lines.forEach((line, i) => insert.run(agentId, next + i + 1, line));
      this.db
        .prepare('DELETE FROM stream_log WHERE agent_id = ? AND seq <= ?')
        .run(agentId, next + lines.length - STREAM_LOG_LIMIT);
    })();
  }

  listStream(agentId: string): string[] {
    return (this.db
      .prepare('SELECT line FROM stream_log WHERE agent_id = ? ORDER BY seq')
      .all(agentId) as Array<{ line: string }>).map((r) => r.line);
  }

  /* ---------- done ---------- */

  addDone(entry: DoneEntry): void {
    this.db
      .prepare(`
        INSERT INTO done (ticket_key, title, points, pr_url, done_at) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(ticket_key) DO UPDATE SET title = excluded.title, points = excluded.points,
          pr_url = excluded.pr_url, done_at = excluded.done_at
      `)
      .run(entry.ticketKey, entry.title, entry.points, entry.prUrl, entry.doneAt);
  }

  listDone(): DoneEntry[] {
    return (this.db.prepare('SELECT * FROM done ORDER BY done_at DESC').all() as Array<{
      ticket_key: string; title: string; points: number; pr_url: string | null; done_at: string;
    }>).map((r) => ({
      ticketKey: r.ticket_key, title: r.title, points: r.points, prUrl: r.pr_url, doneAt: r.done_at,
    }));
  }

  countDoneSince(isoDay: string): number {
    return (this.db
      .prepare('SELECT COUNT(*) AS n FROM done WHERE done_at >= ?')
      .get(isoDay) as { n: number }).n;
  }

  countDone(): number {
    return (this.db.prepare('SELECT COUNT(*) AS n FROM done').get() as { n: number }).n;
  }

  countDoneWithPr(): number {
    return (this.db.prepare("SELECT COUNT(*) AS n FROM done WHERE pr_url IS NOT NULL AND pr_url <> ''").get() as { n: number }).n;
  }

  countAgents(): number {
    return (this.db.prepare('SELECT COUNT(*) AS n FROM agents WHERE built_in_pam = 0').get() as { n: number }).n;
  }

  /* ---------- the office's day ---------- */

  /** Records one moment of the day: what kind, who and when, and nothing about the work itself. */
  addOfficeEvent(kind: OfficeEventKind, workerId: string | null, workerName: string, at = new Date().toISOString()): void {
    this.db
      .prepare('INSERT INTO office_events (kind, worker_id, worker_name, at) VALUES (?, ?, ?, ?)')
      .run(kind, workerId, workerName, at);
  }

  /**
   * The moments from `from` up to `to` (ISO times), oldest first, and the
   * workers in them with their looks. Before the record began, a day has
   * only its hires and finished tickets, from the agents and done tables.
   * Ticket titles come from the done table, and only when `titles` asks.
   */
  getOfficeDay(from: string, to: string, titles: boolean): OfficeDay {
    type Row = { kind: OfficeEventKind; worker_id: string | null; worker_name: string; at: string; title: string | null };
    const titleOf = titles
      ? `(SELECT d.title FROM done d JOIN agents a ON a.ticket_key = d.ticket_key WHERE a.id = e.worker_id ORDER BY d.done_at DESC LIMIT 1)`
      : 'NULL';
    const rows = this.db
      .prepare(`
        SELECT e.kind, e.worker_id, e.worker_name, e.at, CASE WHEN e.kind = 'done' THEN ${titleOf} END AS title
        FROM office_events e WHERE e.at >= ? AND e.at < ? ORDER BY e.at, e.id
      `)
      .all(from, to) as Row[];

    const since = this.getMeta('office_events_since') ?? from;
    if (from < since) {
      const until = to < since ? to : since;
      const hires = this.db
        .prepare(`
          SELECT 'hire' AS kind, id AS worker_id, name AS worker_name, created_at AS at, NULL AS title
          FROM agents WHERE built_in_pam = 0 AND created_at >= ? AND created_at < ?
        `)
        .all(from, until) as Row[];
      const done = this.db
        .prepare(`
          SELECT 'done' AS kind, a.id AS worker_id, COALESCE(a.name, '') AS worker_name, d.done_at AS at, ${titles ? 'd.title' : 'NULL'} AS title, d.pr_url
          FROM done d
          LEFT JOIN agents a ON a.id = (SELECT id FROM agents WHERE ticket_key = d.ticket_key AND built_in_pam = 0 ORDER BY created_at DESC LIMIT 1)
          WHERE d.done_at >= ? AND d.done_at < ?
        `)
        .all(from, until) as Array<Row & { pr_url: string | null }>;
      // When a PR opened isn't kept, only that the ticket had one: its moment comes just before the ticket's.
      const made = done.flatMap(({ pr_url, ...d }) => (pr_url ? [{ ...d, kind: 'pr' as const, title: null }, d] : [d]));
      rows.unshift(...[...hires, ...made].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0)));
    }

    const events: OfficeEvent[] = rows.map((r) => ({
      kind: r.kind,
      workerId: r.worker_id,
      workerName: r.worker_name,
      at: r.at,
      ...(titles && r.title ? { title: r.title } : {}),
    }));
    const ids = [...new Set(events.map((e) => e.workerId).filter((id): id is string => !!id))];
    const found = ids.length
      ? (this.db.prepare(`SELECT id, name, look FROM agents WHERE id IN (${ids.map(() => '?').join(',')})`).all(...ids) as Array<{ id: string; name: string; look: string | null }>)
      : [];
    const byId = new Map(found.map((a) => [a.id, a]));
    const workers: DayWorker[] = ids.map((id) => {
      const a = byId.get(id);
      const named = events.find((e) => e.workerId === id)?.workerName ?? '';
      return { id, name: a?.name ?? named, look: a?.look ? cleanLook(safeJson(a.look)) : null };
    });
    return { from, to, events, workers };
  }

  /* ---------- Toolkit usage ---------- */

  /** Counts one use of a Toolkit item on its local day. */
  recordToolkitUse(kind: ToolkitKind, itemKey: string, at = new Date()): void {
    this.db
      .prepare(`
        INSERT INTO toolkit_usage (kind, item_key, day, count, last_used_at) VALUES (?, ?, ?, 1, ?)
        ON CONFLICT (kind, item_key, day) DO UPDATE SET count = count + 1, last_used_at = excluded.last_used_at
      `)
      .run(kind, itemKey, localDay(at), at.toISOString());
  }

  /** Each item's uses over the last `days` local days, today among them. Items not used in them are left out. */
  listToolkitUsage(days = TOOLKIT_USAGE_DAYS, now = new Date()): ToolkitUsageInfo[] {
    const since = localDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() - (days - 1)));
    return (this.db
      .prepare(`
        SELECT kind, item_key, SUM(count) AS n, MAX(last_used_at) AS last FROM toolkit_usage
        WHERE day >= ? GROUP BY kind, item_key ORDER BY kind, item_key
      `)
      .all(since) as Array<{ kind: ToolkitKind; item_key: string; n: number; last: string }>)
      .map((r) => ({ kind: r.kind, itemKey: r.item_key, count: r.n, lastUsedAt: r.last }));
  }

  /** Forgets an item's uses, for one deleted from the Toolkit. */
  deleteToolkitUsage(kind: ToolkitKind, itemKey: string): void {
    this.db.prepare('DELETE FROM toolkit_usage WHERE kind = ? AND item_key = ?').run(kind, itemKey);
  }

  /** Drops the days older than the last `keepDays`. */
  purgeToolkitUsage(keepDays = TOOLKIT_USAGE_KEEP_DAYS, now = new Date()): void {
    const since = localDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() - (keepDays - 1)));
    this.db.prepare('DELETE FROM toolkit_usage WHERE day < ?').run(since);
  }

  /* ---------- one worker's usage ---------- */

  /** Counts one use of a Toolkit item by a worker. A worker the office no longer has is left out. */
  recordWorkerToolkitUse(workerId: string, kind: ToolkitKind, itemKey: string, at = new Date()): void {
    const when = at.toISOString();
    this.db
      .prepare(`
        INSERT INTO worker_toolkit_usage (worker_id, kind, item_key, count, first_used_at, last_used_at)
        SELECT ?, ?, ?, 1, ?, ? WHERE EXISTS (SELECT 1 FROM agents WHERE id = ?)
        ON CONFLICT (worker_id, kind, item_key) DO UPDATE SET count = count + 1, last_used_at = excluded.last_used_at
      `)
      .run(workerId, kind, itemKey, when, when, workerId);
  }

  /** The Toolkit items a worker used, most used first. */
  listWorkerToolkitUsage(workerId: string): Array<Omit<WorkerUsage['toolkit'][number], 'name'>> {
    return (this.db
      .prepare('SELECT kind, item_key, count, last_used_at FROM worker_toolkit_usage WHERE worker_id = ? ORDER BY count DESC, last_used_at DESC')
      .all(workerId) as Array<{ kind: ToolkitKind; item_key: string; count: number; last_used_at: string }>)
      .map((r) => ({ kind: r.kind, itemKey: r.item_key, count: r.count, lastUsedAt: r.last_used_at }));
  }

  /** What a worker drew on: its Toolkit items, unnamed, and the lessons it read and saved. */
  workerUsage(workerId: string): Omit<WorkerUsage, 'toolkit'> & { toolkit: Array<Omit<WorkerUsage['toolkit'][number], 'name'>> } {
    const memoriesUsed = (this.db
      .prepare(`
        SELECT m.id, m.repo, m.lesson, u.how, u.used_at FROM memory_uses u JOIN memories m ON m.id = u.memory_id
        WHERE u.worker_id = ? ORDER BY u.used_at DESC, m.id
      `)
      .all(workerId) as Array<{ id: number; repo: string; lesson: string; how: MemoryUseHow; used_at: string }>)
      .map((r) => ({ id: r.id, repo: r.repo, lesson: r.lesson, how: r.how, usedAt: r.used_at }));
    const memoriesAdded = (this.db
      .prepare('SELECT id, repo, lesson, created_at FROM memories WHERE worker_id = ? ORDER BY created_at DESC, id DESC')
      .all(workerId) as Array<{ id: number; repo: string; lesson: string; created_at: string }>)
      .map((r) => ({ id: r.id, repo: r.repo, lesson: r.lesson, createdAt: r.created_at }));
    return { toolkit: this.listWorkerToolkitUsage(workerId), memoriesUsed, memoriesAdded };
  }

  /* ---------- game ---------- */

  /** The first-day quests: done, skipped, and whether the guide was sent away. */
  getOnboarding(): Onboarding {
    const rows = this.db.prepare('SELECT quest, state FROM onboarding').all() as Array<{ quest: string; state: string }>;
    const questIds = new Set<string>(QUESTS.map((quest) => quest.id));
    const ids = (state: string) => rows.filter((r) => r.state === state && questIds.has(r.quest)).map((r) => r.quest as QuestId);
    // A replay saved by an older first day names a step that is gone: start it from the top.
    const replay = rows.find((r) => r.quest === 'tour' && r.state.startsWith('replay:'))?.state.slice('replay:'.length);
    const seenHints = rows
      .filter((r) => r.quest.startsWith('hint:') && r.state === 'seen')
      .map((r) => r.quest.slice('hint:'.length) as HintId);
    return {
      done: ids('done'),
      skipped: ids('skipped'),
      tourDismissed: rows.some((r) => r.quest === 'tour' && r.state === 'dismissed'),
      tourReplay: replay === undefined ? null : questIds.has(replay) ? (replay as QuestId) : QUESTS[0]!.id,
      seenHints,
    };
  }

  /** Records a one-time hint as seen. Returns false when it was already seen. */
  markHintSeen(hintId: HintId): boolean {
    const { changes } = this.db
      .prepare('INSERT OR IGNORE INTO onboarding (quest, state, at) VALUES (?, ?, ?)')
      .run(`hint:${hintId}`, 'seen', new Date().toISOString());
    return changes > 0;
  }

  /** Records a quest's state. Returns false when it was already recorded, so its XP is paid only once. */
  markQuest(quest: QuestId, state: 'done' | 'skipped'): boolean {
    const { changes } = this.db
      .prepare('INSERT OR IGNORE INTO onboarding (quest, state, at) VALUES (?, ?, ?)')
      .run(quest, state, new Date().toISOString());
    return changes > 0;
  }

  /** Whether a one-time onboarding step or reward has been claimed. */
  onboardingDone(id: string): boolean {
    return !!this.db.prepare('SELECT 1 FROM onboarding WHERE quest = ?').get(id);
  }

    /** Claims and pays a one-time onboarding reward in one transaction. */
  completeOnboardingReward(id: string, award: () => void): boolean {
    return this.db.transaction(() => {
      const { changes } = this.db
        .prepare("INSERT OR IGNORE INTO onboarding (quest, state, at) VALUES (?, 'done', ?)")
        .run(id, new Date().toISOString());
      if (changes === 0) return false;
      award();
      return true;
    })();
  }

  setTourDismissed(dismissed: boolean): void {
    if (dismissed) {
      this.db
        .prepare("INSERT OR REPLACE INTO onboarding (quest, state, at) VALUES ('tour', 'dismissed', ?)")
        .run(new Date().toISOString());
    } else {
      this.db.prepare("DELETE FROM onboarding WHERE quest = 'tour'").run();
    }
  }

  restartTour(first: QuestId): Onboarding {
    this.db
      .prepare("INSERT OR REPLACE INTO onboarding (quest, state, at) VALUES ('tour', ?, ?)")
      .run(`replay:${first}`, new Date().toISOString());
    return this.getOnboarding();
  }


  getGame(): GameState {
    const row = this.db.prepare('SELECT xp, level, streak, streak_last_day FROM game WHERE id = 1').get() as {
      xp: number; level: number; streak: number; streak_last_day: string | null;
    };
    const level = levelForXp(row.xp);
    return {
      xp: row.xp,
      level,
      xpIntoLevel: row.xp - xpForLevel(level),
      xpPerLevel: xpToNext(level),
      streak: row.streak,
      streakLastDay: row.streak_last_day,
      doneThisWeek: 0, // filled in by the game module, which knows where the week starts
      workersHired: 0,
      completedWork: 0,
      completedPrs: 0,
    };
  }

  setGame(patch: { xp?: number; level?: number; streak?: number; streakLastDay?: string | null }): void {
    const columns: Record<string, string> = {
      xp: 'xp', level: 'level', streak: 'streak', streakLastDay: 'streak_last_day',
    };
    const sets: string[] = [];
    const values: Array<string | number | null> = [];
    for (const [key, value] of Object.entries(patch)) {
      const column = columns[key];
      if (!column) continue;
      sets.push(`${column} = ?`);
      values.push((value as string | number | null) ?? null);
    }
    if (!sets.length) return;
    this.db.prepare(`UPDATE game SET ${sets.join(', ')} WHERE id = 1`).run(...values);
  }

  /* ---------- meta ---------- */

  getMeta(key: string): string | null {
    const row = this.db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as { value: string } | undefined;
    return row?.value ?? null;
  }

  setMeta(key: string, value: string): void {
    this.db
      .prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(key, value);
  }

  /* ---------- standup ---------- */

  /**
   * Assembles data for Pam's morning standup: work done since `since`,
   * blocked workers, in-progress work, and top worker stats.
   */
  getStandupData(since: string): StandupData {
    // Done entries since the given timestamp
    const done = (this.db.prepare(`
      SELECT ticket_key, title, pr_url, done_at,
        (SELECT repo_path FROM agents WHERE agents.ticket_key = done.ticket_key AND repo_path != '' AND agents.created_at <= done.done_at ORDER BY created_at DESC LIMIT 1) AS repo_path
      FROM done WHERE done_at >= ? ORDER BY done_at DESC
    `).all(since) as Array<{ ticket_key: string; title: string; pr_url: string | null; done_at: string; repo_path: string | null }>)
      .map((r) => ({ ticketKey: r.ticket_key, title: r.title, prUrl: r.pr_url, doneAt: r.done_at, repoPath: r.repo_path }));

    // Blocked workers: those with status 'needs_you', 'error', or 'idle' with pending permission/question
    // Oldest first so the user sees the longest-waiting ones at the top
    const blocked = (this.db.prepare(`
      SELECT id, name, ticket_key, bubble, status, created_at
      FROM agents
      WHERE ended_at IS NULL AND fired = 0
        AND (status IN ('needs_you', 'error') OR (status = 'idle' AND bubble LIKE '%Resume%'))
      ORDER BY created_at ASC
    `).all() as Array<{ id: string; name: string; ticket_key: string; bubble: string; status: string; created_at: string }>)
      .map((r) => ({ id: r.id, name: r.name, ticketKey: r.ticket_key, bubble: r.bubble, status: r.status, stuckSince: r.created_at }));

    // In-progress: workers currently working or starting
    const inProgress = (this.db.prepare(`
      SELECT id, name, ticket_key, ticket_summary, status, repo_path
      FROM agents
      WHERE ended_at IS NULL AND fired = 0
        AND status IN ('working', 'starting', 'review')
      ORDER BY created_at ASC
    `).all() as Array<{ id: string; name: string; ticket_key: string; ticket_summary: string; status: string; repo_path: string }>)
      .map((r) => ({ id: r.id, name: r.name, ticketKey: r.ticket_key, summary: r.ticket_summary, status: r.status, repoPath: r.repo_path || null }));

    // Top worker: who completed the most since the given timestamp
    // We look at done entries and try to match them with agent names
    let topWorker: { name: string; count: number } | null = null;
    if (done.length > 0) {
      // Count completions per ticket key, then try to find the agent that worked on them
      const completedKeys = new Set(done.map((d) => d.ticketKey));
      const agentCompletions = (this.db.prepare(`
        SELECT name, COUNT(*) as cnt
        FROM agents
        WHERE ticket_key IN (${[...completedKeys].map(() => '?').join(',')})
          AND ended_at IS NOT NULL
        GROUP BY name
        ORDER BY cnt DESC
        LIMIT 1
      `).all(...completedKeys) as Array<{ name: string; cnt: number }>);
      if (agentCompletions.length > 0 && agentCompletions[0]!.cnt > 0) {
        topWorker = { name: agentCompletions[0]!.name, count: agentCompletions[0]!.cnt };
      }
    }

    return { done, blocked, inProgress, topWorker };
  }
}

function workSetupOf(value: unknown): WorkSetup | null {
  const v = value as Partial<WorkSetup> | null;
  const permission = PERMISSION_LEVELS.find((p) => p.value === v?.permission)?.value;
  const repo = typeof v?.repo === 'string' && v.repo ? v.repo : null;
  if (typeof v?.model !== 'string' && !permission && !repo) return null;
  return {
    model: typeof v?.model === 'string' ? v.model : null,
    effort: typeof v?.effort === 'string' ? v.effort : null,
    ...(permission ? { permission } : {}),
    ...(repo ? { repo } : {}),
  };
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** A JSON list of strings, or an empty one for anything else. */
function stringList(text: string | null): string[] {
  const parsed = text ? safeJson(text) : null;
  return Array.isArray(parsed) ? parsed.filter((s): s is string => typeof s === 'string') : [];
}

/** A goal's new repos, from JSON, or none for anything else. */
function newRepoList(text: string): GoalNewRepo[] {
  const parsed = safeJson(text);
  return Array.isArray(parsed) ? parsed.filter((r): r is GoalNewRepo => typeof r?.github === 'string' && typeof r?.path === 'string') : [];
}

/** A JSON list of numbers, or an empty one for anything else. */
function numberList(text: string): number[] {
  const parsed = safeJson(text);
  return Array.isArray(parsed) ? parsed.filter((n): n is number => typeof n === 'number') : [];
}

/** A JSON list of slash commands, or an empty one for anything else. */
function commandList(text: string | null): SlashCommand[] {
  const parsed = text ? safeJson(text) : null;
  return Array.isArray(parsed)
    ? parsed.filter((c): c is SlashCommand => typeof c?.name === 'string' && typeof c.description === 'string')
    : [];
}

export interface StandupData {
  done: Array<{ ticketKey: string; title: string; prUrl: string | null; doneAt: string; repoPath: string | null }>;
  blocked: Array<{ id: string; name: string; ticketKey: string; bubble: string; status: string; stuckSince: string }>;
  inProgress: Array<{ id: string; name: string; ticketKey: string; summary: string; status: string; repoPath: string | null }>;
  topWorker: { name: string; count: number } | null;
}

/* ---------- Automatic QA and Auto-development (issue #418) ---------- */

interface RunRow {
  id: number;
  repo: string;
  sha: string;
  kind: AutomationRun['kind'];
  status: AutomationRun['status'];
  detail: string;
  failing: string;
  evidence_hash: string | null;
  model_calls: number;
  created_at: string;
}

interface FindingRow {
  fingerprint: string;
  repo: string;
  classification: FindingClass;
  title: string;
  sha: string;
  test: string;
  repro_path: string | null;
  repro_hash: string | null;
  repro_command: string | null;
  evidence: string;
  issue_key: string | null;
  issue_url: string | null;
  outbox: QaFinding['outbox'];
}

export interface OutboxEntry {
  fingerprint: string;
  repo: string;
  marker: string;
  title: string;
  body: string;
  labels: string[];
  state: 'pending' | 'posting' | 'uncertain' | 'done';
  issueKey: string | null;
  issueUrl: string | null;
  lastError: string | null;
  createdAt: string;
}

interface OutboxRow {
  fingerprint: string;
  repo: string;
  marker: string;
  title: string;
  body: string;
  labels: string;
  state: OutboxEntry['state'];
  issue_key: string | null;
  issue_url: string | null;
  last_error: string | null;
  created_at: string;
}

interface ClaimRow {
  issue_key: string;
  repo: string;
  stage: AutomationStage;
  kind: string;
  repro: string | null;
  lease_until: string;
  attempt: number;
  fix_attempts: number;
  agent_id: string | null;
  base_sha: string | null;
  candidate_sha: string | null;
  verification: string | null;
  pr_url: string | null;
  detail: string;
  updated_at: string;
}

/** A bug's repro, its bytes kept outside every worker's tree. */
export interface StoredRepro {
  path: string;
  artifact: string;
  hash: string;
}

export interface StoredClaim extends AutoClaim {
  repo: string;
  leaseUntil: string;
  /** bug, feature or tests; '' until intake has read the issue. */
  kind: string;
  repro: StoredRepro | null;
}

export type ClaimPatch = Partial<Pick<StoredClaim, 'stage' | 'kind' | 'repro' | 'leaseUntil' | 'fixAttempts' | 'agentId' | 'baseSha' | 'candidateSha' | 'verification' | 'prUrl' | 'detail'>>;

/** Claims that hold an issue: anything but released means one attempt is already on it. */
const HOLDING_STAGES = ['queued', 'working', 'discovery', 'tests', 'local_commit', 'verification', 'pr', 'blocked', 'needs_you', 'stopped'];

/**
 * The durable side of automation: what ran on which SHA, the coverage map,
 * findings, the issue outbox, claims on ready issues and the write audit.
 * Everything a restart has to pick back up lives here, never only in memory.
 */
export class AutomationStore {
  constructor(private readonly db: Database) {}

  /* runs */

  startRun(repo: string, sha: string, kind: AutomationRun['kind']): number {
    const now = new Date().toISOString();
    return Number(
      this.db
        .prepare(`INSERT INTO automation_runs (repo, sha, kind, status, created_at, updated_at) VALUES (?, ?, ?, 'running', ?, ?)`)
        .run(repo, sha, kind, now, now).lastInsertRowid,
    );
  }

  finishRun(id: number, result: { status: AutomationRun['status']; detail?: string; failing?: string[]; passing?: string[]; evidenceHash?: string | null; modelCalls?: number }): void {
    this.db
      .prepare(`UPDATE automation_runs SET status = ?, detail = ?, failing = ?, passing = ?, evidence_hash = ?, model_calls = ?, updated_at = ? WHERE id = ?`)
      .run(result.status, result.detail ?? '', JSON.stringify(result.failing ?? []), JSON.stringify(result.passing ?? []), result.evidenceHash ?? null, result.modelCalls ?? 0, new Date().toISOString(), id);
  }

  /** Every test an earlier suite run on this repo reported passing, from its last 200 runs. */
  passedBefore(repo: string, beforeId: number): Set<string> {
    const rows = this.db
      .prepare(`SELECT passing FROM automation_runs WHERE repo = ? AND kind = 'suite' AND id < ? AND passing <> '[]' ORDER BY id DESC LIMIT 200`)
      .pluck()
      .all(repo, beforeId) as string[];
    return new Set(rows.flatMap((r) => stringList(r)));
  }

  listRuns(repo: string, limit = 20): AutomationRun[] {
    return (this.db.prepare('SELECT * FROM automation_runs WHERE repo = ? ORDER BY id DESC LIMIT ?').all(repo, limit) as RunRow[]).map(runFromRow);
  }

  /** The newest suite run on this repo that finished or is running: the SHA last observed. A run cut off by a restart doesn't count. */
  lastObservedSha(repo: string): string | null {
    return (this.db
      .prepare(`SELECT sha FROM automation_runs WHERE repo = ? AND kind = 'suite' AND status <> 'interrupted' ORDER BY id DESC LIMIT 1`)
      .pluck()
      .get(repo) as string | undefined) ?? null;
  }

  /** The newest suite run that passed, the baseline later failures are compared with. */
  lastGreenSuite(repo: string): AutomationRun | null {
    const row = this.db
      .prepare(`SELECT * FROM automation_runs WHERE repo = ? AND kind = 'suite' AND status = 'passed' ORDER BY id DESC LIMIT 1`)
      .get(repo) as RunRow | undefined;
    return row ? runFromRow(row) : null;
  }

  /** The suite run before this one, finished either way. */
  previousSuite(repo: string, beforeId: number): AutomationRun | null {
    const row = this.db
      .prepare(`SELECT * FROM automation_runs WHERE repo = ? AND kind = 'suite' AND id < ? AND status IN ('passed','failed') ORDER BY id DESC LIMIT 1`)
      .get(repo, beforeId) as RunRow | undefined;
    return row ? runFromRow(row) : null;
  }

  /** After a restart or wake: anything left running was cut off. Returns how many. */
  interruptRunning(): number {
    return this.db
      .prepare(`UPDATE automation_runs SET status = 'interrupted', updated_at = ? WHERE status = 'running'`)
      .run(new Date().toISOString()).changes;
  }

  /* coverage */

  saveCoverage(repo: string, row: Omit<CoverageRow, 'updatedAt'>): void {
    this.db
      .prepare(
        `INSERT INTO qa_coverage (repo, feature, screen, role, journey, state, sha, environment, evidence, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (repo, feature, screen, role, journey) DO UPDATE SET
           state = excluded.state, sha = excluded.sha, environment = excluded.environment,
           evidence = excluded.evidence, updated_at = excluded.updated_at`,
      )
      .run(repo, row.feature, row.screen, row.role, row.journey, row.state, row.sha, row.environment, row.evidence, new Date().toISOString());
  }

  removeCoverage(repo: string, row: Pick<CoverageRow, 'feature' | 'screen' | 'role' | 'journey'>): void {
    this.db
      .prepare('DELETE FROM qa_coverage WHERE repo = ? AND feature = ? AND screen = ? AND role = ? AND journey = ?')
      .run(repo, row.feature, row.screen, row.role, row.journey);
  }

  /** The whole map for a repo, swapped for the one its coverage file holds. */
  replaceCoverage(repo: string, rows: Array<Omit<CoverageRow, 'updatedAt'>>): void {
    this.db.transaction(() => {
      this.db.prepare('DELETE FROM qa_coverage WHERE repo = ?').run(repo);
      for (const row of rows) this.saveCoverage(repo, row);
    })();
  }

  lastCoverageImport(repo: string): string | null {
    return (this.db.prepare('SELECT blob FROM coverage_imports WHERE repo = ?').pluck().get(repo) as string | undefined) ?? null;
  }

  recordCoverageImport(repo: string, blob: string): void {
    this.db
      .prepare('INSERT INTO coverage_imports (repo, blob, imported_at) VALUES (?, ?, ?) ON CONFLICT (repo) DO UPDATE SET blob = excluded.blob, imported_at = excluded.imported_at')
      .run(repo, blob, new Date().toISOString());
  }

  /** The base SHA the coverage map was last brought up to date at, and when. */
  lastCoverageRound(repo: string): { sha: string; at: string } | null {
    const row = this.db.prepare('SELECT sha, created_at FROM coverage_rounds WHERE repo = ? ORDER BY id DESC LIMIT 1').get(repo) as { sha: string; created_at: string } | undefined;
    return row ? { sha: row.sha, at: row.created_at } : null;
  }

  recordCoverageRound(repo: string, sha: string, at = new Date()): void {
    this.db.prepare('INSERT INTO coverage_rounds (repo, sha, created_at) VALUES (?, ?, ?)').run(repo, sha, at.toISOString());
  }

  listCoverage(repo: string): CoverageRow[] {
    return (this.db.prepare('SELECT * FROM qa_coverage WHERE repo = ? ORDER BY feature, screen, role, journey').all(repo) as Array<Record<string, string | null>>).map((r) => ({
      feature: r.feature as string,
      screen: r.screen as string,
      role: r.role as string,
      journey: r.journey as string,
      state: r.state as CoverageState,
      sha: r.sha ?? null,
      environment: r.environment as string,
      evidence: r.evidence as string,
      updatedAt: r.updated_at as string,
    }));
  }

  /* findings */

  /** Saves a finding by fingerprint. Returns false when it was already known, so a repeat files nothing new. */
  saveFinding(repo: string, f: Omit<QaFinding, 'issueKey' | 'issueUrl' | 'outbox'>): boolean {
    const now = new Date().toISOString();
    const known = this.db.prepare('SELECT 1 FROM qa_findings WHERE fingerprint = ?').get(f.fingerprint);
    if (known) {
      this.db
        .prepare('UPDATE qa_findings SET classification = ?, sha = ?, evidence = ?, updated_at = ? WHERE fingerprint = ?')
        .run(f.classification, f.sha, f.evidence, now, f.fingerprint);
      return false;
    }
    this.db
      .prepare(
        `INSERT INTO qa_findings (fingerprint, repo, classification, title, sha, test, repro_path, repro_hash, repro_command, evidence, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(f.fingerprint, repo, f.classification, f.title, f.sha, f.test, f.reproPath, f.reproHash, f.reproCommand, f.evidence, now, now);
    return true;
  }

  getFinding(fingerprint: string): QaFinding | null {
    const row = this.db.prepare(`${FINDING_SELECT} WHERE f.fingerprint = ?`).get(fingerprint) as FindingRow | undefined;
    return row ? findingFromRow(row) : null;
  }

  listFindings(repo: string): QaFinding[] {
    return (this.db.prepare(`${FINDING_SELECT} WHERE f.repo = ? ORDER BY f.updated_at DESC`).all(repo) as FindingRow[]).map(findingFromRow);
  }

  /* issue outbox */

  /** Queues an issue for a finding. A second call for the same finding changes nothing. */
  enqueueIssue(e: Pick<OutboxEntry, 'fingerprint' | 'repo' | 'marker' | 'title' | 'body' | 'labels'>, at = new Date()): OutboxEntry {
    const now = at.toISOString();
    this.db
      .prepare(
        `INSERT INTO issue_outbox (fingerprint, repo, marker, title, body, labels, state, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?) ON CONFLICT (fingerprint) DO NOTHING`,
      )
      .run(e.fingerprint, e.repo, e.marker, e.title, e.body, JSON.stringify(e.labels), now, now);
    return this.getOutbox(e.fingerprint)!;
  }

  getOutbox(fingerprint: string): OutboxEntry | null {
    const row = this.db.prepare('SELECT * FROM issue_outbox WHERE fingerprint = ?').get(fingerprint) as OutboxRow | undefined;
    return row ? outboxFromRow(row) : null;
  }

  /** The finding an automated issue was filed for, by the marker in its body. */
  findingByMarker(marker: string): QaFinding | null {
    const fp = this.db.prepare('SELECT fingerprint FROM issue_outbox WHERE marker = ?').pluck().get(marker) as string | undefined;
    return fp ? this.getFinding(fp) : null;
  }

  /** Everything not yet known to be filed, oldest first. */
  unsettledOutbox(): OutboxEntry[] {
    return (this.db.prepare(`SELECT * FROM issue_outbox WHERE state <> 'done' ORDER BY created_at`).all() as OutboxRow[]).map(outboxFromRow);
  }

  updateOutbox(fingerprint: string, patch: Partial<Pick<OutboxEntry, 'state' | 'issueKey' | 'issueUrl' | 'lastError'>>): void {
    const cur = this.getOutbox(fingerprint);
    if (!cur) return;
    const next = { ...cur, ...patch };
    this.db
      .prepare('UPDATE issue_outbox SET state = ?, issue_key = ?, issue_url = ?, last_error = ?, updated_at = ? WHERE fingerprint = ?')
      .run(next.state, next.issueKey, next.issueUrl, next.lastError, new Date().toISOString(), fingerprint);
  }

  /* claims */

  /**
   * Takes an issue for one attempt, atomically. A claim already holding it
   * wins, unless it is a queued one whose lease ran out, as one left by a
   * crash. Returns the claim, or null when someone else holds the issue.
   */
  claim(issueKey: string, repo: string, leaseMs: number, now = Date.now()): StoredClaim | null {
    const at = new Date(now).toISOString();
    const lease = new Date(now + leaseMs).toISOString();
    const changed = this.db
      .prepare(
        `INSERT INTO auto_claims (issue_key, repo, stage, lease_until, created_at, updated_at)
         VALUES (?, ?, 'queued', ?, ?, ?)
         ON CONFLICT (issue_key) DO UPDATE SET
           stage = 'queued', kind = '', repro = NULL, lease_until = excluded.lease_until, attempt = auto_claims.attempt + 1,
           fix_attempts = 0, agent_id = NULL, base_sha = NULL, candidate_sha = NULL,
           verification = NULL, pr_url = NULL, detail = '', updated_at = excluded.updated_at
         WHERE auto_claims.stage = 'released'
            OR (auto_claims.stage = 'queued' AND auto_claims.lease_until < excluded.updated_at)`,
      )
      .run(issueKey, repo, lease, at, at).changes;
    return changed ? this.getClaim(issueKey) : null;
  }

  /**
   * Moves a claim on only if it is still in one of `from`, so two paths
   * racing on one claim can't both act. Returns whether it moved.
   */
  advanceClaim(issueKey: string, from: AutomationStage[], patch: ClaimPatch): boolean {
    const cur = this.getClaim(issueKey);
    if (!cur || !from.includes(cur.stage)) return false;
    const next = { ...cur, ...patch };
    return (
      this.db
        .prepare(
          `UPDATE auto_claims SET stage = ?, kind = ?, repro = ?, lease_until = ?, fix_attempts = ?, agent_id = ?, base_sha = ?, candidate_sha = ?,
             verification = ?, pr_url = ?, detail = ?, updated_at = ?
           WHERE issue_key = ? AND stage = ?`,
        )
        .run(next.stage, next.kind, next.repro ? JSON.stringify(next.repro) : null, next.leaseUntil, next.fixAttempts, next.agentId, next.baseSha, next.candidateSha, next.verification, next.prUrl, next.detail, new Date().toISOString(), issueKey, cur.stage).changes === 1
    );
  }

  getClaim(issueKey: string): StoredClaim | null {
    const row = this.db.prepare('SELECT * FROM auto_claims WHERE issue_key = ?').get(issueKey) as ClaimRow | undefined;
    return row ? claimFromRow(row) : null;
  }

  claimForAgent(agentId: string): StoredClaim | null {
    const row = this.db.prepare(`SELECT * FROM auto_claims WHERE agent_id = ? AND stage <> 'released' ORDER BY updated_at DESC LIMIT 1`).get(agentId) as ClaimRow | undefined;
    return row ? claimFromRow(row) : null;
  }

  listClaims(repo?: string): StoredClaim[] {
    const rows = repo
      ? this.db.prepare('SELECT * FROM auto_claims WHERE repo = ? ORDER BY updated_at DESC').all(repo)
      : this.db.prepare('SELECT * FROM auto_claims ORDER BY updated_at DESC').all();
    return (rows as ClaimRow[]).map(claimFromRow);
  }

  /** Whether some attempt already holds the issue. */
  isHeld(issueKey: string): boolean {
    const stage = this.getClaim(issueKey)?.stage;
    return !!stage && HOLDING_STAGES.includes(stage);
  }

  /* write audit */

  recordDecision(d: { repo: string; flow: string; action: string; subject: string; allowed: boolean; reason: string }): void {
    this.db
      .prepare('INSERT INTO write_decisions (repo, flow, action, subject, allowed, reason, at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(d.repo, d.flow, d.action, d.subject, d.allowed ? 1 : 0, d.reason, new Date().toISOString());
  }

  listDecisions(repo: string, limit = 50): Array<{ flow: string; action: string; subject: string; allowed: boolean; reason: string; at: string }> {
    return (this.db.prepare('SELECT * FROM write_decisions WHERE repo = ? ORDER BY id DESC LIMIT ?').all(repo, limit) as Array<Record<string, string | number>>).map((r) => ({
      flow: r.flow as string,
      action: r.action as string,
      subject: r.subject as string,
      allowed: r.allowed === 1,
      reason: r.reason as string,
      at: r.at as string,
    }));
  }
}

const FINDING_SELECT = `SELECT f.*, o.issue_key, o.issue_url, o.state AS outbox FROM qa_findings f LEFT JOIN issue_outbox o ON o.fingerprint = f.fingerprint`;

function runFromRow(r: RunRow): AutomationRun {
  return {
    id: r.id,
    sha: r.sha,
    kind: r.kind,
    status: r.status,
    detail: r.detail,
    failing: stringList(r.failing),
    evidenceHash: r.evidence_hash,
    modelCalls: r.model_calls,
    createdAt: r.created_at,
  };
}

function findingFromRow(r: FindingRow): QaFinding {
  return {
    fingerprint: r.fingerprint,
    classification: r.classification,
    title: r.title,
    sha: r.sha,
    test: r.test,
    reproPath: r.repro_path,
    reproHash: r.repro_hash,
    reproCommand: r.repro_command,
    evidence: r.evidence,
    issueKey: r.issue_key,
    issueUrl: r.issue_url,
    outbox: r.outbox ?? null,
  };
}

function outboxFromRow(r: OutboxRow): OutboxEntry {
  return {
    fingerprint: r.fingerprint,
    repo: r.repo,
    marker: r.marker,
    title: r.title,
    body: r.body,
    labels: stringList(r.labels),
    state: r.state,
    issueKey: r.issue_key,
    issueUrl: r.issue_url,
    lastError: r.last_error,
    createdAt: r.created_at,
  };
}

function claimFromRow(r: ClaimRow): StoredClaim {
  return {
    issueKey: r.issue_key,
    repo: r.repo,
    stage: r.stage,
    kind: r.kind,
    repro: r.repro ? (safeJson(r.repro) as StoredRepro | null) : null,
    leaseUntil: r.lease_until,
    attempt: r.attempt,
    fixAttempts: r.fix_attempts,
    agentId: r.agent_id,
    baseSha: r.base_sha,
    candidateSha: r.candidate_sha,
    verification: r.verification,
    prUrl: r.pr_url,
    detail: r.detail,
    updatedAt: r.updated_at,
  };
}
