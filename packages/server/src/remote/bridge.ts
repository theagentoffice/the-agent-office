/**
 * Remote bridge: connects the phone remote control (remote/mobile) to the
 * AgentManager. Answers the phone's requests for the workers and their
 * threads, routes what it sends, and tells it when a worker changed.
 *
 * Approvals are first answer wins: whichever of the Mac and the phone
 * answers first is the answer, and the other is told it was already given.
 */

import type { Agent, AgentStatus, AttachmentUpload, FeedbackDraft, Health, HelperMode, HireRequest, ModelMenu, PermissionLevel, Persona, QuestionAnswers, QuestionRequest, RepoChoice, RunnerChoice, PickedSource, RunnerSetup, ServerEvent, SourceId, Space, SpaceHire, Ticket, WorkersSort } from '../protocol.js';
import { CLAUDE_MODEL_MENU, PERMISSION_LEVELS, boardSource, cardLine, canWatchPr, concreteSetup, connectedSources, displayKey, hireableRunners, isMidTurn, needsYou, newestFirst, NO_EFFORT_MODELS, NO_SOURCE, offersMarkDone, planPick, prWatchLine, reviewActions, runnerLabel, sortWorkers, startingEffort, viewPrUrl } from '../protocol.js';
import type { EventBus } from '../bus.js';
import type { Repositories } from '../db/index.js';
import type { AgentManager } from '../agents/manager.js';
import type { ButtonPress, IncomingMessage } from './channel.js';
import { PhoneError, type MobileAdapter, type PushKind } from './mobile/mobile-adapter.js';
import { goalStatus, hireWorker, matchTickets, messageWorker } from './operator.js';
import { shrinkImage, uploadFile, uploadsDir } from '../uploads.js';

/** A worker as the phone lists it. */
export interface PhoneWorker {
  id: string;
  name: string;
  status: AgentStatus;
  ticket: string;
  title: string;
  /** What it is doing, in plain words. */
  doing: string;
  /** Its row's second line in the Workers list, as the Mac's Classic list has it: its last words while idle, else `doing`. Only in workers.list. */
  line?: string;
  /** It is waiting on the user: a request, a question, or its status says so. */
  needsYou: boolean;
  prUrl: string | null;
  prWatch: { on: boolean; line: string | null } | null;
  /** Fire, as the Mac offers it: whether there is a worktree to keep, and whether deleting it is on offer. Null for Pam, or while being marked done. */
  fire: { worktree: boolean; canDelete: boolean } | null;
  reviewingId: string | null;
  /** The worker it helps, and what for (issue #638); null for everyone but a helper. */
  helpingId: string | null;
  helperMode: HelperMode | null;
  actions: PhoneActions;
  /** The space it sits in; none for Pam, who is in every space. */
  space?: { id: string; name: string };
}

/** A space as the phone's Workers filter shows it. */
export interface PhoneSpace {
  id: string;
  name: string;
  /** No free desk, so the phone does not hire into it. */
  full: boolean;
}

/** A space as the phone's hire form offers it, with the agent and repo last used there; the phone has no ticket filters. */
export interface PhoneHireSpace extends PhoneSpace {
  hire: Pick<SpaceHire, 'runner' | 'repo' | 'extraRepos'>;
}

export interface PhoneActions {
  ticketUrl: string | null;
  newChat: boolean;
  /** Whether a turn is running, and so whether there is anything to stop, as on the Mac. */
  stop: boolean;
  /** Whether the worker hit an error a Retry can pick back up from, as on the Mac. */
  retry: boolean;
  markDone: boolean;
  prUrl: string | null;
  requestReview: boolean;
  /** Its review stopped before its PR (ASK-284), so Request review shows under the last message too, as on the Mac. */
  reviewAgain: boolean;
  /** Open the PR under the last message, for that same work. */
  openPr: boolean;
}

export interface PhoneOffice {
  tickets: readonly Pick<Ticket, 'key' | 'url'>[];
  agents: readonly Agent[];
  reviewEnabled: boolean;
  spaces: readonly Pick<Space, 'id' | 'name'>[];
}

/** What a worker is waiting on the user for, as a card in its thread. */
export type PhoneDecision =
  | { kind: 'permission'; requestId: string; title: string; detail: string | null; sessionLabel?: string }
  | { kind: 'question'; requestId: string; title: string; questions: QuestionRequest['questions'] }
  | { kind: 'plan'; title: string; plan: string; baseBranch: string | null; setup?: PlanSetup; permission?: PlanPermission };

/** The start-work box's permission levels, the one it starts picked on, and the one the plan recommends. */
export interface PlanPermission {
  levels: Array<{ value: PermissionLevel; label: string; hint: string }>;
  picked: PermissionLevel;
  recommended: PermissionLevel | null;
}

/** The start-work box's models and efforts, the ones it starts picked on, and what the plan recommends; missing while the agent offers no models. */
export interface PlanSetup {
  models: Array<{ value: string; label: string }>;
  efforts: Array<{ value: string; label: string }>;
  picked: RunnerSetup;
  recommended: RunnerSetup | null;
  /** Models with no effort, for which the box offers none. */
  noEffort: string[];
}

