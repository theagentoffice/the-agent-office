import type {
  Agent,
  DoneEntry,
  GameState,
  Health,
  Idea,
  MessageStyle,
  Limits,
  MemoryActivity,
  Message,
  RepoChoice,
  ServerEvent,
  PickedSource,
  Snapshot,
  Onboarding,
  TicketTarget,
  Ticket,
  TicketQuery,
  Persona,
  RepoPersona,
  RunnerChoice,
  RunnerDefaults,
  AutoCompact,
  Toast,
  TrackingChoice,
  TrackingErrorCode,
  TrackingFact,
  ProgressSnapshot,
  WorkerSetup,
  WorkersSort,
  TicketSort,
  DesignerLogEntry,
  OfficeGeneration,
  OfficeSummary,
  VoiceSettings,
  RemoteSettings,
  SlackSettings,
  Space,
  SpaceHire,
  SpaceHirePatch,
  Goal,
  PreviewState,
} from '@shared';
import { AUTO_COMPACT_DEFAULT, CLAUDE_MODEL_MENU, MAIN_SPACE_ID, OFFICE_ID, PAM_NOTE_BUBBLE, RUNNER_CHOICES, USER_ROOM_PREFIX, XP_FIRST_LEVEL, NO_SOURCE, SOURCES, TICKET_SORTS, boardSource, connectedSources, mergeSpaceHire, parentOf, sourceStatus } from '@shared';
import { api } from '../net/client.js';

export interface UiState {
  tickets: Ticket[];
  /** Everyone on the floor, in every space. */
  agents: Agent[];
  /** The spaces, in the strip's order. */
  spaces: Space[];
  /** The space on screen. Saved in this browser, like the room. */
  currentSpaceId: string;
  /** Completed and fired workers in the Workers list. */
  previous: Agent[];
  messages: Message[];
  done: DoneEntry[];
  game: GameState;
  health: Health;
  limits: Limits;
  workerDefaults: WorkerSetup;
  personas: Persona[];
  /** The agents of the repos in the library, offered in the Hire panel for work in their repo. */
  repoPersonas: RepoPersona[];
  runner: RunnerChoice;
  /** The coding agents turned on in Settings. */
  enabledRunners: RunnerChoice[];
  /** Each coding agent's model and effort for new hires. */
  runnerDefaults: RunnerDefaults;
  autoCompact: AutoCompact;
  /** Auto mode in Settings: every worker on full auto, so no permission level is picked. */
  autoApprove: boolean;
  ideas: Idea[];
  /** Inbox unread message count, for the HUD badge. */
  inboxUnreadCount: number;
  ticketTarget: TicketTarget;
  messageStyle: MessageStyle;
  /** The Workers list's order, here and on the phone. */
  workersSort: WorkersSort;
  /** The order as the server last sent it. A pick shows in `workersSort` at once, before it is saved. */
  savedWorkersSort: WorkersSort;
  /** When Stepping away was turned on, keeping the Mac awake; null while it is off. */
  steppingAway: string | null;
  repos: RepoChoice[];
  queue: Array<{ ticketKey: string; summary: string }>;
  /** Reviewers waiting for a slot, in queue order. */
  reviewQueue: Array<{ workerId: string; workerName: string; queuedAt: string }>;
  /** Goals Pam planned (issue #72), newest first, for the Goals tab, plan cards and worker tags. */
  goals: Goal[];
  /** Partial agent text for the turn in flight, keyed by agent id. */
  streaming: Map<string, string>;
  /**
   * When anything was last heard about each agent, as a local clock reading.
   *
   * Kept here rather than on the server because the question it answers is
   * whether the whole chain is alive — agent, server and socket. A worker that
   * is thinking says nothing at all, and so does a dead one.
   */
  heardAt: Map<string, number>;
  selectedAgentId: string | null;
  /** The History list is open in the panel body instead of the chat. */
  showHistory: boolean;
  /** The Fire confirmation is showing above the chat. */
  confirmFire: boolean;
  /** The standing approvals list has taken over the panel body. */
  showApprovals: boolean;
  /** The source the user picked in the hire panel. */
  filterSource: PickedSource | null;
  filterStatuses: string[];
  /** GitHub repos by owner/name; none ticked shows them all. */
  filterRepos: string[];
  filterMine: boolean;
  filterUnassigned: boolean;
  /** The order picked under Sort in the hire panel. */
  ticketSort: TicketSort;
  ticketSearch: string;
  trackerFound: TrackerFound;
  ticketPanelOpen: boolean;
  settingsOpen: boolean;
  messagesOpen: boolean;
  /** The open worker's diff is showing beside its chat. */
  diffOpen: boolean;
  /** Whether the diff panel shows the worker's Changes or its Files. */
  diffMode: 'changes' | 'files';
  /** The open worker's app is showing beside its chat, in the Preview tab. */
  previewOpen: boolean;
  /** The open worker's terminal is showing beside its chat. */
  terminalOpen: boolean;
  onboarding: Onboarding;
  /** Set once the first snapshot has arrived, so what it holds is not taken for news. */
  loaded: boolean;
  workersOpen: boolean;
  /** The Goals tab beside Hire and Workers (issue #72). */
  goalsOpen: boolean;
  /** The Workers panel search, shared by its Here and Previous tabs. */
  workersSearch: string;
  ideasOpen: boolean;
  /** The Home panel is open beside the room or the cards. Classic shows Home wherever no chat is open. */
  homeOpen: boolean;
  /** Settings is open on its Memory tab. Only ever true while settingsOpen is. */
  memoryOpen: boolean;
  /**
   * The repo the Memory tab was asked to show, as when the book beside a
   * worker's name is clicked. Null leaves the choice to the tab.
   */
  memoryRepo: string | null;
  /** The lesson the Memory tab was asked to show, a new object each time so the same one can be asked for again. */
  memoryFocus: { id: number } | null;
  view: View;
  /** How the Classic view looks, picked from the Classic button's menu and kept in this browser. */
  classicStyle: ClassicStyle;
  /** The office's room: a built-in style, or `user:<id>` for a generated office. */
  room: RoomChoice;
  /** The saved generated offices, as the picker lists them. */
  offices: OfficeSummary[];
  /** Generations in progress or recently finished. */
  generations: OfficeGeneration[];
  /** Whether `offices` has been read from the server, so a missing office can be told from one not yet listed. */
  officesLoaded: boolean;
  connected: boolean;
  /** Non-fatal messages from a failed command, shown in the panel. */
  lastError: string | null;
  /** Voice input's switches and speech model. Kept current without a redraw; see onVoice. */
  voice: VoiceSettings;
  /** The phone remote control: its relay link, approved phones, and phones asking to be. */
  remote: RemoteSettings;
  /** Slack: the linked workspace, and how Pam posts there. */
  slack: SlackSettings;
}

