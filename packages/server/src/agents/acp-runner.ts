import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  helperRunning,
  MODEL_CHOICES,
  NO_EFFORT_MODELS,
  OPUS_5_5,
  type BackgroundAgent,
  type ModelMenu,
  type PermissionRequest,
  type QuestionAnswers,
  type QuestionRequest,
  type RunnerMode,
  type SetupChoice,
  type SlashCommand,
  type WorkerSetup,
} from '../protocol.js';
import { BaseRunner, extraEnv, missingWorktree, type PromptFile, type RunnerOptions, type RunnerProbe } from './runner.js';
import { JsonRpcPeer } from './jsonrpc.js';
import { helperEvent, isOpen, openHelpers, reduceHelpers, type Helper, type HelperEvent } from './helpers.js';
import { plainStep } from './plain.js';
import {
  bubbleForTool,
  isReadOnlyCall,
  makePermissionRequest,
  normalizeTool,
  NO_WORKTREE_YET,
  ruleForToolCall,
  sessionRuleForToolCall,
  toolOutputTail,
  truncate,
  truncateLabel,
  writesOutside,
} from './events.js';

const ACP_PROTOCOL_VERSION = 1;

/** How long a step announced without its command or file waits for them before it is shown anyway. */
const ANNOUNCE_WAIT_MS = 1200;

/** How long after an agent starts Claude Code's note of its type is looked for again. */
const HELPER_TYPE_RETRY_MS = 1000;

/** Whether a tool call says what it will do: a command, a file, a pattern, anything at all. */
function hasDetail(input: unknown): boolean {
  return !!input && typeof input === 'object' && Object.values(input as Record<string, unknown>).some((v) => v !== '' && v !== null && v !== undefined);
}
const INLINE_TEXT_LIMIT = 200_000;

export interface AcpAgent {
  mode: RunnerMode;
  command: string;
  args: string[];
  env?: Record<string, string>;
  /** For a CLI that does not hand its own environment to the commands it runs: what makes it hand on `extra`. */
  passEnv?: (extra: Record<string, string>) => Record<string, string>;
  passMcpServers?: boolean;
  additionalDirectories?: string[];
  sessionMeta?: Record<string, unknown>;
  modeId?: string;
  effortOption?: string;
  ownModel?: boolean;
  /** Takes a model named as its session's menu names it only once the session is open. */
  menuModelLate?: boolean;
  formElicitation?: boolean;
  /** Reports the agents it starts, each in a session of its own. */
  subagents?: boolean;
  /**
   * Holds the turn open until every agent it started has finished, so a
   * silence after starting them is the turn waiting on them. Checked for
   * claude-agent-acp 0.86 and 0.120; a runner not known to do so never says it.
   * 0.120 holds it only for agents the turn waits on: one sent to the
   * background outlives the turn, which the office then counts as lost.
   */
  holdsTurnForHelpers?: boolean;
  /**
   * Hands a steer back (`promptRequired`) when its turn has just ended, as
   * asked, instead of starting a turn of its own that the office could not
   * follow to its end. Only such a runner is steered. Checked for
   * claude-agent-acp 0.86 and 0.120; codex-acp 2.16 starts a turn regardless.
   */
  handsBackSteers?: boolean;
}

interface ConfigOption {
  id?: string;
  category?: string;
  currentValue?: unknown;
  options?: Array<{ value?: string; name?: string; description?: string }>;
}

interface PromptCaps {
  image?: boolean;
  embeddedContext?: boolean;
}

/**
 * A model named as Cursor's session menu names it, its settings in brackets,
 * such as `gpt-5.6-sol[context=272k,fast=false]`. Cursor refuses one at
 * startup and quits; it takes only short names such as `gpt-5.6-sol-high` there.
 */
export function isMenuModel(model: string | null | undefined): model is string {
  return !!model && model.includes('[');
}

export function cursorAgent(opts: RunnerOptions): AcpAgent {
  return {
    mode: 'acp',
    command: opts.command ?? 'agent',
    args: ['acp', ...(opts.model && !isMenuModel(opts.model) ? ['--model', opts.model] : [])],
    env: { CURSOR_AGENT_CLIENT: 'agent-office' },
    passMcpServers: true,
    menuModelLate: true,
  };
}

/** The folders a session reaches beyond its own: the repos it reads, and the files sent to it. */
function otherFolders(opts: RunnerOptions): string[] {
  return [...readOnlyRepos(opts), opts.uploadsDir].filter((d): d is string => !!d);
}

/** Every repo the session reads and never changes, the main one first. */
function readOnlyRepos(opts: RunnerOptions): string[] {
  return opts.readOnlyRepo ? [opts.readOnlyRepo, ...(opts.extraRepos ?? [])] : [];
}

function modelConfigSettings(env: NodeJS.ProcessEnv): Record<string, unknown> {
  try {
    const { modelOverrides, availableModels } = JSON.parse(env['CLAUDE_MODEL_CONFIG'] ?? '{}') ?? {};
    return {
      ...(modelOverrides !== undefined ? { modelOverrides } : {}),
      ...(availableModels !== undefined ? { availableModels } : {}),
    };
  } catch {
    return {};
  }
}

export function claudeAgent(opts: RunnerOptions): AcpAgent {
  const thinking = thinkingSummaries(opts.model);
  return {
    mode: 'claude',
    command: process.execPath,
    args: [CLAUDE_ACP],
    env: {
      ENABLE_CLAUDEAI_MCP_SERVERS: 'false',
      CLAUDE_CODE_ARTIFACT: '1',
      // Claude Code compacts once its context is this percent full.
      ...(opts.autoCompact ? { CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: String(opts.autoCompact) } : {}),
    },
    passMcpServers: true,
    additionalDirectories: otherFolders(opts),
    sessionMeta: {
      claudeCode: {
        options: {
          settingSources: ['project'],
          ...(opts.model ? { model: opts.model } : {}),
          ...thinking,
          settings: {
            ...modelConfigSettings(process.env),
            ...(thinking['settings'] as object | undefined),
            permissions: { ask: ['Artifact'] },
          },
        },
      },
    },
    modeId: claudeModeId(opts),
    effortOption: 'effort',
    formElicitation: true,
    subagents: true,
    holdsTurnForHelpers: true,
    handsBackSteers: true,
  };
}

/**
 * Which named agent one Claude Code started is, e.g. `Explore` or one of
 * The user's, or null when it is not written down (yet). Claude Code notes it in
 * `agent-<id>.meta.json` beside the agent's transcript, under the session's
 * folder in its projects folder, named after the session's folder with every
 * other character a `-`. That is Claude Code's own layout and may change;
 * the counts that need it then quietly stop.
 */