/** A message in a worker's thread: theirs, or the user's. */
export interface PhoneMessage {
  id: number;
  role: 'agent' | 'you';
  text: string;
  at: string;
  images?: PhoneImage[];
  /** Files that are not pictures, by name, as the Mac shows them on a message. */
  files?: PhoneFile[];
  /** Pam's feedback draft, drawn as a card that opens it on GitHub. */
  feedback?: FeedbackDraft;
}

export interface PhoneFile {
  name: string;
  mimeType: string;
  size: number;
}

export interface PhoneImage {
  file: string;
  name: string;
  mimeType: string;
  size: number;
}

const THREAD_DEFAULT = 50;
const THREAD_MAX = 100;
const THREAD_BYTES = 300 * 1024;
const IMAGE_BYTES = 220 * 1024;
const TOO_LONG = 'This message is too long to show on the phone. Read it on your Mac.';
/** Changes to one worker within this long reach the phone as one. */
const CHANGE_DEBOUNCE_MS = 400;

type Office = Pick<
  AgentManager,
  'listAgents' | 'queueView' | 'resolveWorker' | 'sendMessage' | 'answerPermission' | 'answerQuestion' | 'hire' | 'setPrWatch' | 'fire' | 'startWork' | 'declineWork' | 'markDone' | 'newConversation' | 'requestReview' | 'openPr' | 'stop' | 'resume' | 'limits' | 'listSpaces' | 'spaceFull' | 'createSpace' | 'viewedSpace' | 'updateSpace' | 'pamOpened' | 'goalStatus'
>;

/** A board ticket as the phone lists it. */
export interface PhoneTicket {
  key: string;
  ticket: string;
  source: Ticket['source'];
  summary: string;
  status: string | null;
  url: string | null;
  /** The repo it is worked in, when the office knows. */
  repo: string | null;
  /** Who is already on it. */
  worker: string | null;
}

/** A coding agent the hire form offers, with its models and efforts and the ones a new hire starts on, as the Mac's hire card shows them. */
export interface PhoneRunner {
  id: RunnerChoice;
  name: string;
  isDefault: boolean;
  models: Array<{ value: string; label: string }>;
  efforts: Array<{ value: string; label: string }>;
  /** Missing only while the agent has none; may be one `models` or `efforts` does not list, set in Settings or config.json. */
  model?: string;
  effort?: string;
}

/** Tickets the phone lists at once; a search narrows the rest. */
const TICKETS_SHOWN = 50;

export interface RemoteBridgeOptions {
  /** The repos the hire form offers. */
  repos: () => Promise<RepoChoice[]>;
  /** The personas the hire form offers. */
  personas: () => Persona[];
  health: () => Pick<Health, 'factory' | 'tracker' | 'trackers' | 'runners'>;
  /** The agents turned on in Settings. */
  enabledRunners: () => RunnerChoice[];
  /** The default agent for new hires. */
  defaultRunner: () => RunnerChoice;
  /** The permission level new hires start on, from Settings. */
  defaultPermission: () => PermissionLevel;
  /** Auto mode in Settings, which overrides every permission level, so the phone offers none. */
  autoApprove: () => boolean;
  /** The model and effort picked for an agent in Settings, or its built-in ones. */
  runnerDefault: (id: RunnerChoice) => RunnerSetup;
  /** The Workers list's order, picked on the Mac. */
  workersSort: () => WorkersSort;
  /** When Stepping away was turned on, or null while it is off. */
  steppingAway: () => string | null;
  /** Turns Stepping away on or off, and returns when it was turned on, or null. */
  setSteppingAway: (on: boolean) => string | null;
}

function phoneHire(hire: SpaceHire | undefined): PhoneHireSpace['hire'] {
  const { runner, repo, extraRepos } = hire ?? {};
  return {
    ...(runner ? { runner } : {}),
    ...(repo ? { repo } : {}),
    ...(repo && extraRepos?.length ? { extraRepos } : {}),
  };
}

export function phoneWorker(agent: Agent, office: PhoneOffice): PhoneWorker {
  const space = agent.builtInPam ? undefined : office.spaces.find((s) => s.id === agent.spaceId);
  return {
    id: agent.id,
    name: agent.name,
    status: agent.status,
    ticket: displayKey(agent.ticketKey),
    title: agent.ticketSummary,
    doing: agent.bubblePlain ?? agent.bubble,
    needsYou: needsYou(agent),
    prUrl: agent.prUrl,
    prWatch: canWatchPr(agent) ? { on: !!agent.prWatch?.on, line: prWatchLine(agent, Date.now()) } : null,
    fire: agent.builtInPam || agent.closing ? null : fireOffer(agent),
    reviewingId: agent.reviewingId ?? null,
    helpingId: agent.helpingId ?? null,
    helperMode: agent.helperMode ?? null,
    actions: phoneActions(agent, office),
    ...(space ? { space: { id: space.id, name: space.name } } : {}),
  };
}

export function phoneActions(agent: Agent, office: PhoneOffice): PhoneActions {
  const open = !agent.closing;
  const review = reviewActions(agent, office.agents, office.reviewEnabled);
  return {
    ticketUrl: office.tickets.find((t) => t.key === agent.ticketKey)?.url ?? null,
    newChat: open,
    stop: open && (isMidTurn(agent.status) || !!agent.pendingPermission || !!agent.pendingQuestion),
    retry: open && agent.status === 'error',
    markDone: open && offersMarkDone(agent),
    prUrl: viewPrUrl(agent),
    requestReview: open && review.canRequest,
    reviewAgain: open && review.canRequest && review.canOpenPr,
    openPr: open && review.canOpenPr,
  };
}