type Listener = (state: UiState) => void;
/** Which panel sits beside a worker's chat, if any. */
type SidePanel = 'preview' | 'terminal' | UiState['diffMode'] | null;

const EMPTY_GAME: GameState = {
  xp: 0, level: 1, xpIntoLevel: 0, xpPerLevel: XP_FIRST_LEVEL,
  streak: 0, streakLastDay: null, doneThisWeek: 0,
  workersHired: 0, completedWork: 0, completedPrs: 0,
};

const EMPTY_HEALTH: Health = {
  factory: 'connecting', factoryError: null, factoryLastPoll: null,
  tracker: { id: 'jira', status: 'connecting', error: null, lastPoll: null },
  trackers: {
    jira: { id: 'jira', status: 'connecting', error: null, lastPoll: null },
    linear: { id: 'linear', status: 'disabled', error: null, lastPoll: null },
    github: { id: 'github', status: 'disabled', error: null, lastPoll: null },
  },
  runners: {
    claude: { status: 'checking', error: null, version: null },
    acp: { status: 'checking', error: null, version: null },
    copilot: { status: 'checking', error: null, version: null },
    codex: { status: 'checking', error: null, version: null },
  },
  modelMenu: CLAUDE_MODEL_MENU,
};

const FILTERS_KEY = 'agent-office.ticket-filters';
const VIEW_KEY = 'agent-office.view';
const ROOM_KEY = 'agent-office.room';
const TURN_KEY = 'agent-office.turn';
const SPACE_KEY = 'agent-office.space';
const CLASSIC_KEY = 'agent-office.classic';

/**
 * How the workers are shown: in the office room, as cards, or Classic,
 * listed down the side with the chat docked beside them and no room.
 */
export const VIEWS = ['office', 'cards', 'classic'] as const;
export type View = (typeof VIEWS)[number];

/** How the Classic view looks: in the office's own colours, or like a code editor, dark or light whatever the Mac is set to. */
export const CLASSIC_STYLES = ['standard', 'dark', 'light'] as const;
export type ClassicStyle = (typeof CLASSIC_STYLES)[number];

export const CLASSIC_NAMES: Record<ClassicStyle, string> = { standard: 'Standard', dark: 'Dark', light: 'Light' };

/** The built-in rooms, each with a look of its own. */
export const ROOMS = ['office', 'future', 'garage', 'scranton', 'imperial', 'cyberpunk'] as const;
export type Room = (typeof ROOMS)[number];

/**
 * The office's room style, picked in Settings: the built-in rooms, then
 * Manga, which is the office drawn in black and white, and the whole app
 * with it (state/colour.ts). Its id is `mono`.
 */
export const ROOM_PICKS = [...ROOMS, 'mono'] as const;
export type RoomPick = (typeof ROOM_PICKS)[number];

/** A room picked in Settings, or a generated office as `user:<id>`. */
export type RoomChoice = RoomPick | `user:${string}`;

/** The id inside a `user:<id>` choice, or null for a built-in room. */
export function userOfficeId(choice: RoomChoice): string | null {
  return choice.startsWith(USER_ROOM_PREFIX) ? choice.slice(USER_ROOM_PREFIX.length) : null;
}

/** The choice for a generated office. */
export function userRoom(id: string): RoomChoice {
  return `${USER_ROOM_PREFIX}${id}`;
}

/**
 * The built-in room a choice is drawn in: itself, the office for Manga,
 * or for a generated office its base (the office, until the list has it).
 * For the places that only know the built-in rooms: the scene, the day's
 * timelapse and the tracking facts.
 */
export function baseRoom(choice: RoomChoice, offices: readonly Pick<OfficeSummary, 'id' | 'base'>[] = []): Room {
  if (choice === 'mono') return 'office';
  const id = userOfficeId(choice);
  if (id === null) return choice as Room;
  return offices.find((o) => o.id === id)?.base ?? 'office';
}

export const ROOM_NAMES: Record<RoomPick, string> = {
  office: 'Retro',
  future: 'Future',
  garage: 'Garage',
  scranton: 'Scranton',
  imperial: 'Imperial',
  cyberpunk: 'Cyberpunk',
  mono: 'Manga',
};

/** The saved view. A room saved as the view, from before rooms moved to Settings, means the office. */
export function loadView(storage?: Pick<Storage, 'getItem'>): View {
  try {
    const saved = (storage ?? localStorage).getItem(VIEW_KEY);
    return VIEWS.find((v) => v === saved) ?? 'office';
  } catch {
    return 'office';
  }
}

/** Whether `s` is the choice of a generated office: `user:` and an id the server could have made. */
export function isUserRoom(s: unknown): s is `user:${string}` {
  return typeof s === 'string' && s.startsWith(USER_ROOM_PREFIX) && OFFICE_ID.test(s.slice(USER_ROOM_PREFIX.length));
}

/** The saved room, or the room that was saved as the view before rooms had their own setting. */
export function loadRoom(storage?: Pick<Storage, 'getItem'>): RoomChoice {
  try {
    const s = storage ?? localStorage;
    const saved = s.getItem(ROOM_KEY) ?? s.getItem(VIEW_KEY);
    if (isUserRoom(saved)) return saved;
    return ROOM_PICKS.find((r) => r === saved) ?? 'office';
  } catch {
    return 'office';
  }
}

export function saveRoom(room: RoomChoice, storage?: Pick<Storage, 'setItem'>): void {
  try {
    (storage ?? localStorage).setItem(ROOM_KEY, room);
  } catch {
    // Storage blocked: the pick lasts until the page reloads.
  }
}

/** The space last on screen in this browser; Default until another was. */
export function loadSpace(storage?: Pick<Storage, 'getItem'>): string {
  try {
    return (storage ?? localStorage).getItem(SPACE_KEY) || MAIN_SPACE_ID;
  } catch {
    return MAIN_SPACE_ID;
  }
}

export function saveSpace(id: string, storage?: Pick<Storage, 'setItem'>): void {
  try {
    (storage ?? localStorage).setItem(SPACE_KEY, id);
  } catch {
    // Storage blocked: the space lasts until the page reloads.
  }
}

/** The space an agent shows in: a reviewer's or helper's is its worker's, wherever it was moved. */
export function spaceOfAgent(
  agent: Pick<Agent, 'spaceId' | 'reviewingId' | 'helpingId'>,
  agents: ReadonlyArray<Pick<Agent, 'id' | 'spaceId'>>,
): string {
  const parent = parentOf(agent);
  const worker = parent ? agents.find((a) => a.id === parent) : undefined;
  return worker?.spaceId ?? agent.spaceId;
}

