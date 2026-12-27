import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import fastifyStatic from '@fastify/static';
import { CLASSIC_STYLES, EDITORS, errorSignature, PERMISSION_LEVELS, QUESTS, RUNNER_CHOICES, TOOLKIT_USAGE_DAYS, USER_ROOM_PREFIX, VOICE_MAX_SECONDS, VOICE_MIN_SECONDS, VOICE_SAMPLE_RATE, XP, repoPersonaId, ticketId, skillMatrixKey, skillNameProblem, type AutoCompact, type ToolkitUsageInfo, type WorkerUsage, type AgentDiffCount, type TerminalState, type WorkerFile, type WorkerFiles, type McpServersInfo, type RepoAgentsInfo, type SkillImportResult, type SkillImportScan, type Editor, type Health, type HintId, type HireRequest, type TicketQuery, type TrackerSettingsUpdate, type PermissionAnswer, type PermissionLevel, type QuestionAnswer, type QuestionAnswers, type RunnerChoice, type RunnerHealth, type SecretNames, type SavedLogins, type OfficeLogins, type RunnerMode, type IdeaUpdate, type NewIdea, type RemoteSettings, type FactorySettings, type Settings, type SlackSettings, type Snapshot, type WorkerLook, type WorkerSetup, type QuestId, type RepoChoice, type TrackingSource, GLOBAL_REPO, type VoiceRewrite, type VoiceSettings, type VoiceTranscript, type LockedBugReport } from '../protocol.js';
import { activeStateDir, expandPath, factoryOrgUrl, previewPorts, savePreviewPort, setActiveUsername, STATE_DIR, rememberRepo, resolveEditor, resolveRunnerChoice, resolveRunnerMode, reviewsBeforePr, saveConfigFields, saveConfigValue, COVERAGE_CADENCES, type Config, type CoverageCadence, type RepoAutomation } from '../config.js';
import { cloneRepo, cloneRoot, findCloned, lookUpRepo } from '../git/clone.js';
import { describeRepo, foundRepos, forgetRepoCache, listRepos } from '../git/repos.js';
import type { GitHubAccounts } from '../git/github-accounts.js';
import type { RepoGitHub } from '../git/repo-github.js';
import { chooseFolder } from '../git/choose-folder.js';
import { githubRepoOf, listWorktrees } from '../git/worktree.js';
import { EMPTY_DIFF, worktreeDiff, worktreeDiffCount } from '../git/diff.js';
import { listWorkerFiles, openWithDefaultApp, readWorkerFile, revealInFolder, workerFileOnDisk } from './worker-file.js';
import { Previews, webAddress } from '../preview.js';
import { PrCopies } from '../preview-pr.js';
import { asConsoleLine, asPreviewCall } from '../preview-calls.js';
import { desktopDriver, onPreviewCalls, previewEnded, previewSession, previewStopped, type PreviewDriver } from '../preview-drive.js';
import { findReportLinks, PasswordError, reportView } from '../bug-report.js';
import { ReportTicketError, ReportTickets } from '../report-tickets.js';
import { fromReporter, REPORTER_ORIGIN, ReporterSession, SIGN_IN_FIRST } from '../reporter.js';
import { NO_SECRETS, officeSecrets, SecretError, type LoginChange, type SecretStore } from '../secrets.js';
import { Automation, type AutomationGitHub } from '../automation/index.js';
import { GitHubSource, findCheckouts } from '../sources/github/github-source.js';
import type { Repositories } from '../db/index.js';
import type { EventBus } from '../bus.js';
import type { Game } from '../game/index.js';
import type { TicketPoller } from '../sources/poller.js';
import { describeSourceError } from '../sources/fetch-error.js';
import type { Trackers, TrackerSource } from '../sources/tracker.js';
import type { FactoryWorkSource } from '../sources/factory/factory-source.js';
import type { FactoryProject } from '../sources/factory/work-orders.js';
import { disconnectFactory, factoryAuth, finishFactoryConnect, startFactoryConnect } from '../sources/factory/connect.js';
import { AgentManager, checkPersonas, HireError } from '../agents/manager.js';
import { GoalError } from '../agents/goals.js';
import { IdeaError, IdeaService, type TicketMaker } from '../ideas.js';
import { DESIGNER_TURN_TIMEOUT_MS, OfficeService } from '../offices/service.js';
import { OfficeError } from '../offices/store.js';
import { suggestDetails } from '../offices/details.js';
import { oneShot, openSession } from '../agents/one-shot.js';
import { SESSION_COOKIE, SESSION_HEADER, readCookie, tokenMatches } from '../session.js';
import { attachTerminalSocket, attachWebSocket } from './ws.js';
import { Terminals } from '../terminal/terminals.js';
import type { OnboardingService } from '../onboarding.js';
import type { ClaudeSignIn } from '../agents/sign-in.js';
import type { AddedMcpServerInput } from '../skills/mcp.js';
import { serveMcpRequest } from '../sources/mcp-proxy.js';
import { FigmaAccounts } from '../figma/accounts.js';
import { MAX_UPLOAD_BYTES, ideaFilesDir, uploadFile, uploadsDir } from '../uploads.js';
import { emitTracking, factFromAgent } from '../tracking/emit.js';
import { takeCrashes } from '../tracking/crashes.js';
import { officeDay } from './day.js';
import { repoPersonas } from '../skills/agents.js';
import { skillsFor } from '../skills/sync.js';
import { toolkitItemName } from '../skills/usage.js';
import { runnerSettings } from '../agents/runner-settings.js';
import { workerInstructions } from '../agents/worker-instructions.js';
import { officeSettings, pamSettings, SettingError } from './office-settings.js';
import type { MobileAdapter } from '../remote/mobile/mobile-adapter.js';
import { projectRepo, repoProject, SlackError, type SlackService } from '../remote/slack.js';
import { SlackJobs } from '../remote/slack/slack-jobs.js';
import { DownloadCancelled, Transcriber } from '../voice/transcriber.js';
import { openRewriteSession, Rewriter } from '../voice/rewrite.js';

const HERE = dirname(fileURLToPath(import.meta.url));
// src/http at dev time, dist/http once built; the ui build sits beside both.
const UI_DIST = join(HERE, '..', '..', '..', 'ui', 'dist');
const UPLOAD_BODY_LIMIT = Math.ceil(MAX_UPLOAD_BYTES * 1.4);
/** A thumbnail is at most 768 KB of PNG, which base64 and JSON grow to about 1 MB. */
const THUMBNAIL_BODY_LIMIT = Math.ceil(1.2 * 1024 * 1024);
/** Two minutes of 16 kHz float32 samples is 7.7 MB; a little over, for the last chunk the recorder gives. */
const VOICE_BODY_LIMIT = Math.ceil((VOICE_MAX_SECONDS + 5) * VOICE_SAMPLE_RATE * 4);
const DESKTOP_LOG_FILE = join(process.env.HOME || process.env.USERPROFILE || '.', '.agent-office', 'logs', 'desktop.log');

function redactDiagnostics(text: string): string {
  return text
    .replace(/(authorization\s*[:=]\s*bearer\s+)[^\s]+/gi, '$1[redacted]')
    .replace(/(access[_-]?token|refresh[_-]?token|api[_-]?key|secret|password)(\s*[:=]\s*)[^\s]+/gi, '$1$2[redacted]')
    .replace(/https?:\/\/[^\s]*[?&](?:code|token|state)=[^\s&]+/gi, '[redacted callback URL]');
}

function diagnostics(agents: AgentManager): string {
  const desktop = existsSync(DESKTOP_LOG_FILE) ? readFileSync(DESKTOP_LOG_FILE, 'utf8').split('\n').slice(-120).join('\n') : '(desktop log is not available)';
  const streams = agents.listAgents()
    .map((agent) => {
      const lines = agents.streamLog(agent.id);
      return lines.length ? `\n--- agent ${agent.name} (${agent.id}) ---\n${lines.slice(-120).join('\n')}` : '';
    })
    .filter(Boolean)
    .join('\n');
  return redactDiagnostics([
    'The Agent Office diagnostic report',
    `Generated: ${new Date().toISOString()}`,
    `Platform: ${process.platform} ${process.arch}`,
    `Node: ${process.version}`,
    `Version: ${process.env.npm_package_version ?? 'unknown'}`,
    '\n--- desktop/server log (recent) ---',
    desktop,
    streams || '\n(no agent stream logs)',
  ].join('\n'));
}

export interface BuildServerDeps {
  cfg: Config;
  repos: Repositories;
  bus: EventBus;
  game: Game;
  agents: AgentManager;
  pollers: TicketPoller[];
  /** Absent in tests that do not need a tracker. */
  trackers?: Trackers;
  factory: FactoryWorkSource;
  factoryPoller: TicketPoller;
  token: string;
  health: () => Health;
  /** Where ideas become tickets; the active tracker unless a test passes its own. */
  ticketMaker?: TicketMaker;
  /** The first-day quests; absent in tests that do not need them. */
  onboarding?: OnboardingService;
  /** Signs Claude Code in from the office; absent in tests. */
  claudeSignIn?: ClaudeSignIn;
  /** Re-checks the CLI for the runner just chosen, and publishes the health dot. */
  refreshCliHealth?: () => void;
  /** Re-checks one coding agent, for Check again in Settings. */
  recheckRunner?: (id: RunnerChoice) => void;
  /** Each coding agent's last check; absent in tests, where none has been checked. */
  runnerHealth?: () => Record<RunnerChoice, RunnerHealth>;
  /** Resolves true when the office moved to another account, false when it was already on it. */
  switchAccount?: (userId: string) => Promise<boolean>;
  /** Runs when a window connects to /ws, after its snapshot. */
  onClientConnected?: () => void;
  /** The phone remote control's end on this Mac; absent in tests. */
  remote?: MobileAdapter;
  /** Slack's end on this Mac (issue #546); absent in tests. */
  slack?: SlackService;
  /** The generated offices; built here unless a test passes its own. */
  offices?: OfficeService;
  /** The sign-in the Chrome reporter borrows (issue #699); built here unless a test passes its own. */
  reporter?: ReporterSession;
  /** Voice input's speech to text and its clean-up; built here unless a test passes its own. */
  transcriber?: Transcriber;
  rewriter?: Rewriter;
  /** Which GitHub account works each repo and which one watches its PRs; absent in tests that do not need it. */
  githubAccounts?: GitHubAccounts;
  /** The repos' own GitHub connections, apart from GitHub Issues; absent in tests that do not need them. */
  repoGitHub?: RepoGitHub;
  openPath?: (path: string) => Promise<void>;
  /** Show in Finder; the system's own unless a test passes its own. */
  revealPath?: (path: string) => Promise<void>;
  /** check_api's saved secrets; the desktop app's unless a test passes its own. */
  secrets?: SecretStore;
  /** Drives a worker's page in Preview; the desktop app's unless a test passes its own, or null for none. */
  previewDrive?: PreviewDriver | null;
}