/**
 * An adopted worktree was never the office's to delete, so it does not get
 * the offer, as on the Mac. Nor does a helper's: the office decides what
 * happens to it, so firing a helper is the one choice.
 */
function fireOffer(agent: Agent): { worktree: boolean; canDelete: boolean } {
  const worktree = !!agent.repoPath && !!agent.branch && !agent.helpingId;
  return { worktree, canDelete: worktree && !agent.adopted };
}

/** An agent's models and efforts: its own once a check has asked it; Claude Code and Cursor have Claude's before that, Copilot and Codex none. */
function runnerMenu(id: RunnerChoice, runners: Health['runners']): ModelMenu | null {
  return runners[id]?.modelMenu ?? (id === 'claude' || id === 'acp' ? CLAUDE_MODEL_MENU : null);
}

const picks = (choices: ModelMenu['models']) => choices.flatMap((c) => (c.value ? [{ value: c.value, label: c.label }] : []));

/** The models and efforts the start-work box offers on the worker's own agent, as the Mac's does. */
function planSetup(agent: Agent, runners: Health['runners']): PlanSetup | undefined {
  const menu = runnerMenu(agent.runnerMode === 'print' ? 'acp' : agent.runnerMode, runners) ?? agent.modelMenu;
  const models = menu ? picks(menu.models) : [];
  if (!menu || !models.length) return undefined;
  const { model, effort } = planPick(agent, menu);
  const recommended = agent.workSetup?.model ? { model: agent.workSetup.model, effort: agent.workSetup.effort } : null;
  return { models, efforts: picks(menu.efforts), picked: { model, effort }, recommended, noEffort: [...NO_EFFORT_MODELS] };
}

/**
 * The card for whatever the worker is waiting on, a request before a question
 * before a plan, as the Mac shows them. A plan offers no permission level while
 * auto mode overrides them all.
 */
export function phoneDecision(agent: Agent, runners: Health['runners'], autoApprove: boolean): PhoneDecision | null {
  const permission = agent.pendingPermission;
  if (permission) {
    // The plain words lead; the exact command follows when they differ.
    const title = permission.plain ?? permission.title;
    const detail = permission.plain ? permission.title : permission.detail;
    const sessionLabel = permission.sessionRule?.label;
    return { kind: 'permission', requestId: permission.id, title, detail, ...(sessionLabel ? { sessionLabel } : {}) };
  }
  const question = agent.pendingQuestion;
  if (question) return { kind: 'question', requestId: question.id, title: question.title, questions: question.questions };
  if (agent.workPlan && !agent.builtInPam) {
    const setup = planSetup(agent, runners);
    const permission: PlanPermission = {
      levels: PERMISSION_LEVELS.map((p) => ({ ...p })),
      picked: agent.workSetup?.permission ?? agent.permission,
      recommended: agent.workSetup?.permission ?? null,
    };
    return { kind: 'plan', title: `${agent.name} wants to start work`, plan: agent.workPlan, baseBranch: agent.baseBranch, ...(setup ? { setup } : {}), ...(autoApprove ? {} : { permission }) };
  }
  return null;
}

export class RemoteBridge {
  private unsubscribe: (() => void) | null = null;
  private readonly changed = new Map<string, NodeJS.Timeout>();
  private readonly watches = new Map<string, string>();
  /** What each worker is doing as the phone was last told, so a bubble saying the same in other words is not sent again. */
  private readonly doing = new Map<string, string>();
  /** Workers a Retry from the phone is still starting. */
  private readonly retrying = new Set<string>();
  /** The spaces the phone's Workers list was last told of, by id and name. */
  private spacesListed = '';
  /** The Workers list's order as the phone was last told it. */
  private sortListed: WorkersSort | null = null;

