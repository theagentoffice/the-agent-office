import {
  autoWorkerName,
  DEFAULT_LOOK,
  displayKey,
  fitsAssignment,
  isRepoPersonaId,
  nearestModel,
  projectOf,
  RUNNER_CHOICES,
  runnerLabel,
  sortTickets,
  splitTicketId,
  TICKET_SORT_FIELDS,
  TICKET_SORTS,
  type Agent,
  type Health,
  type HireRequest,
  type ModelMenu,
  type PickedSource,
  type Persona,
  type RepoPersona,
  type RunnerChoice,
  type SourceId,
  type SpaceHire,
  type Ticket,
  type WorkerLook,
  type WorkerSetup,
  NO_SOURCE,
  WORKER_NAME_MAX,
} from '@shared';
import { api, toUpload } from '../net/client.js';
import { portrait } from '../scene/portrait.js';
import { boardSource, connectedSources, sourceStatus, spaceFull, trackerQuery, type Store, type TrackerFound, type UiState } from '../state/store.js';
import { attachTray, wireFileDrop } from './attach.js';
import { mountVoice } from './voice.js';
import { $, ago, attachButton, clear, dropdown, el, matches, searchClear } from './dom.js';
import { CLASSIC_SIDE_SIZE, CLASSIC_SIDE_SPLIT_SIZE, mountPanelResize } from './panel-resize.js';
import { afterHire, classicSide } from './classic.js';
import { hireRunnerChoice, hireRunnerView, openRunnerSettings, runnerMenu, type HireRunnerView } from './runners.js';
import { hireKind, rememberedPick, repoMultiPicker, repoPatch, stillPicked, type RepoPickerState } from './repo-field.js';
import { filledSetup, setupControls, setupLines } from './setup.js';
import { currentKey, withKey } from './shortcuts.js';

/** Why no hire control works in a space with a worker at every desk. */
export const SPACE_FULL = 'This space is full. Switch spaces or add one.';

type HireState = Pick<UiState, 'enabledRunners' | 'health' | 'runner' | 'runnerDefaults' | 'workerDefaults'>;

/** The agent Hire shows in the space on screen: the one saved there while it is ready, else the one in Settings. */
export function spaceRunnerView(state: HireState, hire: SpaceHire): HireRunnerView {
  return hireRunnerView(state.enabledRunners, state.health.runners, state.runner, hire.runner);
}

/**
 * What a hire in the space on screen starts from: its agent, that agent's
 * models and efforts, and its model and effort from Settings. A card's own
 * pick is that card's alone (ASK-226).
 */
export function spaceSetup(state: HireState, hire: SpaceHire): { runner: RunnerChoice | null; menu: ModelMenu; setup: WorkerSetup } {
  const view = spaceRunnerView(state, hire);
  const runner = view.kind === 'pick' ? view.value : null;
  if (!runner || runner === state.runner) return { runner, menu: state.health.modelMenu, setup: state.workerDefaults };
  const menu = runnerMenu(runner, state.health.runners[runner]) ?? { models: [], efforts: [] };
  return { runner, menu, setup: { permission: state.workerDefaults.permission, ...state.runnerDefaults[runner] } };
}

/** A card's own pick, and the agent it was made on. */
export interface CardPick {
  runner: RunnerChoice | null;
  setup: WorkerSetup;
}

/**
 * What a card hires on: its own pick while the agent it was made on is still
 * the space's; on any other agent, that agent's own model and effort, as the
 * phone does. The permission level is the agent's to keep either way.
 */
export function cardSetup(pick: CardPick | undefined, runner: RunnerChoice | null, start: WorkerSetup): WorkerSetup {
  if (!pick) return start;
  if (pick.runner === runner) return pick.setup;
  return { ...start, permission: pick.setup.permission };
}

export const countsAgainstHireLimit =(agent: Pick<Agent, 'builtInPam' | 'status'>): boolean =>
  !agent.builtInPam && (agent.status === 'starting' || agent.status === 'working' || agent.status === 'needs_you');

/** The hire panel: connected tracker tickets, 8090 work orders, a free-form ask, and done work behind a tab. */
export function mountTicketPanel(store: Store): void {
  const panel = $<HTMLElement>('ticketPanel');
  const list = $<HTMLElement>('ticketList');
  mountPanelResize(panel, $<HTMLElement>('ticketResize'), [CLASSIC_SIDE_SIZE, CLASSIC_SIDE_SPLIT_SIZE], classicSide);
  const refreshBtn = $<HTMLButtonElement>('refreshTickets');

  const openTickets = $<HTMLButtonElement>('openTickets');
  openTickets.addEventListener('click', () =>
    store.patch({ ticketPanelOpen: !store.state.ticketPanelOpen, settingsOpen: false, workersOpen: false, goalsOpen: false, ideasOpen: false, messagesOpen: false, memoryOpen: false }),
  );
  // Nobody can be hired into a full space, so Hire says so rather than opening.
  let shownFull: boolean | null = null;
  store.subscribe(() => {
    const full = store.isSpaceFull();
    if (full === shownFull) return;
    shownFull = full;
    openTickets.disabled = full;
    openTickets.title = full ? SPACE_FULL : withKey('Hire', currentKey('hire'));
  });
  $('closeTickets').addEventListener('click', () => store.patch({ ticketPanelOpen: false }));
  for (const menu of [$<HTMLDetailsElement>('ticketFilter'), $<HTMLDetailsElement>('ticketSort')]) {
    document.addEventListener('pointerdown', (e) => {
      if (menu.open && !menu.contains(e.target as Node)) menu.open = false;
    });
    menu.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || !menu.open) return;
      e.stopPropagation();
      menu.open = false;
      menu.querySelector('summary')?.focus();
    });
  }
  const ticketSearch = $<HTMLInputElement>('ticketSearch');
  ticketSearch.addEventListener('input', () => store.patch({ ticketSearch: ticketSearch.value }));
  searchClear(ticketSearch);

  refreshBtn.addEventListener('click', async () => {
    refreshBtn.disabled = true;
    refreshBtn.classList.add('busy');
    try {
      await api.refreshTickets();
    } catch (err) {
      store.fail('tickets', err);
    } finally {
      refreshBtn.disabled = false;
      refreshBtn.classList.remove('busy');
    }
  });

  // Built once and kept, so what the user has typed and picked in it outlives the
  // board being redrawn around it.
  const ask = askCard(store);

  let drawnRunner = '';
  store.subscribe((state) => {
    const key = JSON.stringify(spaceRunnerView(state, store.spaceHire()));
    if (key === drawnRunner) return;
    drawnRunner = key;
    renderRunner(store);
  });

  // A redraw throws away whatever the user is in the middle of in the list: a
  // dropdown he has open, a click halfway through. A working agent sends
  // several events a second, so the list is redrawn only when something it
  // shows has changed.
  let drawn: unknown[] = [];
  store.subscribe(() => {
    const inputs = boardInputs(store.state);
    if (inputs.length === drawn.length && inputs.every((v, i) => v === drawn[i])) return;
    drawn = inputs;
    render(store, panel, list, ask);
  });
}