/** The agents in a space, with Pam, who is in every one. */
export function agentsInSpace<T extends Pick<Agent, 'id' | 'builtInPam' | 'spaceId' | 'reviewingId' | 'helpingId'>>(agents: readonly T[], spaceId: string): T[] {
  return agents.filter((a) => a.builtInPam || spaceOfAgent(a, agents) === spaceId);
}

/** Whether a space has a worker at every desk, busy or not, so none can be hired or moved into it. */
export function spaceFull(agents: ReadonlyArray<Pick<Agent, 'builtInPam' | 'deskIndex' | 'spaceId'>>, spaceId: string, deskCount: number): boolean {
  return agents.filter((a) => !a.builtInPam && a.deskIndex >= 0 && a.spaceId === spaceId).length >= deskCount;
}

/** The room a space is drawn in: its own style, or for one with none the room the office has saved. */
export function roomOf(space: Pick<Space, 'style'> | undefined, saved: RoomChoice): RoomChoice {
  const style = space?.style;
  if (isUserRoom(style)) return style;
  return ROOM_PICKS.find((r) => r === style) ?? saved;
}

/** How many quarter turns the office view is turned round the room, 0…3. Anything else is the first corner. */
export function loadTurn(storage?: Pick<Storage, 'getItem'>): number {
  try {
    const saved = Number((storage ?? localStorage).getItem(TURN_KEY));
    return Number.isInteger(saved) && saved >= 0 && saved < 4 ? saved : 0;
  } catch {
    return 0;
  }
}

export function saveTurn(turn: number, storage?: Pick<Storage, 'setItem'>): void {
  try {
    (storage ?? localStorage).setItem(TURN_KEY, String(((Math.round(turn) % 4) + 4) % 4));
  } catch {
    // Storage blocked: the turn lasts until the page reloads.
  }
}

export function saveView(view: View, storage?: Pick<Storage, 'setItem'>): void {
  try {
    (storage ?? localStorage).setItem(VIEW_KEY, view);
  } catch {}
}

/**
 * The Classic view's saved style; Standard when none, or something unknown, was saved.
 * The IDE style it replaced followed the Mac, so it comes back as Dark or Light, as the Mac is set now.
 */
export function loadClassicStyle(storage?: Pick<Storage, 'getItem'>, macDark = () => matchMedia('(prefers-color-scheme: dark)').matches): ClassicStyle {
  try {
    const saved = (storage ?? localStorage).getItem(CLASSIC_KEY);
    if (saved === 'ide') return macDark() ? 'dark' : 'light';
    return CLASSIC_STYLES.find((s) => s === saved) ?? 'standard';
  } catch {
    return 'standard';
  }
}

export function saveClassicStyle(style: ClassicStyle, storage?: Pick<Storage, 'setItem'>): void {
  try {
    (storage ?? localStorage).setItem(CLASSIC_KEY, style);
  } catch {}
}

type Filters = Pick<UiState, 'filterSource' | 'filterStatuses' | 'filterRepos' | 'filterMine' | 'filterUnassigned' | 'ticketSort'>;

const NO_FILTERS: Filters = { filterSource: null, filterStatuses: [], filterRepos: [], filterMine: false, filterUnassigned: false, ticketSort: 'newest' };

export { boardSource, connectedSources, sourceStatus };

export interface TrackerFound {
  text: string;
  tickets: Ticket[];
  busy: boolean;
  errors: string[];
}

export const NOTHING_FOUND: TrackerFound = { text: '', tickets: [], busy: false, errors: [] };

export function trackerQuery(
  state: Pick<UiState, 'ticketSearch' | 'filterMine' | 'filterUnassigned' | 'filterSource' | 'health'>,
): TicketQuery {
  const text = state.ticketSearch.trim();
  const source = boardSource(state.health, state.filterSource);
  // With no source there is nothing to search, which the search reads as nothing asked.
  if (source === NO_SOURCE) return { text: '', mine: state.filterMine, unassigned: false };
  return { text: text.length >= 2 ? text : '', mine: state.filterMine, unassigned: state.filterUnassigned, ...(source ? { source } : {}) };
}

export function trackerSearch(
  search: (query: TicketQuery) => Promise<{ tickets: Ticket[]; errors: string[] }>,
  apply: (found: TrackerFound) => void,
  delayMs = 400,
): (query: TicketQuery, previous: TrackerFound) => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let latest = 0;
  return (query, previous) => {
    clearTimeout(timer);
    const run = ++latest;
    if (!query.text && !query.unassigned) {
      apply(NOTHING_FOUND);
      return;
    }
    apply({ ...previous, busy: true, errors: [] });
    timer = setTimeout(() => {
      search(query).then(
        ({ tickets, errors }) => run === latest && apply({ text: query.text, tickets, busy: false, errors }),
        (err: unknown) => run === latest && apply({ text: query.text, tickets: [], busy: false, errors: [(err as Error).message] }),
      );
    }, delayMs);
  };
}

function strings(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
}

/** A space's saved ticket filters; the defaults for a space with none. */
export function filtersOf(hire: SpaceHire | undefined): Filters {
  return {
    filterSource: hire?.filterSource === NO_SOURCE ? NO_SOURCE : (SOURCES.find((s) => s === hire?.filterSource) ?? null),
    filterStatuses: strings(hire?.filterStatuses),
    filterRepos: strings(hire?.filterRepos),
    filterMine: hire?.filterMine === true,
    filterUnassigned: hire?.filterUnassigned === true,
    ticketSort: TICKET_SORTS.find((s) => s.value === hire?.ticketSort)?.value ?? 'newest',
  };
}

/** Ticket filters as a change to a space's hire settings, clearing the ones at their default. */
export function filtersPatch(filters: Filters): SpaceHirePatch {
  return {
    filterSource: filters.filterSource,
    filterStatuses: filters.filterStatuses.length ? filters.filterStatuses : null,
    filterRepos: filters.filterRepos.length ? filters.filterRepos : null,
    filterMine: filters.filterMine || null,
    filterUnassigned: filters.filterUnassigned || null,
    ticketSort: filters.ticketSort === 'newest' ? null : filters.ticketSort,
  };
}

/**
 * The filters this browser kept for the whole office before each space had
 * its own (#531), taken once: they are removed as they are read. Null when
 * there were none.
 */
export function takeOldFilters(storage?: Pick<Storage, 'getItem' | 'removeItem'>): Filters | null {
  try {
    const store = storage ?? localStorage;
    const raw = store.getItem(FILTERS_KEY);
    if (raw === null) return null;
    store.removeItem(FILTERS_KEY);
    return filtersOf(JSON.parse(raw) as SpaceHire);
  } catch {
    return null;
  }
}