  constructor(
    private readonly bus: EventBus,
    private readonly repos: Pick<Repositories, 'listMessages' | 'lastSaidIn' | 'listTickets'>,
    private readonly agents: Office,
    private readonly phone: MobileAdapter,
    private readonly options: RemoteBridgeOptions,
  ) {
    phone.on('onMessage', (msg) => this.handleMessage(msg));
    phone.on('onButtonPress', (press) => this.handleButtonPress(press));
    phone.handle('workers.list', () => {
      const pam = this.agents.listAgents().find((a) => a.builtInPam);
      this.sortListed = this.options.workersSort();
      return {
        workers: this.workers().map((a) => this.listedWorker(a)),
        queue: this.agents.queueView().map((q) => ({ ticket: displayKey(q.ticketKey), summary: q.summary })),
        // `pam` is only her id, for a phone written before she joined the Workers list.
        pam: pam?.id ?? null,
        pamWorker: pam ? this.listedWorker(pam) : null,
        spaces: this.agents.listSpaces().map((s): PhoneSpace => ({ id: s.id, name: s.name, full: this.agents.spaceFull(s.id) })),
        // The phone draws itself in the Mac's Classic style unless told otherwise on it, and keeps whichever it heard
        // with the latest `classicStyleAt`, list or event; an older phone ignores both.
        classicStyle: this.phone.classicStyle.style,
        classicStyleAt: this.phone.classicStyle.at,
      };
    });
    phone.handle('worker.messages', (params) => this.thread(params));
    phone.handle('worker.image', (params) => this.image(params));
    phone.handle('question.answer', (params) => this.answerQuestion(params));
    phone.handle('tickets.list', (params) => this.tickets(params));
    // Where a goal stands (issue #72), as Pam's goal_status reads it; an older phone never asks.
    phone.handle('goals.status', (params) => {
      const status = goalStatus(this.agents, params.id);
      if (!status.ok) throw new PhoneError(status.error);
      return { text: status.text };
    });
    phone.handle('hire.options', async () => ({
      repos: (await this.options.repos()).map((r) => ({ name: r.name, path: r.path, isDefault: r.isDefault })),
      personas: this.options.personas().map((p) => ({ id: p.id, name: p.name, description: p.description ?? null })),
      runners: this.runners(),
      runnersChecking: this.runnersChecking(),
      discuss: true,
      attachments: true,
      // Each space with the agent, model and effort saved there, and the one to start on when Workers shows them all; an older phone ignores both.
      spaces: this.agents.listSpaces().map((s): PhoneHireSpace => ({ id: s.id, name: s.name, full: this.agents.spaceFull(s.id), hire: phoneHire(s.hire) })),
      viewedSpace: this.agents.viewedSpace().id,
      // The levels the Mac's hire card offers, and the one it starts on; an older phone ignores both.
      permissions: PERMISSION_LEVELS.map(({ value, label, hint }) => ({ value, label, hint })),
      permission: this.options.defaultPermission(),
      // While on, the phone hides the Permission picker; an older phone shows it anyway.
      autoApprove: this.options.autoApprove(),
    }));
    phone.handle('worker.hire', (params) => this.hire(params));
    phone.handle('space.hire', (params) => this.saveSpaceHire(params));
    phone.handle('spaces.create', (params) => this.createSpace(params));
    phone.handle('pam.message', (params) => this.tellPam(params));
    phone.handle('worker.prWatch', (params) => this.setPrWatch(params));
    phone.handle('worker.fire', (params) => this.fire(params));
    phone.handle('worker.startWork', (params) => this.startWork(params));
    phone.handle('worker.newChat', (params) => this.newChat(params));
    phone.handle('worker.stop', (params) => this.stopTurn(params));
    phone.handle('worker.retry', (params) => this.retry(params));
    phone.handle('worker.markDone', (params) => this.markDone(params));
    phone.handle('worker.requestReview', (params) => this.requestReview(params));
    phone.handle('worker.openPr', (params) => this.openPr(params));
    // Me's Stepping away switch; a phone that gets no answer from an older Mac hides it.
    phone.handle('steppingAway.get', () => ({ since: this.options.steppingAway() }));
    phone.handle('steppingAway.set', (params) => {
      if (typeof params.on !== 'boolean') throw new PhoneError('Say whether to keep your Mac awake.');
      return { since: this.options.setSteppingAway(params.on) };
    });
  }

  start(): void {
    this.unsubscribe ??= this.bus.subscribe((event) => this.handleBusEvent(event));
  }

  stop(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
    for (const timer of this.changed.values()) clearTimeout(timer);
    this.changed.clear();
  }

  /** Workers on the floor, in the Mac's Workers order; the phone pins Pam above them. */
  private workers(): Agent[] {
    return sortWorkers(this.agents.listAgents().filter((a) => !a.builtInPam), this.options.workersSort());
  }

  private phoneWorker(agent: Agent): PhoneWorker {
    return phoneWorker(agent, { tickets: this.repos.listTickets(), agents: this.agents.listAgents(), reviewEnabled: this.agents.limits.reviewEnabled, spaces: this.agents.listSpaces() });
  }

  /** A worker with the line under their name in the Workers list, worked out as the Mac's Classic list does. */
  private listedWorker(agent: Agent): PhoneWorker {
    const worker = this.phoneWorker(agent);
    return { ...worker, line: cardLine(agent, this.repos.lastSaidIn(agent.conversationId), worker.doing) };
  }

  private worker(id: unknown): Agent {
    const agent = typeof id === 'string' ? this.agents.listAgents().find((a) => a.id === id) : undefined;
    if (!agent) throw new PhoneError('That worker has left the office.');
    return agent;
  }

  /** A worker's latest messages, theirs and the user's, oldest first. */
  private thread(params: Record<string, unknown>): { worker: PhoneWorker; messages: PhoneMessage[]; decision: PhoneDecision | null; suggestions: string[]; attachments: true } {
    const agent = this.worker(params.id);
    if (agent.builtInPam) this.agents.pamOpened();
    const limit = typeof params.limit === 'number' ? Math.min(Math.max(1, Math.floor(params.limit)), THREAD_MAX) : THREAD_DEFAULT;
    const messages = this.repos
      .listMessages(agent.conversationId)
      .filter((m) => m.role === 'agent' || m.role === 'you')
      .slice(-limit)
      .map((m) => {
        const attachments = m.attachments ?? [];
        const images = attachments.filter((a) => a.mimeType.startsWith('image/')).map((a) => ({ file: a.file, name: a.name, mimeType: a.mimeType, size: a.size }));
        const files = attachments.filter((a) => !a.mimeType.startsWith('image/')).map((a) => ({ name: a.name, mimeType: a.mimeType, size: a.size }));
        return { id: m.id, role: m.role as PhoneMessage['role'], text: m.text, at: m.createdAt, ...(images.length ? { images } : {}), ...(files.length ? { files } : {}), ...(m.feedback ? { feedback: m.feedback } : {}) };
      });
    // `attachments` tells the phone this Mac takes files with a message, so an older one hides the paperclip.
    return { worker: this.phoneWorker(agent), messages: newestThatFit(messages, THREAD_BYTES), decision: phoneDecision(agent, this.options.health().runners, this.options.autoApprove()), suggestions: agent.suggestions ?? [], attachments: true };
  }