/** Everything the panel shows comes from these. */
function boardInputs(s: Store['state']): unknown[] {
  return [s.ticketPanelOpen, s.ticketSearch, s.trackerFound, ...cardInputs(s)];
}

/** Everything the filtered tickets and their cards come from, which Home lists too. */
export function cardInputs(s: Store['state']): unknown[] {
  return [
    s.filterMine,
    s.filterUnassigned,
    s.ticketSort,
    s.filterSource,
    s.filterStatuses,
    s.filterRepos,
    s.tickets,
    s.repos,
    s.queue,
    s.health,
    s.limits,
    s.workerDefaults,
    s.autoApprove,
    s.personas,
    s.repoPersonas,
    // Which tickets have someone on them, not what each one is doing.
    s.agents.map((a) => a.ticketKey).join('\n'),
    // How many count against the running-worker limit, so a card is let go of the limit as soon as one goes idle.
    s.agents.filter(countsAgainstHireLimit).length,
    s.currentSpaceId,
    // The agent the space saved, which the cards start from. Not its repo, which a tick on a card saves, so the list stays open.
    s.spaces.find((sp) => sp.id === s.currentSpaceId)?.hire?.runner,
    s.runner,
    s.runnerDefaults,
    s.enabledRunners,
    spaceFull(s.agents, s.currentSpaceId, s.limits.deskCount),
  ];
}

function render(store: Store, panel: HTMLElement, list: HTMLElement, ask: AskCard): void {
  const { state } = store;
  panel.hidden = !state.ticketPanelOpen;
  if (panel.hidden) {
    $<HTMLDetailsElement>('ticketFilter').open = false;
    $<HTMLDetailsElement>('ticketSort').open = false;
    return;
  }

  $('ticketSub').textContent = sourceSummary(state.health);

  const connected = connectedSources(state.health);
  const filtered = filterBoard(state, withFound(state.tickets, state.trackerFound.tickets));
  const { picked, noSource, shown, inSource, inAssignment, inStatus } = filtered;
  renderSourceFilter(store, connected, picked, inSource);
  renderSort(store);

  // Rebuilt around the ask card and the Tickets heading rather than through
  // them: taking either out of the page, even to put it straight back, drops
  // the focus in it and closes its dropdown.
  const head = $<HTMLElement>('ticketsHead');
  for (const child of [...list.childNodes]) if (child !== ask.node && child !== head) child.remove();
  if (ask.node.parentNode !== list) list.insertBefore(ask.node, head);

  const tracker = state.health.tracker;
  if (!noSource && !connected.includes(tracker.id) && tracker.status === 'unconfigured') {
    list.appendChild(connectTrackerCard(store, tracker.id));
  }
  for (const failure of sourceFailures(state.health, shown)) list.appendChild(sourceErrorCard(store, failure));

  const queued = new Set(state.queue.map((q) => q.ticketKey));
  const matched = foundFor(state.trackerFound, trackerQuery(state).text);
  const searched = (t: Ticket): boolean =>
    matched.has(t.key) || matches(state.ticketSearch, [displayKey(t.key), t.summary, t.type, t.status?.replace(/_/g, ' ')]);
  const open = inStatus.filter(searched);
  const hiddenMatches = inSource.filter((t) => !inAssignment.includes(t) && searched(t));

  const running = state.agents.filter(countsAgainstHireLimit).length;
  const deskFree = running < state.limits.maxConcurrentAgents;
  const full = store.isSpaceFull();
  ask.update(deskFree, full);
  if (noSource) {
    list.appendChild(el('div', 'empty', boardEmpty(state, filtered)!));
    return;
  }
  renderOpen(store, list, { open, inStatus, hiddenMatches, filtered, queued, deskFree, full });
}

type BoardState = Pick<UiState, 'health' | 'filterSource' | 'filterMine' | 'filterUnassigned' | 'filterRepos' | 'filterStatuses' | 'ticketSort' | 'agents' | 'tickets'>;

/** The board narrowed by the space's Filter, a step at a time, before Hire's search. */
export interface FilteredBoard {
  picked: PickedSource | null;
  noSource: boolean;
  source: SourceId | null;
  shown: SourceId[];
  /** Nobody is working on these, in the space's Sort order, from the picked source. */
  inSource: Ticket[];
  inAssignment: Ticket[];
  /** What fits every box ticked under Filter. */
  inStatus: Ticket[];
  /** The GitHub repos ticked under Filter. */
  repos: string[];
}

/** What the space's Filter lets through, which Hire and Home both list, so the two always agree. */
export function filterBoard(state: BoardState, tickets: Ticket[]): FilteredBoard {
  const picked = boardSource(state.health, state.filterSource);
  const noSource = picked === NO_SOURCE;
  const source = noSource ? null : picked;
  const shown = source ? [source] : [];
  const working = new Set(state.agents.map((a) => a.ticketKey));
  const inSource = sortTickets(tickets, state.ticketSort).filter((t) => !working.has(t.key) && shown.includes(t.source));
  const inAssignment = inSource.filter((t) =>
    fitsAssignment(t, { mine: state.filterMine, unassigned: state.filterUnassigned }),
  );
  // Repos are GitHub's alone; ones ticked stay saved while another source is picked.
  const repos = source === 'github' ? state.filterRepos : [];
  const inStatus = inAssignment.filter((t) => fitsRepo(t, repos) && fitsStatus(t, state.filterStatuses));
  return { picked, noSource, source, shown, inSource, inAssignment, inStatus, repos };
}

/** Why the Filter lets no ticket through, or null when some fit. */
export function boardEmpty(state: BoardState, { noSource, shown, inSource, inAssignment, inStatus, repos }: FilteredBoard): string | null {
  if (noSource) return 'No ticket source for this space.';
  if (inStatus.length) return null;
  if (inSource.length && !inAssignment.length) {
    return 'No available ticket fits the Assignment ticked under Filter. Untick it to see everything.';
  }
  if (inSource.length) {
    const ticked = [repos.length ? 'Repo' : null, state.filterStatuses.length ? 'Status' : null].filter(Boolean).join(' and ');
    return `No available ticket fits the ${ticked || 'Status'} ticked under Filter. Untick them to see everything.`;
  }
  const shownTickets = state.tickets.filter((t) => shown.includes(t.source));
  return !shown.length
    ? 'Nothing is connected. Connect a tracker or 8090 in Settings, or ask for anything above.'
    : shownTickets.length
      ? 'Every ticket on the board already has a worker.'
      : `Nothing open is available. New ${shown.map((s) => SOURCE_NOUN[s]).join(' and ')} show up here.`;
}