/**
 * Mirrors server state on the client.
 *
 * The server is the source of truth, so this only ever applies what arrives
 * over the socket; nothing here invents state of its own except the few
 * fields that are purely about what the user is looking at.
 */
/** How the user came to a space: the strip's menu, a shortcut, a toast, or opening a worker who is there. */
export type SpaceVia = Extract<TrackingChoice, 'menu' | 'shortcut' | 'toast' | 'worker'>;

export class Store {
  private listeners: Listener[] = [];
  private toastListeners: Array<(t: Toast) => void> = [];
  private errorListeners: Array<(code: TrackingErrorCode, text: string) => void> = [];
  private spaceListeners: Array<(via: SpaceVia) => void> = [];
  private messageListeners: Array<(m: Message) => void> = [];
  private trackingListeners: Array<(fact: TrackingFact, progress: ProgressSnapshot) => void> = [];
  private remoteTokenListeners: Array<() => void> = [];
  private uiOpenListeners: Array<(target: string) => void> = [];
  private settingsChangedListeners: Array<(id: string) => void> = [];
  private reportUnlockedListeners: Array<(url: string) => void> = [];
  private memoryListeners: Array<(agentId: string, memory: MemoryActivity) => void> = [];
  private workerUsageListeners = new Set<(workerId: string) => void>();
  private previewListeners = new Set<(agentId: string, preview: PreviewState) => void>();
  private previewOpenListeners = new Set<(agentId: string) => void>();
  private officeLogListeners = new Set<(id: string, from: number, entries: DesignerLogEntry[]) => void>();
  private voiceListeners = new Set<(voice: VoiceSettings) => void>();
  /** The side panel each worker last had open, put back when they are opened again. Kept only until a reload. */
  private panels = new Map<string, SidePanel>();
  private chats = new Map<string, string | null>();

  state: UiState = {
    tickets: [], agents: [], spaces: [], currentSpaceId: loadSpace(), previous: [], messages: [], done: [],
    game: EMPTY_GAME, health: EMPTY_HEALTH,
    limits: { maxConcurrentAgents: 4, deskCount: 16, maxConcurrentReviewers: 2, reviewEnabled: true },
    workerDefaults: { permission: 'standard', model: null, effort: null },
    personas: [],
    repoPersonas: [],
    runner: 'claude',
    enabledRunners: [...RUNNER_CHOICES],
    runnerDefaults: Object.fromEntries(RUNNER_CHOICES.map((id) => [id, { model: null, effort: null }])) as RunnerDefaults,
    autoCompact: { percent: AUTO_COMPACT_DEFAULT },
    autoApprove: false,
    ideas: [],
    inboxUnreadCount: 0,
    ticketTarget: { project: null, issueType: null },
    messageStyle: 'technical',
    workersSort: 'oldest',
    savedWorkersSort: 'oldest',
    steppingAway: null,
    repos: [],
    queue: [],
    reviewQueue: [],
    goals: [],
    streaming: new Map(),
    heardAt: new Map(),
    selectedAgentId: null,
    showHistory: false,
    confirmFire: false,
    showApprovals: false,
    ...NO_FILTERS,
    ticketSearch: '',
    trackerFound: NOTHING_FOUND,
    ticketPanelOpen: false,
    settingsOpen: false,
    messagesOpen: false,
    diffOpen: false,
    diffMode: 'changes',
    previewOpen: false,
    terminalOpen: false,
    onboarding: { done: [], skipped: [], tourDismissed: false, tourReplay: null, seenHints: [] },
    loaded: false,
    workersOpen: false,
    goalsOpen: false,
    workersSearch: '',
    ideasOpen: false,
    homeOpen: false,
    memoryOpen: false,
    memoryRepo: null,
    memoryFocus: null,
    view: loadView(),
    classicStyle: loadClassicStyle(),
    room: loadRoom(),
    offices: [],
    generations: [],
    officesLoaded: false,
    connected: false,
    lastError: null,
    voice: { enabled: false, rewrite: false, model: { status: 'none', received: 0, total: 0, error: null } },
    remote: { enabled: false, link: 'off', devices: [], pending: [] },
    slack: { workspaces: [], defaultId: null, repos: [], needsRelink: false, autoPr: false },
  };

  private readonly searchTrackers = trackerSearch(
    (query) => api.searchTickets(query),
    (trackerFound) => this.patch({ trackerFound }),
  );

  constructor() {
    // Keep the room under its own key, so it outlives a room saved as the view
    // before rooms moved to Settings once the view is next changed.
    saveRoom(this.state.room);
  }

  subscribe(fn: Listener): void {
    this.listeners.push(fn);
  }

  onToast(fn: (t: Toast) => void): void {
    this.toastListeners.push(fn);
  }

  /** An error the user saw, by code and text: a server error toast, or a failed action here. */
  onErrorShown(fn: (code: TrackingErrorCode, text: string) => void): void {
    this.errorListeners.push(fn);
  }

  /** The user went to another space, and how. Only the way is counted; the space's name stays here. */
  onSpaceSwitched(fn: (via: SpaceVia) => void): void {
    this.spaceListeners.push(fn);
  }

  /** Shows what went wrong with an action. The code is counted, with the text's scrubbed signature; the text itself stays here. */
  fail(code: TrackingErrorCode, err: unknown): void {
    const text = typeof err === 'string' ? err : (err as Error).message;
    for (const fn of this.errorListeners) fn(code, text);
    this.patch({ lastError: text });
  }

  onMessage(fn: (m: Message) => void): void {
    this.messageListeners.push(fn);
  }

  /** The office needs a fresh session token for the remote control's relay link. */
  onRemoteToken(fn: () => void): void {
    this.remoteTokenListeners.push(fn);
  }

  /** Pam opened a screen: a capability's id. */
  onUiOpen(fn: (target: string) => void): void {
    this.uiOpenListeners.push(fn);
  }

  /** Pam changed a setting: its capability's id. */
  onSettingsChanged(fn: (id: string) => void): void {
    this.settingsChangedListeners.push(fn);
  }

  onReportUnlocked(fn: (url: string) => void): void {
    this.reportUnlockedListeners.push(fn);
  }

  onTracking(fn: (fact: TrackingFact, progress: ProgressSnapshot) => void): void {
    this.trackingListeners.push(fn);
  }

  /**
   * A worker reading or saving memory. Passed straight on rather than kept on
   * the agent, so a recall does not redraw everything that watches the agents.
   */
  onMemory(fn: (agentId: string, memory: MemoryActivity) => void): void {
    this.memoryListeners.push(fn);
  }