  private async image(params: Record<string, unknown>): Promise<{ mimeType: string; data: string }> {
    const agent = this.worker(params.id);
    const found = typeof params.file === 'string' ? uploadFile(uploadsDir(agent.id), params.file) : null;
    if (!found?.contentType.startsWith('image/')) throw new PhoneError('That picture is not in this chat.');
    try {
      return { mimeType: 'image/jpeg', data: (await shrinkImage(found.path, IMAGE_BYTES)).toString('base64') };
    } catch {
      throw new PhoneError('That picture could not be shown on the phone. See it on your Mac.');
    }
  }

  /** The office board in one tracker, narrowed by text, as the hire panel shows it: the one picked, else the one chosen in Settings. */
  private tickets(params: Record<string, unknown>): { tickets: PhoneTicket[]; total: number; sources: SourceId[]; source: SourceId | null } {
    const health = this.options.health();
    const board = boardSource(health, typeof params.source === 'string' ? (params.source as PickedSource) : null);
    const source = board === NO_SOURCE ? null : board;
    const matches = source ? matchTickets(this.repos.listTickets(), { source, query: typeof params.query === 'string' ? params.query : undefined }) : [];
    const onIt = new Map(this.workers().map((a) => [a.ticketKey, a.name]));
    return {
      sources: connectedSources(health),
      source,
      total: matches.length,
      tickets: newestFirst(matches).slice(0, TICKETS_SHOWN).map((t) => ({
        key: t.key,
        ticket: displayKey(t.key),
        source: t.source,
        summary: t.summary,
        status: t.status,
        url: t.url,
        repo: t.repo,
        worker: onIt.get(t.key) ?? null,
      })),
    };
  }

  /** The agents a new hire can go to, as the Mac's hire panel offers them. */
  private runners(): PhoneRunner[] {
    const { runners } = this.options.health();
    const fallback = this.options.defaultRunner();
    return hireableRunners(this.options.enabledRunners(), runners).map((id) => {
      const menu: ModelMenu = runnerMenu(id, runners) ?? { models: [], efforts: [] };
      const models = picks(menu.models);
      const efforts = picks(menu.efforts);
      // As the Mac's hire card shows them, even one the menu does not list; an effort for Haiku too, which the hire leaves off.
      const start = concreteSetup(this.options.runnerDefault(id), menu);
      const model = start.model;
      const effort = start.effort ?? startingEffort(menu);
      return { id, name: runnerLabel(id), isDefault: id === fallback, models, efforts, ...(model ? { model } : {}), ...(effort ? { effort } : {}) };
    });
  }

  /** Whether an agent that is on has not answered its check yet, so the list may still grow. */
  private runnersChecking(): boolean {
    const { runners } = this.options.health();
    return this.options.enabledRunners().some((id) => runners[id]?.status === 'checking');
  }

