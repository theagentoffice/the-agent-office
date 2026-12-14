import { cardLine, displayKey, type Activity, type Agent } from '@shared';
import { lastSaid } from '../scene/office.js';
import { portrait } from '../scene/portrait.js';
import { CLASSIC_NAMES, CLASSIC_STYLES, VIEWS, baseRoom, type Store, type View } from '../state/store.js';
import { $, clear, el, setRichText } from './dom.js';
import { STATUS_LABELS } from './worker.js';
import { recordTracking } from './tracking.js';
import { onShortcut } from './shortcuts.js';
import { HELPER_MODE_LABELS, leadName, nestedOrder } from './workers.js';
import { dragWorker, movable } from './spaces.js';

const VIEW_LABELS: Record<View, string> = { office: 'Office', cards: 'Cards', classic: 'Classic' };

/** The view the shortcut switches to: the next one along, round from the last to the first. */
export function nextView(view: View): View {
  return VIEWS[(VIEWS.indexOf(view) + 1) % VIEWS.length] as View;
}

/**
 * Where a worker sits, for its card. A reviewer or helper has no desk of its own: a helper's says
 * who it helps and how, and a reviewer's whom it reviews.
 */
export function deskLabel(
  agent: Pick<Agent, 'builtInPam' | 'deskIndex' | 'helpingId' | 'helperMode' | 'reviewingId'>,
  agents: ReadonlyArray<Pick<Agent, 'id' | 'name'>> = [],
): string {
  if (agent.builtInPam) return 'Reception';
  if (agent.helpingId) return `Helping ${leadName(agent, agents)}${agent.helperMode ? ` · ${HELPER_MODE_LABELS[agent.helperMode]}` : ''}`;
  const reviewing = agent.reviewingId && agents.find((a) => a.id === agent.reviewingId)?.name;
  if (reviewing) return `Reviewing ${reviewing}`;
  return agent.deskIndex < 0 ? 'Reviewer' : `Desk ${agent.deskIndex + 1}`;
}

/**
 * The cards in order, each worker grouped with the reviewers of it that are here, so
 * they stack in one slot. Everyone else is a group of one.
 */
export function cardGroups(rows: ReadonlyArray<{ agent: Agent; nested: boolean }>): Agent[][] {
  const groups: Agent[][] = [];
  for (const { agent, nested } of rows) {
    const lead = nested && agent.reviewingId ? groups.find((g) => g[0]?.id === agent.reviewingId) : undefined;
    if (lead) lead.push(agent);
    else groups.push([agent]);
  }
  return groups;
}

/** The room the chat panel takes on the right: its width plus its 12px inset, or none while it's closed. */
export function chatSpace(width: number, hidden: boolean): string {
  return hidden ? '0px' : `${width + 12}px`;
}

const ACTIVITY_LABELS: Record<Activity, string | null> = {
  idle: null,
  thinking: 'Thinking',
  typing: 'Writing code',
  git: 'Git',
  cloud: 'Cloud',
  tickets: 'Tickets',
  research: 'Researching',
};

// Shared with the server, which works out the phone's rows the same way.
export { cardLine };

/** Records a style change; a user-generated office is not reported, as its name is the user's own. */
export function trackStyle(store: Store, view: View): void {
  const { room } = store.state;
  if (view !== 'office') recordTracking({ name: 'office_style_changed', choice: view });
  else if (!room.startsWith('user:')) recordTracking({ name: 'office_style_changed', choice: room as Exclude<typeof room, `user:${string}`> });
}

/**
 * The view switcher, and the Cards view: every worker in the space on screen
 * as a still card in desk order, with no room behind them. A card opens its worker the way
 * clicking the figure in the office does.
 */