function renderOpen(
  store: Store,
  list: HTMLElement,
  { open, inStatus, hiddenMatches, filtered, queued, deskFree, full }: {
    open: Ticket[];
    inStatus: Ticket[];
    hiddenMatches: Ticket[];
    filtered: FilteredBoard;
    queued: Set<string>;
    deskFree: boolean;
    /** The space on screen has a worker at every desk. */
    full: boolean;
  },
): void {
  const { state } = store;

  const { busy, errors } = state.trackerFound;
  if (busy) {
    const searching = el('div', 'm tracker-searching', 'Searching your trackers…');
    searching.setAttribute('role', 'status');
    list.appendChild(searching);
  }
  for (const error of errors) list.appendChild(el('div', 'empty', error));
  if (!open.length && busy) return;

  if (!open.length && state.ticketSearch.trim() && hiddenMatches.length) {
    list.appendChild(el('div', 'empty', hiddenMatchHint(hiddenMatches)));
    return;
  }

  if (!open.length && inStatus.length) {
    list.appendChild(el('div', 'empty', `No ticket matches "${state.ticketSearch.trim()}".`));
    return;
  }

  if (!open.length) {
    list.appendChild(el('div', 'empty', boardEmpty(state, filtered)!));
    return;
  }

  for (const ticket of open) {
    list.appendChild(ticketCard(store, ticket, { deskFree, full, queued: queued.has(ticket.key) }));
  }

  if (!deskFree) {
    list.appendChild(
      el(
        'div',
        'empty',
        `${state.limits.maxConcurrentAgents} workers are already running, which is the limit. Answer or finish one to hire again.`,
      ),
    );
  }
}

interface AskCard {
  node: HTMLElement;
  update: (deskFree: boolean, full: boolean) => void;
}

/**
 * Hire a worker for something that has no work order.
 *
 * Sits above the board because plenty of what the user wants done never becomes an
 * 8090 ticket, and the office was previously unreachable for any of it.
 */
function askCard(store: Store): AskCard {
  const card = el('div', 'ticket ask');
  card.appendChild(el('b', null, 'Ask for anything'));
  card.appendChild(el('span', 'm', 'No work order needed. Pick a repo, or none at all to just research.'));

  const input = el('textarea', 'ask-input');
  input.rows = 2;
  input.placeholder = 'e.g. find out why the column lock test is flaky and fix it';
  // The paperclip sits in the box's corner, beside the mic when there is one.
  const picker = el('input');
  picker.type = 'file';
  picker.multiple = true;
  picker.hidden = true;
  picker.addEventListener('change', () => {
    files.add(picker.files ?? []);
    picker.value = '';
  });
  const attachBtn = attachButton('voice-attach');
  attachBtn.addEventListener('click', () => picker.click());
  const field = el('div', 'voice-field');
  field.append(input, attachBtn, picker);
  card.appendChild(field);

  // Files that explain the job go with the hire, so the worker has them from
  // its first turn instead of in a follow-up message.
  const attachList = el('div', 'attach-list');
  card.appendChild(attachList);
  const files = attachTray(attachList, { onError: (message) => store.fail('tickets', message) });
  wireFileDrop(card, input, (dropped) => files.add(dropped));

  // It starts on the repo last hired in in this space, and each tick is the space's next time.
  const repo = repoMultiPicker(store, {
    remembered: () => rememberedPick(store.state.repos, store.spaceHire()),
    onChange: () => {
      const saved = repoPatch(repo.pick());
      if (saved) store.saveHire(saved);
      setup.refresh();
    },
  });
  card.appendChild(repo.node);
  const setup = hireSetup(store, ASK_SETUP, () => repo.value().primary);
  card.appendChild(setup.node);
  // Another space shows its own repo; so does Hire opening, which may be after a pick on the phone, unless a path is typed.
  let shownSpace = store.state.currentSpaceId;
  let wasOpen = store.state.ticketPanelOpen;
  store.subscribe((state) => {
    const opened = state.ticketPanelOpen && !wasOpen;
    wasOpen = state.ticketPanelOpen;
    if (state.currentSpaceId === shownSpace && !(opened && !repo.pick().other)) return;
    shownSpace = state.currentSpaceId;
    repo.restart();
    setup.refresh();
  });

  const btn = el('button', 'btn small', 'Hire a worker');
  // Discuss hires the same worker, told to talk the request through and ask
  // its questions first. Its plan waits for Start work, even in full auto.
  const discussBtn = el('button', 'btn small primary', 'Discuss');
  btn.title = 'Reads your request and comes back with a plan';
  discussBtn.title = 'Talks your request through with you first, and comes up with a plan together';
  const buttons = [btn, discussBtn];
  // Off while a hire is on its way, and while the space on screen is full.
  let busy = false;
  let spaceIsFull = false;
  const setDisabled = (on: boolean) => {
    busy = on;
    buttons.forEach((b) => (b.disabled = on || spaceIsFull));
  };
  const hire = async (clicked: HTMLButtonElement, discuss: boolean) => {
    const task = input.value.trim();
    if (spaceIsFull) return;
    if (!task) {
      input.focus();
      return;
    }
    // Research is the only job allowed to run with no repo, so ticking "no
    // repo" implies it rather than failing with a rule the user never agreed to.
    // Ticking nothing at all is not the same, so that asks for a repo.
    const { primary: typed, extras } = repo.value();
    if (!hireKind(repo.pick(), typed)) {
      repo.open();
      return;
    }
    setDisabled(true);
    let path: string | null;
    try {
      path = await localRepo(store, typed, card, row);
    } catch (err) {
      store.fail('tickets', err);
      setDisabled(false);
      return;
    }
    if (typed && !path) {
      setDisabled(false);
      return;
    }
    const kind = path ? 'ask' : 'research';
    // Read only beside a repo of its own; with none it reads anywhere already.
    const extraRepos = path ? extras.filter((p) => p !== path) : [];

    // The space the hire goes to, which keeps its repo even if another is on screen by the time the desk is found.
    const spaceId = store.state.currentSpaceId;
    const label = clicked.textContent;
    clicked.textContent = 'Finding a desk…';
    try {
      const attachments = await Promise.all(files.files.map(toUpload));
      const agent = await api.hire({
        task,
        kind,
        ...(path ? { repo: path } : {}),
        ...(extraRepos.length ? { extraRepos } : {}),
        ...(attachments.length ? { attachments } : {}),
        ...(discuss ? { discuss: true } : {}),
        ...setup.value(),
        ...hireRunnerChoice(spaceRunnerView(store.state, store.spaceHire())),
        spaceId,
      });
      setup.forget();
      input.value = '';
      voice.sent();
      files.clear();
      repo.reset(path);
      // A path typed by hand is remembered once it has been hired in.
      if (path) store.saveHire({ repo: path, extraRepos: extraRepos.length ? extraRepos : null }, spaceId);
      void store.loadRepos(); // a path typed by hand is now one of his repos
      store.patch({ ticketPanelOpen: false, ...afterHire(store.state.view) });
      store.selectAgent(agent.id);
    } catch (err) {
      store.fail('tickets', err);
    } finally {
      setDisabled(false);
      clicked.textContent = label;
    }
  };

  btn.addEventListener('click', () => void hire(btn, false));
  discussBtn.addEventListener('click', () => void hire(discussBtn, true));
  // Enter sends, so a one-line request does not need a trip to the mouse.
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void hire(discussBtn, true);
    }
  });

  const row = el('div', 'row hire-actions');
  row.append(btn, discussBtn);
  card.appendChild(row);
  const voice = mountVoice(store, input, { in: card, before: row });

  const atLimit = el('span', 'why', 'The running-worker limit is reached, so this one would wait at the door.');
  const spaceNote = el('span', 'why', SPACE_FULL);
  card.append(atLimit, spaceNote);
  return {
    node: card,
    update: (deskFree, full) => {
      atLimit.hidden = deskFree || full;
      spaceNote.hidden = !full;
      spaceIsFull = full;
      setDisabled(busy);
      btn.title = full ? SPACE_FULL : 'Reads your request and comes back with a plan';
      discussBtn.title = full ? SPACE_FULL : 'Talks your request through with you first, and comes up with a plan together';
      repo.refresh();
      setup.refresh();
    },
  };
}