  /**
   * What a worker drew on changed: a Toolkit item, or a lesson read or saved.
   * Passed straight on, for the toolbox by its name. Returns how to stop listening.
   */
  onWorkerUsage(fn: (workerId: string) => void): () => void {
    this.workerUsageListeners.add(fn);
    return () => this.workerUsageListeners.delete(fn);
  }

  /** A worker's app, run for the Preview tab, changed: passed straight on. */
  onPreview(fn: (agentId: string, preview: PreviewState) => void): void {
    this.previewListeners.add(fn);
  }

  onPreviewOpen(fn: (agentId: string) => void): void {
    this.previewOpenListeners.add(fn);
  }

  /**
   * An office designer's log grew. Passed straight on, for the build window
   * open on it, rather than kept: only that window shows it. Returns how to stop listening.
   */
  onOfficeLog(fn: (id: string, from: number, entries: DesignerLogEntry[]) => void): () => void {
    this.officeLogListeners.add(fn);
    return () => this.officeLogListeners.delete(fn);
  }

  /**
   * Voice input changed: switched, or the model downloaded a little more.
   * Kept in the state without telling every listener, since a download says
   * how far it has got a few times a second. Returns how to stop listening.
   */
  onVoice(fn: (voice: VoiceSettings) => void): () => void {
    this.voiceListeners.add(fn);
    return () => this.voiceListeners.delete(fn);
  }

  private setVoice(voice: VoiceSettings): void {
    this.state = { ...this.state, voice };
    for (const fn of this.voiceListeners) fn(voice);
  }

  private notify(): void {
    for (const fn of this.listeners) fn(this.state);
  }

  private boardSource(): PickedSource | null {
    return boardSource(this.state.health, this.state.filterSource);
  }

  private saveFilters(): void {
    this.keepHire(filtersPatch(this.state));
  }

  /** What Hire was last set to in the space on screen; empty for the defaults. */
  spaceHire(): SpaceHire {
    return this.currentSpace()?.hire ?? {};
  }

  /**
   * Saves a change to a space's hire settings, for the Mac and the phone to
   * start from next time: the space on screen, or the one a hire went to.
   */
  saveHire(patch: SpaceHirePatch, spaceId = this.state.currentSpaceId): void {
    this.keepHire(patch, spaceId);
    this.notify();
  }

  private keepHire(patch: SpaceHirePatch, spaceId = this.state.currentSpaceId): void {
    const space = this.state.spaces.find((s) => s.id === spaceId);
    if (!space) return;
    const hire = mergeSpaceHire(space.hire, patch);
    const { hire: _, ...rest } = space;
    this.state = { ...this.state, spaces: this.state.spaces.map((s) => (s.id === space.id ? { ...rest, ...(hire ? { hire } : {}) } : s)) };
    void api.updateSpace(space.id, { hire: patch }).catch((err: unknown) => this.fail('spaces', err));
  }

  /**
   * Once, the filters this browser kept for the whole office go to Default,
   * unless it has its own already, so nobody upgrading loses theirs.
   */
  private adoptOldFilters(spaces: Space[]): Space[] {
    const old = takeOldFilters();
    const main = spaces.find((s) => s.id === MAIN_SPACE_ID);
    const patch = old && filtersPatch(old);
    if (!main || !patch || Object.keys(main.hire ?? {}).some((k) => k.startsWith('filter'))) return spaces;
    const hire = mergeSpaceHire(main.hire, patch);
    if (!hire) return spaces;
    void api.updateSpace(main.id, { hire: patch }).catch(() => {});
    return spaces.map((s) => (s === main ? { ...s, hire } : s));
  }

  /**
   * Keeps the side panel the worker being left had open, and opens the one the
   * worker now shown last had, or none, so one worker's Preview does not follow
   * the user to the next.
   */
  private swapPanel(was: UiState): void {
    if (was.selectedAgentId) {
      this.panels.set(was.selectedAgentId, was.previewOpen ? 'preview' : was.terminalOpen ? 'terminal' : was.diffOpen ? was.diffMode : null);
    }
    const panel = this.state.selectedAgentId ? (this.panels.get(this.state.selectedAgentId) ?? null) : null;
    this.state = {
      ...this.state,
      previewOpen: panel === 'preview',
      terminalOpen: panel === 'terminal',
      diffOpen: panel === 'changes' || panel === 'files',
      diffMode: panel === 'changes' || panel === 'files' ? panel : this.state.diffMode,
    };
  }

  private sourceMoved(from: PickedSource | null, wasLoaded: boolean): boolean {
    if (this.boardSource() === from) return false;
    if (wasLoaded && this.state.filterStatuses.length) {
      this.state = { ...this.state, filterStatuses: [] };
      this.saveFilters();
    }
    return true;
  }

  patch(partial: Partial<UiState>): void {
    const source = this.boardSource();
    const wasLoaded = this.state.loaded;
    const spaceId = this.state.currentSpaceId;
    const query = JSON.stringify(trackerQuery(this.state));
    const was = this.state;
    this.state = { ...this.state, ...partial };
    if (this.state.selectedAgentId !== was.selectedAgentId) this.swapPanel(was);
    // Another space, or Hire opening, shows the filters saved there, which the board then reads as they are.
    const reload = partial.ticketPanelOpen === true || (partial.currentSpaceId !== undefined && partial.currentSpaceId !== spaceId);
    if (reload) {
      this.state = { ...this.state, ...filtersOf(this.currentSpace()?.hire) };
    } else if ('filterSource' in partial || 'filterStatuses' in partial || 'filterRepos' in partial || 'filterMine' in partial || 'filterUnassigned' in partial || 'ticketSort' in partial) {
      this.saveFilters();
    }
    const moved = !reload && this.sourceMoved(source, wasLoaded);
    const requery = reload && JSON.stringify(trackerQuery(this.state)) !== query;
    if ('ticketSearch' in partial || 'filterMine' in partial || 'filterUnassigned' in partial || partial.ticketPanelOpen || requery || moved) {
      this.searchTrackers(trackerQuery(this.state), this.state.trackerFound);
    }
    if (partial.view) saveView(partial.view);
    if (partial.classicStyle) saveClassicStyle(partial.classicStyle);
    if (partial.room) saveRoom(partial.room);
    if (partial.currentSpaceId) saveSpace(partial.currentSpaceId);
    this.notify();
    if (partial.lastError && !this.state.selectedAgentId) {
      const toast: Toast = { id: `local-${Date.now()}`, text: partial.lastError, kind: 'error', agentId: null };
      for (const fn of this.toastListeners) fn(toast);
    }
  }