export function mountViews(store: Store): void {
  const app = $<HTMLElement>('app');
  const switcher = $<HTMLElement>('views');
  const grid = $<HTMLElement>('cards');

  const hud = document.querySelector<HTMLElement>('.hud');
  if (hud && 'ResizeObserver' in window) {
    new ResizeObserver(() => app.style.setProperty('--hud-bottom', `${hud.offsetTop + hud.offsetHeight}px`)).observe(hud);
  }
  // Cards stop short of the chat panel, so none sit under it.
  // Home stands where the chat does while none is open, in Classic, and takes the same room.
  const middle = ['agentPanel', 'classicEmpty'].map((id) => document.getElementById(id)).filter((p): p is HTMLElement => !!p);
  if (middle.length && 'ResizeObserver' in window) {
    const watch = new ResizeObserver(() => {
      const shown = middle.find((p) => !p.hidden);
      app.style.setProperty('--chat-space', chatSpace(shown?.offsetWidth ?? 0, !shown));
    });
    for (const p of middle) watch.observe(p);
  }

  const buttons = VIEWS.map((view) => {
    const b = el('button', 'btn small', VIEW_LABELS[view]);
    b.type = 'button';
    b.setAttribute('role', 'radio');
    b.addEventListener('click', () => {
      store.patch({ view });
      trackStyle(store, view);
    });
    switcher.appendChild(b);
    return b;
  });

  // Hovered, or reached by keyboard, Classic shows its looks above it; one picked shows Classic in it.
  const classic = buttons[VIEWS.indexOf('classic')]!;
  const pick = el('div', 'classic-pick');
  classic.replaceWith(pick);
  const looks = el('div', 'classic-looks');
  looks.setAttribute('role', 'menu');
  looks.setAttribute('aria-label', 'Classic style');
  pick.append(classic, looks);
  const lookButtons = CLASSIC_STYLES.map((style) => {
    const b = el('button', 'classic-look', CLASSIC_NAMES[style]);
    b.type = 'button';
    b.setAttribute('role', 'menuitemradio');
    b.addEventListener('click', () => {
      store.patch({ classicStyle: style, view: 'classic' });
      trackStyle(store, 'classic');
      b.blur();
    });
    looks.appendChild(b);
    return b;
  });

  onShortcut('view', () => {
    const next = nextView(store.state.view);
    store.patch({ view: next });
    trackStyle(store, next);
  });

  let drawn = '';
  store.subscribe((state) => {
    app.dataset.view = state.view;
    app.dataset.room = baseRoom(state.room, state.offices);
    buttons.forEach((b, i) => {
      const on = VIEWS[i] === state.view;
      b.setAttribute('aria-checked', String(on));
      b.classList.toggle('primary', on);
    });
    lookButtons.forEach((b, i) => b.setAttribute('aria-checked', String(CLASSIC_STYLES[i] === state.classicStyle)));

    const cards = state.view === 'cards';
    grid.hidden = !cards;
    if (!cards) {
      drawn = '';
      return;
    }

    const said = lastSaid(state.messages);
    const rows = nestedOrder(store.spaceAgentsByDesk());
    const agents = rows.map((r) => r.agent);
    const key = JSON.stringify([
      state.selectedAgentId,
      state.spaces.length > 1,
      agents.map((a) => [a.id, a.name, a.reviewingId, a.status, a.activity, store.bubbleOf(a), a.model, a.ticketKey, a.ticketSummary, a.look, said.get(a.id)]),
    ]);
    if (key === drawn) return;
    drawn = key;

    clear(grid);
    if (!agents.length) {
      const empty = el('div', 'cards-empty');
      empty.appendChild(el('b', '', 'Nobody is hired yet'));
      empty.appendChild(el('span', '', 'Pick a ticket, or ask for anything, and a worker takes a desk.'));
      const hire = el('button', 'btn primary', 'Hire');
      hire.type = 'button';
      hire.addEventListener('click', () => store.patch({ ticketPanelOpen: true, settingsOpen: false, workersOpen: false, goalsOpen: false, ideasOpen: false, memoryOpen: false }));
      empty.appendChild(hire);
      grid.appendChild(empty);
      return;
    }
    const draw = (agent: Agent): HTMLElement => card(store, agent, said.get(agent.id) ?? '', state.selectedAgentId === agent.id);
    for (const group of cardGroups(rows)) {
      if (group.length === 1) {
        grid.appendChild(draw(group[0] as Agent));
        continue;
      }
      // A worker with its reviewers stacked over it in one slot.
      const stack = el('div', 'wstack');
      stack.setAttribute('role', 'group');
      stack.setAttribute('aria-label', `${group[0]?.name} and ${group.length > 2 ? 'reviewers' : 'reviewer'}`);
      stack.style.setProperty('--n', String(group.length));
      group.forEach((agent, i) => {
        const c = draw(agent);
        c.style.setProperty('--i', String(i));
        stack.appendChild(c);
      });
      grid.appendChild(stack);
    }
  });
}