/**
 * Choices made on a hire card, by ticket. The board is rebuilt whenever the
 * tickets refresh, and a model picked a minute ago should still be picked.
 */
const chosenSetup = new Map<string, CardPick>();
const chosenPersona = new Map<string, string>();
const chosenName = new Map<string, string>();
const chosenRepos = new Map<string, RepoPickerState>();

/** Where a ticket card's repo pick is kept: by ticket, and by space too for a ticket with no repo of its own, whose pick is that space's. */
export function ticketRepoKey(ticket: Pick<Ticket, 'key' | 'repo'>, spaceId: string): string {
  return ticket.repo ? ticket.key : `${spaceId}\u0000${ticket.key}`;
}
/** The random first name a card suggests, kept so it does not change under the reader. */
const suggestedFirst = new Map<string, string>();
const openSetup = new Set<string>();
const ASK_SETUP = '\u0000ask';

/**
 * Who to hire: an agent, which brings its setup, look, instructions and
 * name. Persona selection is explicit in a picker; worker settings remain
 * available separately so one button does not have two unrelated meanings.
 */
function hireSetup(
  store: Store,
  key: string,
  /** The repo picked for the hire, by path; its agents are offered first. */
  repoPath: () => string | null,
): {
  node: HTMLElement;
  value: () => Pick<HireRequest, 'persona' | 'name'> & WorkerSetup;
  forget: () => void;
  refresh: () => void;
} {
  const wrap = el('div', 'hire-setup');

  // The agent summary stays visible, with an explicit picker action.
  const line = el('div', 'row setup-line');
  const lineText = el('div', 'setup-line-text');
  const actions = el('div', 'setup-actions');
  const chooseButton = el('button', 'btn small ghost', 'Choose agent');
  chooseButton.type = 'button';
  chooseButton.setAttribute('aria-haspopup', 'dialog');
  const settingsButton = el('button', 'btn small ghost', 'Worker settings');
  settingsButton.type = 'button';
  actions.append(chooseButton, settingsButton);
  line.append(lineText, actions);
  wrap.appendChild(line);

  const repoAgents = (): RepoPersona[] => {
    const path = repoPath();
    return path ? store.state.repoPersonas.filter((p) => p.repoPath === path) : [];
  };
  const persona = (): Persona | RepoPersona | undefined => {
    const id = chosenPersona.get(key);
    if (!id) return undefined;
    return isRepoPersonaId(id) ? repoAgents().find((p) => p.id === id) : store.state.personas.find((p) => p.id === id);
  };
  const body = el('div', 'hire-setup-body');

  const picker = el('dialog', 'agent-picker');
  picker.setAttribute('aria-label', 'Choose an agent');
  const pickerHead = el('div', 'agent-picker-head');
  pickerHead.append(
    el('div', 'agent-picker-title', 'Choose an agent'),
    el('p', 'm', 'Pick a global agent or one defined by the selected repository.'),
  );
  const closePicker = el('button', 'btn small ghost', 'Close');
  closePicker.type = 'button';
  closePicker.addEventListener('click', () => picker.close());
  pickerHead.appendChild(closePicker);
  picker.appendChild(pickerHead);

  // Empty means the automatic name, which the placeholder shows.
  const nameRow = el('label', 'setup-field');
  nameRow.appendChild(el('span', 'setup-label', 'Name'));
  const nameInput = el('input', 'setup-name');
  nameInput.type = 'text';
  nameInput.maxLength = WORKER_NAME_MAX;
  nameInput.value = chosenName.get(key) ?? '';
  nameInput.addEventListener('input', () => {
    if (nameInput.value.trim()) chosenName.set(key, nameInput.value);
    else chosenName.delete(key);
    describe();
  });
  nameRow.appendChild(nameInput);

  const pickerContent = el('div', 'agent-picker-content');
  const globalSection = el('section', 'agent-picker-section');
  globalSection.appendChild(el('h4', null, 'Global agents'));
  const globalList = el('div', 'agent-list');
  globalList.setAttribute('role', 'radiogroup');
  globalList.setAttribute('aria-label', 'Global agents');
  globalSection.appendChild(globalList);
  pickerContent.appendChild(globalSection);
  const repoSection = el('section', 'agent-picker-section repo-agent-box');
  repoSection.setAttribute('role', 'radiogroup');
  pickerContent.appendChild(repoSection);
  picker.appendChild(pickerContent);
  wrap.appendChild(picker);
  // Outside the picker, since picking an agent changes the name it suggests.
  body.appendChild(nameRow);

  // Filled again when the personas or the repo change: the ask card outlives
  // the first snapshot, which is where the lists come from.
  let listed: unknown[] = [];
  const tiles: Array<{ id: string; node: HTMLButtonElement }> = [];
  const markPicked = (): void => {
    const picked = persona()?.id ?? '';
    for (const t of tiles) t.node.setAttribute('aria-checked', String(t.id === picked));
  };
  const agentRow = (id: string, title: string, description: string, look: WorkerLook, hint: string): HTMLButtonElement => {
    const row = el('button', 'agent-list-row');
    row.type = 'button';
    row.setAttribute('role', 'radio');
    if (hint) row.title = hint;
    const url = portrait(look, id || 'none');
    if (url) {
      const img = el('img');
      img.src = url;
      img.alt = '';
      row.appendChild(img);
    }
    const text = el('span', 'agent-list-text');
    text.append(el('b', null, title), el('span', 'm', description || 'No description'));
    row.appendChild(text);
    row.addEventListener('click', () => choose(id));
    tiles.push({ id, node: row });
    return row;
  };
  const fillRepoAgents = (agents: RepoPersona[]): void => {
    clear(repoSection);
    repoSection.hidden = !agents.length;
    if (!agents.length) return;
    const repo = agents[0]!.repo;
    repoSection.setAttribute('aria-label', `Agents from ${repo}`);
    repoSection.appendChild(el('h4', null, `From ${repo}`));
    for (const p of agents) {
      repoSection.appendChild(agentRow(
        p.id,
        p.title,
        p.description,
        p.look,
        [p.description, `Defined in ${p.repo}'s ${p.file}. Edit it there.`].filter(Boolean).join('\n\n'),
      ));
    }
  };
  const fill = (): void => {
    const agents = repoAgents();
    const inputs = [store.state.personas, store.state.repoPersonas, repoPath()];
    if (inputs.every((v, i) => v === listed[i])) return;
    listed = inputs;
    const own = store.state.personas;
    clear(globalList);
    tiles.length = 0;
    fillRepoAgents(agents);
    const options: Array<{ id: string; name: string; description: string; look: WorkerLook; hint: string }> = [
      { id: '', name: 'No agent', description: 'Use the worker defaults without additional instructions.', look: DEFAULT_LOOK, hint: 'The defaults from Settings, no extra instructions' },
      ...own.map((p) => ({ id: p.id, name: p.name, description: p.description || p.instructions, look: p.look, hint: p.instructions })),
    ];
    for (const o of options) {
      globalList.appendChild(agentRow(o.id, o.name, o.description, o.look, o.hint));
    }
    markPicked();
  };
  fill();

  // A repo agent runs as the defaults do, on the model its file names or the nearest the runner has.
  // Otherwise the defaults from Settings.
  const space = () => spaceSetup(store.state, store.spaceHire());
  // A card's own pick stays in the space it was made in; another space shows what was saved there.
  const setupKey = () => `${store.state.currentSpaceId}\u0000${key}`;
  const current = (): WorkerSetup => {
    const p = persona();
    const { runner, menu, setup: defaults } = space();
    const setup = p && 'agentModel' in p ? { ...defaults, model: nearestModel(p.agentModel, menu) } : (p ?? defaults);
    return cardSetup(chosenSetup.get(setupKey()), runner, filledSetup(setup, defaults, menu));
  };
  const pick = (setup: WorkerSetup): void => void chosenSetup.set(setupKey(), { runner: space().runner, setup });
  // Names are random, so the card picks one, shows it and sends it: the
  // worker gets the name the card showed. Picked again only if someone else
  // has taken it since.
  const autoName = (): string => {
    const taken = store.state.agents.map((a) => a.name);
    const used = new Set(taken.map((n) => (n.split(' - ').pop() ?? n).toLowerCase()));
    let first = suggestedFirst.get(key);
    if (!first || used.has(first.toLowerCase())) {
      first = autoWorkerName(null, taken);
      suggestedFirst.set(key, first);
    }
    const p = persona();
    return p ? `${p.name} - ${first}` : first;
  };
  const describe = (): void => {
    const p = persona();
    const typed = chosenName.get(key)?.replace(/\s+/g, ' ').trim();
    nameInput.placeholder = autoName();
    const who = typed ? (p ? `${typed} (${p.name})` : typed) : autoName();
    clear(lineText);
    // Permission has its own dropdown below, so it is not said twice.
    const lines = setupLines(current(), space().menu).filter((l) => l.label !== 'Permission');
    for (const line of [{ label: 'Agent', text: who }, ...lines]) {
      const row = el('span', 'm setup-line-row');
      row.append(el('span', 'setup-label', `${line.label}:`), el('span', null, line.text));
      lineText.appendChild(row);
    }
    drawPermission();
  };

  // Always on the card, as the hire's one safety choice: Worker settings
  // holds the rest. The worker's chat settings change it later. Auto mode
  // overrides every level, so it is hidden while that is on.
  const permissionSlot = el('div', 'hire-permission');
  wrap.appendChild(permissionSlot);
  let shownPermission: string | null = null;
  function drawPermission(): void {
    permissionSlot.hidden = store.state.autoApprove;
    const setup = current();
    if (setup.permission === shownPermission) return;
    shownPermission = setup.permission;
    clear(permissionSlot);
    permissionSlot.appendChild(setupControls(setup, space().menu, (picked) => {
      pick({ ...current(), permission: picked.permission });
      describe();
    }, { model: false }).node);
  }
  describe();

  let controls: HTMLElement | null = null;
  // The agent and models the open controls list, so another agent gets its own list.
  const menuKey = (): string => JSON.stringify([space().runner, space().menu]);
  let shownMenu = '';
  const show = (): void => {
    shownMenu = menuKey();
    controls = setupControls(current(), space().menu, (setup) => {
      // This card's alone: the other cards, and the next hire, start from the defaults.
      pick({ ...setup, permission: current().permission });
      describe();
    }, { permission: false }).node;
    body.appendChild(controls);
    wrap.appendChild(body);
    settingsButton.textContent = 'Done';
    settingsButton.setAttribute('aria-expanded', 'true');
    openSetup.add(key);
  };
  const hide = (): void => {
    controls?.remove();
    controls = null;
    body.remove();
    settingsButton.textContent = 'Worker settings';
    settingsButton.setAttribute('aria-expanded', 'false');
    openSetup.delete(key);
  };
  chooseButton.addEventListener('click', () => {
    if (!picker.open) picker.showModal();
  });
  picker.addEventListener('click', (event) => {
    if (event.target === picker) picker.close();
  });
  settingsButton.addEventListener('click', () => (controls ? hide() : show()));
  if (openSetup.has(key)) show();
  else settingsButton.setAttribute('aria-expanded', 'false');

  // An agent brings its own setup, replacing anything changed by hand.
  function choose(id: string): void {
    if (id) chosenPersona.set(key, id);
    else chosenPersona.delete(key);
    chosenSetup.delete(setupKey());
    if (picker.open) picker.close();
    markPicked();
    describe();
    if (controls) {
      hide();
      show();
    }
  }

  return {
    node: wrap,
    value: () => {
      const p = persona();
      const { permission, model, effort } = current();
      const name = chosenName.get(key)?.trim() || autoName();
      return { ...(p ? { persona: p.id } : {}), name, permission, model, effort };
    },
    forget: () => {
      chosenSetup.delete(setupKey());
      chosenPersona.delete(key);
      chosenName.delete(key);
      suggestedFirst.delete(key);
      nameInput.value = '';
      if (picker.open) picker.close();
      markPicked();
      hide();
      describe();
    },
    refresh: () => {
      fill();
      describe();
      if (controls && menuKey() !== shownMenu) {
        hide();
        show();
      }
    },
  };
}