  /** Hires from the phone: a board ticket or a written ask, in a repo on this Mac, as a persona, on an agent. */
  private async hire(params: Record<string, unknown>): Promise<{ text: string; workerId: string | null }> {
    const ticket = typeof params.ticket === 'string' && params.ticket ? params.ticket : null;
    const ask = typeof params.ask === 'string' ? params.ask.trim() : '';
    if (!ticket && !ask) throw new PhoneError('Pick a ticket or write what to do.');
    if (ticket && !this.repos.listTickets().some((t) => t.key === ticket)) throw new PhoneError('That ticket is no longer on the board.');
    const req: HireRequest = ticket ? { ticketKey: ticket, ...(ask ? { note: ask } : {}) } : { task: ask };
    const attachments = uploads(params.attachments);
    if (attachments) req.attachments = attachments;
    if (typeof params.repo === 'string' && params.repo) {
      // Only a repo the picker offered: the phone names no folder of its own.
      const repo = (await this.options.repos()).find((r) => r.path === params.repo);
      if (!repo) throw new PhoneError('That repo is not on this Mac.');
      req.repo = repo.path;
      // The repos the space reads beside it, which the phone sends back as it was told them; only ones on this Mac.
      if (Array.isArray(params.extraRepos)) {
        const offered = new Set((await this.options.repos()).map((r) => r.path));
        const extraRepos = params.extraRepos.filter((p): p is string => typeof p === 'string' && p !== repo.path && offered.has(p));
        if (extraRepos.length) req.extraRepos = extraRepos;
      }
    }
    if (typeof params.persona === 'string' && params.persona) {
      if (!this.options.personas().some((p) => p.id === params.persona)) throw new PhoneError('That persona is gone.');
      req.persona = params.persona;
    }
    if (typeof params.space === 'string' && params.space) {
      // Without one, the Mac seats the hire in the space last viewed there, and says so if that one is full.
      const space = this.agents.listSpaces().find((s) => s.id === params.space);
      if (!space) throw new PhoneError('That space is gone.');
      if (this.agents.spaceFull(space.id)) throw new PhoneError(`${space.name} is full.`);
      req.spaceId = space.id;
    }
    const named = typeof params.runner === 'string' && params.runner ? params.runner : null;
    const model = typeof params.model === 'string' && params.model ? params.model : null;
    const effort = typeof params.effort === 'string' && params.effort ? params.effort : null;
    if (named || model || effort) {
      // Only an agent the picker offered, and only its models and efforts or the ones it starts on; a model with no agent is the default agent's.
      const runner = this.runners().find((r) => r.id === (named ?? this.options.defaultRunner()));
      if (!runner) throw new PhoneError('That agent is not ready on this Mac.');
      if (named) req.runner = runner.id;
      if (model) {
        if (model !== runner.model && !runner.models.some((m) => m.value === model)) throw new PhoneError(`${runner.name} does not offer that model.`);
        req.model = model;
      }
      if (effort) {
        if (effort !== runner.effort && !runner.efforts.some((e) => e.value === effort)) throw new PhoneError(`${runner.name} does not offer that effort.`);
        req.effort = effort;
      }
    }
    if (params.permission !== undefined) {
      const level = PERMISSION_LEVELS.find((p) => p.value === params.permission);
      if (!level) throw new PhoneError('That permission level is not one the Mac knows.');
      req.permission = level.value;
    }
    if (params.discuss === true) req.discuss = true;
    const hired = await hireWorker(this.agents, req);
    if (!hired.ok) throw new PhoneError(hired.error);
    return { text: hired.text, workerId: hired.worker?.id ?? null };
  }

  /** Saves an agent or repo picked on the phone as the space's, as the Mac's hire panel does: '' for the default. */
  private saveSpaceHire(params: Record<string, unknown>): { ok: true } {
    const hire: Record<string, unknown> = {};
    for (const key of ['runner', 'repo'] as const) if (typeof params[key] === 'string') hire[key] = params[key];
    try {
      this.agents.updateSpace(params.space, { hire });
    } catch (err) {
      throw new PhoneError((err as Error).message);
    }
    return { ok: true };
  }

  /** Adds a space from the phone. It takes the style of the space last viewed on the Mac, as the phone has no room to pick from. */
  private createSpace(params: Record<string, unknown>): { space: PhoneSpace } {
    try {
      const space = this.agents.createSpace(params.name, this.agents.viewedSpace().style, 'phone');
      return { space: { id: space.id, name: space.name, full: false } };
    } catch (err) {
      throw new PhoneError((err as Error).message);
    }
  }

  private async setPrWatch(params: Record<string, unknown>): Promise<{ ok: true }> {
    const agent = this.worker(params.id);
    if (typeof params.on !== 'boolean') throw new PhoneError('Say whether to watch the PR.');
    try {
      await this.agents.setPrWatch(agent.id, params.on);
    } catch (err) {
      throw new PhoneError((err as Error).message);
    }
    return { ok: true };
  }

  /** Sends a worker home from the phone. The office refuses Pam, and a worker being marked done, as it does on the Mac. */
  private async fire(params: Record<string, unknown>): Promise<{ ok: true }> {
    const agent = this.worker(params.id);
    try {
      await this.agents.fire(agent.id, { removeWorktree: params.removeWorktree === true });
    } catch (err) {
      throw new PhoneError((err as Error).message);
    }
    return { ok: true };
  }

  /**
   * Start work or Not yet on a worker's plan, as the Mac's card does, on the
   * model and effort picked on it. Setting up the worktree outlasts the
   * phone's wait for an answer, so this answers once the office takes the plan
   * or turns it down; a setup that fails later shows on the worker, on both.
   */
  private async startWork(params: Record<string, unknown>): Promise<{ ok: true }> {
    const agent = this.worker(params.id);
    if (typeof params.approve !== 'boolean') throw new PhoneError('Say whether to start work.');
    const { model, effort, permission } = params;
    if ((model != null && typeof model !== 'string') || (effort != null && typeof effort !== 'string')) throw new PhoneError('The model and effort must be text.');
    const level = PERMISSION_LEVELS.find((p) => p.value === permission)?.value;
    if (permission != null && !level) throw new PhoneError('That is not a permission level.');
    try {
      if (params.approve) {
        // An older phone sends no pick, and the worker keeps its own.
        const choice = { ...(model != null || effort != null ? { model: model ?? null, effort: effort ?? null } : {}), ...(level ? { permission: level } : {}) };
        const started = this.agents.startWork(agent.id, Object.keys(choice).length ? choice : undefined);
        started.catch(() => {});
        // A plan the office refuses is refused before startWork waits on anything.
        await Promise.race([started, new Promise((resolve) => setImmediate(resolve))]);
      } else this.agents.declineWork(agent.id);
    } catch (err) {
      throw new PhoneError((err as Error).message);
    }
    return { ok: true };
  }