function card(store: Store, agent: Agent, said: string, selected: boolean): HTMLElement {
  const b = el(
    'button',
    `wcard st-${agent.status}${selected ? ' sel' : ''}${agent.adopted ? ' adopted' : ''}`,
  );
  b.type = 'button';
  b.addEventListener('click', () => store.selectAgent(agent.id));
  // Dropped on a space's tab, the worker moves there.
  if (movable(agent) && store.state.spaces.length > 1) {
    b.draggable = true;
    b.addEventListener('dragstart', (e) => dragWorker(e, agent, store.state.agents));
  }
  b.setAttribute('aria-label', drawCard(b, store, agent, said));
  return b;
}

/**
 * Draws a worker's card into `b`: its face, name, ticket and status, what it
 * is up to, its model and its desk, as the Cards view and the Classic view's
 * card on hover both show it. Returns all of that as one line, for a label.
 */
export function drawCard(b: HTMLElement, store: Store, agent: Agent, said: string): string {
  const status = STATUS_LABELS[agent.status];
  b.style.setProperty('--st', status.color);
  // Manga draws each status as a shape instead of its colour.
  b.dataset.status = agent.status;

  const head = el('div', 'wc-head');
  const url = portrait(agent.look, agent.id);
  if (url) {
    const img = el('img', 'wc-face');
    img.src = url;
    img.alt = '';
    head.appendChild(img);
  }
  const who = el('div', 'wc-who');
  const name = el('b', 'wc-name', agent.name);
  if (agent.personaRepo) {
    const badge = el('span', 'repo-badge', agent.personaRepo);
    badge.title = `An agent from ${agent.personaRepo}`;
    name.appendChild(badge);
  }
  who.appendChild(name);
  who.appendChild(el('span', 'wc-key', displayKey(agent.ticketKey)));
  head.appendChild(who);
  head.appendChild(el('span', 'wc-pill', status.label));
  b.appendChild(head);

  if (agent.ticketSummary) b.appendChild(el('p', 'wc-summary', agent.ticketSummary));

  const text = cardLine(agent, said, store.bubbleOf(agent));
  if (text) {
    const line = el('p', 'wc-text');
    setRichText(line, text);
    b.appendChild(line);
  }

  const foot = el('div', 'wc-foot');
  const activity = agent.status === 'working' ? ACTIVITY_LABELS[agent.activity] : null;
  if (activity) foot.appendChild(el('span', 'wc-tag', activity));
  if (agent.model) foot.appendChild(el('span', 'wc-tag', agent.model));
  const desk = deskLabel(agent, store.state.agents);
  foot.appendChild(el('span', 'wc-desk', desk));
  b.appendChild(foot);

  const reviewing = agent.reviewingId ? `, ${desk}` : '';
  return `${agent.name}${reviewing}, ${displayKey(agent.ticketKey)}, ${status.label}${agent.model ? `, ${agent.model}` : ''}${text ? `: ${text}` : ''}`;
}