/**
 * Makes sure the repo typed for a hire is on this Mac. A folder is used as
 * it is; a GitHub name or link is cloned first, once the user says yes in the card,
 * or used where it was cloned before. Resolves the folder to hire with, the
 * empty value for no repo, or null when he cancels the clone.
 */
async function localRepo(store: Store, typed: string | null, card: HTMLElement, before: HTMLElement): Promise<string | null> {
  if (!typed) return typed;
  const found = await api.lookupRepo(typed);
  if (found.kind === 'path') return typed;
  if (found.alreadyCloned) return found.target;

  const box = el('div', 'clone-ask');
  box.appendChild(el('span', null, `${found.name} is not on this Mac yet. Clone it into ${found.target}?`));
  const actions = el('div', 'actions');
  const yes = el('button', 'btn small primary', 'Clone and hire');
  yes.type = 'button';
  const no = el('button', 'btn small', 'Cancel');
  no.type = 'button';
  actions.append(yes, no);
  box.appendChild(actions);
  card.insertBefore(box, before);

  const go = await new Promise<boolean>((resolve) => {
    yes.addEventListener('click', () => resolve(true));
    no.addEventListener('click', () => resolve(false));
  });
  if (!go) {
    box.remove();
    return null;
  }
  clear(box);
  box.appendChild(el('span', null, `Cloning ${found.name}… A big repo can take a minute or two.`));
  try {
    const { repo, repos } = await api.cloneRepo(typed);
    store.patch({ repos });
    return repo.path;
  } finally {
    box.remove();
  }
}