export function claudeAgentType(sessionId: string, agentId: string, cwd: string, configDir = process.env['CLAUDE_CONFIG_DIR'] || join(homedir(), '.claude')): string | null {
  const id = agentId.replace(/:generation:\d+$/, '');
  if (!/^[\w-]+$/.test(sessionId) || !/^[\w-]+$/.test(id)) return null;
  const projects = join(configDir, 'projects');
  const file = (dir: string) => join(projects, dir, sessionId, 'subagents', `agent-${id}.meta.json`);
  try {
    const own = cwd.replace(/[^a-zA-Z0-9]/g, '-');
    const dir = existsSync(file(own)) ? own : readdirSync(projects).find((d) => existsSync(file(d)));
    if (!dir) return null;
    const meta = JSON.parse(readFileSync(file(dir), 'utf8')) as { agentType?: unknown } | null;
    return typeof meta?.agentType === 'string' && meta.agentType.trim() ? meta.agentType.trim() : null;
  } catch {
    return null;
  }
}

/**
 * Asks Claude Code to show what the model is thinking. Without this it streams
 * no thinking text at all, so a worker thinking for minutes looks exactly like
 * a hang.
 *
 * The setting is enough for Haiku and leaves the thinking itself alone. Opus
 * and the other adaptive models ignore it and show their thinking only when
 * the thinking option asks for a summarized display. That option also sets
 * the mode, so it is left out for Haiku, which has no adaptive thinking, and
 * whenever MAX_THINKING_TOKENS has already chosen a mode or a budget, which
 * it would override. The setting is left out when CLAUDE_MODEL_CONFIG is set,
 * because the adapter puts that config in the same place.
 */
export function thinkingSummaries(model: string | null | undefined, env: NodeJS.ProcessEnv = process.env): Record<string, unknown> {
  const adaptive = !/haiku/i.test(model ?? '') && env['MAX_THINKING_TOKENS'] === undefined;
  return {
    ...(env['CLAUDE_MODEL_CONFIG'] ? {} : { settings: { showThinkingSummaries: true } }),
    ...(adaptive ? { thinking: { type: 'adaptive', display: 'summarized' } } : {}),
  };
}

/**
 * Claude Code's own permission mode. It accepts edits by itself only in the
 * worker's own worktree and only below `ask`; everything else comes to the
 * office, which decides whether the user is asked.
 */
export function claudeModeId(opts: RunnerOptions): string {
  return opts.readOnlyRepo || opts.permission === 'ask' ? 'default' : 'acceptEdits';
}

// Since 0.120 the package exports only its library, so its bin is found next to package.json.
export const CLAUDE_ACP = fileURLToPath(new URL('dist/index.js', import.meta.resolve('@agentclientprotocol/claude-agent-acp/package.json')));
export const COPILOT_CLI =fileURLToPath(import.meta.resolve('@github/copilot/npm-loader.js'));
export const CODEX_ACP = fileURLToPath(import.meta.resolve('@agentclientprotocol/codex-acp/dist/index.js'));

export function copilotAgent(opts: RunnerOptions): AcpAgent {
  const dirs = otherFolders(opts);
  return {
    mode: 'copilot',
    command: process.execPath,
    args: [COPILOT_CLI, '--acp', ...dirs.flatMap((d) => ['--add-dir', d])],
    passMcpServers: true,
    effortOption: 'reasoning_effort',
    ownModel: true,
  };
}

export function codexAgent(opts: RunnerOptions): AcpAgent {
  return {
    mode: 'codex',
    command: process.execPath,
    args: [CODEX_ACP],
    env: { CODEX_CONFIG: JSON.stringify(codexConfig(opts)) },
    // Codex can leave a variable named like a token out of a command's environment.
    passEnv: (extra) => ({ CODEX_CONFIG: JSON.stringify({ ...codexConfig(opts), shell_environment_policy: { set: extra } }) }),
    passMcpServers: true,
    additionalDirectories: otherFolders(opts),
    modeId: opts.readOnlyRepo || opts.permission === 'ask' ? 'read-only' : 'workspace-write',
    effortOption: 'reasoning_effort',
    ownModel: true,
    formElicitation: true,
  };
}

/**
 * Codex's config overrides. Codex compacts at a number of tokens rather than
 * a percent, so the percent only goes in once a report has said the window.
 */
export function codexConfig(opts: RunnerOptions): Record<string, unknown> {
  const size = opts.context?.estimated ? 0 : (opts.context?.size ?? 0);
  return {
    features: { default_mode_request_user_input: true },
    ...(opts.autoCompact && size ? { model_auto_compact_token_limit: Math.round((opts.autoCompact / 100) * size) } : {}),
  };
}

interface AcpOption {
  optionId: string;
  name: string;
  kind?: string;
}

/**
 * `agent acp` runs the CLI as an ACP (Agent Client Protocol) server over
 * stdio: one long-lived process per worker, multi-turn chat, and real
 * permission prompts delivered as `session/request_permission` requests we
 * answer with the user's decision.
 */
/** The updates that are the worker itself doing something, as against reports about its session. */
const PARENT_ACTIVITY: ReadonlySet<string> = new Set(['agent_message_chunk', 'agent_thought_chunk', 'tool_call', 'tool_call_update', 'plan']);

/**
 * The updates that start a turn of the CLI's own, as Claude Code starts one
 * when a background command finishes. Not a step's late details: Claude Code
 * can send those just after the turn has ended.
 */
const SELF_TURN_START: ReadonlySet<string> = new Set(['agent_message_chunk', 'agent_thought_chunk', 'tool_call']);

export class AcpRunner extends BaseRunner {
  readonly mode: RunnerMode;
  private child: ChildProcessWithoutNullStreams | null = null;
  private peer: JsonRpcPeer | null = null;
  private sessionId: string | null = null;
  private turn: Promise<void> | null = null;
  private generation = 0;
  /** Counts prompts, so a turn that ends knows whether the next one has already started. */
  private prompts = 0;
  private promptCaps: PromptCaps = {};
  /** Whether the CLI said it takes `_session/steering`, so a message can join the turn in flight. */
  private steering = false;
  private replaying = false;
  private configOptions: ConfigOption[] = [];
  private startingConfig = new Map<string, string>();
  /** Set once we have asked the process to exit, so its exit is not an error. */
  private stopping = false;
  /** The last line the CLI printed on its error output, which says why if it quits by itself. */
  private lastStderr = '';
  /** Every agent the CLI started in this conversation, by its own session id, with how it ended. */
  private helpers: ReadonlyMap<string, Helper> = new Map();
  /** Nothing has come from the worker's own session since an agent last started or finished. */
  private parentQuiet = false;
  /** In a turn the CLI started by itself, with no prompt of ours to answer when it ends. */
  private selfTurn = false;

  /** Permission requests waiting on the user, keyed by our own request id. */
  private readonly waiting = new Map<
    string,
    { resolve: (optionId: string | null) => void; allowOption: string; denyOption: string }
  >();

  private readonly asking = new Map<string, { request: QuestionRequest; rpcId: unknown; resolve: (response: unknown) => void }>();

