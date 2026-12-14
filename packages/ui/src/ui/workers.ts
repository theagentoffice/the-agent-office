import { agentSetup, displayKey, goalTag, LOOK_CHOICES, MAIN_SPACE_ID, parentOf, sortWorkers, WORKERS_SORTS, type Agent, type HelperMode, type Space, type WorkerLook, type WorkersSort } from '@shared';
import { spaceOfAgent, type Store } from '../state/store.js';
import { api } from '../net/client.js';
import { $, clear, el, matches, searchClear, setRichText } from './dom.js';
import { CLASSIC_SIDE_SIZE, CLASSIC_SIDE_SPLIT_SIZE, mountPanelResize } from './panel-resize.js';
import { classicSide } from './classic.js';
import { lookControls, setupControls, setupSummary, slidersIcon } from './setup.js';
import { STATUS_LABELS } from './worker.js';
import { agentMenu, canSwitchRunner, runnerControl } from './runners.js';

/**
 * The order given (desk order for the cards, the picked sort for the Workers
 * list), with each reviewer and helper straight after the worker it reviews
 * or helps, as the Workers list and the cards show them. One whose
 * worker is not here goes last, not nested under anyone.
 */
export function nestedOrder(byDesk: Agent[]): Array<{ agent: Agent; nested: boolean }> {
  const here = new Set(byDesk.map((a) => a.id));
  const nested = (a: Agent): boolean => here.has(parentOf(a) ?? '');
  const rows: Array<{ agent: Agent; nested: boolean }> = [];
  for (const agent of byDesk) {
    if (parentOf(agent)) continue;
    rows.push({ agent, nested: false });
    for (const child of byDesk) {
      if (parentOf(child) === agent.id) rows.push({ agent: child, nested: true });
    }
  }
  for (const agent of byDesk) {
    if (parentOf(agent) && !nested(agent)) rows.push({ agent, nested: false });
  }
  return rows;
}

export const HELPER_MODE_LABELS: Record<HelperMode, string> = { split: 'Split', verify: 'Verify', consult: 'Consult' };

/** The name of the worker a helper helps, as its row and card say it. */
export function leadName(agent: Pick<Agent, 'helpingId'>, agents: ReadonlyArray<Pick<Agent, 'id' | 'name'>>): string {
  return agents.find((a) => a.id === agent.helpingId)?.name ?? 'a worker who left';
}

/** A helper's line in the Workers list, "Helping Ava · API · services/orders" with a split's part; null for anyone else. */
export function helpingLine(agent: Pick<Agent, 'helpingId' | 'helperOwns'>, agents: ReadonlyArray<Pick<Agent, 'id' | 'name'>>): string | null {
  if (!agent.helpingId) return null;
  return [`Helping ${leadName(agent, agents)}`, agent.helperOwns].filter(Boolean).join(' · ');
}

/**
 * The space a worker belongs to in the Workers list: a reviewer's or helper's
 * is its worker's, and one whose space was deleted is in the main space.
 * Null for Pam, who is in every space.
 */
export function homeSpace(agent: Agent, agents: readonly Agent[], spaces: ReadonlyArray<Pick<Space, 'id'>>): string | null {
  if (agent.builtInPam) return null;
  const id = spaceOfAgent(agent, agents);
  return spaces.some((sp) => sp.id === id) ? id : MAIN_SPACE_ID;
}

/** Whether the Workers list shows a worker in a space when nobody is searching. */
export function inSpace(agent: Agent, agents: readonly Agent[], spaces: ReadonlyArray<Pick<Space, 'id'>>, spaceId: string): boolean {
  const home = homeSpace(agent, agents, spaces);
  return home === null || home === spaceId;
}

/** Whether a worker matches the Workers search, by name, ticket or status. */
export function workerMatches(agent: Agent, query: string, status = STATUS_LABELS[agent.status]?.label): boolean {
  return matches(query, [agent.name, displayKey(agent.ticketKey), agent.ticketSummary, status]);
}