export function ticketCard(
  store: Store,
  ticket: Ticket,
  opts: { deskFree: boolean; full: boolean; queued: boolean },
): HTMLElement {
  const card = el('div', 'ticket');

  const head = el('div', 'row');
  const title = el('div', 'key');
  title.appendChild(sourceBadge(ticket.source));
  title.appendChild(el('b', null, displayKey(ticket.key)));
  if (!ticket.assignees.length) title.appendChild(el('span', 'unassigned', 'Unassigned'));
  if (isStale(store, ticket.source)) title.appendChild(el('span', 'stale', 'stale'));
  head.appendChild(title);
  if (ticket.url) head.appendChild(openInSource(ticket.url, ticket.key));
  card.appendChild(head);

  card.appendChild(el('span', 't', ticket.summary));

  const meta = [ticket.type, ticket.status?.replace(/_/g, ' '), ticket.phase ? `phase ${ticket.phase}` : null]
    .filter(Boolean)
    .join(' · ');
  if (meta) card.appendChild(el('span', 'm', meta));

  // 8090 does not say which repo a work order belongs to, so the office can
  // only guess at the default. Showing the guess, and letting it be changed,
  // beats quietly opening a worktree in the wrong checkout.
  const mustChoose = ticket.source !== '8090' && !ticket.repo;
  // A ticket with no repo of its own starts on the one last hired in in this space, and a pick for it is the space's next time.
  const remember = !ticket.repo;
  const repoKey = ticketRepoKey(ticket, store.state.currentSpaceId);
  const cached = chosenRepos.get(repoKey);
  const initial = remember ? stillPicked(cached, store.spaceHire()) : cached;
  const repo = repoMultiPicker(store, {
    allowNone: false,
    selected: ticket.repo,
    mustChoose,
    ...(initial ? { initial } : {}),
    ...(remember ? { remembered: () => rememberedPick(store.state.repos, store.spaceHire()) } : {}),
    onChange: () => {
      chosenRepos.set(repoKey, repo.saved());
      const saved = remember ? repoPatch(repo.pick()) : null;
      if (saved) store.saveHire(saved);
      setDisabled(Boolean(reason) || opts.queued || !repo.value().primary);
      setup.refresh();
    },
  });
  card.appendChild(repo.node);
  const setup = hireSetup(store, ticket.key, () => repo.value().primary);
  card.appendChild(setup.node);

  const reason = opts.full ? SPACE_FULL : !opts.deskFree ? 'The running-worker limit is reached.' : null;

  const btn = el('button', opts.queued ? 'btn small primary' : 'btn small', opts.queued ? 'Queued at the door' : 'Hire a worker');
  // Discuss hires the same worker, told to talk the ticket through and ask
  // its questions first. Its plan waits for Start work, even in full auto.
  const discussBtn = el('button', 'btn small primary', 'Discuss');
  if (!opts.queued) btn.title = opts.full ? SPACE_FULL : 'Reads the ticket and comes back with a plan';
  discussBtn.title = opts.full ? SPACE_FULL : 'Talks the ticket through with you first, and comes up with a plan together';
  const buttons = [btn, discussBtn];
  const setDisabled = (on: boolean) => buttons.forEach((b) => (b.disabled = on));
  setDisabled(Boolean(reason) || opts.queued || !repo.value().primary);
  const hire = async (clicked: HTMLButtonElement, discuss: boolean) => {
    const { primary: typed, extras } = repo.value();
    setDisabled(true);
    let path: string | null;
    try {
      path = await localRepo(store, typed, card, actions);
    } catch (err) {
      store.fail('hire', err);
      setDisabled(false);
      return;
    }
    if (typed && !path) {
      setDisabled(false);
      return;
    }
    // A clone of a typed repo lands at a new path; it is not also read beside itself.
    const extraRepos = extras.filter((p) => p !== path);
    // The space the hire goes to, which keeps its repo even if another is on screen by the time the desk is found.
    const spaceId = store.state.currentSpaceId;
    const label = clicked.textContent;
    clicked.textContent = 'Finding a desk…';
    try {
      const agent = await api.hire({
        ticketKey: ticket.key,
        ...(path ? { repo: path } : {}),
        ...(extraRepos.length ? { extraRepos } : {}),
        ...(discuss ? { discuss: true } : {}),
        ...setup.value(),
        ...hireRunnerChoice(spaceRunnerView(store.state, store.spaceHire())),
        spaceId,
      });
      setup.forget();
      chosenRepos.delete(repoKey);
      // A path typed by hand is remembered once it has been hired in, as on the ask card.
      if (remember && path) store.saveHire({ repo: path, extraRepos: extraRepos.length ? extraRepos : null }, spaceId);
      void store.loadRepos();
      store.patch({ ticketPanelOpen: false, ...afterHire(store.state.view) });
      store.selectAgent(agent.id);
    } catch (err) {
      store.fail('hire', err);
      setDisabled(false);
      clicked.textContent = label;
    }
  };
  btn.addEventListener('click', () => void hire(btn, false));
  discussBtn.addEventListener('click', () => void hire(discussBtn, true));
  const actions = el('div', 'row hire-actions');
  actions.append(btn, discussBtn);
  // Queued, the one button says so; a second would only repeat it.
  discussBtn.hidden = opts.queued;
  card.appendChild(actions);

  if (reason) card.appendChild(el('span', 'why', reason));
  return card;
}

/**
 * Opens the work order in 8090. An anchor rather than a button so the usual
 * browser affordances (middle click, copy link) still work.
 */