export async function buildServer(deps: BuildServerDeps): Promise<FastifyInstance> {
  const { cfg, repos, bus, game, agents, pollers, factory, factoryPoller, trackers, token } = deps;
  const app = Fastify({ logger: false, bodyLimit: 1024 * 1024 });
  const figma = new FigmaAccounts();
  const reporter = deps.reporter ?? new ReporterSession(bus);
  const ideas = new IdeaService(
    repos,
    bus,
    deps.ticketMaker ?? trackers ?? null,
    (target) => {
      cfg.ideas = { lastProject: target.project, lastIssueType: target.issueType };
      saveConfigFields('ideas', cfg.ideas);
    },
    agents,
    () => cfg.personas.find((p) => p.id === 'planner')?.id,
    () => void Promise.all(pollers.filter((p) => p.running).map((p) => p.poll())).catch(() => undefined),
  );
  agents.onTicketDraft = (agentId, raw) => ideas.draftFromPlanner(agentId, raw);
  // Slack makes ideas and tickets on the same board, where the last ticket was made.
  if (deps.slack) {
    const slack = deps.slack;
    // A job from a Slack thread (issue #574): the worker, the ticket and every step posted back in the thread.
    const jobs = new SlackJobs({
      store: repos,
      agents: {
        hire: (req, opts) => agents.hire(req, opts),
        attachTicket: (id, ticket) => agents.attachTicket(id, ticket),
        sendMessage: (id, text) => agents.sendMessage(id, text),
        get: (id) => agents.listAgents().find((a) => a.id === id) ?? null,
        note: (id, text) => agents.noteWorker(id, text),
      },
      ideas,
      target: () => ({ project: cfg.ideas.lastProject, issueType: cfg.ideas.lastIssueType }),
      projectFor: (repoPath) => repoProject(cfg, repoPath, () => findCheckouts(cfg)),
      post: (job, id, post) => slack.postJob(job, id, post),
      owner: (team) => slack.ownerName(team),
      autoPr: () => slack.autoPr,
      reviewBeforePr: (repoPath) => reviewsBeforePr(cfg, repoPath),
      bus,
    });
    agents.onJob = (event) => jobs.onJobEvent(event);
    jobs.start();
    app.addHook('onClose', async () => jobs.stop());
    slack.attach({
      ideas,
      target: () => ({ project: cfg.ideas.lastProject, issueType: cfg.ideas.lastIssueType }),
      board: () => ({ tickets: repos.listTickets(), workers: agents.listAgents(), goals: agents.goals.list() }),
      repoFor: (project) => projectRepo(cfg, project, () => findCheckouts(cfg)),
      repos: () => listRepos(cfg),
      jobs,
      messages: (agentId) => repos.listAgentMessages(agentId),
    });
  }
  agents.retitle = (prompt) => oneShot(cfg, resolveRunnerChoice(cfg), prompt, { timeoutMs: 30_000 });
  const githubSource = trackers?.all().map((t) => t.source).find((s): s is GitHubSource => s instanceof GitHubSource) ?? null;
  const automation = new Automation(cfg, repos, {
    office: agents,
    github: () => (cfg.github.enabled && githubSource ? (githubSource as AutomationGitHub) : null),
    pulls: () => deps.repoGitHub?.pulls() ?? null,
    githubName: (path) => automationRepoName(cfg, path),
    baseBranch: async (path) => (await listRepos(cfg)).find((r) => r.path === path)?.baseBranch || 'main',
    worktreeExists: (key, path) => worktreeFor(key, path),
    stateDir: activeStateDir,
    toast: (text, kind) => bus.toast(text, kind),
  });
  agents.automation = automation;
  // After each good poll, ideas whose ticket closed leave the Ticketed lane, and automation takes its turn.
  for (const t of trackers?.all() ?? []) {
    t.poller.onPolled = (_source, openKeys) => {
      void ideas.syncTickets(t.source, openKeys).catch(() => undefined);
      if (t.source === githubSource) void automation.tick().catch((err: Error) => console.warn(`[automation] ${err.message}`));
    };
  }
  const offices =
    deps.offices ??
    new OfficeService(
      bus,
      // Headless, so the designer takes no desk and never waits on anyone. `standard` lets it write office.json in its own folder.
      (runner, setup, resume) => openSession(cfg, runner, { ...setup, ...(resume ? { resume } : {}), permission: 'standard', timeoutMs: DESIGNER_TURN_TIMEOUT_MS }),
      () => resolveRunnerChoice(cfg),
    );

  // The workers' apps for the Preview tab go when the office does.
  const previewDir = (agentId: string): string | null => {
    const worker = repos.getAgent(agentId);
    return worker?.branch && existsSync(worker.worktreePath) ? worker.worktreePath : null;
  };
  const previews = new Previews(bus, {
    dir: previewDir,
    name: (agentId) => repos.getAgent(agentId)?.name ?? 'Its backend worker',
    saved: { get: () => repos.getMeta('preview_backends'), set: (json) => repos.setMeta('preview_backends', json) },
    ports: (agentId) => {
      const repo = repos.getAgent(agentId)?.repoPath;
      return repo ? previewPorts(cfg, repo) : {};
    },
    repo: (agentId) => repos.getAgent(agentId)?.repoPath ?? null,
    account: activeStateDir,
    savedFresh: { get: () => repos.getMeta('preview_fresh'), set: (json) => repos.setMeta('preview_fresh', json) },
  });
  // A pull request's copy is made in the office's folder, and goes with the office too.
  const prCopies = new PrCopies(bus, previews, {
    root: join(activeStateDir(), 'pr-previews'),
    localRepo: async (repo) => (await findCloned(await listRepos(cfg), { url: `https://github.com/${repo}.git`, name: repo.split('/')[1] ?? repo, github: repo }))?.path ?? null,
    saved: { get: () => repos.getMeta('preview_environments'), set: (json) => repos.setMeta('preview_environments', json) },
  });
  app.addHook('onClose', async () => {
    previews.stopAll();
    await prCopies.removeAll();
  });
  agents.previewCalls = (agentId) => previews.recent(agentId);
  agents.previewUrl = (agentId) => {
    const state = previews.state(agentId);
    return state.status === 'running' ? state.url : null;
  };
  agents.previewConsole = (agentId) => previews.recentConsole(agentId);
  agents.previewState = (agentId) => previews.state(agentId);
  // The desktop app drives a worker's page for it, and sends the calls and console lines a page makes while the office window is closed.
  agents.previewDrive = deps.previewDrive !== undefined ? deps.previewDrive : desktopDriver();
  onPreviewCalls((agentId, call) => previews.record(agentId, call), (agentId, line) => previews.recordConsole(agentId, line));
  // Every tab of a worker's app closes in the desktop app once the app stops (issue #693).
  const unwatchStops = bus.subscribe((event) => {
    if (event.type === 'preview' && event.preview.partition) previewSession(event.agentId, event.preview.partition);
    if (event.type === 'preview' && event.preview.status !== 'starting' && event.preview.status !== 'running') previewStopped(event.agentId);
    else if (event.type === 'agent.ended') previewEnded(event.agent.id);
    else if (event.type === 'agent.removed') previewEnded(event.agentId);
  });
  app.addHook('onClose', async () => unwatchStops());
  const secrets = deps.secrets ?? officeSecrets();
  agents.secrets = secrets;
  agents.previewApps = (agentId) => {
    const dir = previewDir(agentId);
    return dir ? previews.apps(agentId, dir) : null;
  };
  agents.previewStart = async (agentId, choice) => {
    const dir = previewDir(agentId);
    if (!dir) return null;
    await previews.start(agentId, dir, choice);
    bus.emit({ type: 'preview.open', agentId });
    return previews.settled(agentId);
  };
  agents.previewFresh = (agentId, fresh) => previews.useFresh(agentId, fresh);
  agents.previewOpen = (agentId, url) => {
    const state = previews.open(agentId, url);
    bus.emit({ type: 'preview.open', agentId });
    return state;
  };
  agents.previewPr = (agentId, ref, approve) => prCopies.run(agentId, ref, repos.getAgent(agentId)?.branch ?? '', approve);
  agents.previewEnvironment = (ref, name, url) => prCopies.keepEnvironment(ref, name, url);

  // Each worker's terminal runs in its own folder, while it is in the office, and ends when it leaves.
  const terminals = new Terminals({ dir: (agentId) => (agents.listAgents().some((a) => a.id === agentId) ? previewDir(agentId) : null) });
  const unwatchLeavers = bus.subscribe((event) => {
    if (event.type === 'agent.ended') terminals.end(event.agent.id);
    else if (event.type === 'agent.removed') terminals.end(event.agentId);
  });
  app.addHook('onClose', async () => unwatchLeavers());

  // The speech model is the Mac's, so it outlives an account switch; the switches are the account's.
  const transcriber = deps.transcriber ?? new Transcriber();
  const voiceSettings = (): VoiceSettings => ({
    enabled: cfg.voice?.enabled === true,
    rewrite: cfg.voice?.rewrite === true,
    model: transcriber.status(),
  });
  transcriber.onChange = () => bus.emit({ type: 'voice', voice: voiceSettings() });
  const rewriter =
    deps.rewriter ??
    new Rewriter(() => {
      const mode = resolveRunnerChoice(cfg);
      // The model menu is the default runner's, which is the one the rewrite runs on.
      return openRewriteSession(cfg, mode, agents.modelMenu);
    });
  app.addHook('onClose', async () => {
    rewriter.closeAll();
    transcriber.cancel();
    transcriber.unload();
  });

  const remoteSettings = (): RemoteSettings => deps.remote?.view() ?? { enabled: false, link: 'off', devices: [], pending: [] };
  const slackSettings = (): SlackSettings => deps.slack?.view() ?? { workspaces: [], defaultId: null, repos: [], needsRelink: false, autoPr: false };

  const snapshot = (): Snapshot => ({
    seq: bus.currentSeq,
    tickets: repos.listTickets(),
    agents: agents.listAgents(),
    spaces: agents.listSpaces(),
    previous: agents.listPrevious(),
    messages: repos.listMessagesForActiveAgents(),
    done: repos.listDone(),
    game: game.state(),
    health: deps.health(),
    limits: agents.limits,
    queue: agents.queueView(),
    reviewQueue: agents.reviewQueueView(),
    goals: agents.goals.list(),
    personas: cfg.personas,
    repoPersonas: repoPersonas(cfg.agents, agents.modelMenu),
    ...runnerSettings(cfg),
    autoApprove: cfg.agents.autoApprove === true,
    ideas: ideas.list(),
    ticketTarget: { project: cfg.ideas.lastProject, issueType: cfg.ideas.lastIssueType },
    messageStyle: cfg.messageStyle,
    workersSort: cfg.workersSort,
    steppingAway: cfg.steppingAway,
    onboarding: deps.onboarding?.state() ?? { done: [], skipped: [], tourDismissed: false, tourReplay: null, seenHints: [] },
    remote: remoteSettings(),
    slack: slackSettings(),
    voice: voiceSettings(),
  });
  const settings = officeSettings({
    cfg, bus, agents, snapshot, voiceSettings,
    runnerHealth: () => deps.runnerHealth?.() ?? uncheckedRunners(),
    refreshCliHealth: deps.refreshCliHealth,
    recheckRunner: deps.recheckRunner,
    repos: () => listRepos(cfg),
    saveRepoAutomation: (path, patch) => automation.update(path, patch),
  });
  agents.settings = pamSettings(cfg, settings);

  /**
   * Every API call needs the local session token, so another process on the
   * machine that finds the port cannot drive the user's agents.
   */
  app.addHook('onRequest', async (req: FastifyRequest, reply: FastifyReply) => {
    if (!req.url.startsWith('/api/')) return;

    const given =
      (req.headers[SESSION_HEADER] as string | undefined) ??
      readCookie(req.headers.cookie, SESSION_COOKIE);

    if (!tokenMatches(token, given)) {
      await reply.code(401).send({ error: 'Bad or missing session token.' });
    }
  });

  const fail = async (reply: FastifyReply, err: unknown) => {
    if (err instanceof OfficeError) {
      return reply.code(err.status).send({ error: err.message, ...(err.errors.length ? { errors: err.errors } : {}) });
    }
    const notFound = (err instanceof HireError && err.reason === 'not_found') || (err instanceof IdeaError && err.notFound) || (err instanceof GoalError && err.notFound);
    const status = notFound ? 404 : 400;
    return reply.code(status).send({ error: (err as Error).message });
  };

  /** A value a setting refuses is the caller's mistake; anything else, such as config.json failing to save, stays a server error. */
  const refuse = async (reply: FastifyReply, err: unknown) => {
    if (err instanceof SettingError) return reply.code(400).send({ error: err.message });
    throw err;
  };

  /* ---------- onboarding ---------- */

  app.post('/api/onboarding/check', async () => {
    // "Check again" on the power quest: ask the CLI afresh, which checks the quests when it answers.
    deps.refreshCliHealth?.();
    await deps.onboarding?.checkPower();
    return deps.onboarding?.state() ?? null;
  });

  /* Signing the agent CLI in, for the runner that can be signed in from here: Claude Code. */

  app.get('/api/agent-cli/sign-in', async () => deps.claudeSignIn?.state() ?? null);

  app.post('/api/agent-cli/sign-in', async (_req, reply) => {
    if (!deps.claudeSignIn) return reply.code(404).send({ error: 'Sign-in is not available here.' });
    if (resolveRunnerMode(cfg) !== 'claude') {
      return reply.code(400).send({ error: 'Only Claude Code can be signed in from the office. Sign the others in from a terminal.' });
    }
    return deps.claudeSignIn.start();
  });

  app.post('/api/agent-cli/sign-in/code', async (req, reply) => {
    const { code } = (req.body ?? {}) as { code?: unknown };
    try {
      if (typeof code !== 'string') throw new Error('Paste the code from the sign-in page.');
      deps.claudeSignIn?.submitCode(code);
      return deps.claudeSignIn?.state() ?? null;
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.delete('/api/agent-cli/sign-in', async () => {
    deps.claudeSignIn?.cancel();
    return { ok: true };
  });

  /** Opens the Mac's folder picker; answers with the folder chosen, or null if it was cancelled. */
  app.post('/api/folders/choose', async (req, reply) => {
    const { prompt } = (req.body ?? {}) as { prompt?: unknown };
    try {
      return { path: await chooseFolder(typeof prompt === 'string' && prompt.trim() ? prompt.trim() : 'Choose a folder') };
    } catch (err) {
      return fail(reply, err);
    }
  });

  /** Git repos on this Mac the office does not have yet, under the home folder or a picked `folder`, for the guide to offer. */
  app.get('/api/repos/found', async (req, reply) => {
    const { folder } = (req.query ?? {}) as { folder?: unknown };
    if (folder !== undefined && (typeof folder !== 'string' || !folder.trim())) return reply.code(400).send({ error: 'Say which folder to look in.' });
    try {
      const added = (await listRepos(cfg)).map((r) => r.path);
      return { repos: foundRepos(added, folder) };
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post<{ Params: { id: string } }>('/api/onboarding/skip/:id', async (req, reply) => {
    if (!QUESTS.some((quest) => quest.id === req.params.id)) return reply.code(400).send({ error: 'Unknown onboarding step.' });
    return deps.onboarding?.skipQuest(req.params.id as QuestId) ?? null;
  });

  app.put('/api/onboarding/tour', async (req, reply) => {
    const { dismissed } = (req.body ?? {}) as { dismissed?: unknown };
    if (typeof dismissed !== 'boolean') return reply.code(400).send({ error: 'dismissed must be true or false.' });
    return deps.onboarding?.setTourDismissed(dismissed) ?? null;
  });

  app.post('/api/onboarding/restart', async () => deps.onboarding?.restartTour() ?? null);

  app.post('/api/onboarding/referral', async () => deps.onboarding?.completeReferral() ?? { awarded: false });

  app.post<{ Params: { id: string } }>('/api/onboarding/hints/:id', async (req, reply) => {
    const validHints = ['at_mention', 'repo_agents', 'first_reviewer', 'recovery_action', 'empty_toolkit'];
    if (!validHints.includes(req.params.id)) return reply.code(400).send({ error: 'Unknown hint.' });
    return deps.onboarding?.markHintSeen(req.params.id as HintId) ?? null;
  });

  app.post('/api/account', async (req, reply) => {
    const { userId, accessToken, username } = (req.body ?? {}) as { userId?: unknown; accessToken?: unknown; username?: unknown };
    if (typeof userId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(userId)) {
      return reply.code(400).send({ error: 'Choose a valid signed-in account.' });
    }
    const moved = await deps.switchAccount?.(userId.toLowerCase());
    // The last account's designers are gone with its workers; its offices are on its own disk.
    // Signing in again as the same account (a reload, a second window) keeps its workers, so keeps its designers too.
    if (moved !== false) offices.reset();
    if (moved !== false) reporter.forget();
    setActiveUsername(typeof username === 'string' && username.trim() ? username.trim() : null);
    if (typeof accessToken === 'string') {
      deps.remote?.setSession(userId.toLowerCase(), accessToken);
      reporter.set(userId.toLowerCase(), accessToken);
    }
    return { ok: true };
  });

  /** The window is signed out, or its session ended: the Chrome reporter gets no sign-in until someone signs in again. */
  app.delete('/api/account/session', async () => {
    reporter.forget();
    return { ok: true };
  });

  /** A fresh session token from the signed-in window, for the remote control's relay link and the Chrome reporter. */
  app.post('/api/remote/session', async (req, reply) => {
    const { userId, accessToken } = (req.body ?? {}) as { userId?: unknown; accessToken?: unknown };
    if (typeof userId !== 'string' || typeof accessToken !== 'string') return reply.code(400).send({ error: 'Send the signed-in session.' });
    deps.remote?.setSession(userId.toLowerCase(), accessToken);
    reporter.set(userId.toLowerCase(), accessToken);
    return { ok: true };
  });

  /** The Classic style picked in the window, which phones set to match the Mac draw themselves in. */
  app.post('/api/remote/style', async (req, reply) => {
    const { style } = (req.body ?? {}) as { style?: unknown };
    const known = CLASSIC_STYLES.find((s) => s === style);
    if (!known) return reply.code(400).send({ error: `Send a Classic style: ${CLASSIC_STYLES.join(' or ')}.` });
    deps.remote?.setClassicStyle(known);
    return { ok: true };
  });

  /* ---------- state ---------- */

  app.get('/api/state', async () => snapshot());

  app.get('/api/diagnostics', async () => ({ report: diagnostics(agents) }));

  /* ---------- standup ---------- */

  app.get('/api/standup', async (req) => {
    const since = (req.query as { since?: string } | undefined)?.since ?? new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const data = repos.getStandupData(since);
    const streak = game.state().streak;

    // Map to the wire type
    const summary: import('../protocol.js').StandupSummary = {
      since,
      done: data.done.map((d) => ({
        ticketKey: d.ticketKey,
        title: d.title,
        prUrl: d.prUrl,
        doneAt: d.doneAt,
        repoPath: d.repoPath,
      })),
      blocked: data.blocked.map((b) => ({
        agentId: b.id,
        name: b.name,
        ticketKey: b.ticketKey,
        bubble: b.bubble,
        status: b.status as import('../protocol.js').AgentStatus,
        stuckSince: b.stuckSince,
      })),
      inProgress: data.inProgress.map((i) => ({
        agentId: i.id,
        name: i.name,
        ticketKey: i.ticketKey,
        summary: i.summary,
        status: i.status as import('../protocol.js').AgentStatus,
        repoPath: i.repoPath,
      })),
      shoutouts: {
        topWorker: data.topWorker,
        streak,
      },
      quiet: data.done.length === 0 && data.blocked.length === 0 && data.inProgress.length === 0,
    };

    return summary;
  });

  /** Post to Slack on the morning standup: a message per linked workspace, of its own repos' work, for the owner to edit and approve. */
  app.get('/api/standup/slack', async (req, reply) => {
    if (!deps.slack) return reply.code(503).send({ error: 'Slack is not available here.' });
    const since = (req.query as { since?: string } | undefined)?.since ?? new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    try {
      return { drafts: await deps.slack.draftStandup(repos.getStandupData(since)) };
    } catch (err) {
      return fail(reply, err);
    }
  });

  /** The approved messages go out as Pam, each to its own channel, and each workspace answers for itself. */
  app.post('/api/standup/slack', async (req, reply) => {
    if (!deps.slack) return reply.code(503).send({ error: 'Slack is not available here.' });
    const { posts } = (req.body ?? {}) as { posts?: unknown };
    const valid =
      Array.isArray(posts) &&
      posts.every((p) => typeof p?.team === 'string' && typeof p.channel === 'string' && typeof p.text === 'string' && Array.isArray(p.repos) && p.repos.every((r: unknown) => typeof r === 'string'));
    if (!valid || !posts.length) return reply.code(400).send({ error: 'Pick a channel to post in.' });
    try {
      return { results: await deps.slack.sendStandup(posts) };
    } catch (err) {
      return fail(reply, err);
    }
  });

  /* ---------- the office's day, for its timelapse ---------- */

  /** The day's moments between two times, oldest first; ticket titles only with `titles=1`. */
  app.get('/api/day', async (req, reply) => {
    const answer = officeDay(repos, req.query);
    return 'error' in answer ? reply.code(400).send(answer) : answer.day;
  });

  /** The desktop app has finished the day's clip: Pam says so. */
  app.post('/api/day/ready', async () => ({ ok: agents.announceDayReady() }));

  /** The user shared a day's clip: XP, once per day. */
  app.post('/api/day/shared', async (req) => {
    const date = (req.body as { date?: unknown } | null)?.date;
    const awarded = typeof date === 'string' && game.onDayShared(date);
    return { awarded, xp: awarded ? XP.shareDay : 0 };
  });

  /** Sync XP from cloud if it's higher than local (multi-computer sync). */
  app.post('/api/game/sync', async (req, reply) => {
    const { xp } = (req.body ?? {}) as { xp?: unknown };
    if (typeof xp !== 'number' || !Number.isInteger(xp) || xp < 0) {
      return reply.code(400).send({ error: 'xp must be a non-negative integer.' });
    }
    const synced = game.syncXp(xp);
    return { synced, game: game.state() };
  });

  /** Crashes since the window last asked, with each error scrubbed into a signature, for it to send as app_crashed. */
  app.post('/api/tracking/crashes', async () => ({ crashes: takeCrashes(STATE_DIR, await agents.errorKnown()) }));

  /**
   * An error toast's text as error_shown's signature, made here so the saved
   * secrets and filled-in values are removed exactly, as for worker errors
   * and crashes. Nothing when they cannot be read. The text is not kept.
   */
  app.post('/api/tracking/signature', async (req, reply) => {
    const { text } = (req.body ?? {}) as { text?: unknown };
    if (typeof text !== 'string' || !text.trim() || text.length > 4000) return reply.code(400).send({ error: 'Send the error text, at most 4,000 characters.' });
    const known = await agents.errorKnown();
    if (!known) return { signature: null, fingerprint: null };
    const signed = errorSignature(text, known);
    return { signature: signed.template, fingerprint: signed.fingerprint };
  });


  /**
   * Reference data, not state: repos change when the user clones something, not
   * when an agent does anything, so they sit outside the event stream.
   */
  app.get('/api/repos/lookup', async (req) => {
    const q = (req.query as { q?: string } | undefined)?.q ?? '';
    return lookUpRepo(cfg, q);
  });

  app.post('/api/repos/clone', async (req, reply) => {
    const { repo } = (req.body ?? {}) as { repo?: unknown };
    if (typeof repo !== 'string' || !repo.trim()) return reply.code(400).send({ error: 'Name the repo to clone.' });
    bus.toast(`Cloning ${repo.trim()}…`);
    try {
      const cloned = await cloneRepo(cfg, repo);
      bus.toast(`Cloned ${cloned.name} into ${cloned.path}.`, 'done');
      const all = await listRepos(cfg, { refresh: true });
      void deps.onboarding?.check();
      void agents.offerPrStudy(cloned.path).catch(() => {});
      return { repo: cloned, repos: all };
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.get('/api/repos', async (req) => {
    const refresh = (req.query as { refresh?: string } | undefined)?.refresh === '1';
    return { repos: await listRepos(cfg, { refresh }) };
  });

  app.get('/api/repos/github-accounts', async (req) => {
    const refresh = (req.query as { refresh?: string } | undefined)?.refresh === '1';
    if (!deps.githubAccounts) return { repos: [] };
    return { repos: await deps.githubAccounts.check(await listRepos(cfg, { refresh }), { refresh }) };
  });

  /**
   * Takes a repo out of the office's list, however it was found. The folder
   * on disk is left alone, as are workers already in it; Add repo brings it back.
   */
  const removeRepos = async (paths: string[]) => {
    const targets = paths.map((p) => expandPath(p.trim()));
    const hidden = [...cfg.repos.hidden];
    for (const target of targets) if (!hidden.some((p) => expandPath(p) === target)) hidden.push(target);
    const known = cfg.repos.known.filter((r) => !targets.includes(expandPath(r.path)));
    cfg.repos = { ...cfg.repos, hidden, known };
    saveConfigFields('repos', { hidden, known });
    forgetRepoCache();
    return { repos: await listRepos(cfg, { refresh: true }) };
  };
  app.post('/api/repos/remove', async (req, reply) => {
    const { path } = (req.body ?? {}) as { path?: unknown };
    if (typeof path !== 'string' || !path.trim()) return reply.code(400).send({ error: 'Say which repo to remove.' });
    return removeRepos([path]);
  });
  app.post('/api/repos/remove-many', async (req, reply) => {
    const { paths } = (req.body ?? {}) as { paths?: unknown };
    if (!Array.isArray(paths) || !paths.length || paths.some((p) => typeof p !== 'string' || !p.trim())) {
      return reply.code(400).send({ error: 'Say which repos to remove.' });
    }
    return removeRepos(paths as string[]);
  });

  /** GitHub's consent page for reading one repo's PRs, as `login` if given. GitHub Issues is left as it is. */
  app.post('/api/repos/github/connect', async (req, reply) => {
    const { repo, session, login } = (req.body ?? {}) as { repo?: unknown; session?: unknown; login?: unknown };
    if (!deps.repoGitHub) return reply.code(404).send({ error: 'Repo connections are not set up here.' });
    if (typeof repo !== 'string' || !repo.trim()) return reply.code(400).send({ error: 'Name the repo to connect, as owner/repo.' });
    try {
      const url = await deps.repoGitHub.connect(repo.trim(), typeof session === 'string' ? session : null, typeof login === 'string' ? login : null);
      return { url };
    } catch (err) {
      return fail(reply, err);
    }
  });

  /** Forgets a connected account for every repo that used it. */
  app.delete<{ Params: { login: string } }>('/api/repos/github/:login', async (req, reply) => {
    if (!deps.repoGitHub) return reply.code(404).send({ error: 'Repo connections are not set up here.' });
    try {
      deps.repoGitHub.disconnect(req.params.login);
      return { ok: true };
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post('/api/repos/add', async (req, reply) => {
    const { path } = (req.body ?? {}) as { path?: unknown };
    if (typeof path !== 'string' || !path.trim()) return reply.code(400).send({ error: 'Pick a repo folder to add.' });
    try {
      const repo = await describeRepo(path);
      const rule = { path: repo.path, baseBranch: repo.baseBranch };
      rememberRepo(rule);
      if (!cfg.repos.known.some((r) => expandPath(r.path) === repo.path)) cfg.repos.known = [...cfg.repos.known, rule];
      // Adding a repo removed before brings it back.
      const hidden = cfg.repos.hidden.filter((p) => expandPath(p) !== repo.path);
      if (hidden.length !== cfg.repos.hidden.length) {
        cfg.repos = { ...cfg.repos, hidden };
        saveConfigFields('repos', { hidden });
      }
      forgetRepoCache();
      const all = await listRepos(cfg, { refresh: true });
      void deps.onboarding?.check();
      void agents.offerPrStudy(repo.path).catch(() => {});
      return { repo, repos: all };
    } catch (err) {
      return fail(reply, err);
    }
  });

  /**
   * Open tickets matching a key or words and the Assignment boxes in every
   * connected tracker that can search: for picking work that is not on the
   * board. Trackers whose board already holds every open ticket are left to
   * the board.
   */
  app.get('/api/tickets/search', async (req) => {
    const params = (req.query ?? {}) as { q?: string; mine?: string; unassigned?: string; source?: string };
    const query: TicketQuery = {
      text: (params.q ?? '').trim(),
      mine: params.mine === '1',
      unassigned: params.unassigned === '1',
    };
    if (!query.text && !query.unassigned) return { tickets: [], errors: [] };
    const searchable = [
      ...(trackers?.all() ?? []).map((t) => ({ source: t.source, poller: t.poller, enabled: t.settings.enabled() })),
      { source: factory, poller: factoryPoller, enabled: cfg.factory.enabled },
    ];
    const connected = searchable.filter(
      (t) => t.enabled && t.source.searchTickets && t.poller.getHealth().status === 'ok' && (!params.source || t.source.id === params.source),
    );
    const errors: string[] = [];
    const found = await Promise.all(
      connected.map((t) =>
        t.source.searchTickets!(query).then(
          (list) => list.map((ticket) => ({ ...ticket, key: ticketId(t.source.id, ticket.key) })),
          (err: unknown) => {
            errors.push(`${t.source.name} search failed: ${describeSourceError(err, t.source.host?.())}`);
            return [];
          },
        ),
      ),
    );
    return { tickets: found.flat(), errors };
  });

  app.post('/api/tickets/refresh', async () => {
    await Promise.all(pollers.filter((p) => p.running).map((p) => p.poll()));
    const tickets = repos.listTickets();
    return { tickets, health: deps.health() };
  });

  /* ---------- agents ---------- */

  app.post('/api/agents', { bodyLimit: UPLOAD_BODY_LIMIT }, async (req, reply) => {
    const body = (req.body ?? {}) as Partial<HireRequest>;
    if (!body.ticketKey && !body.task?.trim()) {
      return reply.code(400).send({ error: 'Pass a ticketKey, or a task to do.' });
    }
    try {
      return await agents.hire(body as HireRequest);
    } catch (err) {
      return fail(reply, err);
    }
  });

  /* ---------- spaces (issue #521) ---------- */

  app.post('/api/spaces', async (req, reply) => {
    const { name, style } = (req.body ?? {}) as { name?: unknown; style?: unknown };
    try {
      return { space: agents.createSpace(name, style ?? null) };
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.patch<{ Params: { id: string } }>('/api/spaces/:id', async (req, reply) => {
    const { name, style, hire } = (req.body ?? {}) as { name?: unknown; style?: unknown; hire?: unknown };
    try {
      return { space: agents.updateSpace(req.params.id, { name, style, hire }) };
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post('/api/spaces/order', async (req, reply) => {
    const { ids } = (req.body ?? {}) as { ids?: unknown };
    try {
      agents.reorderSpaces(ids);
      return { ok: true };
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.delete<{ Params: { id: string } }>('/api/spaces/:id', async (req, reply) => {
    try {
      agents.deleteSpace(req.params.id);
      return { ok: true };
    } catch (err) {
      return fail(reply, err);
    }
  });

  /** The space the user switched to, where hires that name none go. */
  app.post('/api/spaces/view', async (req, reply) => {
    const { id } = (req.body ?? {}) as { id?: unknown };
    try {
      agents.viewSpace(id);
      return { ok: true };
    } catch (err) {
      return fail(reply, err);
    }
  });

  /* ---------- goals (issue #72) ---------- */

  /** A goal message (GoalClientMessage): Approve and start, Discard, Pause, Resume, Cancel or Remove from Pam's plan card and the Goals tab, or Retry, Skip or Count it as reviewed on one task. */
  app.post('/api/goals/message', async (req, reply) => {
    try {
      return { goal: await agents.goalMessage(req.body) };
    } catch (err) {
      return fail(reply, err);
    }
  });

  /** The user opened Pam's chat: the note she left is read. */
  app.post('/api/pam/opened', async () => {
    agents.pamOpened();
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>('/api/agents/:id/move', async (req, reply) => {
    const { spaceId } = (req.body ?? {}) as { spaceId?: unknown };
    try {
      return agents.moveAgent(req.params.id, spaceId);
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post<{ Params: { id: string } }>('/api/agents/:id/messages', { bodyLimit: UPLOAD_BODY_LIMIT }, async (req, reply) => {
    const { text, attachments, channels } = (req.body ?? {}) as { text?: string; attachments?: unknown; channels?: unknown };
    const hasFiles = Array.isArray(attachments) && attachments.length > 0;
    if (!text?.trim() && !hasFiles) return reply.code(400).send({ error: 'text or attachments are required.' });
    // Slack channels picked with # in the chat box; the office keeps only the owner's own (issue #564).
    const picked = Array.isArray(channels) ? channels.filter((c): c is string => typeof c === 'string').slice(0, 20) : [];
    try {
      await agents.sendMessage(req.params.id, text ?? '', attachments, undefined, picked, true);
      return { ok: true };
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.get<{ Params: { id: string; file: string } }>('/api/agents/:id/uploads/:file', async (req, reply) => {
    const found = uploadFile(uploadsDir(req.params.id), req.params.file);
    if (!found) return reply.code(404).send({ error: 'No such upload.' });
    return reply
      .type(found.contentType)
      .header('x-content-type-options', 'nosniff')
      .send(createReadStream(found.path));
  });

  /** Show in Finder, from a right-click on a picture or file in the chat. */
  app.post<{ Params: { id: string; file: string } }>('/api/agents/:id/uploads/:file/reveal', async (req, reply) => {
    const found = uploadFile(uploadsDir(req.params.id), req.params.file);
    if (!found) return reply.code(404).send({ error: 'No such upload.' });
    try {
      await (deps.revealPath ?? revealInFolder)(found.path);
      return { ok: true };
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.all<{ Params: { source: string } }>('/api/mcp/:source', async (req, reply) => {
    const client = agents.workerTools(req.params.source);
    if (!client) return reply.code(404).send({ error: `${req.params.source} is not connected.` });
    if (req.method !== 'POST') return reply.code(405).send({ error: 'POST only.' });
    reply.hijack();
    await serveMcpRequest(req.params.source, client, req.raw, reply.raw, req.body);
  });

  app.all<{ Params: { id: string } }>('/api/mcp/office/:id', async (req, reply) => {
    const tools = agents.officeTools(req.params.id);
    if (!tools) return reply.code(404).send({ error: 'Office tools are not available for this worker.' });
    if (req.method !== 'POST') return reply.code(405).send({ error: 'POST only.' });
    reply.hijack();
    await serveMcpRequest('office', tools, req.raw, reply.raw, req.body);
  });

  app.all<{ Params: { id: string } }>('/api/mcp/figma/:id', async (req, reply) => {
    const tools = agents.figmaTools(req.params.id);
    if (!tools) return reply.code(404).send({ error: 'Figma is not set up for this worker.' });
    if (req.method !== 'POST') return reply.code(405).send({ error: 'POST only.' });
    reply.hijack();
    await serveMcpRequest('figma', tools, req.raw, reply.raw, req.body);
  });

  app.all<{ Params: { id: string; name: string } }>('/api/mcp/user/:id/:name', async (req, reply) => {
    const tools = agents.userTools(req.params.id, req.params.name);
    if (!tools) return reply.code(404).send({ error: `${req.params.name} is not on for this worker.` });
    if (req.method !== 'POST') return reply.code(405).send({ error: 'POST only.' });
    reply.hijack();
    await serveMcpRequest(req.params.name, tools, req.raw, reply.raw, req.body);
  });

  app.post<{ Params: { id: string } }>('/api/agents/:id/permission', async (req, reply) => {
    const { requestId, allow, scope } = (req.body ?? {}) as PermissionAnswer;
    if (!requestId || typeof allow !== 'boolean') {
      return reply.code(400).send({ error: 'requestId and allow are required.' });
    }
    if (scope !== undefined && scope !== 'once' && scope !== 'session' && scope !== 'always') {
      return reply.code(400).send({ error: "scope must be 'once', 'session' or 'always'." });
    }
    try {
      await agents.answerPermission(req.params.id, requestId, allow, scope ?? 'once');
      return { ok: true };
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post<{ Params: { id: string } }>('/api/agents/:id/question', async (req, reply) => {
    const { requestId, answers } = (req.body ?? {}) as QuestionAnswer;
    if (!requestId || (answers !== null && !isQuestionAnswers(answers))) {
      return reply.code(400).send({ error: 'requestId and answers are required.' });
    }
    try {
      await agents.answerQuestion(req.params.id, requestId, answers);
      return { ok: true };
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.delete<{ Params: { id: string } }>('/api/agents/:id/session-grants', async (req, reply) => {
    try {
      agents.clearSessionGrants(req.params.id);
      return { ok: true };
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.delete<{ Params: { id: string; grantId: string } }>(
    '/api/agents/:id/grants/:grantId',
    async (req, reply) => {
      const grantId = Number(req.params.grantId);
      if (!Number.isInteger(grantId)) return reply.code(400).send({ error: 'grantId must be a number.' });
      try {
        agents.revokeGrant(req.params.id, grantId);
        return { ok: true };
      } catch (err) {
        return fail(reply, err);
      }
    },
  );

  app.put<{ Params: { id: string } }>('/api/agents/:id/name', async (req, reply) => {
    const { name } = (req.body ?? {}) as { name?: unknown };
    if (typeof name !== 'string') return reply.code(400).send({ error: 'Pass a name.' });
    try {
      return agents.rename(req.params.id, name);
    } catch (err) {
      return fail(reply, err);
    }
  });

  /* ---------- ideas ---------- */

  app.post('/api/ideas', { bodyLimit: UPLOAD_BODY_LIMIT }, async (req, reply) => {
    const { title, notes, repos: picked, attachments } = (req.body ?? {}) as Record<keyof NewIdea, unknown>;
    try {
      return ideas.add(title, notes, picked, attachments);
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.get<{ Params: { id: string; file: string } }>('/api/ideas/:id/files/:file', async (req, reply) => {
    const id = Number(req.params.id);
    const found = Number.isInteger(id) ? uploadFile(ideaFilesDir(id), req.params.file) : null;
    if (!found) return reply.code(404).send({ error: 'No such file.' });
    return reply
      .type(found.contentType)
      .header('x-content-type-options', 'nosniff')
      .send(createReadStream(found.path));
  });

  app.get<{ Params: { key: string } }>('/api/tracker/projects/:key/issue-types', async (req, reply) => {
    try {
      return { issueTypes: await ideas.issueTypes(req.params.key) };
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post<{ Params: { id: string } }>('/api/ideas/:id/shape', async (req, reply) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return reply.code(404).send({ error: 'No such idea.' });
    const { repo, spaceId } = (req.body ?? {}) as { repo?: unknown; spaceId?: unknown };
    try {
      return await ideas.shape(id, repo, spaceId);
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post<{ Params: { id: string } }>('/api/ideas/:id/ticket', async (req, reply) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return reply.code(404).send({ error: 'No such idea.' });
    const { project, issueType, startWork, spaceId } = (req.body ?? {}) as { project?: unknown; issueType?: unknown; startWork?: unknown; spaceId?: unknown };
    try {
      return await ideas.createTicket(id, project, issueType, startWork === true, spaceId);
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post<{ Params: { id: string } }>('/api/ideas/:id/ready', async (req, reply) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return reply.code(404).send({ error: 'No such idea.' });
    try {
      return ideas.markReady(id);
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post<{ Params: { id: string } }>('/api/ideas/:id/start-work', async (req, reply) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return reply.code(404).send({ error: 'No such idea.' });
    try {
      return await ideas.startWork(id, (req.body as { spaceId?: unknown } | undefined)?.spaceId);
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.patch<{ Params: { id: string } }>('/api/ideas/:id', { bodyLimit: UPLOAD_BODY_LIMIT }, async (req, reply) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return reply.code(404).send({ error: 'No such idea.' });
    try {
      return ideas.update(id, (req.body ?? {}) as IdeaUpdate);
    } catch (err) {
      return fail(reply, err);
    }
  });

  /* ---------- offices ---------- */

  app.get('/api/offices', async () => offices.list());

  app.get<{ Params: { id: string } }>('/api/offices/:id', async (req, reply) => {
    try {
      return offices.get(req.params.id);
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.get<{ Params: { id: string } }>('/api/offices/:id/thumbnail', async (req, reply) => {
    let path: string | null;
    try {
      path = offices.store.thumbnailPath(req.params.id);
    } catch (err) {
      return fail(reply, err);
    }
    if (!path) return reply.code(404).send({ error: 'No thumbnail yet.' });
    return reply.header('cache-control', 'no-cache').type('image/png').send(createReadStream(path));
  });

  app.put<{ Params: { id: string } }>('/api/offices/:id/thumbnail', { bodyLimit: THUMBNAIL_BODY_LIMIT }, async (req, reply) => {
    const { dataUrl } = (req.body ?? {}) as { dataUrl?: unknown };
    try {
      offices.setThumbnail(req.params.id, dataUrl);
      return { ok: true };
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.delete<{ Params: { id: string } }>('/api/offices/:id', async (req, reply) => {
    try {
      offices.delete(req.params.id);
      // A space drawn in it goes back to the office, as the room itself does.
      agents.restyleSpaces(`${USER_ROOM_PREFIX}${req.params.id}`, 'office');
      return { ok: true };
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post<{ Params: { id: string } }>('/api/offices/:id/published', async (req, reply) => {
    const { listingId } = (req.body ?? {}) as { listingId?: unknown };
    try {
      return { summary: offices.setListing(req.params.id, listingId === undefined ? null : listingId) };
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post('/api/offices/install', async (req, reply) => {
    try {
      return { summary: offices.install(req.body) };
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post('/api/offices/details', async (req, reply) => {
    try {
      const details = await suggestDetails(req.body, resolveRunnerChoice(cfg), (runner, prompt) => oneShot(cfg, runner, prompt));
      return { details };
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post('/api/offices/generate', async (req, reply) => {
    try {
      return { generation: await offices.generate(req.body) };
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.get<{ Params: { id: string } }>('/api/offices/generations/:id/log', async (req, reply) => {
    try {
      return { entries: offices.log(req.params.id) };
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post<{ Params: { id: string } }>('/api/offices/generations/:id/resume', async (req, reply) => {
    try {
      return { generation: await offices.resume(req.params.id) };
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.delete<{ Params: { id: string } }>('/api/offices/generations/:id', async (req, reply) => {
    try {
      await offices.cancel(req.params.id);
      return { ok: true };
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.put<{ Params: { id: string } }>('/api/agents/:id/look', async (req, reply) => {
    const body = req.body;
    if (!body || typeof body !== 'object') return reply.code(400).send({ error: 'Pass the parts of the look to change.' });
    try {
      return agents.updateLook(req.params.id, body as Partial<WorkerLook>);
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.put<{ Params: { id: string } }>('/api/agents/:id/setup', async (req, reply) => {
    const body = (req.body ?? {}) as Partial<WorkerSetup>;
    const patch: Partial<WorkerSetup> = {};
    if (body.permission !== undefined) patch.permission = body.permission;
    if (body.model !== undefined) patch.model = body.model;
    if (body.effort !== undefined) patch.effort = body.effort;
    try {
      return await agents.updateSetup(req.params.id, patch);
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post<{ Params: { id: string } }>('/api/agents/:id/stop', async (req, reply) => {
    try {
      await agents.stop(req.params.id);
      return { ok: true };
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post<{ Params: { id: string } }>('/api/agents/:id/send-queued', async (req, reply) => {
    const { messageId } = (req.body ?? {}) as { messageId?: unknown };
    if (!Number.isInteger(messageId)) return reply.code(400).send({ error: 'Pass the messageId of the waiting message to send.' });
    try {
      await agents.sendQueuedNow(req.params.id, messageId as number);
      return { ok: true };
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post<{ Params: { id: string } }>('/api/agents/:id/remove-queued', async (req, reply) => {
    const { messageId } = (req.body ?? {}) as { messageId?: unknown };
    if (!Number.isInteger(messageId)) return reply.code(400).send({ error: 'Pass the messageId of the waiting message to remove.' });
    try {
      agents.removeQueued(req.params.id, messageId as number);
      return { ok: true };
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.put<{ Params: { id: string } }>('/api/agents/:id/runner', async (req, reply) => {
    const body = (req.body ?? {}) as { runnerMode?: string };
    if (!body.runnerMode || typeof body.runnerMode !== 'string') {
      return reply.code(400).send({ error: 'Pass runnerMode in the body.' });
    }
    try {
      return await agents.switchRunner(req.params.id, body.runnerMode as RunnerMode);
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.put<{ Params: { id: string } }>('/api/agents/:id/repos', async (req, reply) => {
    const body = (req.body ?? {}) as { primary?: unknown; extra?: unknown };
    if (body.primary !== undefined && body.primary !== null && typeof body.primary !== 'string') {
      return reply.code(400).send({ error: 'primary must be a repo path, or null for none.' });
    }
    if (!Array.isArray(body.extra) || body.extra.some((r) => typeof r !== 'string')) {
      return reply.code(400).send({ error: 'Pass extra in the body: a list of repo paths.' });
    }
    try {
      return await agents.setRepos(req.params.id, { primary: body.primary as string | null | undefined, extra: body.extra as string[] });
    } catch (err) {
      return fail(reply, err);
    }
  });

  // Read-only. /nudge is the old name, kept for a UI from before the change.
  for (const path of ['/api/agents/:id/check', '/api/agents/:id/nudge']) {
    app.post<{ Params: { id: string } }>(path, async (req, reply) => {
      try {
        return await agents.checkStatus(req.params.id);
      } catch (err) {
        return fail(reply, err);
      }
    });
  }

  app.post<{ Params: { id: string } }>('/api/agents/:id/stop-and-retry', async (req, reply) => {
    const { runId } = (req.body ?? {}) as { runId?: unknown };
    if (typeof runId !== 'string' || !runId) return reply.code(400).send({ error: 'runId is required: the turn to stop and retry.' });
    try {
      return await agents.stopAndRetry(req.params.id, runId);
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post<{ Params: { id: string } }>('/api/agents/:id/start', async (req, reply) => {
    const { approve, model, effort, permission } = (req.body ?? {}) as { approve?: unknown; model?: unknown; effort?: unknown; permission?: unknown };
    if (typeof approve !== 'boolean') return reply.code(400).send({ error: 'approve is required.' });
    if ((model != null && typeof model !== 'string') || (effort != null && typeof effort !== 'string')) {
      return reply.code(400).send({ error: 'model and effort must be text.' });
    }
    if (permission != null && !PERMISSION_LEVELS.some((p) => p.value === permission)) {
      return reply.code(400).send({ error: 'permission must be ask, standard or auto.' });
    }
    try {
      if (approve) await agents.startWork(req.params.id, { model: model ?? null, effort: effort ?? null, permission: (permission ?? undefined) as PermissionLevel | undefined });
      else agents.declineWork(req.params.id);
      return { ok: true };
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post<{ Params: { id: string } }>('/api/agents/:id/repo-switch', async (req, reply) => {
    const { approve, repo } = (req.body ?? {}) as { approve?: unknown; repo?: unknown };
    if (typeof approve !== 'boolean') return reply.code(400).send({ error: 'approve is required.' });
    if (repo != null && typeof repo !== 'string') return reply.code(400).send({ error: 'repo must be text.' });
    try {
      return await agents.answerRepoSwitch(req.params.id, approve, repo ?? undefined);
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post<{ Params: { id: string } }>('/api/agents/:id/resume', async (req, reply) => {
    try {
      await agents.resume(req.params.id);
      return { ok: true };
    } catch (err) {
      return fail(reply, err);
    }
  });

  /** Starts an idle worker's session so its `/` menu fills, without prompting it. */
  app.post<{ Params: { id: string } }>('/api/agents/:id/warm', async (req, reply) => {
    try {
      await agents.warmCommands(req.params.id);
      return { ok: true };
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post<{ Params: { id: string } }>('/api/agents/:id/done', async (req, reply) => {
    try {
      await agents.markDone(req.params.id);
      return { ok: true };
    } catch (err) {
      return fail(reply, err);
    }
  });

  /** Turns watching a worker's own PR for comments, conflicts and failed checks on or off. */
  app.post<{ Params: { id: string } }>('/api/agents/:id/pr-watch', async (req, reply) => {
    const { on } = (req.body ?? {}) as { on?: unknown };
    if (typeof on !== 'boolean') return reply.code(400).send({ error: 'on is required.' });
    try {
      return await agents.setPrWatch(req.params.id, on);
    } catch (err) {
      return fail(reply, err);
    }
  });

  /* ---------- Post in Slack (issue #574): the draft the owner sees, and the post once they approve it ---------- */

  app.get<{ Params: { id: string } }>('/api/agents/:id/slack-post', async (req, reply) => {
    if (!deps.slack) return reply.code(503).send({ error: 'Slack is not available here.' });
    const agent = agents.listAgents().find((a) => a.id === req.params.id);
    if (!agent) return reply.code(404).send({ error: 'No such worker.' });
    try {
      return await deps.slack.draftPost(agent);
    } catch (err) {
      if (err instanceof SlackError) return reply.code(409).send({ error: err.message });
      return fail(reply, err);
    }
  });

  app.post<{ Params: { id: string } }>('/api/agents/:id/slack-post', async (req, reply) => {
    if (!deps.slack) return reply.code(503).send({ error: 'Slack is not available here.' });
    const { channel } = (req.body ?? {}) as { channel?: unknown };
    if (typeof channel !== 'string' || !channel) return reply.code(400).send({ error: 'Pick a channel.' });
    const agent = agents.listAgents().find((a) => a.id === req.params.id);
    if (!agent) return reply.code(404).send({ error: 'No such worker.' });
    try {
      const said = await deps.slack.sendPost(agent, channel);
      if (!said.ok) return reply.code(502).send({ error: said.message });
      return said;
    } catch (err) {
      if (err instanceof SlackError) return reply.code(409).send({ error: err.message });
      return fail(reply, err);
    }
  });

  /** Request a standing reviewer for a worker's finished work. */
  app.post<{ Params: { id: string } }>('/api/agents/:id/request-review', async (req, reply) => {
    try {
      const reviewer = await agents.requestReview(req.params.id);
      return { ok: true, reviewerId: reviewer?.id ?? null };
    } catch (err) {
      return fail(reply, err);
    }
  });

  /** Tell a worker whose review stopped before its PR to open it now (ASK-284). */
  app.post<{ Params: { id: string } }>('/api/agents/:id/open-pr', async (req, reply) => {
    try {
      await agents.openPr(req.params.id);
      return { ok: true };
    } catch (err) {
      return fail(reply, err);
    }
  });

  /** Publish the PR for automated work whose job waits on the user (ASK-300): now if approved, else once its review approves it. */
  app.post<{ Params: { id: string } }>('/api/agents/:id/publish-pr', async (req, reply) => {
    try {
      const { prUrl } = await agents.publishPr(req.params.id);
      return { ok: true, prUrl };
    } catch (err) {
      return fail(reply, err);
    }
  });

  /** Dismiss a reviewer (approve or cancel). */
  app.post<{ Params: { id: string } }>('/api/agents/:id/dismiss-reviewer', async (req, reply) => {
    const { outcome } = (req.body ?? {}) as { outcome?: unknown };
    const result = outcome === 'approved' ? 'approved' : 'dismissed';
    try {
      await agents.dismissReviewer(req.params.id, result);
      return { ok: true };
    } catch (err) {
      return fail(reply, err);
    }
  });

  /**
   * Opens the agent's worktree in the IDE picked in Settings, unless the body
   * names one. This is what the worker panel's button does in place of a
   * terminal tab.
   */
  app.post<{ Params: { id: string } }>('/api/agents/:id/open', async (req, reply) => {
    const { editor } = (req.body ?? {}) as { editor?: Editor };
    const which: Editor = editor && EDITORS.includes(editor) ? editor : resolveEditor(cfg);
    try {
      return await agents.openInEditor(req.params.id, which);
    } catch (err) {
      return fail(reply, err);
    }
  });

  /** What a worker drew on, for the button by its name in the chat. Kept on this Mac. */
  app.get<{ Params: { id: string } }>('/api/agents/:id/usage', async (req, reply) => {
    const worker = repos.getAgent(req.params.id);
    if (!worker) return reply.code(404).send({ error: 'No such worker.' });
    const usage = repos.workerUsage(worker.id);
    return {
      ...usage,
      toolkit: usage.toolkit.map((t) => ({ ...t, name: toolkitItemName(t.kind, t.itemKey, cfg.personas) })),
    } satisfies WorkerUsage;
  });

  /**
   * What the worker changed in its worktree, for the diff panel. Empty for a
   * worker with no branch of its own, such as Pam or a notes-folder job.
   */
  app.get<{ Params: { id: string }; Querystring: { file?: string } }>('/api/agents/:id/diff', async (req, reply) => {
    const worker = repos.getAgent(req.params.id);
    if (!worker) return reply.code(404).send({ error: 'No such worker.' });
    if (!worker.branch || !existsSync(worker.worktreePath)) return EMPTY_DIFF;
    try {
      return await worktreeDiff(worker.worktreePath, worker.baseBranch ?? 'main', { file: req.query.file });
    } catch (err) {
      return fail(reply, err);
    }
  });

  /** The counts on the worker panel's View diff button. */
  app.get<{ Params: { id: string } }>('/api/agents/:id/diff/count', async (req, reply) => {
    const worker = repos.getAgent(req.params.id);
    if (!worker) return reply.code(404).send({ error: 'No such worker.' });
    if (!worker.branch || !existsSync(worker.worktreePath)) {
      return { files: 0, added: 0, removed: 0, fingerprint: '' } satisfies AgentDiffCount;
    }
    try {
      return await worktreeDiffCount(worker.worktreePath, worker.baseBranch ?? 'main');
    } catch (err) {
      return fail(reply, err);
    }
  });

  /** Whether the worker's terminal has a shell, and a command running in it, so ending it can ask first. */
  app.get<{ Params: { id: string } }>('/api/agents/:id/terminal', async (req, reply) => {
    if (!repos.getAgent(req.params.id)) return reply.code(404).send({ error: 'No such worker.' });
    return terminals.state(req.params.id) satisfies TerminalState;
  });

  /** Ends the worker's shell and whatever runs in it. */
  app.delete<{ Params: { id: string } }>('/api/agents/:id/terminal', async (req, reply) => {
    if (!repos.getAgent(req.params.id)) return reply.code(404).send({ error: 'No such worker.' });
    if (!terminals.end(req.params.id)) return reply.code(404).send({ error: 'This worker has no terminal open.' });
    return { ok: true };
  });

  app.get<{ Params: { id: string } }>('/api/agents/:id/files', async (req, reply) => {
    const worker = repos.getAgent(req.params.id);
    if (!worker) return reply.code(404).send({ error: 'No such worker.' });
    return (await listWorkerFiles(worker.worktreePath)) satisfies WorkerFiles;
  });

  app.get<{ Params: { id: string }; Querystring: { path?: string } }>('/api/agents/:id/file', async (req, reply) => {
    const worker = repos.getAgent(req.params.id);
    if (!worker) return reply.code(404).send({ error: 'No such worker.' });
    if (!req.query.path) return reply.code(400).send({ error: 'Say which file.' });
    return readWorkerFile(worker.worktreePath, req.query.path) satisfies WorkerFile;
  });

  app.post<{ Params: { id: string } }>('/api/agents/:id/file/open', async (req, reply) => {
    const worker = repos.getAgent(req.params.id);
    if (!worker) return reply.code(404).send({ error: 'No such worker.' });
    const { path } = (req.body ?? {}) as { path?: unknown };
    if (typeof path !== 'string' || !path) return reply.code(400).send({ error: 'Say which file.' });
    const file = readWorkerFile(worker.worktreePath, path);
    if (file.status === 'missing') return reply.code(404).send({ error: `${file.path} is not there.` });
    if (file.status === 'text') return reply.code(400).send({ error: 'Text files show in the office.' });
    if (statSync(file.path).mode & 0o111) return reply.code(400).send({ error: `${file.path} is a program, so the office will not open it.` });
    try {
      await (deps.openPath ?? openWithDefaultApp)(file.path);
      return { ok: true };
    } catch (err) {
      return fail(reply, err);
    }
  });

  /** Download, from a right-click on a file: the file's bytes, saved under its own name. */
  app.get<{ Params: { id: string }; Querystring: { path?: string } }>('/api/agents/:id/file/download', async (req, reply) => {
    const worker = repos.getAgent(req.params.id);
    if (!worker) return reply.code(404).send({ error: 'No such worker.' });
    if (!req.query.path) return reply.code(400).send({ error: 'Say which file.' });
    const file = workerFileOnDisk(worker.worktreePath, req.query.path);
    if (!('path' in file)) return reply.code(file.status).send({ error: file.error });
    return reply
      .type('application/octet-stream')
      .header('content-disposition', `attachment; filename*=UTF-8''${encodeURIComponent(basename(file.path))}`)
      .send(createReadStream(file.path));
  });

  /** Show in Finder, from a right-click on a file. */
  app.post<{ Params: { id: string } }>('/api/agents/:id/file/reveal', async (req, reply) => {
    const worker = repos.getAgent(req.params.id);
    if (!worker) return reply.code(404).send({ error: 'No such worker.' });
    const { path } = (req.body ?? {}) as { path?: unknown };
    if (typeof path !== 'string' || !path) return reply.code(400).send({ error: 'Say which file.' });
    const file = workerFileOnDisk(worker.worktreePath, path);
    if (!('path' in file)) return reply.code(file.status).send({ error: file.error });
    try {
      await (deps.revealPath ?? revealInFolder)(file.path);
      return { ok: true };
    } catch (err) {
      return fail(reply, err);
    }
  });

  /* ---------- the Preview tab: the worker's app, run from its worktree ---------- */

  app.get<{ Params: { id: string } }>('/api/agents/:id/preview', async (req, reply) => {
    if (!repos.getAgent(req.params.id)) return reply.code(404).send({ error: 'No such worker.' });
    return previews.state(req.params.id);
  });

  app.get<{ Params: { id: string } }>('/api/agents/:id/preview/apps', async (req, reply) => {
    if (!repos.getAgent(req.params.id)) return reply.code(404).send({ error: 'No such worker.' });
    const dir = previewDir(req.params.id);
    if (!dir) return reply.code(400).send({ error: 'This worker has no folder of its own to run an app from.' });
    return previews.apps(req.params.id, dir);
  });

  /** The port Preview tries first for one of the worker's apps, kept for its repo; null for any free port. */
  app.post<{ Params: { id: string }; Body: { folder?: unknown; port?: unknown } | null }>('/api/agents/:id/preview/port', async (req, reply) => {
    const worker = repos.getAgent(req.params.id);
    if (!worker) return reply.code(404).send({ error: 'No such worker.' });
    const dir = previewDir(req.params.id);
    if (!dir || !worker.repoPath) return reply.code(400).send({ error: 'This worker has no folder of its own to run an app from.' });
    const { folder, port } = req.body ?? {};
    if (typeof folder !== 'string' || folder.split('/').includes('..') || isAbsolute(folder)) return reply.code(400).send({ error: 'folder should be the app’s folder inside the worker’s, or "" for the worker’s own.' });
    if (port !== null && !(Number.isInteger(port) && (port as number) > 0 && (port as number) < 65536)) return reply.code(400).send({ error: 'port should be a whole number from 1 to 65535, or null for any free port.' });
    savePreviewPort(cfg, worker.repoPath, folder, port as number | null);
    return previews.apps(req.params.id, dir);
  });

  /** `backendId` runs the app against that worker's from now on, null on its own; left out, as last time. */
  app.post<{ Params: { id: string }; Body: { folder?: unknown; script?: unknown; backendId?: unknown; fresh?: unknown } | null }>('/api/agents/:id/preview/start', async (req, reply) => {
    const worker = repos.getAgent(req.params.id);
    if (!worker) return reply.code(404).send({ error: 'No such worker.' });
    const dir = previewDir(req.params.id);
    if (!dir) return reply.code(400).send({ error: 'This worker has no folder of its own to run an app from.' });
    const { folder, script, backendId, fresh } = req.body ?? {};
    if (fresh !== undefined && typeof fresh !== 'boolean') return reply.code(400).send({ error: 'fresh should be true for a clean sign-in session of the worker’s own, or false for the one shared by its repo.' });
    if (backendId !== undefined) {
      if (backendId !== null && typeof backendId !== 'string') return reply.code(400).send({ error: 'backendId should be a worker’s id, or null for none.' });
      if (backendId && backendId !== req.params.id) {
        const backend = repos.getAgent(backendId);
        if (!backend || repos.isEnded(backendId)) return reply.code(400).send({ error: 'There is no worker in the office with that id to be the backend.' });
        if (!previewDir(backendId)) return reply.code(400).send({ error: `${backend.name} has no folder of its own to run a backend from.` });
      }
      const refused = previews.pair(req.params.id, backendId || null);
      if (refused) return reply.code(400).send({ error: refused });
      if (backendId) emitTracking(bus, repos, { ...factFromAgent(worker), name: 'preview_paired' });
    }
    if (typeof fresh === 'boolean') previews.useFresh(req.params.id, fresh);
    return previews.start(req.params.id, dir, {
      ...(typeof folder === 'string' ? { folder } : {}),
      ...(typeof script === 'string' && script ? { script } : {}),
    });
  });

  /** Opens any http or https page in the worker's Preview, with nothing run locally, so its calls are kept for the worker. */
  app.post<{ Params: { id: string }; Body: { url?: unknown } | null }>('/api/agents/:id/preview/open', async (req, reply) => {
    if (!repos.getAgent(req.params.id)) return reply.code(404).send({ error: 'No such worker.' });
    const given = req.body?.url;
    const url = typeof given === 'string' ? webAddress(given) : null;
    if (!url) return reply.code(400).send({ error: 'url should be an http or https address without a user name or password.' });
    return previews.open(req.params.id, url);
  });

  app.post<{ Params: { id: string }; Body: { alsoBackend?: unknown } | null }>('/api/agents/:id/preview/stop', async (req) =>
    previews.stop(req.params.id, req.body?.alsoBackend === true),
  );

  /** A call the worker's app made, which the desktop app recorded, for the worker's preview_network tool. */
  app.post<{ Params: { id: string } }>('/api/agents/:id/preview/calls', async (req, reply) => {
    if (!repos.getAgent(req.params.id)) return reply.code(404).send({ error: 'No such worker.' });
    const call = asPreviewCall((req.body as { call?: unknown } | null)?.call);
    if (!call) return reply.code(400).send({ error: 'That is not a network call.' });
    previews.record(req.params.id, call);
    return { ok: true };
  });

  /* ---------- issue report links (issues #607 and #687) ---------- */

  /**
   * A report linked in a chat, opened with the key in its link and its saved
   * password, as the chat's chips show it; or that it is locked, for the card
   * to ask for the password. `opened` is the web viewer's "Open in The Agent Office".
   */
  app.post<{ Body: { link?: unknown; opened?: unknown } | null }>('/api/bug-reports/view', async (req, reply) => {
    const link = typeof req.body?.link === 'string' ? findReportLinks(req.body.link)[0] : undefined;
    if (!link) return reply.code(400).send({ error: 'That is not an issue report link.' });
    if (req.body?.opened === true) agents.reportOpened();
    try {
      return reportView(await agents.bugReports.get(link), link);
    } catch (err) {
      if (err instanceof PasswordError && !err.given) return { locked: true, id: link.id, url: link.url } satisfies LockedBugReport;
      return reply.code(502).send({ error: (err as Error).message });
    }
  });

  /**
   * The password for a locked report, typed into its card: kept on this
   * computer until the report expires, and the workers waiting on it told.
   * The password is never logged or echoed back.
   */
  app.post<{ Body: { link?: unknown; password?: unknown } | null }>('/api/bug-reports/unlock', async (req, reply) => {
    const link = typeof req.body?.link === 'string' ? findReportLinks(req.body.link)[0] : undefined;
    if (!link) return reply.code(400).send({ error: 'That is not an issue report link.' });
    const password = typeof req.body?.password === 'string' ? req.body.password.trim() : '';
    if (!password || password.length > 200) return reply.code(400).send({ error: 'Type the report\'s password.' });
    try {
      const view = reportView(await agents.bugReports.unlock(link, password), link);
      agents.reportUnlocked(link);
      return view;
    } catch (err) {
      if (err instanceof PasswordError) return reply.code(403).send({ error: 'That password doesn\'t open this report.' });
      return reply.code(502).send({ error: (err as Error).message });
    }
  });

  /*
   * The Chrome reporter on this computer (issue #699). Outside /api, as the
   * extension has no office session token: only its own origin is answered,
   * which a web page can't claim, so no page can read the sign-in.
   */

  const reporterOnly = async (req: FastifyRequest, reply: FastifyReply) => {
    if (!fromReporter(req.headers.origin)) return reply.code(403).send({ error: 'Only The Agent Office reporter may ask.' });
    void reply.header('access-control-allow-origin', REPORTER_ORIGIN).header('vary', 'Origin').header('cache-control', 'no-store');
  };

  /**
   * The signed-in user's access token and email, lent for one upload; 401 when
   * nobody is signed in. A POST, as Chrome sends an extension's Origin only then.
   */
  app.post('/reporter/session', { onRequest: reporterOnly }, async (_req, reply) => {
    const session = await reporter.current();
    return session ?? reply.code(401).send({ error: SIGN_IN_FIRST });
  });

  /**
   * A report the reporter just made, with its password: the password goes
   * only to the locked password store, and Pam asks whether to draft a ticket.
   */
  app.post<{ Body: { link?: unknown; password?: unknown } | null }>('/reporter/reports', { onRequest: reporterOnly }, async (req, reply) => {
    const link = typeof req.body?.link === 'string' ? findReportLinks(req.body.link)[0] : undefined;
    if (!link || link.url !== req.body?.link) return reply.code(400).send({ error: 'Send the report\'s whole link.' });
    const password = typeof req.body?.password === 'string' ? req.body.password.trim() : '';
    if (!password || password.length > 200) return reply.code(400).send({ error: 'Send the report\'s password.' });
    try {
      agents.offerReportTicket(link, await agents.bugReports.unlock(link, password));
      return { ok: true };
    } catch (err) {
      if (err instanceof PasswordError) return reply.code(403).send({ error: 'That password doesn\'t open this report.' });
      return reply.code(502).send({ error: (err as Error).message });
    }
  });

  /* Tickets made from a report (issue #687): drafted by a model, edited by QA, filed to a connected tracker. */

  const factoryConnected = (): boolean => Boolean(cfg.factory.mcpUrl) && (Boolean(process.env.AGENT_OFFICE_8090_TOKEN) || factoryAuth(cfg).hasTokens());
  const factoryView = (): FactorySettings => ({
    enabled: cfg.factory.enabled,
    connected: factoryConnected(),
    mcpUrl: cfg.factory.mcpUrl || null,
    project: cfg.factory.projectId ? { id: cfg.factory.projectId, name: cfg.factory.projectName ?? cfg.factory.projectId } : null,
  });
  const reportTickets = new ReportTickets(
    cfg,
    trackers ?? null,
    agents.bugReports,
    // Pictures take the model longer than words.
    (prompt, files) => oneShot(cfg, resolveRunnerChoice(cfg), prompt, { files, timeoutMs: 150_000 }),
    { connected: () => cfg.factory.enabled && factoryConnected(), createWorkOrder: (input) => factory.createWorkOrder(input) },
  );
  agents.reportTickets = reportTickets;
  const ticketFail = (reply: FastifyReply, err: unknown) => {
    if (err instanceof PasswordError) return reply.code(409).send({ error: 'The report is locked: enter its password on its card first.' });
    if (err instanceof ReportTicketError) return reply.code(400).send({ error: err.message });
    return reply.code(502).send({ error: (err as Error).message });
  };

  app.get('/api/report-tickets/targets', async () => reportTickets.targets());

  app.post<{ Body: { link?: unknown } | null }>('/api/report-tickets/draft', async (req, reply) => {
    const link = typeof req.body?.link === 'string' ? findReportLinks(req.body.link)[0] : undefined;
    if (!link) return reply.code(400).send({ error: 'That is not an issue report link.' });
    try {
      return { draft: await reportTickets.draft(link) };
    } catch (err) {
      return ticketFail(reply, err);
    }
  });

  app.get<{ Querystring: { tracker?: string; project?: string } }>('/api/report-tickets/issue-types', async (req, reply) => {
    try {
      return { issueTypes: await reportTickets.issueTypes(req.query.tracker, req.query.project) };
    } catch (err) {
      return ticketFail(reply, err);
    }
  });

  /** Files the ticket QA checked. From Pam's card, `messageId` marks the card filed. */
  app.post<{ Body: Record<string, unknown> | null }>('/api/report-tickets', async (req, reply) => {
    const body = req.body ?? {};
    const link = typeof body.link === 'string' ? findReportLinks(body.link)[0] : undefined;
    if (!link) return reply.code(400).send({ error: 'That is not an issue report link.' });
    try {
      const filed = await reportTickets.file({ link, tracker: body.tracker, project: body.project, issueType: body.issueType, title: body.title, description: body.description, priority: body.priority });
      if (typeof body.messageId === 'number') agents.ticketFiled(body.messageId, filed);
      return filed;
    } catch (err) {
      return ticketFail(reply, err);
    }
  });

  /** A line the worker's app wrote to its console, which the desktop app recorded, for the worker's preview_console tool (issue #640). */
  app.post<{ Params: { id: string } }>('/api/agents/:id/preview/console', async (req, reply) => {
    if (!repos.getAgent(req.params.id)) return reply.code(404).send({ error: 'No such worker.' });
    const line = asConsoleLine((req.body as { line?: unknown } | null)?.line);
    if (!line) return reply.code(400).send({ error: 'That is not a console line.' });
    previews.recordConsole(req.params.id, line);
    return { ok: true };
  });

  /*
   * A worker's repo's saved secrets for check_api (issue #599). Names only:
   * a value goes in once and never comes back out, here or anywhere.
   */
  const secretsRepo = (id: string, reply: FastifyReply): string | null => {
    const repo = repos.getAgent(id)?.repoPath ?? null;
    if (!repo) void reply.code(404).send({ error: 'That worker has no repo to save secrets for.' });
    return repo;
  };
  const secretNames = (repo: string): SecretNames => ({ available: secrets.available, ...(secrets.available ? {} : { reason: NO_SECRETS }), names: secrets.names(repo) });

  app.get<{ Params: { id: string } }>('/api/agents/:id/secrets', async (req, reply) => {
    const repo = secretsRepo(req.params.id, reply);
    return repo ? secretNames(repo) : reply;
  });

  app.put<{ Params: { id: string; name: string } }>('/api/agents/:id/secrets/:name', async (req, reply) => {
    const repo = secretsRepo(req.params.id, reply);
    if (!repo) return reply;
    const value = (req.body as { value?: unknown } | null)?.value;
    if (typeof value !== 'string') return reply.code(400).send({ error: 'Type the value to save.' });
    try {
      await secrets.save(repo, req.params.name, value);
    } catch (err) {
      return reply.code(err instanceof SecretError && !secrets.available ? 409 : 400).send({ error: (err as Error).message });
    }
    agents.secretSaved(repo, req.params.name);
    return secretNames(repo);
  });

  app.post<{ Params: { id: string } }>('/api/agents/:id/secrets/skip', async (req, reply) => {
    try {
      await agents.secretsSkipped(req.params.id);
      return { ok: true };
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.delete<{ Params: { id: string; name: string } }>('/api/agents/:id/secrets/:name', async (req, reply) => {
    const repo = secretsRepo(req.params.id, reply);
    if (!repo) return reply;
    if (!secrets.remove(repo, req.params.name)) return reply.code(404).send({ error: `${req.params.name} isn't saved.` });
    return secretNames(repo);
  });

  const savedLogins = (repo: string): SavedLogins => ({ available: secrets.available, ...(secrets.available ? {} : { reason: NO_SECRETS }), logins: secrets.savedLogins(repo) });

  app.get<{ Params: { id: string } }>('/api/agents/:id/logins', async (req, reply) => {
    const repo = secretsRepo(req.params.id, reply);
    return repo ? savedLogins(repo) : reply;
  });

  app.put<{ Params: { id: string } }>('/api/agents/:id/logins', async (req, reply) => {
    const repo = secretsRepo(req.params.id, reply);
    if (!repo) return reply;
    const { origin, username, password } = (req.body ?? {}) as { origin?: unknown; username?: unknown; password?: unknown };
    if (typeof origin !== 'string' || typeof username !== 'string' || typeof password !== 'string') return reply.code(400).send({ error: 'Give the site, username and password to save.' });
    try {
      await secrets.saveLogin(repo, origin, username, password);
    } catch (err) {
      return reply.code(err instanceof SecretError && !secrets.available ? 409 : 400).send({ error: (err as Error).message });
    }
    agents.maskLoginPassword(repo, password);
    return savedLogins(repo);
  });

  const officeLogins = (): OfficeLogins => ({ available: secrets.available, ...(secrets.available ? {} : { reason: NO_SECRETS }), logins: secrets.allLogins() });

  app.get('/api/logins', async () => officeLogins());

  app.delete<{ Querystring: { repo?: string; origin?: string } }>('/api/logins', async (req, reply) => {
    if (!secrets.removeLogin(req.query.repo ?? '', req.query.origin ?? '')) return reply.code(404).send({ error: 'No login is saved for that site.' });
    return officeLogins();
  });

  app.patch('/api/logins', async (req, reply) => {
    const { repo, origin, site, username, password } = (req.body ?? {}) as Record<string, unknown>;
    const optional = [site, username, password].every((v) => v === undefined || typeof v === 'string');
    if (typeof repo !== 'string' || typeof origin !== 'string' || !optional) return reply.code(400).send({ error: 'Give the repo and site of the login, and what to change.' });
    let changed;
    try {
      changed = await secrets.updateLogin(repo, origin, { site, username, password } as LoginChange);
    } catch (err) {
      return reply.code(err instanceof SecretError && !secrets.available ? 409 : 400).send({ error: (err as Error).message });
    }
    if (!changed) return reply.code(404).send({ error: 'No login is saved for that site.' });
    if (typeof password === 'string' && password) agents.maskLoginPassword(repo, password);
    return officeLogins();
  });

  app.delete<{ Params: { id: string }; Querystring: { origin?: string } }>('/api/agents/:id/logins', async (req, reply) => {
    const repo = secretsRepo(req.params.id, reply);
    if (!repo) return reply;
    if (!secrets.removeLogin(repo, req.query.origin ?? '')) return reply.code(404).send({ error: 'No login is saved for that site.' });
    return savedLogins(repo);
  });

  /** Run again on a receipt card: the office repeats the worker's checks and posts a new receipt. */
  app.post<{ Params: { id: string; messageId: string } }>('/api/agents/:id/receipts/:messageId/run', async (req, reply) => {
    try {
      await agents.rerunReceipt(req.params.id, Number(req.params.messageId));
      return { ok: true };
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.get<{ Params: { id: string } }>('/api/agents/:id/stream', async (req, reply) => {
    try {
      return { lines: agents.streamLog(req.params.id) };
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post<{ Params: { id: string } }>('/api/agents/:id/conversations', async (req, reply) => {
    try {
      await agents.newConversation(req.params.id);
      return { ok: true };
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.get<{ Params: { id: string; cid: string } }>(
    '/api/agents/:id/conversations/:cid/messages',
    async (req, reply) => {
      const cid = Number(req.params.cid);
      if (!Number.isInteger(cid)) return reply.code(400).send({ error: 'cid must be a number.' });
      const conversation = repos.getConversation(req.params.id, cid);
      if (!conversation) return reply.code(404).send({ error: 'That conversation is not this worker’s.' });
      return { messages: repos.listMessages(cid) };
    },
  );

  app.post<{ Params: { id: string; cid: string } }>(
    '/api/agents/:id/conversations/:cid/open',
    async (req, reply) => {
      const cid = Number(req.params.cid);
      if (!Number.isInteger(cid)) return reply.code(400).send({ error: 'cid must be a number.' });
      try {
        await agents.openConversation(req.params.id, cid);
        return { ok: true };
      } catch (err) {
        return fail(reply, err);
      }
    },
  );

  app.post<{ Params: { id: string } }>('/api/agents/:id/rehire', async (req, reply) => {
    try {
      return await agents.rehire(req.params.id);
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post<{ Params: { id: string } }>('/api/agents/:id/fire', async (req, reply) => {
    const { removeWorktree } = (req.body ?? {}) as { removeWorktree?: boolean };
    try {
      await agents.fire(req.params.id, { removeWorktree: removeWorktree === true });
      return { ok: true };
    } catch (err) {
      return fail(reply, err);
    }
  });

  /* ---------- sources ---------- */

  app.get('/api/settings', async (): Promise<Settings> => ({
    editor: resolveEditor(cfg),
    ...runnerSettings(cfg),
    autoApprove: cfg.agents.autoApprove === true,
    reviewerRunner: cfg.agents.review.reviewerRunner,
    reviewerModel: cfg.agents.review.reviewerModel,
    prFooter: cfg.agents.prFooter !== false,
    autoWatch: cfg.prWatch.autoWatch === true,
    personas: cfg.personas,
    messageStyle: cfg.messageStyle,
    workersSort: cfg.workersSort,
    tracker: {
      active: cfg.tracker,
      settings: trackers?.active() ? await trackers.active()!.settings.view() : null,
    },
    factory: factoryView(),
    repos: { roots: cfg.repos.roots, cloneInto: cloneRoot(cfg) },
    remote: remoteSettings(),
    figma: figma.view(),
    voice: voiceSettings(),
    workerInstructions: workerInstructions(cfg),
  }));

  app.put('/api/settings/runner', async (req, reply) => {
    const { mode } = (req.body ?? {}) as { mode?: unknown };
    try {
      return { mode: mode as RunnerChoice, ...settings.runner(mode) };
    } catch (err) {
      return refuse(reply, err);
    }
  });

  app.put<{ Params: { id: string } }>('/api/settings/runners/:id', async (req, reply) => {
    const id = req.params.id as RunnerChoice;
    if (!RUNNER_CHOICES.includes(id)) return reply.code(404).send({ error: `There is no coding agent called "${req.params.id}".` });
    const { enabled } = (req.body ?? {}) as { enabled?: unknown };
    try {
      return await settings.runnerEnabled(id, enabled);
    } catch (err) {
      return refuse(reply, err);
    }
  });

  app.post<{ Params: { id: string } }>('/api/runners/:id/check', async (req, reply) => {
    const id = req.params.id as RunnerChoice;
    if (!RUNNER_CHOICES.includes(id)) return reply.code(404).send({ error: `There is no coding agent called "${req.params.id}".` });
    deps.recheckRunner?.(id);
    return { checking: id };
  });

  app.put('/api/settings/editor', async (req, reply) => {
    const { editor } = (req.body ?? {}) as { editor?: unknown };
    try {
      return { editor: settings.editor(editor) };
    } catch (err) {
      return refuse(reply, err);
    }
  });

  app.put('/api/settings/worker-defaults', async (req, reply) => {
    try {
      return settings.workerDefaults((req.body ?? {}) as Partial<WorkerSetup>);
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.put<{ Params: { id: string } }>('/api/settings/runners/:id/defaults', async (req, reply) => {
    const id = req.params.id as RunnerChoice;
    if (!RUNNER_CHOICES.includes(id)) return reply.code(404).send({ error: `There is no coding agent called "${req.params.id}".` });
    try {
      return settings.runnerDefaults(id, (req.body ?? {}) as Partial<WorkerSetup>);
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.put('/api/settings/auto-compact', async (req, reply) => {
    try {
      return settings.autoCompact((req.body ?? {}) as AutoCompact);
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.put('/api/settings/message-style', async (req, reply) => {
    const { style } = (req.body ?? {}) as { style?: unknown };
    try {
      return { style: settings.messageStyle(style) };
    } catch (err) {
      return refuse(reply, err);
    }
  });

  app.put('/api/settings/workers-sort', async (req, reply) => {
    const { sort } = (req.body ?? {}) as { sort?: unknown };
    try {
      return { sort: settings.workersSort(sort) };
    } catch (err) {
      return refuse(reply, err);
    }
  });

  app.put('/api/settings/stepping-away', async (req, reply) => {
    const { enabled } = (req.body ?? {}) as { enabled?: unknown };
    try {
      return { since: settings.steppingAway(enabled) };
    } catch (err) {
      return refuse(reply, err);
    }
  });

  app.put('/api/settings/personas', async (req, reply) => {
    const { personas } = (req.body ?? {}) as { personas?: unknown };
    try {
      const before = cfg.personas;
      cfg.personas = checkPersonas(personas, agents.modelMenu.efforts);
      saveConfigValue('personas', cfg.personas);
      (await import('../skills/index.js')).writeGeneralAgents(cfg.personas);
      // A deleted agent's uses go with it. They are kept by persona id, so a renamed one keeps its own.
      const ids = new Set(cfg.personas.map((p) => p.id));
      for (const gone of before.filter((p) => !ids.has(p.id))) repos.deleteToolkitUsage('agent', gone.id);
      return { personas: cfg.personas };
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.put('/api/settings/auto-approve', async (req, reply) => {
    const { enabled } = (req.body ?? {}) as { enabled?: unknown };
    try {
      return { enabled: settings.autoApprove(enabled) };
    } catch (err) {
      return refuse(reply, err);
    }
  });

  app.put('/api/settings/reviewer', async (req, reply) => {
    const { runner, model = '' } = (req.body ?? {}) as { runner?: unknown; model?: unknown };
    try {
      return settings.reviewer(runner, model);
    } catch (err) {
      return refuse(reply, err);
    }
  });

  app.put('/api/settings/pr-footer', async (req, reply) => {
    const { enabled } = (req.body ?? {}) as { enabled?: unknown };
    try {
      return { enabled: settings.prFooter(enabled) };
    } catch (err) {
      return refuse(reply, err);
    }
  });

  app.put('/api/settings/auto-watch', async (req, reply) => {
    const { enabled } = (req.body ?? {}) as { enabled?: unknown };
    try {
      return { enabled: settings.autoWatch(enabled) };
    } catch (err) {
      return refuse(reply, err);
    }
  });

  app.put<{ Params: { id: string } }>('/api/settings/worker-instructions/:id', async (req, reply) => {
    const { text } = (req.body ?? {}) as { text?: unknown };
    try {
      return settings.workerInstruction(req.params.id, text);
    } catch (err) {
      return fail(reply, err);
    }
  });

  /* ---------- voice input (issue #329) ---------- */

  app.put('/api/settings/voice', async (req, reply) => {
    try {
      return settings.voice((req.body ?? {}) as { enabled?: unknown; rewrite?: unknown });
    } catch (err) {
      return refuse(reply, err);
    }
  });

  app.get('/api/voice/model', async () => transcriber.status());

  // Starts the download and answers at once; progress comes as `voice` events.
  app.post('/api/voice/model/download', async () => {
    transcriber.download().catch((err: unknown) => {
      if (!(err instanceof DownloadCancelled)) console.error('[voice] model download failed:', (err as Error).message);
    });
    return transcriber.status();
  });

  app.post('/api/voice/model/cancel', async () => {
    transcriber.cancel();
    return transcriber.status();
  });

  app.delete('/api/voice/model', async () => {
    await transcriber.delete();
    return transcriber.status();
  });

  // Key-down: boots the clean-up's session while the user is still speaking.
  app.post('/api/voice/warm', async (req, reply) => {
    const { clip } = (req.body ?? {}) as { clip?: unknown };
    if (typeof clip !== 'string' || !clip) return reply.code(400).send({ error: 'Pass the clip id.' });
    if (cfg.voice?.enabled && cfg.voice.rewrite) rewriter.warm(clip);
    return { ok: true };
  });

  // A clip that was dropped, too short or cancelled: its session closes.
  app.post('/api/voice/cancel', async (req, reply) => {
    const { clip } = (req.body ?? {}) as { clip?: unknown };
    if (typeof clip !== 'string' || !clip) return reply.code(400).send({ error: 'Pass the clip id.' });
    rewriter.cancel(clip);
    return { ok: true };
  });

  app.addContentTypeParser('application/octet-stream', { parseAs: 'buffer', bodyLimit: VOICE_BODY_LIMIT }, (_req, body, done) => done(null, body));

  // The body is 16 kHz mono float32 samples, little-endian, as the composer resamples them.
  app.post<{ Querystring: { clip?: string } }>('/api/voice/transcribe', { bodyLimit: VOICE_BODY_LIMIT }, async (req, reply): Promise<VoiceTranscript | void> => {
    const clip = req.query.clip ?? '';
    if (!cfg.voice?.enabled) {
      rewriter.cancel(clip);
      return reply.code(409).send({ error: 'Voice input is off. Turn it on in Settings → Voice input.' });
    }
    const body = req.body;
    if (!Buffer.isBuffer(body)) return reply.code(415).send({ error: 'Send the audio as application/octet-stream.' });
    const samples = new Float32Array(body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength - (body.byteLength % 4)));
    if (samples.length < VOICE_MIN_SECONDS * VOICE_SAMPLE_RATE) {
      rewriter.cancel(clip);
      return { raw: '' };
    }
    try {
      const raw = await transcriber.transcribe(samples);
      if (!raw) rewriter.cancel(clip);
      return { raw };
    } catch (err) {
      rewriter.cancel(clip);
      return reply.code(transcriber.isReady() ? 500 : 409).send({ error: (err as Error).message });
    }
  });

  // The follow-up: the transcript cleaned up, or null to keep it as it is.
  app.post('/api/voice/rewrite', async (req, reply): Promise<VoiceRewrite | void> => {
    const { clip, raw } = (req.body ?? {}) as { clip?: unknown; raw?: unknown };
    if (typeof clip !== 'string' || typeof raw !== 'string') return reply.code(400).send({ error: 'Pass the clip id and its transcript.' });
    if (!cfg.voice?.enabled || !cfg.voice.rewrite) {
      rewriter.cancel(clip);
      return { cleaned: null };
    }
    return { cleaned: await rewriter.rewrite(clip, raw) };
  });

  app.get('/api/automation', async () => {
    const known = await listRepos(cfg);
    return { repos: await Promise.all(known.map((r) => automation.view(r.path))) };
  });

  app.put('/api/automation', async (req, reply) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    if (typeof body.path !== 'string' || !body.path.trim()) return reply.code(400).send({ error: 'Pass the repo path.' });
    const patch = automationPatch(body);
    if (typeof patch === 'string') return reply.code(400).send({ error: patch });
    const path = expandPath(body.path);
    if (!(await listRepos(cfg)).some((r) => r.path === path)) return reply.code(404).send({ error: `${path} is not one of the office's repos.` });
    if (patch.reviewSkill && !skillsFor({ name: basename(path), path }).some((s) => s.id === patch.reviewSkill)) {
      return reply.code(400).send({ error: `${patch.reviewSkill} is not one of this repo's skills.` });
    }
    await automation.update(path, patch);
    return automation.view(path);
  });

  app.post('/api/automation/release', async (req, reply) => {
    const { path, issueKey } = (req.body ?? {}) as { path?: unknown; issueKey?: unknown };
    if (typeof path !== 'string' || typeof issueKey !== 'string') return reply.code(400).send({ error: 'Pass the repo path and the claim.' });
    if (!automation.release(expandPath(path), issueKey)) return reply.code(409).send({ error: `${issueKey} has no claim to release.` });
    return automation.view(expandPath(path));
  });

  app.post('/api/automation/qa', async (req, reply) => {
    const { path, mode } = (req.body ?? {}) as { path?: unknown; mode?: unknown };
    if (typeof path !== 'string') return reply.code(400).send({ error: 'Pass the repo path.' });
    if (mode !== undefined && mode !== 'discovery' && mode !== 'gaps' && mode !== 'changes') return reply.code(400).send({ error: 'mode must be discovery, gaps or changes.' });
    try {
      const hired = await automation.startQa(expandPath(path), mode ?? 'discovery');
      if (!hired) return reply.code(409).send({ error: 'A QA worker is already on this repo.' });
      return automation.view(expandPath(path));
    } catch (err) {
      return reply.code(409).send({ error: (err as Error).message });
    }
  });

  app.put('/api/settings/repos', async (req, reply) => {
    const { roots, cloneInto } = (req.body ?? {}) as { roots?: unknown; cloneInto?: unknown };
    if (!Array.isArray(roots) || !roots.every((r) => typeof r === 'string')) {
      return reply.code(400).send({ error: 'roots must be a list of folders.' });
    }
    if (cloneInto !== undefined && cloneInto !== null && typeof cloneInto !== 'string') {
      return reply.code(400).send({ error: 'cloneInto must be a folder.' });
    }
    const cleaned = [...new Set(roots.map((r) => r.trim()).filter(Boolean))];
    if (!cleaned.length) return reply.code(400).send({ error: 'Give at least one folder to look for repos in.' });
    const changed: Partial<Config['repos']> = {
      roots: cleaned,
      ...(cloneInto !== undefined ? { cloneInto: typeof cloneInto === 'string' && cloneInto.trim() ? cloneInto.trim() : null } : {}),
    };
    cfg.repos = { ...cfg.repos, ...changed };
    saveConfigFields('repos', changed);
    forgetRepoCache();
    const all = await listRepos(cfg, { refresh: true });
    void deps.onboarding?.check();
    return { roots: cleaned, cloneInto: cloneRoot(cfg), repos: all };
  });

  const setFactoryEnabled = async (enabled: boolean) => {
    cfg.factory = { ...cfg.factory, enabled };
    saveConfigFields('factory', { enabled });
    await factory.reset();
    await factoryPoller.setEnabled(enabled);
  };

  /** A new address or project starts the board over, so no work order from the last one stays on it. */
  const saveFactoryFields = async (fields: Partial<Config['factory']>) => {
    cfg.factory = { ...cfg.factory, ...fields };
    saveConfigFields('factory', fields);
    await factory.reset();
    await factoryPoller.setEnabled(false);
    if (cfg.factory.enabled) await factoryPoller.setEnabled(true);
  };

  app.put('/api/settings/factory', async (req, reply) => {
    const { enabled, mcpUrl, projectId } = (req.body ?? {}) as { enabled?: unknown; mcpUrl?: unknown; projectId?: unknown };
    if (mcpUrl !== undefined) {
      const url = typeof mcpUrl === 'string' ? factoryOrgUrl(mcpUrl) : null;
      if (!url) {
        return reply.code(400).send({ error: 'That is not an 8090 organization address. Copy it from Software Factory: Settings > MCP Server. It looks like https://api.factory.8090.dev/v3/mcp/org/…' });
      }
      if (url !== cfg.factory.mcpUrl) await saveFactoryFields({ mcpUrl: url, projectId: null, projectName: null, enabled: false });
      return factoryView();
    }
    if (projectId !== undefined) {
      if (typeof projectId !== 'string' || !projectId.trim()) return reply.code(400).send({ error: 'projectId must be an 8090 project id.' });
      let projects: FactoryProject[];
      try {
        projects = await factory.listProjects();
      } catch (err) {
        return reply.code(409).send({ error: (err as Error).message });
      }
      const project = projects.find((p) => p.id === projectId.trim());
      if (!project) return reply.code(404).send({ error: 'Your 8090 sign-in has no project with that id. Pick one from the list.' });
      await saveFactoryFields({ projectId: project.id, projectName: project.name });
      return factoryView();
    }
    if (typeof enabled !== 'boolean') return reply.code(400).send({ error: 'enabled must be true or false.' });
    await setFactoryEnabled(enabled);
    return { enabled };
  });

  app.get('/api/sources/8090/projects', async (_req, reply) => {
    if (!factoryConnected()) return reply.code(409).send({ error: '8090 is not connected. Connect it in Settings.' });
    try {
      return { projects: await factory.listProjects() };
    } catch (err) {
      return reply.code(409).send({ error: (err as Error).message });
    }
  });

  app.post('/api/sources/8090/connect', async (_req, reply) => {
    try {
      return await startFactoryConnect(cfg);
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.delete('/api/sources/8090', async () => {
    disconnectFactory(cfg);
    await setFactoryEnabled(false);
    emitTracking(bus, repos, { name: 'tracker_disconnected', source: '8090' });
    return { ok: true };
  });

  /* ---------- phone remote control (issue #420) ---------- */

  app.put('/api/settings/remote', async (req, reply) => {
    const { enabled } = (req.body ?? {}) as { enabled?: unknown };
    if (typeof enabled !== 'boolean') return reply.code(400).send({ error: 'enabled must be true or false.' });
    await deps.remote?.setEnabled(enabled);
    return { remote: remoteSettings() };
  });

  app.post<{ Params: { id: string } }>('/api/remote/devices/:id/allow', async (req, reply) => {
    try {
      await deps.remote?.allow(req.params.id);
      return { remote: remoteSettings() };
    } catch (err) {
      return reply.code(409).send({ error: (err as Error).message });
    }
  });

  app.post<{ Params: { id: string } }>('/api/remote/devices/:id/deny', async (req) => {
    deps.remote?.deny(req.params.id);
    return { remote: remoteSettings() };
  });

  /** Makes this the account's Mac at the relay after another one was set up there; its phones pair again here. */
  app.post('/api/remote/claim', async () => {
    deps.remote?.claim();
    return { remote: remoteSettings() };
  });

  app.delete<{ Params: { id: string } }>('/api/remote/devices/:id', async (req) => {
    deps.remote?.revoke(req.params.id);
    return { remote: remoteSettings() };
  });

  /* ---------- Slack (issue #546) ---------- */

  app.get('/api/slack', async () => ({ slack: slackSettings() }));

  /** The owner's channels, for the chat box's # menu (issue #564). */
  app.get('/api/slack/channels', async (_req, reply) => {
    const slack = slackSettings();
    if (!deps.slack || !slack.workspaces.length) return { linked: false, needsRelink: false, channels: [] };
    try {
      return { linked: true, needsRelink: slack.needsRelink, channels: await deps.slack.channels() };
    } catch (err) {
      return reply.code(502).send({ error: (err as Error).message });
    }
  });

  /** The Add to Slack link, from the relay, for the window to open in the browser. */
  app.post('/api/slack/connect', async (_req, reply) => {
    if (!deps.slack || !deps.remote) return reply.code(503).send({ error: 'Slack is not available here.' });
    try {
      // The relay hands the token only to a connected Mac, so connect for it even with the remote control off.
      deps.slack.startLinking();
      await deps.remote.refresh();
      const res = await deps.remote.relayPost('/slack/start');
      const body = (await res.json().catch(() => ({}))) as { url?: unknown };
      if (!res.ok || typeof body.url !== 'string') return reply.code(502).send({ error: 'The relay could not start Add to Slack. Try again.' });
      return { url: body.url };
    } catch (err) {
      return reply.code(409).send({ error: (err as Error).message });
    }
  });

  app.post('/api/slack/disconnect', async (req, reply) => {
    const { team } = (req.body ?? {}) as { team?: unknown };
    if (typeof team !== 'string' || !team) return reply.code(400).send({ error: 'Say which workspace to disconnect.' });
    deps.slack?.unlink(team);
    await deps.remote?.refresh();
    return { slack: slackSettings() };
  });

  app.put('/api/settings/slack/default', async (req, reply) => {
    const { id } = (req.body ?? {}) as { id?: unknown };
    if (typeof id !== 'string') return reply.code(400).send({ error: 'Pick a Slack workspace.' });
    try {
      deps.slack?.setDefault(id);
      return { slack: slackSettings() };
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
  });

  app.put('/api/settings/slack/scope', async (req, reply) => {
    const { id, scope } = (req.body ?? {}) as { id?: unknown; scope?: unknown };
    if (typeof id !== 'string' || (scope !== 'all' && scope !== 'picked')) return reply.code(400).send({ error: 'Pick a Slack workspace, and all or picked.' });
    try {
      deps.slack?.setScope(id, scope);
      return { slack: slackSettings() };
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
  });

  app.put('/api/settings/slack/auto-pr', async (req, reply) => {
    const { on } = (req.body ?? {}) as { on?: unknown };
    if (typeof on !== 'boolean') return reply.code(400).send({ error: 'Pass on: true or false.' });
    deps.slack?.setAutoPr(on);
    return { slack: slackSettings() };
  });

  app.put('/api/settings/slack/repos', async (req, reply) => {
    const { repoPath, workspaceId } = (req.body ?? {}) as { repoPath?: unknown; workspaceId?: unknown };
    if (typeof repoPath !== 'string' || (workspaceId !== null && typeof workspaceId !== 'string')) {
      return reply.code(400).send({ error: 'Pass a repoPath, and a workspaceId or null for the default.' });
    }
    try {
      deps.slack?.setRepo(repoPath, workspaceId);
      return { slack: slackSettings() };
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
  });

  /* Figma: accounts from personal access tokens, a default, and the repos that use another or none. */

  app.post('/api/figma/accounts', async (req, reply) => {
    const { token: figmaToken } = (req.body ?? {}) as { token?: unknown };
    if (typeof figmaToken !== 'string') return reply.code(400).send({ error: 'Paste the token Figma showed you.' });
    try {
      await figma.add(figmaToken);
      return figma.view();
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.delete<{ Params: { id: string } }>('/api/figma/accounts/:id', async (req, reply) => {
    try {
      figma.remove(req.params.id);
      return figma.view();
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.put('/api/figma/default', async (req, reply) => {
    const { id } = (req.body ?? {}) as { id?: unknown };
    if (typeof id !== 'string') return reply.code(400).send({ error: 'Pick a Figma account.' });
    try {
      figma.setDefault(id);
      return figma.view();
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.put('/api/figma/repos', async (req, reply) => {
    const { repoPath, accountId } = (req.body ?? {}) as { repoPath?: unknown; accountId?: unknown };
    if (typeof repoPath !== 'string' || (accountId !== null && typeof accountId !== 'string')) {
      return reply.code(400).send({ error: 'Pass a repoPath, and an accountId or null for the default.' });
    }
    try {
      figma.setRepo(repoPath, accountId);
      return figma.view();
    } catch (err) {
      return fail(reply, err);
    }
  });

  /* Trackers: one is active at a time, and each has its own settings and sign-in. */

  const tracker = (id: string) => {
    if (!trackers) throw new Error('No trackers are set up here.');
    return trackers.get(id);
  };

  app.put('/api/settings/tracker', async (req, reply) => {
    const { active } = (req.body ?? {}) as { active?: unknown };
    try {
      await trackers?.setActive(active);
      return { active: cfg.tracker };
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.put<{ Params: { id: string } }>('/api/settings/trackers/:id', async (req, reply) => {
    try {
      return await tracker(req.params.id).settings.update((req.body ?? {}) as TrackerSettingsUpdate);
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.get<{ Params: { id: string } }>('/api/trackers/:id/projects', async (req, reply) => {
    const search = (req.query as { q?: string } | undefined)?.q ?? '';
    let source: TrackerSource;
    try {
      source = tracker(req.params.id).source;
    } catch (err) {
      return fail(reply, err);
    }
    try {
      return { projects: await source.searchProjects(search) };
    } catch (err) {
      return reply.code(400).send({ error: describeSourceError(err, source.host?.()) });
    }
  });

  app.post<{ Params: { id: string } }>('/api/trackers/:id/connect', async (req, reply) => {
    const { session } = (req.body ?? {}) as { session?: unknown };
    try {
      return await tracker(req.params.id).settings.connect({ session: typeof session === 'string' ? session : null });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.delete<{ Params: { id: string } }>('/api/trackers/:id', async (req, reply) => {
    try {
      await tracker(req.params.id).settings.disconnect();
      emitTracking(bus, repos, { name: 'tracker_disconnected', source: trackingSource(req.params.id) });
      return { ok: true };
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.get<{ Params: { id: string } }>('/auth/:id/callback', async (req, reply) => {
    const q = req.query as { code?: string; state?: string; error?: string; error_description?: string };
    let name = req.params.id;
    let message: string;
    // A repo's Connect to GitHub comes back here too, as GitHub only knows the one callback. Its state says which it is.
    if (req.params.id === 'github' && deps.repoGitHub?.owns(q.state)) {
      try {
        if (q.error) throw new Error(q.error_description || q.error);
        if (!q.code) throw new Error('GitHub sent no authorization code back.');
        const { repo, login, blocked } = await deps.repoGitHub.finish(q.code, q.state ?? null);
        if (blocked) {
          const meanwhile = blocked.readAs
            ? `Until then the office reads ${repo} as ${blocked.readAs}, an account gh is signed in as that can.`
            : `Until then the office will use an account gh is signed in as that can read ${repo}, but none here can yet.`;
          bus.toast(`${blocked.org} has to approve The Agent Office before ${login} can be used for ${repo}.`);
          message = `You signed in to GitHub as ${login}, but the ${blocked.org} organization has to approve The Agent Office before the office can read ${repo} with it. Ask an owner of ${blocked.org} to approve it, then use Connect to GitHub again. ${meanwhile}`;
        } else {
          bus.toast(`The PR watcher reads ${repo} as ${login} now.`, 'done');
          message = `Connected ${repo} as ${login}. You can close this tab and go back to The Agent Office.`;
        }
      } catch (err) {
        message = `Could not connect the repo to GitHub: ${(err as Error).message}`;
      }
      return reply.type('text/html; charset=utf-8').send(callbackPage(message));
    }
    try {
      const t = tracker(req.params.id);
      name = t.source.name;
      if (q.error) throw new Error(q.error_description || q.error);
      if (!q.code) throw new Error(`${name} sent no authorization code back.`);
      await t.settings.finishConnect(q.code, q.state ?? null);
      emitTracking(bus, repos, { name: 'tracker_connected', source: trackingSource(req.params.id), result: 'success' });
      message = `Connected to ${name}. You can close this tab and go back to The Agent Office.`;
    } catch (err) {
      emitTracking(bus, repos, { name: 'tracker_connected', source: trackingSource(req.params.id), result: 'failure' });
      message = `Could not connect to ${name}: ${(err as Error).message}`;
    }
    return reply.type('text/html; charset=utf-8').send(callbackPage(message));
  });

  app.get('/auth/8090/callback', async (req, reply) => {
    const q = req.query as { code?: string; state?: string; error?: string; error_description?: string };
    let message: string;
    try {
      if (q.error) throw new Error(q.error_description || q.error);
      if (!q.code) throw new Error('8090 sent no authorization code back.');
      await finishFactoryConnect(cfg, q.code, q.state ?? null);
      await setFactoryEnabled(true);
      emitTracking(bus, repos, { name: 'tracker_connected', source: '8090', result: 'success' });
      message = 'Connected to 8090. You can close this tab and go back to The Agent Office.';
    } catch (err) {
      emitTracking(bus, repos, { name: 'tracker_connected', source: '8090', result: 'failure' });
      message = `Could not connect to 8090: ${(err as Error).message}`;
    }
    return reply.type('text/html; charset=utf-8').send(callbackPage(message));
  });

  /* ---------- skills library ---------- */

  app.get('/api/skills', async (req) => {
    const repoFilter = (req.query as { repo?: string } | undefined)?.repo;
    const { computeSyncMatrix, isOutOfDate, loadSkillsState, getInstalledTools, mcpOutOfDate, repoAgentsOutOfDate } = await import('../skills/index.js');
    const checkouts = (await listRepos(cfg)).map(({ name, path }) => ({ name, path }));
    const matrix = computeSyncMatrix(repoFilter, checkouts);
    const state = loadSkillsState();
    const inLibrary = checkouts.filter((c) => (state.libraryRepos ?? []).includes(c.path));
    const installedTools = getInstalledTools();
    const installedIds = new Set(installedTools.map((t) => t.id));

    return {
      skills: matrix.skills.map((s) => ({
        id: s.id,
        name: s.name,
        description: s.description,
        scope: s.scope,
        repo: s.repo,
        files: s.files,
        fromRepo: s.fromRepo,
        required: s.required,
        onlyWhenAsked: s.onlyWhenAsked,
        modifiedAt: s.modifiedAt,
      })),
      tools: matrix.tools.map((t) => ({
        id: t.id,
        name: t.name,
        installed: installedIds.has(t.id),
      })),
      status: Object.fromEntries(
        Object.entries(matrix.status).map(([skillId, toolStatuses]) => [
          skillId,
          Object.fromEntries(
            Object.entries(toolStatuses).map(([toolId, status]) => [
              toolId,
              { skillId: status.skillId, toolId: status.toolId, status: status.status, error: status.error, via: status.via ?? null, targetPath: homeRelative(status.targetPath) },
            ]),
          ),
        ]),
      ),
      discovered: matrix.discovered.map((d) => ({
        id: d.id,
        name: d.name,
        description: d.description,
        toolId: d.toolId,
      })),
      lastSyncedAt: state.lastSyncedAt,
      outOfDate: isOutOfDate() || inLibrary.some(repoAgentsOutOfDate) || mcpOutOfDate(inLibrary),
      libraryRepos: state.libraryRepos ?? [],
    };
  });

  app.put('/api/skills/repos', async (req, reply) => {
    const { paths } = (req.body ?? {}) as { paths?: unknown };
    if (!Array.isArray(paths) || paths.some((p) => typeof p !== 'string')) {
      return reply.code(400).send({ error: 'paths must be a list of repo paths.' });
    }
    const { setLibraryRepos } = await import('../skills/index.js');
    return { libraryRepos: setLibraryRepos(paths as string[]) };
  });

  /** A repo's checkout with its other worktrees: where its skill links go. */
  const withWorktrees = async ({ name, path }: RepoChoice) => {
    const worktrees = await listWorktrees(path).catch(() => []);
    return { name, path, worktrees: worktrees.filter((w) => !w.isMain && existsSync(w.path)).map((w) => w.path) };
  };

  /** The checkout for a repo the office knows, which a repo skill links into. */
  const skillCheckout = async (repo: string | undefined) => {
    if (!repo) return undefined;
    const found = (await listRepos(cfg)).find((r) => r.name === repo);
    if (!found) throw new Error(`Add ${repo} to the office to link its skills.`);
    return withWorktrees(found);
  };

  /** Every repo the office knows with its worktrees, where a general skill's links for Claude workers go. */
  const allCheckouts = async () => Promise.all((await listRepos(cfg)).map(withWorktrees));

  /** Reads the agents of the checkouts in the library, then tells every tab about the Hire panel's new list. */
  const syncAgents = async (checkouts: Array<{ name: string; path: string; worktrees?: string[] }>) => {
    const { syncRepoAgents, loadSkillsState } = await import('../skills/index.js');
    const library = loadSkillsState().libraryRepos ?? [];
    const agentsSummary = syncRepoAgents(checkouts.filter((c) => library.includes(c.path)));
    bus.emit({ type: 'snapshot', snapshot: snapshot() });
    return agentsSummary;
  };

  /** Reads the user's MCP servers: the general ones unless only one repo is synced, and the library repos' among `checkouts`. */
  const syncMcp = async (checkouts: Array<{ name: string; path: string }>, general: boolean) => {
    const { syncMcpServers, loadSkillsState } = await import('../skills/index.js');
    const library = loadSkillsState().libraryRepos ?? [];
    return syncMcpServers(checkouts.filter((c) => library.includes(c.path)), { general });
  };

  app.post('/api/skills/sync', async () => {
    const { syncAllSkillsToAllTools, writeGeneralAgents } = await import('../skills/index.js');
    const checkouts = await allCheckouts();
    const summary = syncAllSkillsToAllTools(checkouts);
    writeGeneralAgents(cfg.personas);
    return { summary, agents: await syncAgents(checkouts), mcp: await syncMcp(checkouts, true) };
  });

  app.post<{ Params: { repo: string } }>('/api/skills/sync/:repo', async (req, reply) => {
    const { repo } = req.params;
    if (!repo) return reply.code(400).send({ error: 'Repo name is required.' });
    const { syncAllSkillsToAllTools } = await import('../skills/index.js');
    const checkouts = await Promise.all((await listRepos(cfg)).filter((r) => r.name === repo).map(withWorktrees));
    const summary = syncAllSkillsToAllTools(checkouts);
    return { summary, agents: await syncAgents(checkouts), mcp: await syncMcp(checkouts, false) };
  });

  /* ---------- the user's MCP servers ---------- */

  app.get('/api/user-mcp', async (req) => {
    const repo = (req.query as { repo?: string } | undefined)?.repo || null;
    const { listMcpServers, loadSkillsState, mcpOutOfDate } = await import('../skills/index.js');
    const library = loadSkillsState().libraryRepos ?? [];
    const inLibrary = (await listRepos(cfg)).filter((r) => library.includes(r.path)).map(({ name, path }) => ({ name, path }));
    const info: McpServersInfo = { ...listMcpServers(repo), outOfDate: mcpOutOfDate(repo ? inLibrary.filter((r) => r.name === repo) : []) };
    return info;
  });

  app.put('/api/user-mcp', async (req, reply) => {
    const { key, on, askFirst } = (req.body ?? {}) as { key?: unknown; on?: unknown; askFirst?: unknown };
    if (typeof key !== 'string' || !key) return reply.code(400).send({ error: 'key is required.' });
    if ((on !== undefined && typeof on !== 'boolean') || (askFirst !== undefined && typeof askFirst !== 'boolean')) {
      return reply.code(400).send({ error: 'on and askFirst must be true or false.' });
    }
    try {
      const { setMcpServerSetting } = await import('../skills/index.js');
      setMcpServerSetting(key, { ...(on !== undefined ? { on } : {}), ...(askFirst !== undefined ? { askFirst } : {}) });
      return { ok: true };
    } catch (err) {
      return fail(reply, err);
    }
  });

  /**
   * The body of an add or an edit, checked for its shape: only `fields`, each of
   * the right type. The rest, such as a name already taken, is checked on saving.
   */
  const addedMcpBody = (body: unknown, fields: string[]): { input: AddedMcpServerInput & { key?: string } } | { error: string } => {
    if (!body || typeof body !== 'object' || Array.isArray(body)) return { error: 'Send the server as JSON.' };
    const b = body as Record<string, unknown>;
    const unknown = Object.keys(b).filter((k) => !fields.includes(k));
    if (unknown.length) return { error: `Unknown field: ${unknown.join(', ')}. Send ${fields.join(', ')}.` };
    for (const k of ['key', 'name', 'url'] as const) {
      if (b[k] !== undefined && typeof b[k] !== 'string') return { error: `${k} must be text.` };
    }
    if (b.headers !== undefined) {
      const ok = Array.isArray(b.headers) && b.headers.every((h) => h && typeof h === 'object' && typeof (h as { name?: unknown }).name === 'string' && typeof (h as { value?: unknown }).value === 'string');
      if (!ok) return { error: 'headers must be a list of { name, value } in text.' };
    }
    return { input: b as AddedMcpServerInput & { key?: string } };
  };

  /** A server the user gave wrongly is the caller's mistake; anything else, such as mcp-state.json failing to save, stays a server error. */
  const refuseMcp = async (reply: FastifyReply, err: unknown) => {
    const { McpInputError } = await import('../skills/index.js');
    if (err instanceof McpInputError) return reply.code(400).send({ error: err.message });
    throw err;
  };

  /** A web server added by hand: { name, url, headers?: [{ name, value }] }. It starts off; PUT /api/user-mcp turns it on. */
  app.post('/api/user-mcp/added', async (req, reply) => {
    const body = addedMcpBody(req.body, ['name', 'url', 'headers']);
    if ('error' in body) return reply.code(400).send({ error: body.error });
    try {
      const { addMcpServer } = await import('../skills/index.js');
      return { ok: true, key: addMcpServer(body.input) };
    } catch (err) {
      return refuseMcp(reply, err);
    }
  });

  /** Edits one: { key, name?, url?, headers? }. A header sent back masked keeps its saved value. */
  app.patch('/api/user-mcp/added', async (req, reply) => {
    const body = addedMcpBody(req.body, ['key', 'name', 'url', 'headers']);
    if ('error' in body) return reply.code(400).send({ error: body.error });
    const { key, ...input } = body.input;
    if (!key) return reply.code(400).send({ error: 'key is required.' });
    try {
      const { updateMcpServer } = await import('../skills/index.js');
      return { ok: true, key: updateMcpServer(key, input) };
    } catch (err) {
      return refuseMcp(reply, err);
    }
  });

  app.delete('/api/user-mcp/added', async (req, reply) => {
    const key = (req.query as { key?: string } | undefined)?.key;
    if (!key) return reply.code(400).send({ error: 'key is required.' });
    try {
      const { removeMcpServer } = await import('../skills/index.js');
      removeMcpServer(key);
      return { ok: true };
    } catch (err) {
      return refuseMcp(reply, err);
    }
  });

  /* ---------- Toolkit usage: counted on this Mac, never uploaded ---------- */

  app.get('/api/toolkit/usage', async () => {
    const usage: ToolkitUsageInfo[] = repos.listToolkitUsage(TOOLKIT_USAGE_DAYS);
    return { days: TOOLKIT_USAGE_DAYS, usage };
  });

  /* ---------- repo agents ---------- */

  /** A repo in the library, by name, for its agents. */
  const libraryCheckout = async (repo: string) => {
    const { loadSkillsState } = await import('../skills/index.js');
    const library = loadSkillsState().libraryRepos ?? [];
    const found = (await listRepos(cfg)).find((r) => r.name === repo && library.includes(r.path));
    if (!found) throw new HireError(`${repo} is not in the library. Add it with + Add repo.`);
    return { name: found.name, path: found.path };
  };

  app.get<{ Params: { repo: string } }>('/api/repo-agents/:repo', async (req, reply) => {
    try {
      const { listRepoAgents, repoAgentsOutOfDate } = await import('../skills/index.js');
      const checkout = await libraryCheckout(req.params.repo);
      const info: RepoAgentsInfo = { ...listRepoAgents(checkout), outOfDate: repoAgentsOutOfDate(checkout) };
      return info;
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.put<{ Params: { repo: string; id: string } }>('/api/repo-agents/:repo/:id/hidden', async (req, reply) => {
    const { hidden } = (req.body ?? {}) as { hidden?: unknown };
    if (typeof hidden !== 'boolean') return reply.code(400).send({ error: 'hidden must be true or false.' });
    const { setRepoAgentHidden } = await import('../skills/index.js');
    setRepoAgentHidden(req.params.repo, req.params.id, hidden);
    bus.emit({ type: 'snapshot', snapshot: snapshot() });
    return { ok: true };
  });

  app.post<{ Params: { repo: string; id: string } }>('/api/repo-agents/:repo/:id/copy', async (req, reply) => {
    try {
      const { findRepoPersona, personaFromRepoAgent } = await import('../skills/index.js');
      const found = findRepoPersona(repoPersonaId(req.params.repo, req.params.id), cfg.agents, agents.modelMenu);
      if (!found) return reply.code(404).send({ error: 'That agent is not in the repo any more. Press Sync to read it again.' });
      const copy = personaFromRepoAgent(found, cfg.personas);
      cfg.personas = checkPersonas([...cfg.personas, copy], agents.modelMenu.efforts);
      saveConfigValue('personas', cfg.personas);
      (await import('../skills/index.js')).writeGeneralAgents(cfg.personas);
      bus.emit({ type: 'snapshot', snapshot: snapshot() });
      return { persona: cfg.personas.at(-1)! };
    } catch (err) {
      return fail(reply, err);
    }
  });

  /* ---------- general agents: the personas, in each tool's agents folder ---------- */

  app.get('/api/general-agents', async () => {
    const { listGeneralAgents } = await import('../skills/index.js');
    return { agents: listGeneralAgents(cfg.personas) };
  });

  app.put<{ Params: { id: string; tool: string } }>('/api/general-agents/:id/tools/:tool', async (req, reply) => {
    const { on } = (req.body ?? {}) as { on?: unknown };
    if (typeof on !== 'boolean') return reply.code(400).send({ error: 'on must be true or false.' });
    if (!['claude', 'cursor', 'codex', 'copilot'].includes(req.params.tool)) return reply.code(400).send({ error: 'Unknown tool.' });
    if (!cfg.personas.some((p) => p.id === req.params.id)) return reply.code(404).send({ error: 'That agent is gone.' });
    const { listGeneralAgents, setGeneralAgentTool } = await import('../skills/index.js');
    setGeneralAgentTool(cfg.personas, req.params.id, req.params.tool, on);
    return { agents: listGeneralAgents(cfg.personas) };
  });

  app.get<{ Params: { id: string } }>('/api/skills/:id', async (req, reply) => {
    const { getSkill, getRepoSkill, listCommittedRepoSkills, parseFrontmatter } = await import('../skills/index.js');
    const repo = (req.query as { repo?: string } | undefined)?.repo;
    // With a repo, only that repo's skill: its library one, else the one committed in the checkout.
    let skill = repo ? getRepoSkill(req.params.id, repo) : getSkill(req.params.id);
    if (!skill && repo) {
      const checkout = (await listRepos(cfg)).find((r) => r.name === repo);
      skill = checkout ? (listCommittedRepoSkills(checkout).find((s) => s.id === req.params.id) ?? null) : null;
    }
    if (!skill) return reply.code(404).send({ error: 'Skill not found.' });
    return {
      id: skill.id,
      name: skill.name,
      description: skill.description,
      scope: skill.scope,
      repo: skill.repo,
      content: skill.content,
      body: parseFrontmatter(skill.content).body,
      files: skill.files,
      fromRepo: skill.fromRepo,
      required: skill.required,
      onlyWhenAsked: skill.onlyWhenAsked,
      modifiedAt: skill.modifiedAt,
    };
  });

  app.post('/api/skills', async (req, reply) => {
    const { id, name, description, scope, repo, instructions } = (req.body ?? {}) as {
      id?: string;
      name?: string;
      description?: string;
      scope?: string;
      repo?: string;
      instructions?: string;
    };
    const problem = skillNameProblem(id ?? '');
    if (problem) return reply.code(400).send({ error: problem });
    if (scope !== 'global' && scope !== 'repo') return reply.code(400).send({ error: 'scope must be global or repo.' });
    if (scope === 'repo' && !repo) return reply.code(400).send({ error: 'repo is required for repo-scoped skills.' });

    try {
      const { createSkill, skillNameTaken, linkForAllTools } = await import('../skills/index.js');
      const taken = skillNameTaken(id!, scope === 'repo' ? await skillCheckout(repo) : undefined);
      if (taken) return reply.code(400).send({ error: `${taken} Pick another name.` });
      const skill = createSkill(id!, name || id!, description || '', scope, scope === 'repo' ? repo! : null, instructions);
      linkForAllTools(skill, await allCheckouts());
      return { skill };
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
  });

  /** Why a skills import's link and place will not do, or null: a link, and General skills or a repo, by its path. */
  const importProblem = (url: unknown, scope: unknown, repoPath: unknown): string | null => {
    if (typeof url !== 'string' || !url.trim()) return 'url is required.';
    if (scope !== 'global' && scope !== 'repo') return 'scope must be global or repo.';
    if (scope === 'repo' && (typeof repoPath !== 'string' || !repoPath)) return 'repoPath is required for repo-scoped skills.';
    return null;
  };

  /**
   * The checkout a repo import goes into, by path. The library keeps a repo's
   * skills by its name, so a repo sharing its name with another is refused:
   * importing into one would change the other's skills too.
   */
  const importCheckout = async (repoPath: string) => {
    const repos = await listRepos(cfg);
    const found = repos.find((r) => r.path === repoPath);
    if (!found) throw new Error(`Add ${repoPath} to the office to import skills into it.`);
    if (repos.some((r) => r.name === found.name && r.path !== found.path)) {
      throw new Error(`Another repo in the office is also called ${found.name}, and the library keeps a repo's skills by its name, so they would share them. Rename one of the folders to import into it.`);
    }
    return withWorktrees(found);
  };

  app.post('/api/skills/import/scan', async (req, reply) => {
    const { url, scope, repoPath } = (req.body ?? {}) as { url?: unknown; scope?: unknown; repoPath?: unknown };
    const problem = importProblem(url, scope, repoPath);
    if (problem) return reply.code(400).send({ error: problem });
    try {
      const { scanSkillLink } = await import('../skills/index.js');
      const scan: SkillImportScan = await scanSkillLink(url as string, scope === 'repo' ? await importCheckout(repoPath as string) : undefined);
      return scan;
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post('/api/skills/import', async (req, reply) => {
    const { url, scope, repoPath, skills } = (req.body ?? {}) as { url?: unknown; scope?: unknown; repoPath?: unknown; skills?: unknown };
    const problem = importProblem(url, scope, repoPath)
      ?? (Array.isArray(skills) && skills.length && skills.every((s) => typeof s === 'string') ? null : 'skills must list the skills to import.');
    if (problem) return reply.code(400).send({ error: problem });
    try {
      const { importSkillLink } = await import('../skills/index.js');
      const checkout = scope === 'repo' ? await importCheckout(repoPath as string) : undefined;
      // A repo's skills link into that checkout alone, not another of the same name.
      const result: SkillImportResult = await importSkillLink(url as string, skills as string[], checkout, checkout ? [checkout] : await allCheckouts());
      return result;
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.put<{ Params: { id: string } }>('/api/skills/:id', async (req, reply) => {
    const { name, description, content, scope, repo } = (req.body ?? {}) as {
      name?: string;
      description?: string;
      content?: string;
      scope?: string;
      repo?: string;
    };
    if (scope !== 'global' && scope !== 'repo') return reply.code(400).send({ error: 'scope must be global or repo.' });

    try {
      const { updateSkill } = await import('../skills/index.js');
      const skill = updateSkill(req.params.id, scope, scope === 'repo' ? repo || null : null, { name, description, content });
      return { skill };
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
  });

  app.delete<{ Params: { id: string } }>('/api/skills/:id', async (req, reply) => {
    const { scope, repo } = (req.query as { scope?: string; repo?: string }) || {};
    if (scope !== 'global' && scope !== 'repo') return reply.code(400).send({ error: 'scope query param must be global or repo.' });

    try {
      const { deleteSkill, getSkill, getRepoSkill, unlinkSkillEverywhere } = await import('../skills/index.js');
      const skill = scope === 'repo' ? (repo ? getRepoSkill(req.params.id, repo) : null) : getSkill(req.params.id);
      if (skill) {
        if (scope === 'repo') {
          const checkout = (await listRepos(cfg)).find((r) => r.name === repo);
          unlinkSkillEverywhere(skill, checkout ? await withWorktrees(checkout) : undefined);
        } else {
          unlinkSkillEverywhere(skill, undefined, await allCheckouts());
        }
      }
      deleteSkill(req.params.id, scope, scope === 'repo' ? repo || null : null);
      repos.deleteToolkitUsage('skill', skillMatrixKey({ id: req.params.id, scope, repo: scope === 'repo' ? repo || null : null }));
      return { ok: true };
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
  });

  for (const on of [true, false]) {
    app.route<{ Params: { id: string; tool: string } }>({
      method: on ? 'POST' : 'DELETE',
      url: '/api/skills/:id/link/:tool',
      handler: async (req, reply) => {
        const { id, tool } = req.params;
        const repo = (req.query as { repo?: string } | undefined)?.repo;
        try {
          const { setSkillLinked } = await import('../skills/index.js');
          const result = repo
            ? setSkillLinked(id, tool, on, await skillCheckout(repo))
            : setSkillLinked(id, tool, on, undefined, tool === 'claude' ? await allCheckouts() : []);
          if (!result.success) return reply.code(400).send({ error: result.error });
          return { ok: true };
        } catch (err) {
          return reply.code(400).send({ error: (err as Error).message });
        }
      },
    });
  }

  app.post<{ Params: { tool: string; name: string } }>('/api/skills/adopt/:tool/:name', async (req, reply) => {
    const { tool, name } = req.params;
    const { scope, repo } = (req.body ?? {}) as { scope?: string; repo?: string };
    if (scope !== 'global' && scope !== 'repo') return reply.code(400).send({ error: 'scope must be global or repo.' });

    try {
      const { discoverToolSkills, adoptSkill, linkForAllTools, TOOL_PATHS } = await import('../skills/index.js');
      const toolConfig = TOOL_PATHS[tool];
      if (!toolConfig) return reply.code(400).send({ error: 'Unknown tool.' });

      const discovered = discoverToolSkills(toolConfig).find((d) => d.id === name);
      if (!discovered) return reply.code(404).send({ error: 'Skill not found in tool.' });

      const skill = adoptSkill(discovered, scope, scope === 'repo' ? repo || null : null);
      linkForAllTools(skill, await allCheckouts());
      return { skill };
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
  });

  /** Saves an edit to a library skill: its name (moving its links), description and instructions. */
  app.post<{ Params: { id: string } }>('/api/skills/:id/edit', async (req, reply) => {
    const { repo, id, description, instructions } = (req.body ?? {}) as {
      repo?: string;
      id?: string;
      description?: string;
      instructions?: string;
    };
    const problem = skillNameProblem(id ?? '') ?? (description?.trim() ? null : 'Say what the skill does and when to use it.');
    if (problem) return reply.code(400).send({ error: problem });

    try {
      const { getSkill, getRepoSkill, renameSkill, editSkillText } = await import('../skills/index.js');
      const skill = repo ? getRepoSkill(req.params.id, repo) : getSkill(req.params.id);
      if (!skill || skill.fromRepo) return reply.code(404).send({ error: 'Skill not found in the library.' });
      const checkout = repo ? (await listRepos(cfg)).find((r) => r.name === repo) : undefined;
      const renamed = repo
        ? renameSkill(skill, id!, checkout ? await withWorktrees(checkout) : undefined)
        : renameSkill(skill, id!, undefined, await allCheckouts());
      editSkillText(renamed, description!, instructions ?? '');
      return { skill: { id: renamed.id } };
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
  });

  app.put<{ Params: { id: string } }>('/api/skills/:id/settings', async (req, reply) => {
    const { required, onlyWhenAsked, repo } = (req.body ?? {}) as {
      required?: boolean;
      onlyWhenAsked?: boolean;
      repo?: string;
    };

    try {
      const { setSkillRequired, setSkillOnlyWhenAsked, setInvocationPolicy, getSkill, getRepoSkill } = await import('../skills/index.js');
      // Without one in the library, it is a skill committed in the repo, whose SKILL.md is the repo's.
      const library = repo ? getRepoSkill(req.params.id, repo) : getSkill(req.params.id);
      if (onlyWhenAsked !== undefined && !library) {
        return reply.code(400).send({
          error: 'This skill is committed in the repo, so whether agents pick it up on their own is set in its SKILL.md there.',
        });
      }
      if (required !== undefined) setSkillRequired(req.params.id, required, repo || null);
      if (onlyWhenAsked !== undefined && library) {
        setSkillOnlyWhenAsked(req.params.id, onlyWhenAsked, repo || null);
        setInvocationPolicy(library.path, onlyWhenAsked);
      }
      const skill = repo ? getRepoSkill(req.params.id, repo) : getSkill(req.params.id);
      return { skill };
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
  });

  app.get('/api/skills/health', async () => {
    const { checkSkillsHealth } = await import('../skills/index.js');
    const health = checkSkillsHealth();
    return {
      brokenLinks: health.brokenLinks.map((b) => ({ skillId: b.skillId, toolId: b.toolId })),
      conflicts: health.conflicts.map((c) => ({ skillId: c.skillId, toolId: c.toolId })),
      invalidFrontmatter: health.invalidFrontmatter.map((i) => ({ skillId: i.skillId, error: i.error })),
      missingTools: health.missingTools,
    };
  });

  app.post<{ Params: { skillId: string; toolId: string } }>('/api/skills/health/fix-link/:skillId/:toolId', async (req, reply) => {
    try {
      const { fixBrokenLink } = await import('../skills/index.js');
      const result = fixBrokenLink(req.params.skillId, req.params.toolId);
      if (!result.success) return reply.code(400).send({ error: result.error });
      return { ok: true };
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
  });

  app.post<{ Params: { skillId: string; toolId: string } }>('/api/skills/health/fix-conflict/:skillId/:toolId', async (req, reply) => {
    const { action } = (req.body ?? {}) as { action?: string };
    if (action !== 'replace' && action !== 'adopt' && action !== 'rename') {
      return reply.code(400).send({ error: 'action must be replace, adopt, or rename.' });
    }

    try {
      const { fixConflict } = await import('../skills/index.js');
      const result = fixConflict(req.params.skillId, req.params.toolId, action);
      if (!result.success) return reply.code(400).send({ error: result.error });
      return { ok: true };
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
  });

  /* ---------- Office Memory ---------- */

  /** A repo as the Memory tab names it: a path, or the global repo, which is no path. */
  const memoryRepoPath = (repo: string): string => (repo === GLOBAL_REPO ? repo : expandPath(repo));

  /** List memories for a repo. */
  app.get('/api/memories', async (req, reply) => {
    const { repo } = req.query as { repo?: string };
    if (!repo) return reply.code(400).send({ error: 'repo is required.' });
    const repoPath = memoryRepoPath(repo);
    return { memories: repos.memory.listForRepo(repoPath) };
  });

  /** Save a new memory (user-triggered). */
  app.post('/api/memories', async (req, reply) => {
    const { repo, lesson, kind, files } = (req.body ?? {}) as {
      repo?: string;
      lesson?: string;
      kind?: string;
      files?: string[];
    };
    if (!repo) return reply.code(400).send({ error: 'repo is required.' });
    if (!lesson?.trim()) return reply.code(400).send({ error: 'lesson is required.' });

    const repoPath = memoryRepoPath(repo);
    const validKinds = ['convention', 'gotcha', 'correction', 'review', 'approval'] as const;
    const memoryKind = validKinds.includes(kind as (typeof validKinds)[number])
      ? (kind as (typeof validKinds)[number])
      : 'convention';

    try {
      const memory = await repos.memory.save(repoPath, {
        lesson: lesson.trim(),
        kind: memoryKind,
        files: files ?? [],
      }, 'user');
      return { memory };
    } catch (err) {
      return reply.code(500).send({ error: (err as Error).message });
    }
  });

  /** Update an existing memory. */
  app.put<{ Params: { id: string } }>('/api/memories/:id', async (req, reply) => {
    const id = parseInt(req.params.id, 10);
    if (Number.isNaN(id)) return reply.code(400).send({ error: 'Invalid memory ID.' });

    const { lesson, kind, files } = (req.body ?? {}) as {
      lesson?: string;
      kind?: string;
      files?: string[];
    };
    if (!lesson?.trim()) return reply.code(400).send({ error: 'lesson is required.' });

    const validKinds = ['convention', 'gotcha', 'correction', 'review', 'approval'] as const;
    const memoryKind = validKinds.includes(kind as (typeof validKinds)[number])
      ? (kind as (typeof validKinds)[number])
      : undefined;

    try {
      const memory = await repos.memory.update(id, {
        lesson: lesson.trim(),
        kind: memoryKind,
        files,
      });
      if (!memory) return reply.code(404).send({ error: 'Memory not found.' });
      return { memory };
    } catch (err) {
      return reply.code(500).send({ error: (err as Error).message });
    }
  });

  /** Delete a memory. */
  app.delete<{ Params: { id: string } }>('/api/memories/:id', async (req, reply) => {
    const id = parseInt(req.params.id, 10);
    if (Number.isNaN(id)) return reply.code(400).send({ error: 'Invalid memory ID.' });

    try {
      repos.memory.delete(id);
      return { ok: true };
    } catch (err) {
      return reply.code(500).send({ error: (err as Error).message });
    }
  });

  /** Whether a repo can be studied for lessons from its past PRs: on GitHub, readable here, and how many lessons it has. */
  app.get('/api/memories/study', async (req, reply) => {
    const { repo } = req.query as { repo?: string };
    if (!repo) return reply.code(400).send({ error: 'Say which repo.' });
    return agents.prStudyStatus(repo);
  });

  /** Hires a worker to learn lessons from a repo's last merged PRs. */
  app.post('/api/memories/study', async (req, reply) => {
    const { repo } = (req.body ?? {}) as { repo?: unknown };
    if (typeof repo !== 'string' || !repo.trim()) return reply.code(400).send({ error: 'Say which repo to study.' });
    try {
      return { agent: await agents.studyPastReviews(repo) };
    } catch (err) {
      return fail(reply, err);
    }
  });

  /** Mark the memories the user has just been shown as seen. */
  app.post('/api/memories/seen', async (req, reply) => {
    const { ids } = (req.body ?? {}) as { ids?: unknown };
    if (!Array.isArray(ids) || !ids.every((id) => Number.isInteger(id))) {
      return reply.code(400).send({ error: 'ids must be a list of memory IDs.' });
    }

    try {
      repos.memory.markSeenMany(ids as number[]);
      return { ok: true };
    } catch (err) {
      return reply.code(500).send({ error: (err as Error).message });
    }
  });

  /** Mark a memory as seen by the user. */
  app.post<{ Params: { id: string } }>('/api/memories/:id/seen', async (req, reply) => {
    const id = parseInt(req.params.id, 10);
    if (Number.isNaN(id)) return reply.code(400).send({ error: 'Invalid memory ID.' });

    try {
      repos.memory.markSeen(id);
      return { ok: true };
    } catch (err) {
      return reply.code(500).send({ error: (err as Error).message });
    }
  });

  /** Search memories. */
  app.get('/api/memories/search', async (req, reply) => {
    const { repo, query, files } = req.query as { repo?: string; query?: string; files?: string };
    if (!repo) return reply.code(400).send({ error: 'repo is required.' });
    if (!query) return reply.code(400).send({ error: 'query is required.' });

    const repoPath = memoryRepoPath(repo);
    const fileList = files ? files.split(',').map((f) => f.trim()).filter(Boolean) : [];

    try {
      // The tab keeps a repo's lessons apart from the global ones, so its search does too.
      const matches = await repos.memory.search(repoPath, query, 15, fileList, undefined, false);
      return { matches };
    } catch (err) {
      return reply.code(500).send({ error: (err as Error).message });
    }
  });

  /** Export memories as Markdown. */
  app.get('/api/memories/export', async (req, reply) => {
    const { repo } = req.query as { repo?: string };
    if (!repo) return reply.code(400).send({ error: 'repo is required.' });

    const repoPath = memoryRepoPath(repo);
    const markdown = repos.memory.exportMarkdown(repoPath);
    const name = repo === GLOBAL_REPO ? 'global' : encodeURIComponent(repo);
    return reply
      .header('Content-Type', 'text/markdown')
      .header('Content-Disposition', `attachment; filename="${name}-memories.md"`)
      .send(markdown);
  });

  /* ---------- the built web app ---------- */

  if (existsSync(UI_DIST)) {
    await app.register(fastifyStatic, { root: UI_DIST, index: false });

    // Serving the page is what hands the browser its token, so it only
    // happens over loopback and only for the app's own HTML.
    const sendIndex = async (_req: FastifyRequest, reply: FastifyReply) => {
      void reply.header(
        'set-cookie',
        `${SESSION_COOKIE}=${token}; Path=/; SameSite=Strict; HttpOnly; Max-Age=31536000`,
      );
      return reply.sendFile('index.html');
    };
    app.get('/', sendIndex);
    app.setNotFoundHandler(async (req, reply) => {
      if (req.url.startsWith('/api/')) return reply.code(404).send({ error: 'Not found' });
      return sendIndex(req, reply);
    });
  } else {
    app.get('/', async (_req, reply) =>
      reply
        .type('text/plain')
        .send('The web app is not built. Run `npm run dev` for the dev server, or `npm run build` first.'),
    );
  }

  attachWebSocket(app, { bus, token, snapshot, onConnect: deps.onClientConnected });
  attachTerminalSocket(app, { token, terminals });

  // Loopback only: nothing off this machine can reach the office.
  await app.listen({ port: cfg.port, host: '127.0.0.1' });
  return app;
}

/** No agent has been checked yet: none is ready. */
function uncheckedRunners(): Record<RunnerChoice, RunnerHealth> {
  return Object.fromEntries(RUNNER_CHOICES.map((id) => [id, { status: 'checking', error: null, version: null }])) as Record<RunnerChoice, RunnerHealth>;
}

/** A path under the home folder written from `~`, as the library shows it. */
function homeRelative(path: string): string {
  const home = homedir();
  return path === home || path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
}

/** A tracker's id as a tracking source; anything else is none. */
function trackingSource(id: string): TrackingSource {
  return id === 'jira' || id === 'linear' || id === 'github' ? id : 'none';
}

function callbackPage(message: string): string {
  const safe = message.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] ?? c);
  return `<!doctype html><meta charset="utf-8"><title>The Agent Office</title><body style="font:16px system-ui;padding:3rem;max-width:34rem"><p>${safe}</p>`;
}

function isQuestionAnswers(value: unknown): value is QuestionAnswers {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  return Object.values(value).every((a: { picks?: unknown; other?: unknown } | null) =>
    !!a &&
    Array.isArray(a.picks) &&
    a.picks.every((p) => typeof p === 'string') &&
    (a.other === undefined || typeof a.other === 'string'),
  );
}

/** owner/repo for a checkout: the GitHub Issues mapping first, then its origin. */
async function automationRepoName(cfg: Config, path: string): Promise<string | null> {
  const mapped = cfg.github.repos.find((r) => r.repo && expandPath(r.repo.path) === path)?.key.trim();
  return mapped ? mapped.toLowerCase() : githubRepoOf(path);
}

/** Whether a worktree for a GitHub issue is on disk already, by the owner-repo-number its folder and branch are named for. */
async function worktreeFor(ticketKey: string, repoPath: string): Promise<boolean> {
  const m = /^github:([^/]+)\/([^#]+)#(\d+)$/.exec(ticketKey);
  if (!m) return false;
  const slug = `${m[1]}-${m[2]}-${m[3]}`.toLowerCase();
  const named = (s: string | null) => !!s && new RegExp(`(^|[/-])${slug.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(-|$)`).test(s.toLowerCase());
  const trees = await listWorktrees(repoPath).catch(() => []);
  return trees.some((t) => !t.isMain && (named(t.branch) || named(t.path.split('/').pop() ?? null)));
}

/** A Settings change to a repo's automation, checked; a string says what is wrong. */
function automationPatch(body: Record<string, unknown>): Partial<RepoAutomation> | string {
  const patch: Partial<RepoAutomation> = {};
  for (const key of ['qa', 'autoDev', 'autoMerge', 'paused', 'stopped', 'review'] as const) {
    if (body[key] === undefined) continue;
    if (typeof body[key] !== 'boolean') return `${key} must be true or false.`;
    patch[key] = body[key];
  }
  if (body.readyLabel !== undefined) {
    if (typeof body.readyLabel !== 'string' || !body.readyLabel.trim()) return 'readyLabel must be a label name.';
    patch.readyLabel = body.readyLabel.trim();
  }
  for (const key of ['qaCommand', 'proposedQaCommand'] as const) {
    if (body[key] === undefined) continue;
    if (body[key] !== null && typeof body[key] !== 'string') return `${key} must be a command or null.`;
    patch[key] = typeof body[key] === 'string' && body[key].trim() ? body[key].trim() : null;
  }
  for (const key of ['maxFixAttempts', 'maxOpenPrs'] as const) {
    if (body[key] === undefined) continue;
    if (!Number.isInteger(body[key]) || (body[key] as number) < 0 || (body[key] as number) > 20) return `${key} must be a whole number from 0 to 20.`;
    patch[key] = body[key] as number;
  }
  if (body.coverageCadence !== undefined) {
    if (!COVERAGE_CADENCES.includes(body.coverageCadence as CoverageCadence)) return `coverageCadence must be one of ${COVERAGE_CADENCES.join(', ')}.`;
    patch.coverageCadence = body.coverageCadence as CoverageCadence;
  }
  if (body.reviewSkill !== undefined) {
    if (body.reviewSkill !== null && (typeof body.reviewSkill !== 'string' || !body.reviewSkill.trim())) return 'reviewSkill must be a skill id or null.';
    patch.reviewSkill = body.reviewSkill === null ? null : body.reviewSkill.trim();
  }
  return patch;
}