  /** Whether the office speaks in Plain mode, set in Settings. */
  plain(): boolean {
    return this.state.messageStyle === 'plain';
  }

  /** What a worker's bubble says, in the office's message style. */
  bubbleOf(agent: Pick<Agent, 'bubble' | 'bubblePlain'>): string {
    return this.plain() && agent.bubblePlain ? agent.bubblePlain : agent.bubble;
  }

  /**
   * Replaces the list of generated offices. If the office the room is set to
   * is no longer in it, the room goes quietly back to the office: a deleted
   * office must not leave the room drawn from nothing.
   */
  setOffices(offices: OfficeSummary[], generations: OfficeGeneration[]): void {
    const id = userOfficeId(this.state.room);
    const gone = id !== null && !offices.some((o) => o.id === id);
    this.patch({ offices, generations, officesLoaded: true, ...(gone ? { room: 'office' as const } : {}) });
  }

  /** Reads the generated offices from the server. Quiet if it cannot: the list stays as it was. */
  async loadOffices(): Promise<void> {
    try {
      const r = await api.offices();
      this.setOffices(r.offices, r.generations);
    } catch {
      // Older server, or offline: the picker shows the built-in rooms.
    }
  }

  applySnapshot(snap: Snapshot): void {
    // The space kept in this browser, while this office still has it.
    const spaces = this.adoptOldFilters(snap.spaces ?? []);
    const space = spaces.find((s) => s.id === this.state.currentSpaceId) ?? spaces[0];
    const currentSpaceId = space?.id ?? this.state.currentSpaceId;
    const room = roomOf(space, this.state.room);
    if (room !== this.state.room) saveRoom(room);
    if (currentSpaceId !== this.state.currentSpaceId) saveSpace(currentSpaceId);
    const stillHere =
      snap.agents.some((a) => a.id === this.state.selectedAgentId) ||
      snap.previous.some((a) => a.id === this.state.selectedAgentId);
    const previousIds = new Set(snap.previous.map((a) => a.id));
    // Moved by the health, not by the space's own filters replacing the ones shown.
    const source = boardSource(this.state.health, filtersOf(space?.hire).filterSource);
    const wasLoaded = this.state.loaded;
    const kept = this.state.messages.filter(
      (m) => previousIds.has(m.agentId) && !snap.messages.some((n) => n.agentId === m.agentId),
    );
    this.state = {
      ...this.state,
      tickets: snap.tickets,
      agents: snap.agents,
      spaces,
      currentSpaceId,
      ...filtersOf(space?.hire),
      room,
      previous: snap.previous,
      messages: [...snap.messages, ...kept],
      done: snap.done,
      game: snap.game,
      health: snap.health,
      limits: snap.limits,
      workerDefaults: snap.workerDefaults,
      personas: snap.personas,
      repoPersonas: snap.repoPersonas ?? [],
      runner: snap.runner,
      enabledRunners: snap.enabledRunners ?? [...RUNNER_CHOICES],
      runnerDefaults: snap.runnerDefaults ?? this.state.runnerDefaults,
      autoCompact: snap.autoCompact ?? this.state.autoCompact,
      autoApprove: snap.autoApprove ?? false,
      ideas: snap.ideas,
      ticketTarget: snap.ticketTarget,
      onboarding: snap.onboarding,
      loaded: true,
      messageStyle: snap.messageStyle,
      workersSort: snap.workersSort,
      savedWorkersSort: snap.workersSort,
      steppingAway: snap.steppingAway ?? null,
      queue: snap.queue,
      reviewQueue: snap.reviewQueue ?? [],
      goals: snap.goals ?? [],
      streaming: new Map(),
      // A fresh snapshot is itself news of every agent in it, and on a
      // reconnect it is the only reading available.
      heardAt: new Map(snap.agents.map((a) => [a.id, Date.now()])),
      selectedAgentId: stillHere ? this.state.selectedAgentId : null,
      showHistory: stillHere && this.state.showHistory,
      confirmFire: false,
      showApprovals: stillHere && this.state.showApprovals,
      remote: snap.remote ?? this.state.remote,
      slack: snap.slack ?? this.state.slack,
    };
    if (snap.voice) this.setVoice(snap.voice);
    if (this.sourceMoved(source, wasLoaded)) this.searchTrackers(trackerQuery(this.state), this.state.trackerFound);
    this.notify();
    this.tellView(currentSpaceId);
    this.pinStyles(spaces);
  }

  /** The space the office last heard the user is looking at, so it is told once each time that changes. */
  private viewTold: string | null = null;

  /** Tells the office which space is on screen, where hires from Pam and the phone go. */
  private tellView(id: string): void {
    if (this.viewTold === id || !this.state.spaces.some((s) => s.id === id)) return;
    this.viewTold = id;
    void api.viewSpace(id).catch(() => {
      this.viewTold = null;
    });
  }

  /** The space on screen. Undefined only before the first snapshot. */
  currentSpace(): Space | undefined {
    return this.state.spaces.find((s) => s.id === this.state.currentSpaceId);
  }

  /** The agents on screen: the current space's, with Pam. */
  spaceAgents(): Agent[] {
    return agentsInSpace(this.state.agents, this.state.currentSpaceId);
  }

  /** The current space's agents in desk order, the order its keys and arrows step through. */
  spaceAgentsByDesk(): Agent[] {
    return this.spaceAgents().sort((a, b) => a.deskIndex - b.deskIndex);
  }

  /** Whether a space, by default the one on screen, has no free desk. */
  isSpaceFull(spaceId = this.state.currentSpaceId): boolean {
    return spaceFull(this.state.agents, spaceId, this.state.limits.deskCount);
  }

  /**
   * Shows another space: its crew, in its own style, in the same update so
   * the scene seats them rather than walking anyone out. The chat open in the
   * space left is remembered and reopens on the way back. Without one to
   * reopen, a worker's chat from the space left closes and Pam's stays, as she
   * is in every space. A switch is
   * counted by how it came about; one without a via, such as to a space just
   * created, is not.
   */
  switchSpace(id: string, via?: SpaceVia): void {
    const space = this.state.spaces.find((s) => s.id === id);
    if (!space || id === this.state.currentSpaceId) return;
    const open = this.state.agents.find((a) => a.id === this.state.selectedAgentId);
    const leaving = open && !open.builtInPam && spaceOfAgent(open, this.state.agents) !== id;
    this.rememberChat();
    const known = [...this.state.agents, ...this.state.previous];
    const back = known.find((a) => a.id === this.chats.get(id));
    const reopen = back && (back.builtInPam || spaceOfAgent(back, known) === id) ? back.id : undefined;
    const reselect = reopen ?? (this.chats.get(id) === null || leaving ? null : undefined);
    this.patch({
      currentSpaceId: id,
      room: roomOf(space, this.state.room),
      ...(reselect !== undefined ? { selectedAgentId: reselect, showHistory: false, confirmFire: false, showApprovals: false } : {}),
    });
    this.tellView(id);
    if (via) for (const fn of this.spaceListeners) fn(via);
  }