/**
 * The Here rows that match the search. A matching reviewer or helper keeps
 * the worker it is with, so it still shows nested under them.
 */
export function filterWorkerRows(rows: Array<{ agent: Agent; nested: boolean }>, query: string): Array<{ agent: Agent; nested: boolean }> {
  if (!query.trim()) return rows;
  const keep = new Set<string>();
  for (const { agent, nested } of rows) {
    if (!workerMatches(agent, query)) continue;
    keep.add(agent.id);
    const parent = parentOf(agent);
    if (nested && parent) keep.add(parent);
  }
  return rows.filter((r) => keep.has(r.agent.id));
}

/**
 * Picks a Workers order: shows it at once and saves it, for the phone too.
 * Every save, from this tab or another, comes back in a snapshot, which shows
 * the server's order. When the latest pick fails to save, the order shown
 * goes back to the one the server last sent; an older pick failing changes
 * nothing.
 */
export function sortPicker(store: Pick<Store, 'state' | 'patch' | 'fail'>, save: (sort: WorkersSort) => Promise<unknown> = api.saveWorkersSort): (picked: WorkersSort) => Promise<void> {
  let latest = 0;
  return async (picked) => {
    const pick = ++latest;
    store.patch({ workersSort: picked });
    try {
      await save(picked);
    } catch (err) {
      if (pick === latest) store.patch({ workersSort: store.state.savedWorkersSort });
      store.fail('worker', err);
    }
  };
}