  constructor(
    opts: RunnerOptions,
    private readonly agent: AcpAgent = cursorAgent(opts),
  ) {
    super(opts);
    this.mode = agent.mode;
    if (agent.ownModel) this._model = null;
    // Until the session names it: Opus 5.5 by the office's name for it, not its full id.
    if (agent.mode === 'claude' && opts.model === OPUS_5_5) this._model = MODEL_CHOICES.find((c) => c.value === OPUS_5_5)!.label;
  }

  private get chosenModel(): string | null {
    return this.agent.ownModel ? null : (this.opts.model ?? null);
  }

  override async start(): Promise<void> {
    const gone = missingWorktree(this.opts.worktreePath);
    if (gone) throw new Error(gone);
    if (this.opts.uploadsDir) mkdirSync(this.opts.uploadsDir, { recursive: true });
    const extra = await extraEnv(this.opts);
    const child = spawn(this.agent.command, this.agent.args, {
      cwd: this.opts.worktreePath,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, ...this.agent.env, ...extra, ...(Object.keys(extra).length ? this.agent.passEnv?.(extra) : {}) },
    }) as ChildProcessWithoutNullStreams;
    this.child = child;
    this.lastStderr = '';

    child.stderr.setEncoding('utf8');
    // A line can come in pieces, so the piece after the last newline waits for the rest.
    let partial = '';
    const stderrLine = (line: string): void => {
      if (!line.trim()) return;
      this.lastStderr = line.trim();
      this.emit({ kind: 'raw', line: `[stderr] ${line}` });
    };
    child.stderr.on('data', (chunk: string) => {
      const lines = (partial + chunk).split('\n');
      partial = lines.pop() ?? '';
      for (const line of lines) stderrLine(line);
    });
    // The process can be gone before all it wrote has been read. A command it
    // started can hold its error output open, so that is waited on briefly only.
    const stderrRead = new Promise<void>((resolve) => {
      child.stderr.once('close', resolve);
      child.once('exit', () => setTimeout(resolve, 500).unref());
    }).then(() => {
      stderrLine(partial);
      partial = '';
    });

    child.on('exit', (code, signal) => {
      this.peer?.close();
      // We asked it to go, so its exit is not news. The CLI traps SIGTERM and
      // exits 143 rather than dying by signal, so the code has to be checked
      // too or every Stop would paint the worker red.
      this._started = false;
      // Whatever its agents were doing, nobody is reporting on them now.
      this.loseHelpers();
      this.selfTurn = false;
      const asked = this.stopping || code === 143 || code === 130;
      if (asked) {
        this._busy = false;
        return;
      }
      if (code !== 0 && code !== null) {
        void stderrRead.then(() => {
          // Let go of in the meantime, as a Retry does: its next run is not this one.
          if (!this.stopping) this.emit({ kind: 'error', message: this.lastStderr ? truncate(this.lastStderr, 300) : `The agent process exited with code ${code}.` });
        });
      } else if (signal && signal !== 'SIGTERM' && signal !== 'SIGINT') {
        this.emit({ kind: 'error', message: `The agent process was killed with ${signal}.` });
      }
      this._busy = false;
    });
    const startError = (err: Error) =>
      new Error(`Could not start \`${[this.agent.command, ...this.agent.args].join(' ')}\`: ${err.message}`);
    let spawned = false;
    child.on('error', (err) => {
      if (spawned) this.emit({ kind: 'error', message: startError(err).message });
    });
    await new Promise<void>((resolve, reject) => {
      child.once('spawn', () => {
        spawned = true;
        resolve();
      });
      child.once('error', (err) => {
        if (spawned) return;
        this.child = null;
        reject(startError(err));
      });
    });

    this.peer = new JsonRpcPeer(child.stdin, child.stdout, {
      onRequest: (method, params, id) => this.handleRequest(method, params, id),
      onNotification: (method, params) => this.handleNotification(method, params),
      onParseError: (line) => this.emit({ kind: 'raw', line }),
    });

    const init = await this.peer.request<{
      agentCapabilities?: { promptCapabilities?: PromptCaps };
      _meta?: { steering?: { supported?: boolean } };
    }>('initialize', {
      protocolVersion: ACP_PROTOCOL_VERSION,
      clientCapabilities: {
        // The agent does its own file and terminal work inside the worktree,
        // so the office does not need to proxy either.
        fs: { readTextFile: false, writeTextFile: false },
        terminal: false,
        ...(this.agent.formElicitation ? { elicitation: { form: {} } } : {}),
        // Claude Code holds a turn open until every agent it sent off has
        // finished, and says nothing while it waits. Without this the office
        // cannot tell that wait from a hang.
        ...(this.agent.subagents ? { subagents: {} } : {}),
      },
      clientInfo: { name: 'agent-office', version: '0.1.0' },
    }, 60_000);
    this.promptCaps = init?.agentCapabilities?.promptCapabilities ?? {};
    this.steering = init?._meta?.steering?.supported === true && this.agent.handsBackSteers === true;