function openInSource(url: string, key: string): HTMLElement {
  const where = SOURCE_LABEL[splitTicketId(key)?.source ?? '8090'];
  const shown = displayKey(key);
  const link = el('a', 'btn small ghost', 'Open');
  const a = link as HTMLAnchorElement;
  a.href = url;
  a.target = '_blank';
  a.rel = 'noreferrer';
  a.title = `Open ${shown} in ${where}`;
  a.setAttribute('aria-label', `Open ${shown} in ${where}`);
  // The card is not itself clickable, but keep clicks from reaching the stage.
  a.addEventListener('click', (e) => e.stopPropagation());
  return link;
}

export const SOURCE_LABEL: Record<SourceId, string> = { jira: 'Jira', linear: 'Linear', github: 'GitHub', '8090': '8090' };
const SOURCE_NOUN: Record<SourceId, string> = {
  jira: 'Jira issues',
  linear: 'Linear issues',
  github: 'GitHub issues',
  '8090': '8090 work orders',
};


/** Every coding agent, as a dropdown lists them. */
export const RUNNERS: Array<{ value: RunnerChoice; label: string }> = RUNNER_CHOICES.map((value) => ({ value, label: runnerLabel(value) }));

/** The agent new hires go to: a pick of the ones turned on and ready, or a way to set one up. */
export function renderRunner(store: Store): void {
  const row = $<HTMLElement>('hireRunner');
  clear(row);
  row.className = 'hire-runner';
  const label = 'Agent for new hires';
  row.appendChild(el('span', 'm', label));
  const view = spaceRunnerView(store.state, store.spaceHire());
  if (view.kind === 'checking') {
    row.appendChild(el('span', 'hire-runner-name m', 'Checking coding agents…'));
    return;
  }
  if (view.kind === 'none' || view.kind === 'unavailable') {
    // The reason goes on a line of its own under the label and the link: beside
    // them it was squeezed into a narrow column several lines tall.
    row.className = 'hire-runner needs-setup';
    const setUp = el('button', 'link-button', 'Set up a coding agent');
    setUp.type = 'button';
    setUp.addEventListener('click', openRunnerSettings);
    row.appendChild(setUp);
    const why = view.kind === 'unavailable' ? view.error ?? `${runnerLabel(view.runner)} is not available.` : 'No coding agent is ready yet.';
    row.appendChild(withCode(el('span', 'hire-runner-why m'), why));
    return;
  }
  const options = RUNNERS.filter((r) => view.runners.includes(r.value));
  // The space's own; Settings keeps the default for spaces with none saved.
  const select = dropdown(options, view.value, label, (mode) => store.saveHire({ runner: mode }));
  row.appendChild(select);
}

/** Fills node with text, a command in backticks, such as `claude auth login`, shown as code. */
function withCode(node: HTMLElement, text: string): HTMLElement {
  text.split('`').forEach((part, i) => {
    if (part) node.appendChild(el(i % 2 ? 'code' : 'span', null, part));
  });
  return node;
}

/** Sort's two sections: what to sort by, then which way. Picking another field keeps the way (first or second) already chosen. */
function renderSort(store: Store): void {
  const pop = $<HTMLElement>('sortPop');
  const sort = store.state.ticketSort;
  const current = TICKET_SORTS.find((s) => s.value === sort) ?? TICKET_SORTS[0]!;
  const active = document.activeElement as HTMLInputElement;
  const focused = pop.contains(active) ? `${active.name}:${active.value}` : undefined;
  clear(pop);
  const radio = (name: string, value: string, text: string, checked: boolean, onPick: () => void): void => {
    const row = el('label', 'check');
    const input = el('input');
    input.type = 'radio';
    input.name = name;
    input.value = value;
    input.checked = checked;
    input.addEventListener('change', onPick);
    row.appendChild(input);
    row.appendChild(el('span', null, text));
    pop.appendChild(row);
  };
  pop.appendChild(el('span', 'setup-group', 'Sort by'));
  const way = TICKET_SORTS.filter((s) => s.field === current.field).indexOf(current);
  for (const { id, label } of TICKET_SORT_FIELDS) {
    radio('ticket-sort-field', id, label, id === current.field, () => {
      store.patch({ ticketSort: TICKET_SORTS.filter((s) => s.field === id)[way]!.value });
    });
  }
  pop.appendChild(el('span', 'setup-group', 'Direction'));
  for (const { value, direction } of TICKET_SORTS.filter((s) => s.field === current.field)) {
    radio('ticket-sort-direction', value, direction, value === sort, () => store.patch({ ticketSort: value }));
  }
  if (focused) {
    const [name, value] = focused.split(':');
    pop.querySelector<HTMLInputElement>(`input[name="${name}"][value="${value}"]`)?.focus();
  }
  // The button names the order only when it isn't the default.
  const name = $<HTMLElement>('sortName');
  name.hidden = sort === 'newest';
  name.textContent = current.label;
}

function renderSourceFilter(store: Store, connected: SourceId[], picked: PickedSource | null, tickets: Ticket[]): void {
  const pop = $<HTMLElement>('sourceFilter');
  const { state } = store;
  const focused = pop.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.filter : undefined;
  clear(pop);

  const box = (key: string, text: string, checked: boolean, onChange: (checked: boolean) => void, type = 'checkbox'): HTMLElement => {
    const label = el('label', 'check');
    const input = el('input');
    input.type = type;
    if (type === 'radio') input.name = 'ticket-source';
    input.checked = checked;
    input.dataset.filter = key;
    input.addEventListener('change', () => onChange(input.checked));
    label.appendChild(input);
    label.appendChild(el('span', null, text));
    return label;
  };
  const toggled = (list: string[], key: string, tick: boolean): string[] => {
    const picked = new Set(list);
    if (tick) picked.add(key);
    else picked.delete(key);
    return [...picked];
  };

  pop.appendChild(el('span', 'setup-group', 'Source'));
  for (const source of connected) {
    pop.appendChild(box(`source:${source}`, SOURCE_LABEL[source], source === picked, () =>
      store.patch({ filterSource: source }),
    'radio'));
  }
  pop.appendChild(box(`source:${NO_SOURCE}`, 'No source', picked === NO_SOURCE, () =>
    store.patch({ filterSource: NO_SOURCE }),
  'radio'));

  // With no source there are no tickets to narrow.
  if (picked !== NO_SOURCE) {
    pop.appendChild(el('span', 'setup-group', 'Assignment'));
    pop.appendChild(box('assigned-to-me', 'Assigned to me', state.filterMine, (checked) =>
      store.patch({ filterMine: checked }),
    ));
    pop.appendChild(box('unassigned', 'Unassigned', state.filterUnassigned, (checked) =>
      store.patch({ filterUnassigned: checked }),
    ));

    const statuses = new Map<string, string>();
    for (const t of tickets) if (t.status) statuses.set(statusKey(t.status), statusLabel(t.status));
    for (const key of state.filterStatuses) if (!statuses.has(key)) statuses.set(key, statusLabel(key));

    if (picked === 'github') {
      const repos = new Map<string, string>();
      for (const t of tickets) repos.set(repoKey(t), projectOf(displayKey(t.key)));
      for (const key of state.filterRepos) if (!repos.has(key)) repos.set(key, key);

      pop.appendChild(el('span', 'setup-group', 'Repo'));
      for (const [key, text] of [...repos].sort((a, b) => a[1].localeCompare(b[1]))) {
        pop.appendChild(box(`repo:${key}`, text, state.filterRepos.includes(key), (tick) =>
          store.patch({ filterRepos: toggled(store.state.filterRepos, key, tick) }),
        ));
      }
    }

    pop.appendChild(el('span', 'setup-group', 'Status'));
    for (const [key, text] of [...statuses].sort((a, b) => a[1].localeCompare(b[1]))) {
      pop.appendChild(box(`status:${key}`, text, state.filterStatuses.includes(key), (tick) =>
        store.patch({ filterStatuses: toggled(store.state.filterStatuses, key, tick) }),
      ));
    }
  }

  if (focused) pop.querySelector<HTMLInputElement>(`input[data-filter="${CSS.escape(focused)}"]`)?.focus();

  const checked = pop.querySelectorAll('input[type="checkbox"]:checked').length;
  const count = $<HTMLElement>('filterCount');
  count.hidden = !checked;
  count.textContent = String(checked);
  count.title = `${checked} checked`;
}