  private async newChat(params: Record<string, unknown>): Promise<{ ok: true }> {
    const agent = this.worker(params.id);
    try {
      await this.agents.newConversation(agent.id);
    } catch (err) {
      throw new PhoneError((err as Error).message);
    }
    return { ok: true };
  }

  /** Stops the turn in flight, as the Mac's Stop does. */
  private async stopTurn(params: Record<string, unknown>): Promise<{ ok: true }> {
    const agent = this.worker(params.id);
    try {
      await this.agents.stop(agent.id);
    } catch (err) {
      throw new PhoneError((err as Error).message);
    }
    return { ok: true };
  }

  /**
   * Picks an errored worker back up, as the Mac's Retry does. Starting the CLI
   * again outlasts the phone's wait for an answer, so this answers once the
   * office takes the retry; one that fails later leaves the worker in error,
   * with Retry on offer again. A second tap while one is starting does nothing.
   */
  private retry(params: Record<string, unknown>): Promise<{ ok: true }> {
    const agent = this.worker(params.id);
    if (this.retrying.has(agent.id)) return Promise.resolve({ ok: true });
    this.retrying.add(agent.id);
    return accepted(this.agents.resume(agent.id).finally(() => this.retrying.delete(agent.id)));
  }

  private markDone(params: Record<string, unknown>): Promise<{ ok: true }> {
    const agent = this.worker(params.id);
    return accepted(this.agents.markDone(agent.id));
  }

  private async requestReview(params: Record<string, unknown>): Promise<{ ok: true }> {
    const agent = this.worker(params.id);
    let stopWaiting = () => {};
    const reviewing = new Promise<void>((resolve) => {
      stopWaiting = this.bus.subscribe((event) => {
        if (event.type === 'agent.created' && event.agent.reviewingId === agent.id) resolve();
      });
    });
    const requested = this.agents.requestReview(agent.id);
    requested.catch(() => {});
    try {
      await Promise.race([requested, reviewing]);
    } catch (err) {
      throw new PhoneError((err as Error).message);
    } finally {
      stopWaiting();
    }
    return { ok: true };
  }

  /** Open the PR, as on the Mac: answered once the office takes it, as the worker's turn outlasts the phone's wait. */
  private openPr(params: Record<string, unknown>): Promise<{ ok: true }> {
    const agent = this.worker(params.id);
    return accepted(this.agents.openPr(agent.id));
  }

  /** The phone's Pam box: straight into Pam's chat on the Mac, as if typed there. */
  private async tellPam(params: Record<string, unknown>): Promise<{ ok: true }> {
    const text = typeof params.text === 'string' ? params.text.trim() : '';
    const attachments = uploads(params.attachments);
    if (!text && !attachments) throw new PhoneError('Type a message for Pam first.');
    const pam = this.agents.listAgents().find((a) => a.builtInPam);
    if (!pam) throw new PhoneError('Pam is not in the office right now.');
    await this.agents.sendMessage(pam.id, text, attachments, 'phone', [], true);
    return { ok: true };
  }

  /** A question card's answer, or a skip with null. First answer wins here too. */
  private async answerQuestion(params: Record<string, unknown>): Promise<{ text: string }> {
    const agent = this.worker(params.workerId);
    if (typeof params.requestId !== 'string' || agent.pendingQuestion?.id !== params.requestId) return { text: 'Already answered on the Mac.' };
    const answers = readAnswers(params.answers);
    if (answers === undefined) throw new PhoneError('Pick an answer first.');
    await this.agents.answerQuestion(agent.id, params.requestId, answers);
    return { text: answers ? 'Answered' : 'Skipped' };
  }

  private async handleMessage(msg: IncomingMessage): Promise<void> {
    const sent = await messageWorker(this.agents, msg.threadId, msg.text, msg.attachments, 'phone');
    if (!sent.ok) throw new PhoneError(sent.error);
  }

  /** First answer wins: a request already answered on the Mac is not answered again. */
  private async handleButtonPress(press: ButtonPress): Promise<void> {
    const cut = press.buttonId.indexOf('_');
    const action = press.buttonId.slice(0, cut);
    const requestId = press.buttonId.slice(cut + 1);
    const workerId = press.meta?.workerId;
    if (cut < 0 || (action !== 'approve' && action !== 'deny') || !workerId) {
      await this.phone.acknowledgeButton(press.callbackId);
      return;
    }
    const agent = this.agents.listAgents().find((a) => a.id === workerId);
    if (agent?.pendingPermission?.id !== requestId) {
      await this.phone.acknowledgeButton(press.callbackId, 'Already answered on the Mac.');
      return;
    }
    const session = action === 'approve' && press.meta?.scope === 'session';
    await this.agents.answerPermission(workerId, requestId, action === 'approve', session ? 'session' : 'once', 'phone');
    await this.phone.acknowledgeButton(press.callbackId, session ? 'Approved for this session' : action === 'approve' ? 'Approved' : 'Denied');
  }