    await this.openSession(this.opts.chatId ?? null);
    this._started = true;
  }

  private async openSession(chatId: string | null): Promise<void> {
    if (!this.peer) throw new Error('The agent session is not started.');
    const sessionParams = {
      cwd: this.opts.worktreePath,
      mcpServers: this.agent.passMcpServers ? ((await this.opts.mcpServers?.()) ?? []) : [],
      ...(this.agent.additionalDirectories?.length ? { additionalDirectories: this.agent.additionalDirectories } : {}),
      ...(this.agent.sessionMeta ? { _meta: this.agent.sessionMeta } : {}),
    };

    if (chatId) {
      this.replaying = true;
      try {
        const loaded = await this.peer.request<{ configOptions?: ConfigOption[] }>('session/load', { ...sessionParams, sessionId: chatId }, 120_000);
        this.sessionId = chatId;
        this.rememberConfig(loaded);
        this.setModel(modelLabel(loaded, this.chosenModel));
      } catch (err) {
        this.emit({
          kind: 'raw',
          line: `[acp] could not resume ${chatId} (${(err as Error).message}); starting a new session`,
        });
      } finally {
        this.replaying = false;
      }
    }

    if (!this.sessionId) {
      const result = await this.peer.request<{ sessionId?: string; configOptions?: ConfigOption[] }>('session/new', sessionParams, 120_000);
      if (!result?.sessionId) throw new Error('session/new returned no sessionId.');
      this.sessionId = result.sessionId;
      this.rememberConfig(result);
      this.setModel(modelLabel(result, this.chosenModel));
    }

    if (this.agent.modeId) {
      await this.peer
        .request('session/set_mode', { sessionId: this.sessionId, modeId: this.agent.modeId }, 30_000)
        .catch((err: Error) => this.emit({ kind: 'raw', line: `[acp] could not set mode ${this.agent.modeId}: ${err.message}` }));
    }
    // A resumed session keeps the model it was saved with, so the worker's
    // own choice is set again either way.
    if (this.agent.effortOption) await this.sendModelAndEffort();
    else await this.sendMenuModel();

    this._chatId = this.sessionId;
    this.emit({ kind: 'session', chatId: this.sessionId });
  }

  override async switchSession(chatId: string | null): Promise<boolean> {
    if (!this.peer || !this._started) return false;
    if (this._busy) await this.cancel();
    this.generation++;
    this.dropAnnounced();
    this.loseHelpers();
    // A new conversation: the old one's agents can no longer report here.
    this.helpers = new Map();
    this._busy = false;
    this.selfTurn = false;
    this.sessionId = null;
    this._chatId = chatId;
    this.resetUsage();
    return true;
  }

  override async prompt(text: string, files: PromptFile[] = []): Promise<void> {
    if (!this.peer || !this._started) throw new Error('The agent session is not started.');
    const prompt = promptBlocks(text, files, this.promptCaps);
    this.countPrompt(text);
    this._busy = true;
    // A turn the CLI started by itself now ends with this prompt's answer.
    this.selfTurn = false;
    const generation = this.generation;
    const mine = ++this.prompts;
    if (!this.sessionId) {
      try {
        await this.openSession(this._chatId);
      } catch (err) {
        this._busy = false;
        throw err;
      }
    }
    const current = () => generation === this.generation;

    this.turn = (async () => {
      try {
        const result = await this.peer!.request<{ stopReason?: string }>(
          'session/prompt',
          { sessionId: this.sessionId, prompt },
          60 * 60_000,
        );
        if (!current()) return;
        const stop = result?.stopReason ?? 'end_turn';
        if (stop === 'refusal') {
          this.emit({ kind: 'error', message: 'The model refused the request.' });
        }
        this.emit({ kind: 'turn_end', text: stop });
      } catch (err) {
        if (!this.stopping && current()) this.emit({ kind: 'error', message: (err as Error).message });
      } finally {
        if (current()) {
          // The turn_end above may have started the next turn, a message that was waiting: that one is still running.
          if (mine === this.prompts) this._busy = false;
          this.dropAnnounced();
          this.loseHelpers();
        }
      }
    })();
  }

  override get canSteer(): boolean {
    return this.steering;
  }

  /**
   * `_session/steering`, which `promptRequired` makes hand the message back
   * when the turn has just ended, rather than start a turn of its own the
   * office has no request for and so never sees end. Only 'injected' joined
   * the turn the office is following.
   */
  override async steer(text: string, files: PromptFile[] = []): Promise<boolean> {
    if (!this.steering || !this.peer || !this.sessionId || !this._busy) return false;
    const result = await this.peer.request<{ outcome?: string }>(
      '_session/steering',
      { sessionId: this.sessionId, prompt: promptBlocks(text, files, this.promptCaps), _meta: { steering: { idleBehavior: 'promptRequired' } } },
      30_000,
    );
    if (result?.outcome !== 'injected') return false;
    this.countPrompt(text);
    return true;
  }

  override async answerPermission(requestId: string, allow: boolean): Promise<void> {
    const pending = this.waiting.get(requestId);
    if (!pending) return;
    this.waiting.delete(requestId);
    pending.resolve(allow ? pending.allowOption : pending.denyOption);
    this.emit({ kind: 'permission_resolved', requestId });
  }

  override async answerQuestion(requestId: string, answers: QuestionAnswers | null): Promise<void> {
    const pending = this.asking.get(requestId);
    if (!pending) return;
    this.asking.delete(requestId);
    pending.resolve(answers ? { action: 'accept', content: formContent(pending.request, answers) } : { action: 'decline' });
    this.emit({ kind: 'question_resolved', requestId });
  }

  override async cancel(): Promise<void> {
    if (!this.peer || !this.sessionId) return;
    // Anything still waiting on the user would otherwise hang the cancelled turn.
    for (const [id, p] of this.waiting) {
      p.resolve(null);
      this.emit({ kind: 'permission_resolved', requestId: id });
    }
    this.waiting.clear();
    for (const [id, q] of this.asking) {
      q.resolve({ action: 'cancel' });
      this.emit({ kind: 'question_resolved', requestId: id });
    }
    this.asking.clear();
    this.dropAnnounced();
    this.loseHelpers();
    this.peer.notify('session/cancel', { sessionId: this.sessionId });
    // A wedged ACP turn may never answer session/cancel. Stop still has to
    // return so the UI can recover and the process can be disposed later.
    await Promise.race([
      this.turn?.catch(() => {}),
      new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 3000);
        timer.unref();
      }),
    ]);
    this._busy = false;
    this.selfTurn = false;
  }

  /**
   * The CLI answers within milliseconds even in the middle of a turn, so five
   * seconds without a reply means its process is there but no longer reading.
   */
  override async applySetup(setup: WorkerSetup): Promise<void> {
    const was = { ...this.opts };
    await super.applySetup(setup);
    if (!this.peer || !this.sessionId) return;
    if (!this.agent.effortOption) {
      if (setup.model !== was.model) await this.sendMenuModel();
      return;
    }

    const modeId = claudeModeId(this.opts);
    if (this.agent.mode === 'claude' && modeId !== claudeModeId(was)) {
      this.agent.modeId = modeId;
      await this.peer.request('session/set_mode', { sessionId: this.sessionId, modeId }, 30_000);
    }
    if (setup.model !== was.model || setup.effort !== was.effort) await this.sendModelAndEffort();
  }

  /**
   * Model first, since the effort levels on offer depend on it. A model with
   * no effort setting is left on its own; Claude Code would reject one.
   */
  private async sendModelAndEffort(): Promise<void> {
    const model = this.configValue('model', this.opts.model);
    if (model) await this.setConfig('model', model);
    if (model && NO_EFFORT_MODELS.has(model)) return;
    const effort = this.configValue(this.agent.effortOption!, this.opts.effort);
    if (effort) await this.setConfig(this.agent.effortOption!, effort);
  }

  /** A model from the session's menu, left out at startup for a CLI that refuses it there. */
  private async sendMenuModel(): Promise<void> {
    if (this.agent.menuModelLate && isMenuModel(this.opts.model)) await this.setConfig('model', this.opts.model);
  }

  private rememberConfig(result: { configOptions?: ConfigOption[] } | null | undefined): void {
    const options = result?.configOptions ?? [];
    for (const o of options) {
      if (o.id && typeof o.currentValue === 'string' && !this.startingConfig.has(o.id)) this.startingConfig.set(o.id, o.currentValue);
    }
    this.takeConfig(options);
  }

  /** Keeps the session's latest settings, and the menu built from them for the chat and the Workers list. */
  private takeConfig(options: ConfigOption[]): void {
    this.configOptions = options;
    this.setMenu(options.length ? this.modelMenu() : null);
  }

  private configValue(configId: string, chosen: string | null | undefined): string | null {
    if (!this.agent.ownModel) return chosen ?? (configId === this.agent.effortOption ? this.defaultEffort() : 'default');
    const offered = this.configOptions.find((o) => o.id === configId)?.options?.some((o) => o.value === chosen);
    return (offered ? chosen : this.startingConfig.get(configId)) ?? null;
  }

  /**
   * The level a worker on Default effort runs on, sent as a real level so
   * the office can say which it is: Medium, as Claude Code recommends, or
   * its first level for a model without Medium.
   */
  private defaultEffort(): string {
    const id = this.agent.effortOption!;
    const levels = (this.configOptions.find((o) => o.id === id)?.options ?? []).map((o) => o.value).filter((v): v is string => !!v && v !== 'default');
    return !levels.length || levels.includes('medium') ? 'medium' : levels[0]!;
  }

  private async setConfig(configId: string, value: string): Promise<void> {
    const result = await this.peer
      ?.request<{ configOptions?: ConfigOption[] }>('session/set_config_option', { sessionId: this.sessionId, configId, value }, 30_000)
      .catch((err: Error) => {
        this.emit({ kind: 'raw', line: `[acp] could not set ${configId} to ${value}: ${err.message}` });
        return null;
      });
    if (result?.configOptions?.length) {
      this.takeConfig(result.configOptions);
      this.setModel(modelLabel(result, this.chosenModel));
    }
  }

  /**
   * The session's models and efforts, with Default's hint saying what it
   * comes to. That is the value the session started on, since the worker's
   * own choice is set over it. Claude Code offers its own "default" entry,
   * whose description names the model, so that one folds into Default. Its
   * Default effort names the level the office sends for it instead.
   */
  modelMenu(): ModelMenu {
    const offered = (o: ConfigOption | undefined) =>
      (o?.options ?? []).filter((x): x is { value: string; name?: string; description?: string } => !!x.value && x.value !== 'default');
    const choices = (o: ConfigOption | undefined): SetupChoice[] =>
      offered(o).map((x) => ({ value: x.value, label: x.name ?? x.value, ...(x.description ? { hint: x.description } : {}) }));
    const started = (o: ConfigOption | undefined, levelFor?: () => string): string | undefined => {
      const value = o && levelFor ? levelFor() : ((o?.id && this.startingConfig.get(o.id)) ?? o?.currentValue);
      const named = o?.options?.find((x) => x.value === 'default' && value === 'default')?.description;
      return offered(o).find((x) => (named ? x.name === named : x.value === value))?.value;
    };
    const model = this.configOptions.find((o) => o.category === 'model' || o.id === 'model');
    const effort = this.configOptions.find((o) => o.id === this.agent.effortOption);
    const on = { model: started(model), effort: started(effort, this.agent.ownModel ? undefined : () => this.defaultEffort()) };
    const startedOn = Object.fromEntries(Object.entries(on).filter(([, v]) => v)) as ModelMenu['startedOn'];
    return { models: choices(model), efforts: choices(effort), ...(on.model || on.effort ? { startedOn } : {}) };
  }

  /** Steps announced without their details yet, by tool call id. */
  private readonly announcing = new Map<string, { tool: string; title: string; timer: ReturnType<typeof setTimeout> }>();

  /**
   * Titles of steps still running, by tool call id. Codex asks to approve an
   * MCP call with only the id of the step it announced, so the title (such as
   * "mcp.office.office_status") has to come from that announcement.
   */
  private readonly callTitles = new Map<string, string>();

  /**
   * Steps refused for having no worktree, by tool call id. The CLI tells the
   * model the user refused, so the step's result says why instead (#718).
   */
  private readonly noWorktree = new Set<string>();

  private startTool(callId: string, tool: string, title: string, input: unknown): void {
    const waiting = this.announcing.get(callId);
    if (waiting) {
      clearTimeout(waiting.timer);
      this.announcing.delete(callId);
    }
    const label = title.trim() ? title : bubbleForTool(tool, input);
    this.emit({
      kind: 'tool_start',
      callId,
      tool,
      label: truncateLabel(label, 60),
      plain: truncateLabel(plainStep(tool, input, title), 90),
      input,
    });
  }

  /**
   * Forgets the steps of a turn that has ended. Claude Code can announce a
   * bare "Terminal" and end the turn before the details come; shown 1.2s
   * later, that step would start after the turn, never end, and keep a
   * worker who is waiting on the user looking busy.
   */
  private dropAnnounced(): void {
    for (const [, a] of this.announcing) clearTimeout(a.timer);
    this.announcing.clear();
    this.callTitles.clear();
    this.noWorktree.clear();
  }

  override get backgroundAgents(): BackgroundAgent[] {
    return openHelpers(this.helpers);
  }

  /** Only for a CLI known to hold its turn for them, and only while its own session is silent. */
  override get waitingOnAgents(): boolean {
    return !!this.agent.holdsTurnForHelpers && this.parentQuiet && this.backgroundAgents.some(helperRunning);
  }

  /**
   * The turn is over or the CLI went away. An agent that reported no outcome
   * is not taken to have succeeded: it is unknown from here on.
   */
  private loseHelpers(): void {
    this.parentQuiet = false;
    this.applyHelpers({ kind: 'lost' });
  }

  /**
   * Applies one report on an agent the CLI started. A new one is shown as a
   * step, since the CLI no longer reports the Agent call itself once it
   * reports agents, and its outcome ends that step.
   */
  private applyHelpers(event: HelperEvent): void {
    const before = this.helpers;
    const after = reduceHelpers(before, event, new Date().toISOString());
    if (after === before) return;
    this.helpers = after;
    const started: string[] = [];
    for (const h of after.values()) {
      const was = before.get(h.id);
      if (!was && !h.endedAt) {
        this.parentQuiet = true;
        this.emit({
          kind: 'tool_start',
          callId: h.id,
          tool: 'agent',
          label: truncateLabel(h.name, 60),
          plain: truncateLabel(`Handing a task to a helper agent: ${h.name}`, 90),
          input: { description: h.name, prompt: h.task },
        });
        started.push(h.id);
      } else if (was && !was.endedAt && h.endedAt && h.state !== 'unknown') {
        this.parentQuiet = true;
        this.emit({ kind: 'tool_end', callId: h.id, tool: 'agent', ok: h.state === 'completed' });
      }
    }
    this.emit({ kind: 'background', agents: this.backgroundAgents, waiting: this.waitingOnAgents });
    if (this.mode === 'claude') for (const id of started) this.findHelperType(id);
  }

  /** Ends a turn the CLI started by itself, as the answer to a prompt ends one. */
  private endSelfTurn(): void {
    const prompts = this.prompts;
    this.selfTurn = false;
    this.emit({ kind: 'turn_end', text: 'end_turn' });
    // The turn_end above may have started the next turn, a message that was waiting: that one is still running.
    if (prompts === this.prompts) this._busy = false;
    this.dropAnnounced();
    this.loseHelpers();
  }

  /** Something came from the worker's own session, so it is not just waiting on its agents. */
  private parentSpoke(): void {
    if (!this.parentQuiet) return;
    this.parentQuiet = false;
    if (this.backgroundAgents.length) this.emit({ kind: 'background', agents: this.backgroundAgents, waiting: false });
  }

  /**
   * Says which named agent a helper is, for the Toolkit's counts. The adapter
   * leaves it out, so it comes from the note Claude Code writes as it starts
   * the agent, looked for once more a moment later if it is not there yet.
   */
  private findHelperType(callId: string): void {
    const look = (): boolean => {
      const agentType = this.sessionId ? claudeAgentType(this.sessionId, callId, this.opts.worktreePath) : null;
      if (agentType) this.emit({ kind: 'helper_type', callId, agentType });
      return !!agentType;
    };
    if (look()) return;
    setTimeout(() => {
      if (!this.stopping) look();
    }, HELPER_TYPE_RETRY_MS).unref();
  }

  override async probe(): Promise<RunnerProbe> {
    const child = this.child;
    // Not spawned yet, or let go of on purpose: there is nothing to look at.
    if (!child) return { alive: null, pid: null, answering: null };
    if (child.exitCode !== null || child.signalCode !== null) return { alive: false, pid: null, answering: null };
    if (!this.peer) return { alive: true, pid: child.pid ?? null, answering: null };
    return { alive: true, pid: child.pid ?? null, answering: (await this.peer.answers(5_000)) ? 'yes' : 'no_answer' };
  }

  override async dispose(): Promise<void> {
    this.stopping = true;
    this._started = false;
    this.dropAnnounced();
    this.loseHelpers();
    for (const [, p] of this.waiting) p.resolve(null);
    this.waiting.clear();
    for (const [, q] of this.asking) q.resolve({ action: 'cancel' });
    this.asking.clear();
    this.peer?.close();
    this.peer = null;

    const child = this.child;
    this.child = null;
    if (!child || child.exitCode !== null) return;

    child.kill('SIGTERM');
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        // Negative pid signals the whole process group, catching any shell
        // the agent spawned for a long-running command.
        try {
          if (child.pid) process.kill(-child.pid, 'SIGKILL');
        } catch {
          child.kill('SIGKILL');
        }
        resolve();
      }, 3000);
      timer.unref();
      child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  /* ---------- incoming ---------- */

  private handleRequest(method: string, params: unknown, id: unknown): Promise<unknown> | unknown {
    if (method === 'session/request_permission') {
      return this.onPermissionRequest(params as Record<string, unknown>);
    }
    if (method === 'elicitation/create') {
      return this.onElicitation(params as Record<string, unknown>, id);
    }
    // fs/* and terminal/* should not arrive, since we declared no capability.
    throw new Error(`Unsupported client method ${method}`);
  }

  private onPermissionRequest(params: Record<string, unknown>): Promise<unknown> {
    const rawOptions = Array.isArray(params['options']) ? (params['options'] as AcpOption[]) : [];
    const asked = (params['toolCall'] ?? {}) as Record<string, unknown>;
    const announced = this.callTitles.get(String(asked['toolCallId'] ?? ''));
    const toolCall =
      announced && !(typeof asked['title'] === 'string' && asked['title'].trim()) ? { ...asked, title: announced } : asked;

    const allow =
      rawOptions.find((o) => o.kind === 'allow_once') ??
      rawOptions.find((o) => o.kind?.startsWith('allow')) ??
      rawOptions[0];
    const deny =
      rawOptions.find((o) => o.kind === 'reject_once') ??
      rawOptions.find((o) => o.kind?.startsWith('reject')) ??
      rawOptions[rawOptions.length - 1];

    if (
      this.opts.readOnlyRepo &&
      writesOutside(
        { tool: String(toolCall['kind'] ?? 'tool'), rawInput: toolCall['rawInput'], locations: locationPaths(toolCall) },
        this.opts.worktreePath,
      )
    ) {
      this.emit({ kind: 'raw', line: `[acp] ${NO_WORKTREE_YET}` });
      this.noWorktree.add(String(asked['toolCallId'] ?? ''));
      return Promise.resolve({ outcome: { outcome: 'selected', optionId: deny?.optionId ?? 'reject' } });
    }

    const kind = normalizeTool(String(toolCall['kind'] ?? 'tool'));
    if (this.opts.readOnlyRepo && (kind === 'edit' || kind === 'write') && allow) {
      return Promise.resolve({ outcome: { outcome: 'selected', optionId: allow.optionId } });
    }

    const title =
      typeof toolCall['title'] === 'string' && toolCall['title'].trim()
        ? (toolCall['title'] as string)
        : 'The agent needs your approval';

    // The CLI's own *_always options are dropped, and the office offers its
    // own standing approval instead. The CLI writes an "allow always" into
    // ~/.cursor/cli-config.json, which grants it to every Cursor session on
    // the machine; a grant held here covers only the office's workers and can
    // be taken back in the panel. Only the one-shot options are ever sent back.
    const offered = rawOptions.filter((o) => !o.kind?.endsWith('_always'));

    const call = {
      tool: String(toolCall['kind'] ?? 'tool'),
      rawInput: toolCall['rawInput'],
      title: typeof toolCall['title'] === 'string' ? toolCall['title'] : undefined,
      locations: locationPaths(toolCall),
      worktreePath: this.opts.worktreePath,
    };
    const request: PermissionRequest = makePermissionRequest({
      title: truncateLabel(title, 120),
      detail: describeToolCall(toolCall),
      options: offered.length
        ? offered.map((o) => ({
            id: o.optionId,
            label: o.name,
            kind: o.kind?.startsWith('reject') ? ('deny' as const) : ('allow' as const),
          }))
        : undefined,
      rule: ruleForToolCall(call),
      sessionRule: sessionRuleForToolCall(call),
      plain: plainStep(String(toolCall['kind'] ?? 'tool'), toolCall['rawInput'], title),
      readOnly: isReadOnlyCall(
        {
          tool: String(toolCall['kind'] ?? 'tool'),
          rawInput: toolCall['rawInput'],
          title: typeof toolCall['title'] === 'string' ? toolCall['title'] : undefined,
          locations: locationPaths(toolCall),
        },
        [this.opts.worktreePath, ...readOnlyRepos(this.opts)],
      ),
      tool: typeof toolCall['name'] === 'string' ? toolCall['name'] : undefined,
      rawInput: toolCall['rawInput'],
    });

    return new Promise((resolve) => {
      this.waiting.set(request.id, {
        allowOption: allow?.optionId ?? 'allow',
        denyOption: deny?.optionId ?? 'reject',
        resolve: (optionId) =>
          resolve(
            optionId
              ? { outcome: { outcome: 'selected', optionId } }
              : { outcome: { outcome: 'cancelled' } },
          ),
      });
      // Only once it is waiting. A standing approval answers inside this
      // emit, and an answer that finds nothing waiting is dropped, leaving
      // the CLI blocked on a request nobody will ever see.
      this.emit({ kind: 'permission_request', request });
    });
  }

  private onElicitation(params: Record<string, unknown>, rpcId: unknown): Promise<unknown> {
    const request = questionFromForm(params);
    if (!request) return Promise.resolve({ action: 'decline' });
    return new Promise((resolve) => {
      this.asking.set(request.id, { request, rpcId, resolve });
      this.emit({ kind: 'question_request', request });
    });
  }

  private withdrawQuestion(rpcId: unknown): void {
    for (const [id, q] of this.asking) {
      if (q.rpcId !== rpcId) continue;
      this.asking.delete(id);
      q.resolve({ action: 'cancel' });
      this.emit({ kind: 'question_resolved', requestId: id });
    }
  }

  private handleNotification(method: string, params: unknown): void {
    if (method === '$/cancel_request') {
      this.withdrawQuestion((params as { requestId?: unknown } | undefined)?.requestId);
      return;
    }
    if (method !== 'session/update' || this.replaying) return;
    const p = (params ?? {}) as Record<string, unknown>;
    // An agent the CLI started reports its own steps and words under its own
    // session id. They are shown as the worker's, as they were before the
    // CLI was asked to report agents.
    // One that has finished is not followed any further: a late step of its
    // own would show as the worker's after the work was done.
    if (typeof p['sessionId'] === 'string' && p['sessionId'] !== this.sessionId && !isOpen(this.helpers, p['sessionId'])) return;
    const update = (p['update'] ?? {}) as Record<string, unknown>;
    const kind = update['sessionUpdate'];
    const helper = helperEvent(update);
    if (helper) {
      this.applyHelpers(helper);
      return;
    }
    // Only its own words and steps: Claude Code reports usage on the worker's
    // session while one of its agents works, which says nothing of the worker.
    if (p['sessionId'] === this.sessionId && typeof kind === 'string' && PARENT_ACTIVITY.has(kind)) this.parentSpoke();
    // The worker at work with no prompt of ours in flight: Claude Code woke it,
    // as when a background command finishes. It is a turn like any other, so
    // the office follows it to its end rather than dropping what it says.
    // Only Claude Code, the one CLI that says when such a turn is over.
    if (this.mode === 'claude' && p['sessionId'] === this.sessionId && typeof kind === 'string' && SELF_TURN_START.has(kind) && this._started && !this._busy) {
      this._busy = true;
      this.selfTurn = true;
    }

    switch (kind) {
      case 'agent_message_chunk': {
        const text = contentText(update['content']);
        if (text) this.emit({ kind: 'text_delta', text });
        break;
      }
      case 'agent_thought_chunk': {
        const text = contentText(update['content']);
        this.emit(text ? { kind: 'thinking', text } : { kind: 'thinking' });
        break;
      }
      case 'tool_call': {
        const callId = String(update['toolCallId'] ?? '');
        const tool = toolName(update);
        const title = typeof update['title'] === 'string' ? update['title'] : '';
        if (title.trim()) this.callTitles.set(callId, title);
        // Claude Code announces a step before it has written the command or
        // picked the file, as a bare "Terminal" or "Read File", and sends the
        // details in an update a moment later. Shown at once, the step would
        // say nothing, so it waits briefly for them; a long write still shows
        // up within a second.
        if (hasDetail(update['rawInput'])) {
          this.startTool(callId, tool, title, update['rawInput']);
        } else {
          const timer = setTimeout(() => {
            const waiting = this.announcing.get(callId);
            if (waiting) this.startTool(callId, waiting.tool, waiting.title, undefined);
          }, ANNOUNCE_WAIT_MS);
          this.announcing.set(callId, { tool, title, timer });
        }
        break;
      }
      case 'tool_call_update': {
        const status = String(update['status'] ?? '');
        const callId = String(update['toolCallId'] ?? '');
        const waiting = this.announcing.get(callId);
        if (typeof update['title'] === 'string' && update['title'].trim()) this.callTitles.set(callId, update['title']);
        if (waiting && (hasDetail(update['rawInput']) || status === 'completed' || status === 'failed')) {
          const kind = update['kind'];
          const title = typeof update['title'] === 'string' && update['title'].trim() ? update['title'] : waiting.title;
          this.startTool(callId, typeof kind === 'string' && kind !== 'other' ? kind : waiting.tool, title, update['rawInput']);
        }
        // 'completed' does not always mean finished. A shell command that
        // outlives the CLI's block window (30s unless the model asks for
        // more) is reported completed, exit 0, with whatever it printed so
        // far, and keeps running in the background. The model then waits on
        // it with AwaitShell, which sends nothing over ACP, often for
        // minutes. A quiet turn after a tool is therefore normal, and nothing
        // here may time it out: cancelling kills the command.
        if (status === 'completed' || status === 'failed') {
          this.callTitles.delete(callId);
          const ok = status === 'completed';
          const refused = this.noWorktree.delete(callId);
          this.emit({
            kind: 'tool_end',
            callId: String(update['toolCallId'] ?? ''),
            tool: toolName(update),
            ok,
            output: refused ? NO_WORKTREE_YET : toolOutputTail(update['rawOutput'], ok),
          });
        }
        break;
      }
      case 'config_option_update':
        if (Array.isArray(update['configOptions'])) this.takeConfig(update['configOptions'] as ConfigOption[]);
        this.setModel(modelLabel(update, this.chosenModel));
        break;
      case 'available_commands_update':
        this.setCommands(slashCommands(update['availableCommands']));
        break;
      case 'usage_update': {
        // The worker's own context, not a helper's. The cost beside it is
        // the API's list price, wrong for anyone on a plan, so it is left out.
        if (typeof p['sessionId'] === 'string' && this.helpers.has(p['sessionId'])) break;
        const { used, size } = update;
        if (typeof used === 'number' && typeof size === 'number' && Number.isFinite(used) && Number.isFinite(size) && used >= 0 && size > 0) {
          this.emit({ kind: 'context', used, size });
        }
        // Claude Code reports the usage as each turn ends, saying where the
        // turn came from, and only then. It is all that says one it started
        // by itself is over.
        if (this.selfTurn && p['sessionId'] === this.sessionId && (update['_meta'] as Record<string, unknown> | undefined)?.['_claude/origin']) this.endSelfTurn();
        break;
      }
      default:
        // plan, current_mode_update and anything newer land in the stream log only.
        this.emit({ kind: 'raw', line: `[acp] ${JSON.stringify(update).slice(0, 500)}` });
    }
  }
}