export function fitsStatus(ticket: Pick<Ticket, 'status'>, ticked: string[]): boolean {
  return !ticked.length || (!!ticket.status && ticked.includes(statusKey(ticket.status)));
}

export function fitsRepo(ticket: Pick<Ticket, 'key'>, ticked: string[]): boolean {
  return !ticked.length || ticked.includes(repoKey(ticket));
}

/** A GitHub ticket's owner/repo, lowercased as GitHub matches it. */
function repoKey(ticket: Pick<Ticket, 'key'>): string {
  return projectOf(displayKey(ticket.key)).toLowerCase();
}

function statusKey(status: string): string {
  return status.trim().toLowerCase().replace(/[_\s]+/g, ' ');
}

function statusLabel(status: string): string {
  return statusKey(status).replace(/\b\w/g, (c) => c.toUpperCase());
}

function sourceBadge(source: SourceId): HTMLElement {
  return el('span', `src src-${source}`, SOURCE_LABEL[source]);
}

function isStale(store: Store, source: SourceId): boolean {
  const { health } = store.state;
  return sourceStatus(health, source) !== 'ok';
}

export function sourceSummary(health: Health): string {
  const part = (name: string, status: string, lastPoll: string | null) =>
    status === 'ok' ? `${name} polled ${ago(lastPoll)}` : null;
  return [
    ...(['jira', 'linear', 'github'] as const).map((source) => {
      const h = health.trackers[source];
      return part(SOURCE_LABEL[source], h.status, h.lastPoll);
    }),
    part('8090', health.factory, health.factoryLastPoll),
  ]
    .filter(Boolean)
    .join(' · ') || 'Anything you ask for';
}

function connectTrackerCard(store: Store, source: SourceId): HTMLElement {
  const card = el('div', 'ticket ask');
  const title = el('div', 'key');
  title.appendChild(sourceBadge(source));
  title.appendChild(el('b', null, `Connect ${SOURCE_LABEL[source]}`));
  card.appendChild(title);
  card.appendChild(el('span', 'm', `Sign in once and your ${SOURCE_NOUN[source]} show up here next to 8090.`));
  const btn = el('button', 'btn small primary', 'Open Settings');
  btn.addEventListener('click', () => store.patch({ settingsOpen: true, ideasOpen: false, memoryOpen: false }));
  card.appendChild(btn);
  return card;
}

export interface SourceFailure {
  source: SourceId;
  error: string;
  lastPoll: string | null;
}

/** The shown sources whose last check failed, in the order the board lists them. */
export function sourceFailures(health: Health, shown: readonly SourceId[]): SourceFailure[] {
  const failures: SourceFailure[] = [];
  for (const source of ['jira', 'linear', 'github'] as const) {
    const h = health.trackers[source];
    if (shown.includes(source) && h.status === 'error') failures.push({ source, error: h.error || 'The last check failed.', lastPoll: h.lastPoll });
  }
  if (shown.includes('8090') && health.factory === 'error') {
    failures.push({ source: '8090', error: health.factoryError || 'The last check failed.', lastPoll: health.factoryLastPoll });
  }
  return failures;
}

/** When the user last pressed Reconnect on each source, so a retry that failed again says so. */
const retried = new Map<SourceId, string>();

/** A source that is signed in but whose last check failed: what went wrong, and a way to try again. */
export function sourceErrorCard(store: Store, { source, error, lastPoll }: SourceFailure): HTMLElement {
  const card = el('div', 'ticket source-error');
  card.setAttribute('role', 'alert');
  const title = el('div', 'key');
  title.appendChild(sourceBadge(source));
  title.appendChild(el('b', null, `Can't load ${SOURCE_NOUN[source]}`));
  card.appendChild(title);
  const message = el('span', 'error-message', error);
  card.appendChild(message);
  const tried = retried.get(source);
  const when = [lastPoll ? `Last worked ${ago(lastPoll)}.` : 'Has not worked since the office started.'];
  if (tried) when.push(`Tried again ${ago(tried)}.`);
  card.appendChild(el('span', 'm', when.join(' ')));

  const actions = el('div', 'row source-error-actions');
  const reconnect = el('button', 'btn small primary', 'Reconnect');
  reconnect.type = 'button';
  reconnect.addEventListener('click', async () => {
    reconnect.disabled = true;
    reconnect.classList.add('busy');
    reconnect.textContent = 'Reconnecting…';
    retried.set(source, new Date().toISOString());
    try {
      // Redraws the board, and this card with it, from what the checks found.
      const { tickets, health } = await api.refreshTickets();
      store.patch({ tickets, health });
    } catch (err) {
      message.textContent = (err as Error).message;
    } finally {
      reconnect.disabled = false;
      reconnect.classList.remove('busy');
      reconnect.textContent = 'Reconnect';
    }
  });
  const settings = el('button', 'link-button', 'Open Settings');
  settings.type = 'button';
  settings.addEventListener('click', () => window.dispatchEvent(new CustomEvent('open-workspace-tickets', { detail: { source } })));
  actions.append(reconnect, settings);
  card.appendChild(actions);
  return card;
}

export function hiddenMatchHint(hidden: Ticket[]): string {
  const count = hidden.length === 1 ? '1 matching ticket is' : `${hidden.length} matching tickets are`;
  return `${count} hidden by the Assignment ticked under Filter. Untick it to see ${hidden.length === 1 ? 'it' : 'them'}.`;
}

export function withFound(board: Ticket[], found: Ticket[]): Ticket[] {
  const keys = new Set(board.map((t) => t.key));
  return [...board, ...found.filter((t) => !keys.has(t.key))];
}

export function foundFor(found: TrackerFound, text: string): Set<string> {
  return new Set(text && found.text === text ? found.tickets.map((t) => t.key) : []);
}