  /** Notes which chat is open in the space on screen, for when it is switched back to. */
  private rememberChat(): void {
    this.chats.set(this.state.currentSpaceId, this.state.selectedAgentId);
  }

  /** Steps to the space before or after the one on screen, round the ends. */
  stepSpace(step: -1 | 1): boolean {
    const { spaces } = this.state;
    if (spaces.length < 2) return false;
    const at = spaces.findIndex((s) => s.id === this.state.currentSpaceId);
    this.switchSpace(spaces[(at + step + spaces.length) % spaces.length]!.id, 'shortcut');
    return true;
  }

  /** Draws the space on screen in a style picked in Settings or the Offices gallery. The other spaces keep theirs. */
  pickRoom(room: RoomChoice): void {
    const id = this.state.currentSpaceId;
    this.patch({ room, view: 'office', spaces: this.state.spaces.map((s) => (s.id === id ? { ...s, style: room } : s)) });
    void api.updateSpace(id, { style: room }).catch((err: unknown) => this.fail('spaces', err));
  }

  /** Adds a space after the others, drawn in the style on screen, and switches to it. */
  async createSpace(name: string): Promise<void> {
    const current = this.currentSpace();
    // Default has no style of its own until a second space comes; it keeps the one it shows.
    if (current?.style === null) await api.updateSpace(current.id, { style: this.state.room });
    const { space } = await api.createSpace(name, this.state.room);
    // The office's own word of it may come after this answer.
    if (!this.state.spaces.some((s) => s.id === space.id)) this.patch({ spaces: [...this.state.spaces, space] });
    this.switchSpace(space.id);
  }

  /** The spaces as the office says they are now; a deleted space on screen gives way to the first. */
  private setSpaces(spaces: Space[]): void {
    const space = spaces.find((s) => s.id === this.state.currentSpaceId) ?? spaces[0];
    if (!space) return;
    this.patch({ spaces, currentSpaceId: space.id, room: roomOf(space, this.state.room) });
    this.tellView(space.id);
    this.pinStyles(spaces);
  }

  /**
   * Once there are two spaces, one with no style of its own takes the one on
   * screen, as both do when the second is added here. One added from the
   * phone, which has no room to pick, comes without.
   */
  private pinStyles(spaces: Space[]): void {
    if (spaces.length < 2) return;
    for (const s of spaces) {
      if (s.style === null) void api.updateSpace(s.id, { style: this.state.room }).catch((err: unknown) => this.fail('spaces', err));
    }
  }

  apply(event: ServerEvent): void {
    const s = this.state;

    // Every event about an agent is a sign of life, whatever it says.
    const about = 'agentId' in event ? event.agentId : 'agent' in event ? event.agent.id : null;
    if (about) s.heardAt.set(about, Date.now());

    switch (event.type) {
      case 'snapshot':
        this.applySnapshot(event.snapshot);
        return;

      case 'ticket.list':
        this.patch({ tickets: event.tickets, health: event.health });
        return;

      case 'offices.updated':
        this.setOffices(event.offices, event.generations);
        return;

      case 'offices.log':
        for (const fn of this.officeLogListeners) fn(event.id, event.from, event.entries);
        return;

      case 'voice':
        this.setVoice(event.voice);
        return;

      case 'steppingAway':
        this.patch({ steppingAway: event.since });
        return;

      case 'health':
        this.patch({ health: event.health });
        return;

      case 'runners':
        this.patch({
          runner: event.runner,
          enabledRunners: event.enabledRunners,
          runnerDefaults: event.runnerDefaults,
          workerDefaults: event.workerDefaults,
          autoCompact: event.autoCompact,
        });
        return;

      case 'agent.created':
        this.patch({
          agents: [...s.agents.filter((a) => a.id !== event.agent.id), event.agent],
          previous: s.previous.filter((a) => a.id !== event.agent.id),
        });
        return;

      case 'agent.ended': {
        const already = s.previous.some((a) => a.id === event.agent.id);
        this.patch({
          agents: s.agents.filter((a) => a.id !== event.agent.id),
          previous: already
            ? s.previous.map((a) => (a.id === event.agent.id ? event.agent : a))
            : [event.agent, ...s.previous],
        });
        return;
      }

      case 'agent.updated':
        this.patch({ agents: s.agents.map((a) => (a.id === event.agent.id ? event.agent : a)) });
        return;

      case 'spaces.updated':
        this.setSpaces(event.spaces);
        return;

      case 'agent.status': {
        // A turn that ended in an error never becomes a message, so what it
        // streamed would stay in the chat above the error box.
        const streaming = event.status === 'error' && s.streaming.has(event.agentId) ? new Map(s.streaming) : s.streaming;
        if (streaming !== s.streaming) streaming.delete(event.agentId);
        this.patch({
          agents: s.agents.map((a) =>
            a.id === event.agentId
              ? { ...a, status: event.status, lastError: event.lastError, errorType: event.errorType, errorAction: event.errorAction, ...('run' in event ? { run: event.run } : {}) }
              : a,
          ),
          streaming,
        });
        return;
      }

      case 'agent.bubble':
        this.patch({
          agents: s.agents.map((a) => (a.id === event.agentId ? { ...a, bubble: event.bubble, bubblePlain: event.plain } : a)),
        });
        return;

      case 'agent.activity':
        this.patch({
          agents: s.agents.map((a) => (a.id === event.agentId ? { ...a, activity: event.activity } : a)),
        });
        return;

      case 'agent.memory':
        for (const fn of this.memoryListeners) fn(event.agentId, event.memory);
        return;

      case 'worker.usage.changed':
        for (const fn of this.workerUsageListeners) fn(event.workerId);
        return;

      case 'agent.permission':
        this.patch({
          agents: s.agents.map((a) =>
            a.id === event.agentId ? { ...a, pendingPermission: event.request } : a,
          ),
        });
        return;

      case 'agent.question':
        this.patch({
          agents: s.agents.map((a) =>
            a.id === event.agentId ? { ...a, pendingQuestion: event.request } : a,
          ),
        });
        return;

      case 'agent.thought':
        // Mostly the same thought again, sent as a sign of life, which heardAt
        // above has already taken. Only a new one is worth a re-render.
        if ((s.agents.find((a) => a.id === event.agentId)?.thought ?? null) === event.text) return;
        this.patch({ agents: s.agents.map((a) => (a.id === event.agentId ? { ...a, thought: event.text } : a)) });
        return;

      case 'agent.message.delta': {
        const streaming = new Map(s.streaming);
        streaming.set(event.agentId, (streaming.get(event.agentId) ?? '') + event.text);
        this.patch({ streaming });
        return;
      }

      case 'agent.message': {
        // The finished message supersedes whatever was streaming.
        const streaming = new Map(s.streaming);
        streaming.delete(event.message.agentId);
        const same = (m: Message) => m.id === event.message.id && m.agentId === event.message.agentId;
        this.patch({ messages: s.messages.some(same) ? s.messages.map((m) => (same(m) ? event.message : m)) : [...s.messages, event.message], streaming });
        for (const fn of this.messageListeners) fn(event.message);
        return;
      }

      case 'agent.messages': {
        // A different conversation is open, so this agent's messages are
        // replaced rather than added to.
        const streaming = new Map(s.streaming);
        streaming.delete(event.agentId);
        this.patch({
          messages: [...s.messages.filter((m) => m.agentId !== event.agentId), ...event.messages],
          streaming,
        });
        return;
      }

      case 'agent.removed': {
        const streaming = new Map(s.streaming);
        streaming.delete(event.agentId);
        this.patch({
          agents: s.agents.filter((a) => a.id !== event.agentId),
          streaming,
          selectedAgentId: s.selectedAgentId === event.agentId ? null : s.selectedAgentId,
        });
        this.panels.delete(event.agentId);
        return;
      }

      case 'idea.updated': {
        // Newest change first, the order the board shows within a lane.
        const others = s.ideas.filter((i) => i.id !== event.idea.id);
        this.patch({ ideas: [event.idea, ...others] });
        return;
      }

      case 'game.update':
        this.patch({ game: event.game, done: event.done });
        return;

      case 'onboarding':
        this.patch({ onboarding: event.onboarding });
        return;

      case 'queue.update':
        this.patch({ queue: event.queue });
        return;

      case 'goal.updated':
        this.patch({ goals: withGoal(this.state.goals, event.goal) });
        return;

      case 'toast':
        if (event.toast.kind === 'error' && event.toast.code) for (const fn of this.errorListeners) fn(event.toast.code, event.toast.text);
        for (const fn of this.toastListeners) fn(event.toast);
        return;

      case 'tracking':
        for (const fn of this.trackingListeners) fn(event.fact, event.progress);
        return;

      case 'agent.stream':
        // The raw stream is kept server-side; the chat shows tool chips instead.
        return;

      case 'remote':
        this.patch({ remote: event.remote });
        return;

      case 'slack':
        this.patch({ slack: event.slack });
        return;

      case 'remote.token':
        for (const fn of this.remoteTokenListeners) fn();
        return;

      case 'ui.open':
        for (const fn of this.uiOpenListeners) fn(event.target);
        return;

      case 'ui.space':
        this.switchSpace(event.spaceId);
        return;

      case 'settings.changed':
        for (const fn of this.settingsChangedListeners) fn(event.id);
        return;

      case 'report.unlocked':
        for (const fn of this.reportUnlockedListeners) fn(event.url);
        return;

      case 'preview':
        for (const fn of this.previewListeners) fn(event.agentId, event.preview);
        return;

      case 'preview.open':
        for (const fn of this.previewOpenListeners) fn(event.agentId);
        return;
    }
  }