/** The commands in an ACP `available_commands_update`, dropping any without a name. */
export function slashCommands(raw: unknown): SlashCommand[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((c: { name?: unknown; description?: unknown; input?: { hint?: unknown } | null }) => {
    const name = typeof c?.name === 'string' ? c.name.trim().replace(/^\//, '') : '';
    if (!name) return [];
    const hint = typeof c.input?.hint === 'string' && c.input.hint.trim() ? c.input.hint.trim() : null;
    return [{ name, description: typeof c.description === 'string' ? c.description.trim() : '', hint }];
  });
}

export function modelLabel(state: unknown, chosen?: string | null): string | null {
  const s = (state ?? {}) as {
    configOptions?: Array<{ id?: string; category?: string; currentValue?: unknown; options?: Array<{ value?: string; name?: string; description?: string }> }>;
    models?: { currentModelId?: string; availableModels?: Array<{ modelId?: string; name?: string }> };
  };
  const option = s.configOptions?.find((o) => o.category === 'model' || o.id === 'model');
  if (option && typeof option.currentValue === 'string') {
    const value = chosen || option.currentValue;
    const current = option.options?.find((o) => o.value === value);
    if (value === 'default' && current?.description) return current.description;
    return current?.name ?? value;
  }
  const id = chosen || s.models?.currentModelId;
  if (!id) return null;
  return s.models?.availableModels?.find((m) => m.modelId === id)?.name ?? id;
}

export function promptBlocks(
  text: string,
  files: PromptFile[],
  caps: PromptCaps,
): unknown[] {
  const blocks: unknown[] = [];
  for (const f of files) {
    const uri = pathToFileURL(f.path).href;
    const bytes = readFileSync(f.path);
    if (caps.image && f.mimeType.startsWith('image/')) {
      blocks.push({ type: 'image', mimeType: f.mimeType, data: bytes.toString('base64'), uri });
    } else if (caps.embeddedContext && bytes.length <= INLINE_TEXT_LIMIT) {
      const content = utf8(bytes);
      if (content !== null) {
        blocks.push({ type: 'resource', resource: { uri, mimeType: f.mimeType || 'text/plain', text: content } });
        continue;
      }
    }
    blocks.push({ type: 'resource_link', uri, name: f.name, size: bytes.length, ...(f.mimeType ? { mimeType: f.mimeType } : {}) });
  }
  if (text.trim()) blocks.push({ type: 'text', text });
  return blocks;
}

function utf8(bytes: Buffer): string | null {
  if (bytes.includes(0)) return null;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

function toolName(update: Record<string, unknown>): string {
  const kind = update['kind'];
  if (typeof kind === 'string' && kind !== 'other') return kind;
  return typeof update['title'] === 'string' && update['title'] ? update['title'] : 'tool';
}

function contentText(content: unknown): string {
  if (!content) return '';
  if (typeof content === 'string') return content;
  const c = content as Record<string, unknown>;
  if (typeof c['text'] === 'string') return c['text'];
  if (Array.isArray(content)) return content.map(contentText).join('');
  return '';
}

interface FormChoice {
  const?: unknown;
  title?: string;
  description?: string;
}

interface FormField {
  _meta?: { codex?: { questionId?: unknown; role?: unknown } };
  type?: string;
  title?: string;
  description?: string;
  oneOf?: FormChoice[];
  anyOf?: FormChoice[];
  enum?: unknown[];
  enumNames?: string[];
  items?: FormField;
}

let questionSeq = 0;

function questionFromForm(params: Record<string, unknown>): QuestionRequest | null {
  if (params['mode'] !== undefined && params['mode'] !== 'form') return null;
  const schema = (params['requestedSchema'] ?? {}) as { properties?: Record<string, FormField>; required?: unknown };
  const properties = schema.properties ?? {};
  const questions = Object.entries(properties).flatMap(([key, field]) => {
    const multiple = field.type === 'array';
    const options = formChoices(multiple ? field.items : field);
    if (!options.length) return [];
    const codex = !!field._meta?.codex;
    const otherKey = Object.entries(properties).find(([k, f]) =>
      f.type === 'string' && (k === `${key}_custom` || (f._meta?.codex?.role === 'user_note' && f._meta.codex.questionId === key)),
    )?.[0] ?? null;
    return [{
      key,
      header: (codex ? field.description : field.title) ?? null,
      text: (codex ? field.title : field.description) ?? null,
      multiple,
      options,
      otherKey,
    }];
  });
  const answerable = new Set(questions.flatMap((q) => [q.key, q.otherKey]));
  const required = Array.isArray(schema.required) ? schema.required : [];
  if (!questions.length || required.some((k) => !answerable.has(k))) return null;
  const message = typeof params['message'] === 'string' ? params['message'].trim() : '';
  const [only] = questions;
  const asked = questions.length === 1 && only?.text ? only.text : null;
  return {
    id: `question-${++questionSeq}-${Date.now().toString(36)}`,
    title: asked ?? (message || 'The agent has a question'),
    questions: asked ? [{ ...only!, text: null }] : questions,
    createdAt: new Date().toISOString(),
  };
}

function formChoices(field: FormField | undefined): QuestionRequest['questions'][number]['options'] {
  const titled = field?.oneOf ?? field?.anyOf;
  if (Array.isArray(titled)) {
    return titled
      .filter((o): o is FormChoice & { const: string } => typeof o.const === 'string')
      .map((o) => ({ value: o.const, label: o.title ?? o.const, description: o.description ?? null }));
  }
  if (Array.isArray(field?.enum)) {
    return field.enum
      .filter((v): v is string => typeof v === 'string')
      .map((v, i) => ({ value: v, label: field.enumNames?.[i] ?? v, description: null }));
  }
  return [];
}

function formContent(request: QuestionRequest, answers: QuestionAnswers): Record<string, unknown> {
  const content: Record<string, unknown> = {};
  for (const q of request.questions) {
    const answer = answers[q.key];
    if (!answer) continue;
    const picks = answer.picks.filter((p) => q.options.some((o) => o.value === p));
    if (q.multiple && picks.length) content[q.key] = picks;
    else if (!q.multiple && picks[0] !== undefined) content[q.key] = picks[0];
    const other = answer.other?.trim();
    if (other && q.otherKey) content[q.otherKey] = other;
  }
  return content;
}

function locationPaths(toolCall: Record<string, unknown>): string[] {
  const locations = toolCall['locations'];
  if (!Array.isArray(locations)) return [];
  return locations
    .map((l) => (l as { path?: unknown }).path)
    .filter((p): p is string => typeof p === 'string');
}

function describeToolCall(toolCall: Record<string, unknown>): string | null {
  const raw = toolCall['rawInput'];
  if (raw && typeof raw === 'object') {
    const asRecord = raw as Record<string, unknown>;
    const command = asRecord['command'] ?? asRecord['cmd'];
    if (typeof command === 'string') return truncate(command, 400);
    return truncate(JSON.stringify(raw), 400);
  }
  const locations = toolCall['locations'];
  if (Array.isArray(locations) && locations.length) {
    return locations
      .map((l) => (l as { path?: string }).path)
      .filter(Boolean)
      .join('\n');
  }
  return null;
}
