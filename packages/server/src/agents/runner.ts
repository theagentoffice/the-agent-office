import { existsSync } from 'node:fs';
import { runnerLabel, type BackgroundAgent, type ContextUsage, type ModelMenu, type PermissionLevel, type QuestionAnswers, type RunnerMode, type SlashCommand, type WorkerSetup } from '../protocol.js';
import { CHARS_PER_TOKEN, contextWindow } from './compact.js';
import type { RunnerEvent, RunnerListener } from './events.js';

export { runnerLabel };

export function signInHint(mode: RunnerMode): string {
  switch (mode) {
    case 'claude':
      return 'Claude Code is not logged in. Run `claude auth login` in a terminal and sign in.';
    case 'copilot':
      return 'Copilot is not logged in. Run `npx @github/copilot login` and sign in.';
    case 'codex':
      return 'Codex is not logged in. Run `npx @openai/codex login` and sign in.';
    case 'acp':
    case 'print':
      return 'Cursor is not logged in. Run `agent login` and sign in.';
  }
}

/* ---------- error classification ---------- */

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

export interface ClassifiedError {
  type: ErrorType;
  /** The full error message for display. */
  message: string;
  /** A short label for the bubble/chip, max ~46 chars. */
  shortMessage: string;
  /** Suggested recovery action. */
  action: ErrorAction;
  /** When the error resets (for rate limits), as ISO string. */
  resetsAt?: string;
  /** Raw error code from the runner, if any. */
  code?: number | string;
}

/**
 * An HTTP status as a status, such as `status 429`, `HTTP/1.1 503` or `API
 * Error: 401`, never any number in the text: `line 401` is not a sign-in error.
 */
function httpStatus(codes: string): RegExp {
  return new RegExp(`\\b(?:status(?:[_\\s]?code)?|code|HTTP(?:/[\\d.]+)?|error)\\s*[:=]?\\s*(?:${codes})\\b`, 'i');
}

/**
 * Patterns for classifying errors by message content. Each pattern maps to
 * an error type and suggested action. Checked in order; first match wins.
 */