export function mountWorkersPanel(store: Store): void {
  const panel = $<HTMLElement>('workersPanel');
  const list = $<HTMLElement>('workersList');
  mountPanelResize(panel, $<HTMLElement>('workersResize'), [CLASSIC_SIDE_SIZE, CLASSIC_SIDE_SPLIT_SIZE], classicSide);

  $('openWorkers').addEventListener('click', () =>
    store.patch({ workersOpen: !store.state.workersOpen, goalsOpen: false, ticketPanelOpen: false, settingsOpen: false, ideasOpen: false, messagesOpen: false, memoryOpen: false }),
  );
  $('closeWorkers').addEventListener('click', () => store.patch({ workersOpen: false }));
  const search = $<HTMLInputElement>('workersSearch');
  search.addEventListener('input', () => store.patch({ workersSearch: search.value }));
  searchClear(search);
  const sort = $<HTMLSelectElement>('workersSort');
  for (const s of WORKERS_SORTS) {
    const opt = el('option', null, s.label);
    opt.value = s.value;
    sort.appendChild(opt);
  }
  const pickSort = sortPicker(store);
  sort.addEventListener('change', () => void pickSort(sort.value as WorkersSort));

  let drawn = '';
  // The worker whose name is being typed. Bubbles change every few seconds,
  // and a redraw then would throw away the half-typed name.
  let editing: string | null = null;
  // Workers whose setup dropdowns are open, kept open across redraws.
  const tuning = new Set<string>();
  let tab: 'here' | 'previous' = 'here';

  $('workersHere').addEventListener('click', () => {
    tab = 'here';
    editing = null;
    drawn = '';
    draw(store.state);
  });
  $('workersPrevious').addEventListener('click', () => {
    tab = 'previous';
    editing = null;
    drawn = '';
    draw(store.state);
  });

  const rename = (agent: Agent, nameEl: HTMLElement, pencil: HTMLButtonElement): void => {
    editing = agent.id;
    const input = el('input', 'rename');
    input.value = agent.name;
    input.maxLength = 24;
    input.setAttribute('aria-label', `New name for ${agent.name}`);
    nameEl.replaceWith(input);
    pencil.hidden = true;
    input.focus();
    input.select();

    let settled = false;
    const finish = async (save: boolean): Promise<void> => {
      if (settled) return;
      settled = true;
      const name = input.value.trim();
      try {
        if (save && name && name !== agent.name) await api.rename(agent.id, name);
      } catch (err) {
        store.fail('worker', err);
      } finally {
        editing = null;
        drawn = '';
        draw(store.state);
      }
    };
    // Kept from the row and the window, so typing never selects the worker
    // and Escape cancels the rename rather than closing the list.
    input.addEventListener('click', (e) => e.stopPropagation());
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') void finish(true);
      else if (e.key === 'Escape') void finish(false);
    });
    input.addEventListener('blur', () => void finish(true));
  };

  const draw = (state: typeof store.state): void => {
    panel.hidden = !state.workersOpen;
    if (panel.hidden) {
      drawn = '';
      editing = null;
      return;
    }
    sort.value = state.workersSort;
    $<HTMLButtonElement>('workersHere').setAttribute('aria-selected', String(tab === 'here'));
    const previousTab = $<HTMLButtonElement>('workersPrevious');
    previousTab.setAttribute('aria-selected', String(tab === 'previous'));
    const query = state.workersSearch.trim();
    const previousShown = shownPrevious(state, query).length;
    previousTab.textContent = !state.previous.length
      ? 'Previous'
      : query
        ? `Previous (${previousShown} of ${state.previous.length})`
        : `Previous (${previousShown})`;
    if (tab === 'previous') {
      drawPrevious(state);
      return;
    }
    if (editing) return;
    // A redraw would close a dropdown the user has open.
    if (document.activeElement instanceof HTMLSelectElement && list.contains(document.activeElement)) return;
    // This space's workers, in the order picked; a search looks through every
    // space, and a row from another one says which.
    const sorted = sortWorkers(state.agents, state.workersSort);
    const all = nestedOrder(query ? sorted : sorted.filter((a) => inSpace(a, state.agents, state.spaces, state.currentSpaceId)));
    const rows = filterWorkerRows(all, query);
    const agents = rows.map((r) => r.agent);
    const spaceName = (agent: Agent): string | null => elsewhere(agent, state.agents, state);
    const key = JSON.stringify([
      query,
      state.selectedAgentId,
      agents.map(spaceName),
      rows.map(({ agent: a, nested }) => [a.id, nested, a.name, a.status, a.bubble, a.ticketKey, a.ticketSummary, a.permission, a.chosenModel, a.effort, a.modelMenu, a.look, a.runnerMode, store.bubbleOf(a), goalTag(a, state.goals)]),
      [...tuning],
      // The runner switch lists the agents that are on and ready.
      state.enabledRunners,
      Object.values(state.health.runners).map((r) => r.status),
    ]);
    if (key === drawn) return;
    drawn = key;

    const needs = all.filter((r) => r.agent.status === 'needs_you').length;
    const total = all.length;
    $('workersSub').textContent =
      (query ? `${agents.length} of ${total}` : `${total}`) +
      ` ${total === 1 ? 'worker' : 'workers'}` +
      (needs ? `, ${needs} need you` : '');

    clear(list);
    if (!total) {
      list.appendChild(el('div', 'empty', 'Nobody hired yet. Hire someone to see them here.'));
      return;
    }
    if (!agents.length) {
      list.appendChild(el('div', 'empty', `No worker matches "${query}".`));
      return;
    }
    for (const { agent, nested } of rows) {
      const status = STATUS_LABELS[agent.status];
      // A div acting as a button, since a real button cannot hold the
      // rename button inside it.
      const row = el('div', `ticket worker-row${agent.id === state.selectedAgentId ? ' selected' : ''}${nested ? ' reviewer-child' : ''}`);
      row.tabIndex = 0;
      row.setAttribute('role', 'button');
      row.setAttribute('aria-current', String(agent.id === state.selectedAgentId));

      const head = el('div', 'row');
      const who = el('span', 'who');
      const name = el('b', null, agent.name);
      const pencil = el('button', 'rename-btn');
      pencil.type = 'button';
      pencil.title = `Rename ${agent.name}`;
      pencil.setAttribute('aria-label', `Rename ${agent.name}`);
      pencil.appendChild(pencilIcon());
      pencil.hidden = agent.builtInPam;
      pencil.addEventListener('click', (e) => {
        e.stopPropagation();
        rename(agent, name, pencil);
      });
      const tune = el('button', 'rename-btn tune-btn');
      tune.type = 'button';
      tune.title = `Setup and look for ${agent.name}`;
      tune.setAttribute('aria-label', tune.title);
      tune.setAttribute('aria-expanded', String(tuning.has(agent.id)));
      tune.appendChild(slidersIcon());
      tune.addEventListener('click', (e) => {
        e.stopPropagation();
        if (tuning.has(agent.id)) tuning.delete(agent.id);
        else tuning.add(agent.id);
        drawn = '';
        draw(store.state);
      });
      who.appendChild(name);
      if (agent.helperMode) who.appendChild(el('span', 'helper-chip', HELPER_MODE_LABELS[agent.helperMode]));
      who.append(pencil, tune);
      head.appendChild(who);
      const pill = el('span', 'pill', status.label);
      pill.style.setProperty('--st', status.color);
      pill.dataset.status = agent.status;
      const where = spaceName(agent);
      if (where) {
        const group = el('span', 'worker-where');
        group.append(el('span', 'm', where), pill);
        head.appendChild(group);
      } else head.appendChild(pill);
      row.appendChild(head);

      row.appendChild(el('span', 't', agent.builtInPam ? 'Built-in office manager · reception, delegation and missions' : helpingLine(agent, state.agents) ?? `${displayKey(agent.ticketKey)}: ${agent.ticketSummary}`));
      const goal = goalTag(agent, state.goals);
      if (goal) row.appendChild(el('span', 'goal-tag', goal));
      const menu = agentMenu(agent, state.health);
      row.appendChild(el('span', 'm setup-meta', setupSummary(agentSetup(agent), menu)));
      if (tuning.has(agent.id)) {
        // Saved the moment it changes; the server answers with agent.updated.
        const controls = setupControls(agentSetup(agent), menu, (setup) => {
          api.saveSetup(agent.id, setup).catch((err: Error) => store.fail('worker', err));
        });
        row.appendChild(el('span', 'setup-group', 'Setup'));
        // The agent first: the models and efforts below are its own.
        if (canSwitchRunner(agent)) row.appendChild(runnerControl(agent, store));
        row.appendChild(controls.node);

        row.appendChild(el('span', 'setup-group', 'Look'));
        row.appendChild(
          lookControls(agent.look, (patch) => {
            api.saveLook(agent.id, patch).catch((err: Error) => store.fail('worker', err));
          }),
        );
      }
      if (store.bubbleOf(agent)) {
        const bubble = el('span', 'm');
        setRichText(bubble, store.bubbleOf(agent));
        row.appendChild(bubble);
      }

      row.addEventListener('click', () => store.selectAgent(agent.id));
      row.addEventListener('keydown', (e) => {
        if (e.target === row && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault();
          store.selectAgent(agent.id);
        }
      });
      list.appendChild(row);
    }
  };

  const drawPrevious = (state: typeof store.state): void => {
    const query = state.workersSearch.trim();
    const agents = shownPrevious(state, query);
    const spaceName = (agent: Agent): string | null => elsewhere(agent, state.previous, state);
    const key = JSON.stringify([
      'previous',
      query,
      state.selectedAgentId,
      agents.map(spaceName),
      agents.map((a) => [a.id, a.name, a.status, a.look, a.permission, a.chosenModel, a.effort, a.ticketKey, a.ticketSummary, a.conversationId, a.conversations.map((c) => [c.id, c.messageCount])]),
    ]);
    if (key === drawn) return;
    drawn = key;

    const n = agents.length;
    const total = query ? state.previous.length : n;
    $('workersSub').textContent = !total
      ? 'No previous workers'
      : `${query ? `${n} of ${total}` : total} previous ${total === 1 ? 'worker' : 'workers'}`;
    clear(list);
    if (!total) {
      list.appendChild(el('div', 'empty', 'Completed and fired workers will appear here.'));
      return;
    }
    if (!n) {
      list.appendChild(el('div', 'empty', `No previous worker matches "${query}".`));
      return;
    }
    for (const agent of agents) {
      const row = el('div', `ticket worker-row fired${agent.id === state.selectedAgentId ? ' selected' : ''}`);
      row.tabIndex = 0;
      row.setAttribute('role', 'button');
      row.setAttribute('aria-current', String(agent.id === state.selectedAgentId));
      const head = el('div', 'row');
      head.appendChild(el('b', null, agent.name));
      const outcomeGroup = el('span', 'previous-outcome');
      const where = spaceName(agent);
      if (where) outcomeGroup.appendChild(el('span', 'm', where));
      const chats = agent.conversations.length;
      outcomeGroup.appendChild(el('span', 'm', chats ? `${chats} chat${chats === 1 ? '' : 's'}` : 'No chats yet'));
      const outcomePill = el('span', 'pill', previousOutcome(agent));
      outcomePill.style.setProperty('--st', agent.status === 'done' ? STATUS_LABELS.done.color : '#c8553d');
      outcomePill.dataset.status = agent.status;
      outcomeGroup.appendChild(outcomePill);
      head.appendChild(outcomeGroup);
      row.appendChild(head);
      row.appendChild(el('span', 't', `${displayKey(agent.ticketKey)}: ${agent.ticketSummary}`));
      row.appendChild(el('span', 'm setup-meta', setupSummary(agentSetup(agent), agentMenu(agent, state.health))));
      row.appendChild(el('span', 'm', lookLine(agent.look)));
      const open = () => {
        store.selectAgent(agent.id);
        void api.conversationMessages(agent.id, agent.conversationId).then(
          ({ messages }) => {
            if (store.state.selectedAgentId === agent.id) store.replaceMessages(agent.id, messages);
          },
          (err: Error) => store.fail('worker', err),
        );
      };
      row.addEventListener('click', open);
      row.addEventListener('keydown', (e) => {
        if (e.target === row && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault();
          open();
        }
      });
      list.appendChild(row);
    }
  };

  store.subscribe(draw);
  // Catches up on whatever was skipped while a dropdown had focus.
  list.addEventListener('focusout', () => setTimeout(() => draw(store.state)));
}