  private handleBusEvent(event: ServerEvent): void {
    switch (event.type) {
      case 'agent.message':
        if (event.message.role === 'agent' || event.message.role === 'you') this.workerChanged(event.message.agentId);
        break;
      case 'agent.status':
      case 'agent.permission':
      case 'agent.question':
        this.workerChanged(event.agentId);
        break;
      case 'agent.removed':
        this.watches.delete(event.agentId);
        this.doing.delete(event.agentId);
        this.workerChanged(event.agentId);
        break;
      case 'agent.created':
      case 'agent.ended':
        this.workerChanged(event.agent.id);
        break;
      case 'agent.bubble': {
        // The phone shows what a worker is doing beside the dots while they reply.
        const doing = event.plain ?? event.bubble;
        if (this.doing.get(event.agentId) === doing) break;
        this.doing.set(event.agentId, doing);
        this.workerChanged(event.agentId);
        break;
      }
      case 'agent.updated': {
        // The PR watch, the plan card, the suggestions and the space are all the phone shows that only an update carries.
        const a = event.agent;
        const watch = JSON.stringify([a.prWatch ?? null, a.workPlan ?? null, a.reviewerId ?? null, !!a.closing, a.conversationId, a.suggestions ?? [], a.spaceId]);
        if (this.watches.get(event.agent.id) === watch) break;
        this.watches.set(event.agent.id, watch);
        this.workerChanged(event.agent.id);
        break;
      }
      case 'spaces.updated': {
        // Only a space added, renamed or removed changes the Workers list; a hire setting saved on every click does not.
        const listed = JSON.stringify(event.spaces.map((s) => [s.id, s.name]));
        if (listed === this.spacesListed) break;
        this.spacesListed = listed;
        // The phone's Workers list reloads when any worker on it changes, and Pam is always on it.
        const pam = this.agents.listAgents().find((a) => a.builtInPam);
        if (pam) this.workerChanged(pam.id);
        break;
      }
      case 'snapshot': {
        // A new Workers order is sent with the snapshot; the phone's list reloads, as for a new space.
        if (this.sortListed === null || event.snapshot.workersSort === this.sortListed) break;
        const pam = this.agents.listAgents().find((a) => a.builtInPam);
        if (pam) this.workerChanged(pam.id);
        break;
      }
      case 'steppingAway':
        // An open Me tab flips its switch; one opened later asks.
        void this.phone.notify({ event: 'steppingAway.changed', since: event.since }, undefined, true).catch(() => {});
        break;
    }
    this.maybePush(event);
  }

  /**
   * A push for what the Mac raises a hand for, and for work finished or
   * failed. It names the kind and nothing else; the phone fetches the rest.
   */
  private maybePush(event: ServerEvent): void {
    let agentId: string | null = null;
    let kind: PushKind | null = null;
    if (event.type === 'toast' && event.toast.kind === 'needs_you' && event.toast.agentId) {
      agentId = event.toast.agentId;
      const agent = this.agents.listAgents().find((a) => a.id === agentId);
      kind = agent?.pendingPermission ? 'approval' : agent?.pendingQuestion ? 'question' : 'needs_you';
    } else if (event.type === 'agent.status' && (event.status === 'done' || event.status === 'error')) {
      agentId = event.agentId;
      kind = event.status;
    }
    if (!agentId || !kind) return;
    const agent = this.agents.listAgents().find((a) => a.id === agentId);
    if (!agent || agent.builtInPam) return;
    void this.phone.send({ threadId: agentId, text: kind, kind }).catch(() => {});
  }

  /** Tells the phone, a moment later, that this worker changed. Not pushed back by more changes, so a busy worker still reaches the phone. */
  private workerChanged(agentId: string): void {
    if (this.changed.has(agentId)) return;
    this.changed.set(
      agentId,
      setTimeout(() => {
        this.changed.delete(agentId);
        void this.phone.workerChanged(agentId).catch(() => {});
      }, CHANGE_DEBOUNCE_MS),
    );
  }
}

async function accepted(work: Promise<unknown>): Promise<{ ok: true }> {
  work.catch(() => {});
  try {
    await Promise.race([work, new Promise((resolve) => setImmediate(resolve))]);
  } catch (err) {
    throw new PhoneError((err as Error).message);
  }
  return { ok: true };
}

function newestThatFit(messages: PhoneMessage[], bytes: number): PhoneMessage[] {
  const kept: PhoneMessage[] = [];
  let used = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    let message = messages[i]!;
    let size = Buffer.byteLength(JSON.stringify(message));
    if (size > bytes) {
      message = { ...message, text: TOO_LONG };
      size = Buffer.byteLength(JSON.stringify(message));
    }
    if (used + size > bytes) break;
    used += size;
    kept.push(message);
  }
  return kept.reverse();
}

/** Files the phone sent, checked by the office as it saves them; undefined when there are none. */
function uploads(raw: unknown): AttachmentUpload[] | undefined {
  return Array.isArray(raw) && raw.length ? (raw as AttachmentUpload[]) : undefined;
}

/** A question's answers as the phone sent them; null skips it, undefined is not an answer. */
function readAnswers(raw: unknown): QuestionAnswers | null | undefined {
  if (raw === null) return null;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const answers: QuestionAnswers = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!value || typeof value !== 'object') return undefined;
    const { picks, other } = value as { picks?: unknown; other?: unknown };
    if (!Array.isArray(picks) || !picks.every((p) => typeof p === 'string')) return undefined;
    answers[key] = { picks, ...(typeof other === 'string' && other.trim() ? { other: other.trim() } : {}) };
  }
  return Object.keys(answers).length ? answers : undefined;
}