const ERROR_PATTERNS: Array<{
  pattern: RegExp;
  type: ErrorType;
  action: ErrorAction;
  short?: string;
}> = [
  // The CLI saying the user stopped the turn: a stop, not an error
  { pattern: /\b(?:cancel(?:l)?ed|aborted|interrupted) by (?:the )?user\b|\buser (?:cancel(?:l)?ed|aborted|interrupted)\b/i, type: 'cancelled', action: 'retry', short: 'Stopped' },

  // Too long for the model, before quota and rate limits: these mention limits too
  { pattern: /context[_\s]?length|prompt is too long|maximum context/i, type: 'context_too_long', action: 'retry', short: 'Context too long' },

  // Authentication errors
  { pattern: /authentication required/i, type: 'auth', action: 'sign_in', short: 'Sign-in required' },
  { pattern: /not (?:logged|signed) in/i, type: 'auth', action: 'sign_in', short: 'Sign-in required' },
  { pattern: /unauthorized/i, type: 'auth', action: 'sign_in', short: 'Sign-in required' },
  { pattern: httpStatus('401'), type: 'auth', action: 'sign_in', short: 'Sign-in required' },
  { pattern: /invalid.*(?:api[_\s]?key|token|credentials)/i, type: 'auth', action: 'sign_in', short: 'Invalid credentials' },

  // Quota / credits exhausted
  { pattern: /out of (?:usage )?credits?/i, type: 'quota', action: 'switch_model', short: 'Out of credits' },
  { pattern: /quota[_\s]?exhausted/i, type: 'quota', action: 'switch_model', short: 'Quota exhausted' },
  { pattern: /you['’]ve (?:hit|reached) your\b.*\blimit/i, type: 'quota', action: 'switch_model', short: 'Usage limit reached' },
  { pattern: /usage[_\s]?limit|billing/i, type: 'quota', action: 'switch_model', short: 'Usage limit reached' },
  { pattern: /insufficient[_\s]?(?:credits?|quota|balance)/i, type: 'quota', action: 'switch_model', short: 'Insufficient credits' },
  { pattern: /payment[_\s]?required/i, type: 'quota', action: 'switch_model', short: 'Payment required' },
  { pattern: httpStatus('402'), type: 'quota', action: 'switch_model', short: 'Payment required' },

  // Rate limiting
  { pattern: /rate[_\s]?limit/i, type: 'rate_limit', action: 'wait', short: 'Rate limited' },
  { pattern: /too many requests?/i, type: 'rate_limit', action: 'wait', short: 'Too many requests' },
  { pattern: httpStatus('429'), type: 'rate_limit', action: 'wait', short: 'Too many requests' },
  { pattern: /retry[_\s-]?after/i, type: 'rate_limit', action: 'wait', short: 'Rate limited' },
  { pattern: /throttl/i, type: 'rate_limit', action: 'wait', short: 'Request throttled' },

  // Service overloaded
  { pattern: /overloaded/i, type: 'overloaded', action: 'retry', short: 'Service overloaded' },
  { pattern: /capacity|service[_\s]?unavailable/i, type: 'overloaded', action: 'retry', short: 'Service busy' },
  { pattern: httpStatus('503'), type: 'overloaded', action: 'retry', short: 'Service busy' },
  { pattern: /temporary|transient/i, type: 'overloaded', action: 'retry', short: 'Temporary error' },
  { pattern: /try again later/i, type: 'overloaded', action: 'retry', short: 'Try again later' },

  // Model unavailable
  { pattern: /model[_\s]?(?:not[_\s]?(?:found|available)|unavailable|does not exist)/i, type: 'model_unavailable', action: 'switch_model', short: 'Model unavailable' },
  { pattern: /(?:invalid|unknown)[_\s]?model/i, type: 'model_unavailable', action: 'switch_model', short: 'Invalid model' },

  // JSON-RPC error codes and runner output the office could not read, before
  // connection errors: a JSON-RPC internal error is the runner's, not the network's
  { pattern: /JSON-?RPC|(?:^|[^\d])-32[0-9]{3}\b|malformed|invalid JSON|in JSON at position/i, type: 'protocol', action: 'retry', short: 'Protocol error' },

  // Connection errors
  { pattern: /ECONNREFUSED|ENOTFOUND|ETIMEDOUT|ENETUNREACH/i, type: 'connection', action: 'retry', short: 'Connection failed' },
  { pattern: /network|connection[_\s]?(?:error|failed|refused)/i, type: 'connection', action: 'retry', short: 'Network error' },
  { pattern: /ECONNRESET|socket (?:hang up|disconnected)|RetriableError/i, type: 'connection', action: 'retry', short: 'Network error' },
  { pattern: /timeout|timed?\s*out/i, type: 'connection', action: 'retry', short: 'Request timed out' },
  { pattern: /internal[_\s]?(?:server[_\s]?)?error|bad gateway|gateway time-?out/i, type: 'connection', action: 'retry', short: 'Server error' },
  { pattern: httpStatus('500|502|504'), type: 'connection', action: 'retry', short: 'Server error' },

  // Refused by the system
  { pattern: /\bEACCES\b|\bEPERM\b|operation not permitted|permission denied/i, type: 'permission_denied', action: 'retry', short: 'Permission denied' },

  // CLI not installed
  { pattern: /spawn.*ENOENT/i, type: 'cli_missing', action: 'install', short: 'CLI not installed' },
  { pattern: /command not found/i, type: 'cli_missing', action: 'install', short: 'CLI not found' },
  { pattern: /not (?:on|in).*PATH/i, type: 'cli_missing', action: 'install', short: 'CLI not in PATH' },

  // Process errors
  { pattern: /exited? with (?:code|signal)/i, type: 'process', action: 'retry', short: 'Process crashed' },
  { pattern: /process (?:crashed|died|killed|terminated)/i, type: 'process', action: 'retry', short: 'Process crashed' },
  { pattern: /stopped answering/i, type: 'process', action: 'retry', short: 'Process stuck' },
];

const GONE = 'no longer exists.';

/**
 * Why a session cannot start in `worktreePath`, or null when it can. Spawning
 * in a missing folder fails with the same ENOENT as a missing CLI, so this is
 * checked first.
 */
export function missingWorktree(worktreePath: string): string | null {
  return existsSync(worktreePath) ? null : `\`${worktreePath}\` ${GONE}`;
}

/**
 * Classifies a runner error into a type with suggested recovery action.
 * The short message is suitable for a status bubble; the full message is for
 * detailed display in the error box.
 */
export function classifyRunnerError(mode: RunnerMode, message: string, code?: number | string): ClassifiedError {
  // A deleted worktree, before anything else: the path in it could match any
  // of the patterns below, and its spawn ENOENT is not a missing CLI.
  if (message.endsWith(GONE)) {
    return { type: 'worktree_gone', message, shortMessage: 'Worktree is gone', action: 'retry', code };
  }

  // Check CLI installation first (mode-specific)
  if (/spawn.*ENOENT/.test(message)) {
    const cliName = mode === 'acp' || mode === 'print' ? 'agent' : mode;
    return {
      type: 'cli_missing',
      message: `The ${runnerLabel(mode)} CLI is not installed: \`${cliName}\` is not on your PATH.`,
      shortMessage: `${runnerLabel(mode)} not installed`,
      action: 'install',
      code,
    };
  }

  // Check authentication (mode-specific hint)
  if (/authentication required/i.test(message)) {
    return {
      type: 'auth',
      message: signInHint(mode),
      shortMessage: 'Sign-in required',
      action: 'sign_in',
      code,
    };
  }

  // Claude's wording lists tool ids, which mean nothing to the user
  if (/ended the turn without returning results for tool calls/i.test(message)) {
    return {
      type: 'tool_unfinished',
      message: 'Claude stopped before a tool it started had finished. Retry to carry on.',
      shortMessage: 'A tool did not finish',
      action: 'retry',
      code,
    };
  }

  // Try pattern matching
  for (const { pattern, type, action, short } of ERROR_PATTERNS) {
    if (pattern.test(message)) {
      return {
        type,
        message,
        shortMessage: short ?? message.slice(0, 46),
        action,
        code,
      };
    }
  }

  // Unknown error
  return {
    type: 'unknown',
    message,
    shortMessage: message.length > 46 ? `${message.slice(0, 45)}…` : message,
    action: 'retry',
    code,
  };
}

/**
 * Backward-compatible wrapper that returns just the message string.
 * Use `classifyRunnerError` for the full classification.
 */
export function explainRunnerError(mode: RunnerMode, message: string): string {
  return classifyRunnerError(mode, message).message;
}

/**
 * Splits a turn's reply that ends with the CLI reporting a failed request,
 * such as `Error: RetriableError: [aborted] …` or `API Error: Connection
 * error.`, into what the agent said before it and the error. Some CLIs end the
 * turn with that as the reply's last paragraph instead of raising an error,
 * after whatever the agent had already said. Null for any other reply,
 * including one that only mentions an error.
 */
export function splitRunnerError(text: string): { said: string; error: string } | null {
  const reply = text.trim();
  const error = reply.split(/\n\s*\n/).pop()!;
  if (error.length > 500 || error.includes('\n') || !/^(?:API )?Error: \S/.test(error)) return null;
  return { said: reply.slice(0, reply.length - error.length).trim(), error };
}

export interface RunnerOptions {
  /** The agent's working directory. Nothing outside it should be touched. */
  worktreePath: string;
  /** Resume a session this same runner created. Null starts a new one. */
  chatId?: string | null;
  model?: string | null;
  /** Claude Code only; null is the model's default. */
  effort?: string | null;
  /** Only `ask` changes what the runner does; the office handles `auto` itself. */
  permission?: PermissionLevel;
  /** Path to the `agent` executable. */
  command?: string;
  readOnlyRepo?: string | null;
  /** More repos to read beside `readOnlyRepo`, just as read only. */
  extraRepos?: string[];
  /** Read as the CLI starts, for every command it runs: the GitHub token for the repo's account. */
  env?: () => Promise<Record<string, string>>;
  /** Read as each session opens. The user's own servers are started first, so this can take a moment. */
  mcpServers?: () => HttpMcpServer[] | Promise<HttpMcpServer[]>;
  uploadsDir?: string;
  /** The percent of the window to compact at; null leaves it to the CLI. */
  autoCompact?: number | null;
  /** How full the chat being resumed was last, which also says the model's window. */
  context?: ContextUsage | null;
}

/** What `opts.env` gives, or nothing when it fails: a worker without it still starts, as it did before. */
export async function extraEnv(opts: RunnerOptions): Promise<Record<string, string>> {
  try {
    return (await opts.env?.()) ?? {};
  } catch {
    return {};
  }
}

export interface PromptFile {
  name: string;
  mimeType: string;
  path: string;
}

export interface HttpMcpServer {
  type: 'http';
  name: string;
  url: string;
  headers: Array<{ name: string; value: string }>;
}

/** What a runner can find out about the process behind its session. */
export interface RunnerProbe {
  /** Whether the CLI process is still there, or null when this runner cannot tell. */
  alive: boolean | null;
  /** Its process id, for seeing what it is running. */
  pid: number | null;
  /**
   * 'yes' when it answered just now, 'no_answer' when it did not in the time
   * allowed, which is not proof that it is stuck, or null when there is no
   * way to ask it.
   */
  answering: 'yes' | 'no_answer' | null;
}

/**
 * One agent session. Two implementations: ACP (long-lived JSON-RPC process)
 * and print mode (one process per turn). The spike in docs/spike-acp-vs-print.md
 * explains why ACP is the default.
 */
export interface AgentRunner {
  readonly mode: RunnerMode;
  /** Cursor's chat id, available once the session exists. */
  readonly chatId: string | null;
  readonly model: string | null;
  /** The slash commands the session offers; empty for a runner whose CLI does not say. */
  readonly commands: SlashCommand[];
  /** The models and efforts this session offers, by their full names; null for a runner whose CLI does not say. */
  readonly menu: ModelMenu | null;
  /** Agents the CLI started and has not heard an outcome for; empty for a runner whose CLI does not say. */
  readonly backgroundAgents: BackgroundAgent[];
  /** Whether the CLI is known to be holding the turn for those agents, rather than only running beside them. */
  readonly waitingOnAgents: boolean;
  /** True while a turn is in flight, which is when messages get queued. */
  readonly isBusy: boolean;
  /** False until `start()` has succeeded, so a sleeping worker can be woken. */
  readonly isStarted: boolean;
  /** Whether a message can join the turn in flight, rather than wait for it to end. */
  readonly canSteer: boolean;

  start(): Promise<void>;
  /** Sends a user turn. Resolves when the turn is accepted, not when it ends. */
  prompt(text: string, files?: PromptFile[]): Promise<void>;
  /**
   * Puts a message into the turn in flight. False when there was no turn to
   * join, so the message was not taken and is still the caller's to send.
   */
  steer(text: string, files?: PromptFile[]): Promise<boolean>;
  /** Answers a pending permission request with the user's decision. */
  answerPermission(requestId: string, allow: boolean): Promise<void>;
  answerQuestion(requestId: string, answers: QuestionAnswers | null): Promise<void>;
  /** Cancels the in-flight turn, leaving the session usable. */
  cancel(): Promise<void>;
  /** Kills the process tree and releases the session. */
  dispose(): Promise<void>;
  switchSession(chatId: string | null): Promise<boolean>;
  /** Checks on the process behind the session, for a worker that has gone quiet. */
  probe(): Promise<RunnerProbe>;
  /**
   * Takes a new model, effort or permission level. Claude Code switches its
   * live session; the other runners pick it up when they next start a process.
   */
  applySetup(setup: WorkerSetup): Promise<void>;

  onEvent(listener: RunnerListener): void;
}

export abstract class BaseRunner implements AgentRunner {
  abstract readonly mode: RunnerMode;
  protected listeners: RunnerListener[] = [];
  protected _chatId: string | null = null;
  protected _model: string | null;
  private _commands: SlashCommand[] = [];
  private _menu: ModelMenu | null = null;
  protected _busy = false;
  protected _started = false;
  /** Characters said in this session either way, for a CLI that reports no usage. */
  private seen = 0;
  private reportsUsage = false;

  constructor(protected readonly opts: RunnerOptions) {
    this._chatId = opts.chatId ?? null;
    this._model = opts.model ?? null;
    if (opts.context?.estimated) this.seen = opts.context.used * CHARS_PER_TOKEN;
  }

  get chatId(): string | null {
    return this._chatId;
  }

  get model(): string | null {
    return this._model;
  }

  protected setModel(model: string | null): void {
    if (!model || model === this._model) return;
    this._model = model;
    this.emit({ kind: 'model', model });
  }

  get commands(): SlashCommand[] {
    return this._commands;
  }

  protected setCommands(commands: SlashCommand[]): void {
    this._commands = commands;
    this.emit({ kind: 'commands', commands });
  }

  get menu(): ModelMenu | null {
    return this._menu;
  }

  protected setMenu(menu: ModelMenu | null): void {
    if (JSON.stringify(menu) === JSON.stringify(this._menu)) return;
    this._menu = menu;
    this.emit({ kind: 'menu' });
  }

  get backgroundAgents(): BackgroundAgent[] {
    return [];
  }

  get waitingOnAgents(): boolean {
    return false;
  }

  get isBusy(): boolean {
    return this._busy;
  }

  onEvent(listener: RunnerListener): void {
    this.listeners.push(listener);
  }

  /** Counts a prompt towards the estimate. */
  protected countPrompt(text: string): void {
    this.seen += text.length;
  }

  /** A new session starts with nothing in its context. */
  protected resetUsage(): void {
    this.seen = 0;
    this.reportsUsage = false;
  }

  /**
   * Sends an event on. A CLI that never reports its context gets an estimate
   * instead, from what went back and forth, after each step and turn.
   */
  protected emit(event: RunnerEvent): void {
    if (event.kind === 'context' && !event.estimated) this.reportsUsage = true;
    this.seen += seenIn(event);
    if (!this.reportsUsage && this.seen && (event.kind === 'tool_end' || event.kind === 'turn_end')) {
      this.deliver({ kind: 'context', used: Math.ceil(this.seen / CHARS_PER_TOKEN), size: contextWindow(this._model ?? this.opts.model), estimated: true });
    }
    this.deliver(event);
  }

  private deliver(event: RunnerEvent): void {
    for (const l of this.listeners) {
      try {
        l(event);
      } catch (err) {
        // A listener must never take the runner down with it.
        console.error('[runner] listener threw:', (err as Error).message);
      }
    }
  }

  protected get agentCommand(): string {
    return this.opts.command ?? 'agent';
  }

  /**
   * Whether there is a session to prompt.
   *
   * False for a worker adopted from an existing worktree or restored after a
   * restart: the record is in memory but no process has ever run for it.
   */
  get isStarted(): boolean {
    return this._started;
  }

  async probe(): Promise<RunnerProbe> {
    return { alive: null, pid: null, answering: null };
  }

  async switchSession(_chatId: string | null): Promise<boolean> {
    return false;
  }

  get canSteer(): boolean {
    return false;
  }

  async steer(_text: string, _files?: PromptFile[]): Promise<boolean> {
    return false;
  }

  async answerQuestion(_requestId: string, _answers: QuestionAnswers | null): Promise<void> {}

  async applySetup(setup: WorkerSetup): Promise<void> {
    this.opts.model = setup.model;
    this.opts.effort = setup.effort;
    this.opts.permission = setup.permission;
  }

  abstract start(): Promise<void>;
  abstract prompt(text: string, files?: PromptFile[]): Promise<void>;
  abstract answerPermission(requestId: string, allow: boolean): Promise<void>;
  abstract cancel(): Promise<void>;
  abstract dispose(): Promise<void>;
}

/** How many characters of the conversation an event carries. */
function seenIn(event: RunnerEvent): number {
  switch (event.kind) {
    case 'text_delta':
      return event.text.length;
    case 'thinking':
      return event.text?.length ?? 0;
    case 'tool_start':
      return event.input === undefined ? 0 : (JSON.stringify(event.input)?.length ?? 0);
    case 'tool_end':
      return event.output?.length ?? 0;
    default:
      return 0;
  }
}