/**
 * The previous workers listed: this space's, or every space's that match a
 * search, by when they were hired. Nobody there needs you, so Needs you first
 * lists them oldest first.
 */
export function shownPrevious(state: Pick<Store['state'], 'previous' | 'spaces' | 'currentSpaceId' | 'workersSort'>, query: string): Agent[] {
  const shown = query
    ? state.previous.filter((a) => workerMatches(a, query, previousOutcome(a)))
    : state.previous.filter((a) => inSpace(a, state.previous, state.spaces, state.currentSpaceId));
  return sortWorkers(shown, state.workersSort === 'newest' ? 'newest' : 'oldest');
}

/** The name of a worker's space when it is not this one and there is more than one; null otherwise. */
function elsewhere(agent: Agent, agents: readonly Agent[], state: Store['state']): string | null {
  if (state.spaces.length < 2 || inSpace(agent, agents, state.spaces, state.currentSpaceId)) return null;
  const home = homeSpace(agent, agents, state.spaces);
  return state.spaces.find((sp) => sp.id === home)?.name ?? null;
}

function previousOutcome(agent: Agent): string {
  return agent.status === 'done' ? 'Done' : 'Fired';
}

function lookLine(look: WorkerLook): string {
  const label = <K extends keyof WorkerLook>(key: K): string =>
    LOOK_CHOICES[key].find((c) => c.value === look[key])?.label ?? String(look[key]);
  const parts = [label('hair'), label('outfit')];
  if (look.hat !== 'none') parts.push(label('hat'));
  if (look.face !== 'none') parts.push(label('face'));
  return parts.join(' · ');
}

function pencilIcon(): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', 'M11.2 2.3a1.6 1.6 0 0 1 2.3 2.3L5.6 12.5 2.5 13.5l1-3.1z M9.8 3.7l2.5 2.5');
  svg.appendChild(path);
  return svg;
}