  selectedAgent(): Agent | null {
    const id = this.state.selectedAgentId;
    if (!id) return null;
    return this.state.agents.find((a) => a.id === id) ?? this.state.previous.find((a) => a.id === id) ?? null;
  }

  /** Replaces one worker's transcript, as when a different saved chat is opened. */
  replaceMessages(agentId: string, messages: Message[]): void {
    this.patch({ messages: [...this.state.messages.filter((m) => m.agentId !== agentId), ...messages] });
  }

  /**
   * Opens a worker's panel. Goes through here rather than patching the id
   * directly so that the History list and the Fire confirmation never carry
   * over from the worker that was open before. Opening one from a toast says
   * so, for when it takes the office to another space.
   */
  selectAgent(agentId: string | null, via: Extract<SpaceVia, 'worker' | 'toast'> = 'worker'): void {
    // A worker in another space is shown there, so that space comes first.
    const agent = agentId ? this.state.agents.find((a) => a.id === agentId) : undefined;
    const spaceId = agent && !agent.builtInPam ? spaceOfAgent(agent, this.state.agents) : this.state.currentSpaceId;
    const space = spaceId !== this.state.currentSpaceId ? this.state.spaces.find((sp) => sp.id === spaceId) : undefined;
    if (space) this.rememberChat();
    this.patch({
      ...(space ? { currentSpaceId: space.id, room: roomOf(space, this.state.room) } : {}),
      selectedAgentId: agentId,
      showHistory: false,
      confirmFire: false,
      showApprovals: false,
      lastError: null,
    });
    if (space) {
      this.tellView(space.id);
      for (const fn of this.spaceListeners) fn(via);
    }    // The note Pam left is read once her chat is open.
    if (agent?.builtInPam && agent.bubble === PAM_NOTE_BUBBLE) void api.pamOpened().catch(() => {});
  }

  /** Opens Settings on its Memory tab, over Hire and Workers and in place of Ideas and Messages, on a repo if one is given, and on one of its lessons. */
  openMemory(repo: string | null = null, memoryId: number | null = null): void {
    this.patch({
      settingsOpen: true, memoryOpen: true, memoryRepo: repo, memoryFocus: memoryId === null ? null : { id: memoryId },
      ideasOpen: false, messagesOpen: false,
    });
  }

  messagesFor(agentId: string): Message[] {
    return this.state.messages.filter((m) => m.agentId === agentId);
  }

  /**
   * Repos are reference data rather than state, so they are pulled rather
   * than pushed. A failure is quietly tolerated: the picker just falls back
   * to whatever the server would have chosen on its own.
   */
  async loadRepos(refresh = false): Promise<void> {
    try {
      this.patch({ repos: (await api.repos(refresh)).repos });
    } catch {
      // Nothing to tell him; the hire still works.
    }
  }
}

/** The goals with one changed: replaced where it was, or first as the newest; a discarded one leaves the list. */
export function withGoal(goals: readonly Goal[], goal: Goal): Goal[] {
  const others = goals.filter((g) => g.id !== goal.id);
  if (goal.state === 'discarded') return others;
  return goals.some((g) => g.id === goal.id) ? goals.map((g) => (g.id === goal.id ? goal : g)) : [goal, ...others];
}
