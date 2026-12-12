import type { Agent } from '@shared';
import { api } from '../net/client.js';
import type { Store, UiState, View } from '../state/store.js';
import { trackStyle } from './cards.js';
import { $, BUTTON_ICONS, clear, el, iconSvg, TEXT_ICONS } from './dom.js';
import {
  HOME_GROUPS, HOME_ITEMS, HOME_SEEN, HOME_VIEWS, checklistMode, isLead, isPrinciplesSkill, loadHome, pickUpTickets, progressLabel, saveHome, seenInOffice, showMeBlocked, showMeWorker, spaceBlocked, welcomeLine, withDone, withToggled,
  type HomeItemId, type HomeSaved,
} from './home-logic.js';
import { openLibraryTab } from './library.js';
import { ADD_SPACE } from './spaces.js';
import { boardEmpty, cardInputs, countsAgainstHireLimit, filterBoard, SPACE_FULL, ticketCard } from './tickets.js';

/** What a worker is asked, drafted in its chat box, to hire a helper of each kind. */
const HELPER_ASKS: Partial<Record<HomeItemId, string>> = {
  consult: 'Hire a Consult helper to talk your approach through with you.',
  verify: 'Hire a Verify helper to check your work so far.',
};

const NO_PAM = 'Pam is not in yet';
const NO_WORKERS = 'Nobody hired yet';
/** How long the well done shows once the last item ticks. */
const WELL_DONE_MS = 4000;

/**
 * Pick your view's sketches, drawn in the theme's colours (styles.css) so they
 * suit light and dark: the room with desks, a grid of cards, and a list beside a chat.
 */
const VIEW_SKETCHES: Record<View, string> = {
  office: `<rect class="vs-bg" width="160" height="90"/>
    <path class="vs-line" d="M80 14 148 46 80 80 12 46Z"/>
    <rect class="vs-accent" x="44" y="38" width="22" height="10" rx="2"/><circle class="vs-ink" cx="55" cy="32" r="5"/>
    <rect class="vs-accent" x="94" y="38" width="22" height="10" rx="2"/><circle class="vs-ink" cx="105" cy="32" r="5"/>
    <rect class="vs-accent" x="69" y="56" width="22" height="10" rx="2"/><circle class="vs-ink" cx="80" cy="50" r="5"/>`,
  cards: `<rect class="vs-bg" width="160" height="90"/>
    ${[0, 1, 2].flatMap((col) => [0, 1].map((row) => {
      const x = 12 + col * 48;
      const y = 10 + row * 38;
      return `<rect class="vs-line" x="${x}" y="${y}" width="40" height="32" rx="4"/><circle class="vs-ink" cx="${x + 10}" cy="${y + 10}" r="5"/>`
        + `<rect class="vs-card" x="${x + 6}" y="${y + 20}" width="28" height="3" rx="1.5"/><rect class="vs-card" x="${x + 6}" y="${y + 26}" width="18" height="3" rx="1.5"/>`;
    })).join('')}`,
  classic: `<rect class="vs-bg" width="160" height="90"/>
    <rect class="vs-line" x="8" y="8" width="48" height="74" rx="4"/>
    ${[0, 1, 2, 3].map((i) => `<circle class="vs-ink" cx="17" cy="${20 + i * 16}" r="4"/><rect class="vs-card" x="25" y="${18 + i * 16}" width="24" height="4" rx="2"/>`).join('')}
    <rect class="vs-line" x="62" y="8" width="90" height="74" rx="4"/>
    <rect class="vs-card" x="70" y="18" width="50" height="10" rx="5"/>
    <rect class="vs-accent" x="94" y="34" width="50" height="10" rx="5"/>
    <rect class="vs-card" x="70" y="50" width="40" height="10" rx="5"/>
    <rect class="vs-card" x="70" y="68" width="74" height="7" rx="3.5"/>`,
};

/** The other panels, closed as one opens, as each of them closes the rest. */
const OTHERS_CLOSED = { ticketPanelOpen: false, workersOpen: false, goalsOpen: false, ideasOpen: false, messagesOpen: false, settingsOpen: false, memoryOpen: false } as const;

/**
 * Home: quick ways into the office, and a checklist of what there is to try
 * in it. The Classic view shows it in place of a chat while none is open; the
 * Office and Cards views open it over them at startup, unless that was
 * unticked, and from the Home button. It is built
 * once and moved between the two, and drawn again only when what it shows
 * changes.
 */
export function mountHome(store: Store): void {
  const panel = $<HTMLElement>('homePanel');
  const body = $<HTMLElement>('homeBody');
  const classicSpot = $<HTMLElement>('classicEmpty');
  const classicBody = $<HTMLElement>('classicEmptyBody');
  const home = el('div', 'home');

  let saved: HomeSaved = loadHome();
  /** A general coding-principles skill is in the Toolkit. Asked of the server once; adding one later ticks it from library.ts. */
  let hasSkill = false;

  /**
   * The well done shown once the last item ticks: waiting until Home is on
   * screen, then showing for a moment before the checklist goes away.
   */
  let cheer: 'waiting' | 'showing' | null = null;
  /** Show checklist was clicked during the first-day setup, which otherwise keeps it out of the way. */
  let asked = false;

  const save = (next: HomeSaved): void => {
    if (next.done.length === HOME_ITEMS.length && saved.done.length < HOME_ITEMS.length) cheer = 'waiting';
    saved = next;
    saveHome(saved);
  };
  const keep = (next: HomeSaved): void => {
    save(next);
    draw(store.state);
  };
  const tick = (ids: Iterable<HomeItemId>): void => {
    const next = withDone(saved, ids);
    if (next) keep(next);
  };

  window.addEventListener(HOME_SEEN, (e) => tick([(e as CustomEvent<HomeItemId>).detail]));
  void api.skills().then((matrix) => {
    hasSkill = matrix.skills.some((s) => s.scope === 'global' && !s.fromRepo && isPrinciplesSkill(s));
    tick(seenInOffice(store.state.agents, store.state.previous, hasSkill, store.state.spaces.length));
  }).catch(() => {
    // Quiet: the item ticks when a skill is added here instead.
  });

  $('openHome').addEventListener('click', () => {
    // In Classic, Home is what shows while no chat is open.
    if (store.state.view === 'classic') {
      store.selectAgent(null);
      // Hire, Workers and Goals are the left pane, which Home sits beside rather than closes.
      store.patch({ ...OTHERS_CLOSED, ticketPanelOpen: store.state.ticketPanelOpen, workersOpen: store.state.workersOpen, goalsOpen: store.state.goalsOpen });
    } else {
      store.patch({ ...OTHERS_CLOSED, homeOpen: panel.hidden });
    }
  });
  $('closeHome').addEventListener('click', () => store.patch({ homeOpen: false }));
  // Room to scroll Home's last items clear of Pam's first-day card, which floats over its bottom.
  const guide = $<HTMLElement>('guide');
  if ('ResizeObserver' in window) {
    new ResizeObserver(() => home.style.setProperty('--guide-space', guide.hidden ? '0px' : `${guide.offsetHeight + 68}px`)).observe(guide);
  }
  // Classic shows Home whenever no chat is open; the other views open it here when asked to.
  if (saved.startup && store.state.view !== 'classic') store.patch({ homeOpen: true });

  /** Switches the view and keeps Home on screen in it, closing the chat that would take its place in Classic. */
  const tryView = (view: View): void => {
    if (view === 'classic') store.selectAgent(null);
    store.patch({ view, homeOpen: true });
    trackStyle(store, view);
  };

  const pam = (): Agent | undefined => store.state.agents.find((a) => a.builtInPam);
  // From a worker of yours, the @ menu offers Pam; from Pam's chat, the others.
  const mentionFrom = (): Agent | undefined => store.spaceAgentsByDesk().find(isLead) ?? pam();
  const openHire = (focus: () => HTMLElement | null): void => {
    store.patch({ ...OTHERS_CLOSED, ticketPanelOpen: true });
    focus()?.focus();
  };
  const openAsk = (): void => openHire(() => document.querySelector<HTMLElement>('#ticketPanel .ask-input'));
  /** Opens a worker's chat with something typed in its box, not sent. */
  const draft = (agent: Agent, text: string): void => {
    store.selectAgent(agent.id);
    const input = $<HTMLTextAreaElement>('chatInput');
    input.value = text;
    input.focus();
    input.setSelectionRange(text.length, text.length);
    input.dispatchEvent(new Event('input'));
  };

  const showMe = (id: HomeItemId): void => {
    const worker = showMeWorker(id, store.spaceAgentsByDesk(), store.state.selectedAgentId);
    switch (id) {
      case 'views': {
        const views = $<HTMLElement>('views');
        views.classList.remove('settings-focus');
        void views.offsetWidth;
        views.classList.add('settings-focus');
        views.querySelector<HTMLElement>('[aria-checked="false"]')?.focus();
        return;
      }
      case 'mention': {
        const from = mentionFrom();
        if (from) draft(from, '@');
        return;
      }
      case 'space':
        // spaces.ts turns its + tab into the box that names the new space.
        window.dispatchEvent(new CustomEvent(ADD_SPACE));
        return;
      case 'answer':
        if (worker) store.selectAgent(worker.id);
        return;
      case 'diff':
        if (!worker) return;
        store.selectAgent(worker.id);
        store.patch({ diffMode: 'changes', diffOpen: true, previewOpen: false, terminalOpen: false });
        return;
      case 'consult':
      case 'verify':
        if (worker) draft(worker, HELPER_ASKS[id] ?? '');
        return;
      case 'second':
        openAsk();
        return;
      case 'study':
        store.openMemory();
        return;
      case 'skill':
        openLibraryTab('skills');
        window.dispatchEvent(new CustomEvent('open-library'));
        return;
      case 'ideas':
        store.patch({ ...OTHERS_CLOSED, ideasOpen: true });
        return;
    }
  };

  /** Why each item's Show me has nothing to open, or null: drawn into the key, so it stays current. */
  const blocked = (state: UiState, full: string | null): Record<HomeItemId, string | null> => {
    const agents = store.spaceAgentsByDesk();
    const why = (id: HomeItemId): string | null => {
      if (id === 'second') return full;
      if (id === 'mention') return mentionFrom() ? null : NO_PAM;
      if (id === 'space') return spaceBlocked(state.spaces.length);
      return showMeBlocked(id, agents, state.selectedAgentId);
    };
    return Object.fromEntries(HOME_ITEMS.map((id) => [id, why(id)])) as Record<HomeItemId, string | null>;
  };

  const button = (label: string, cls: string, why: string | null, onClick: () => void): HTMLButtonElement => {
    const b = el('button', cls, label);
    b.type = 'button';
    b.disabled = !!why;
    if (why) b.title = why;
    b.addEventListener('click', onClick);
    return b;
  };

  /** A Quick actions tile: its icon above its label. */
  const tile = (label: string, icon: string, why: string | null, onClick: () => void): HTMLButtonElement => {
    const b = button('', 'home-tile', why, onClick);
    b.innerHTML = iconSvg(icon, 'home-tile-icon');
    b.appendChild(el('span', null, label));
    return b;
  };

  // On screen beside the room or the cards, or in Classic while no chat is open.
  const offScreen = (state: UiState): boolean => panel.hidden && (state.view !== 'classic' || !!state.selectedAgentId);

  /**
   * The newest tickets the space's Filter in Hire lets through. Kept apart from
   * the rest of Home and redrawn only when they change, so a busy worker does
   * not close a repo dropdown open on one of them.
   */
  const pickUp = el('section', 'home-section home-pick-up');
  pickUp.setAttribute('aria-label', 'Tickets to pick up');
  const openFilters = (): void => {
    const filter = $<HTMLDetailsElement>('ticketFilter');
    openHire(() => filter.querySelector('summary'));
    filter.open = true;
  };
  let drawnPickUp: unknown[] = [];
  function drawPickUp(state: UiState): void {
    if (offScreen(state)) return;
    const inputs = cardInputs(state);
    if (inputs.length === drawnPickUp.length && inputs.every((v, i) => v === drawnPickUp[i])) return;
    drawnPickUp = inputs;
    clear(pickUp);
    pickUp.appendChild(el('h3', 'home-head', 'Tickets to pick up'));
    const note = el('p', 'home-pick-up-note');
    note.append(document.createTextNode('Filtered as in Hire · '), button('Change filters in Hire', 'link-button', null, openFilters));
    pickUp.appendChild(note);
    // Hire's search is its own: Home lists what the Filter lets through.
    const filtered = filterBoard(state, state.tickets);
    const empty = boardEmpty(state, filtered);
    if (empty) {
      pickUp.appendChild(el('p', 'empty', empty));
      return;
    }
    const { shown, more } = pickUpTickets(filtered.inStatus, state.queue);
    if (!shown.length) {
      pickUp.appendChild(el('p', 'empty', 'Every ticket that fits is already queued at the door.'));
      return;
    }
    const deskFree = state.agents.filter(countsAgainstHireLimit).length < state.limits.maxConcurrentAgents;
    const full = store.isSpaceFull();
    for (const ticket of shown) {
      const card = ticketCard(store, ticket, { deskFree, full, queued: false });
      // Home's cards are wide, so their buttons keep their own size at the right, Discuss last.
      const actions = card.querySelector('.hire-actions');
      if (actions?.firstElementChild) actions.appendChild(actions.firstElementChild);
      pickUp.appendChild(card);
    }
    if (more) {
      pickUp.appendChild(button('See all in Hire', 'link-button home-pick-up-all', null, () => openHire(() => document.getElementById('ticketSearch'))));
    }
  }

  let drawn = '';
  function draw(state: UiState): void {
    if (offScreen(state)) return;
    const mode = checklistMode(state.onboarding, saved, asked);
    if (mode === 'done' && cheer === 'waiting') {
      cheer = 'showing';
      window.setTimeout(() => {
        cheer = null;
        draw(store.state);
      }, WELL_DONE_MS);
    }
    const full = store.isSpaceFull() ? SPACE_FULL : null;
    const why = blocked(state, full);
    const hired = state.agents.some((a) => !a.builtInPam);
    const workers = store.spaceAgentsByDesk().filter(isLead).length;
    const autoMode = state.autoApprove && !saved.autoModeSeen;
    const key = JSON.stringify([mode, cheer, saved.done, saved.startup, autoMode, state.view, why, full, !!pam(), hired, workers]);
    if (key === drawn) return;
    drawn = key;
    clear(home);

    const welcome = el('header', 'home-welcome');
    const logo = el('img', 'home-logo');
    logo.src = 'logo.svg';
    logo.alt = '';
    logo.width = 40;
    logo.height = 40;
    const hello = el('div', 'home-welcome-words');
    hello.append(el('h2', 'home-welcome-title', 'Welcome to your office'), el('p', 'home-welcome-line', welcomeLine(workers)));
    welcome.append(logo, hello);
    home.appendChild(welcome);

    const pick = el('section', 'home-section');
    pick.appendChild(el('h3', 'home-head', 'Pick your view'));
    const views = el('div', 'home-views');
    for (const v of HOME_VIEWS) {
      const current = v.view === state.view;
      const card = el('div', `home-view${current ? ' current' : ''}`);
      card.dataset.view = v.view;
      const sketch = el('div', 'home-view-sketch');
      sketch.innerHTML = `<svg viewBox="0 0 160 90" aria-hidden="true">${VIEW_SKETCHES[v.view]}</svg>`;
      card.append(sketch, el('h4', 'home-view-title', v.title), el('p', 'home-view-line', v.line));
      if (current) card.appendChild(el('span', 'home-view-current', 'Current view'));
      else {
        const go = button('Try it', 'btn small home-view-try', null, () => tryView(v.view));
        go.setAttribute('aria-label', `Try the ${v.title} view`);
        card.appendChild(go);
      }
      views.appendChild(card);
    }
    pick.appendChild(views);
    home.appendChild(pick);

    if (autoMode) {
      const card = el('section', 'home-auto-mode');
      card.setAttribute('aria-label', 'Auto mode');
      const words = el('p', 'home-auto-mode-words');
      words.append(el('b', null, 'Auto mode is on:'), document.createTextNode(' every worker goes ahead without asking, including installs, git push and deletes. You can turn it off in Settings.'));
      const buttons = el('div', 'home-auto-mode-actions');
      buttons.append(
        // As Settings search opens it: on its tab, the card picked out.
        button('Open Settings', 'btn small', null, () => window.dispatchEvent(new CustomEvent('open-setting', { detail: 'auto-approve' }))),
        button('Got it', 'btn small ghost', null, () => keep({ ...saved, autoModeSeen: true })),
      );
      card.append(words, buttons);
      home.appendChild(card);
    }

    const quick = el('section', 'home-section');
    quick.appendChild(el('h3', 'home-head', 'Quick actions'));
    const actions = el('div', 'home-actions');
    actions.append(
      tile('Hire a worker', BUTTON_ICONS.plus, full, openAsk),
      // As the bottom bar's Workers button opens it.
      tile('Open Workers', TEXT_ICONS.users, hired ? null : NO_WORKERS, () => !store.state.workersOpen && $('openWorkers').click()),
      tile('Pick up a ticket', TEXT_ICONS.ticket, full, () => openHire(() => document.getElementById('ticketSearch'))),
      tile('Ask Pam', TEXT_ICONS.chat, pam() ? null : NO_PAM, () => {
        const p = pam();
        if (!p) return;
        store.selectAgent(p.id);
        $('chatInput').focus();
      }),
    );
    quick.appendChild(actions);
    home.appendChild(quick);

    const learn = el('section', 'home-section home-learn');
    learn.setAttribute('aria-label', 'Getting to know the office');
    // All done: the well done for a moment, then nothing.
    if (mode !== 'done' || cheer === 'showing') home.appendChild(learn);
    home.appendChild(pickUp);
    // Below the checklist, whichever way it shows. Not in Classic, which shows Home whenever no chat is open.
    if (state.view !== 'classic') {
      const startup = el('label', 'home-startup');
      const box = el('input');
      box.type = 'checkbox';
      box.checked = saved.startup;
      box.addEventListener('change', () => keep({ ...saved, startup: box.checked }));
      startup.append(box, el('span', null, 'Show Home on startup'));
      home.appendChild(startup);
    }
    if (mode === 'done' && cheer === 'showing') {
      const card = el('div', 'home-well-done');
      card.setAttribute('role', 'status');
      card.innerHTML = iconSvg(TEXT_ICONS.star, 'text-icon');
      const words = el('span');
      words.append(el('b', null, 'Well done!'), document.createTextNode(" You've tried everything in the office."));
      card.appendChild(words);
      learn.appendChild(card);
      return;
    }
    if (mode === 'setup' || mode === 'hidden') {
      // Folded to a card that opens it: its title, how far along it is, and an arrow.
      const fold = button('', 'home-fold', null, () => {
        asked = true;
        keep({ ...saved, hidden: false });
      });
      fold.setAttribute('aria-label', `Show checklist: Getting to know the office, ${progressLabel(saved)}`);
      const mark = el('span', 'home-fold-mark');
      mark.innerHTML = iconSvg(TEXT_ICONS.check, 'text-icon');
      const words = el('span', 'home-fold-words');
      words.append(el('b', null, 'Getting to know the office'), el('span', null, `Show checklist · ${progressLabel(saved)}`));
      fold.append(mark, words);
      fold.insertAdjacentHTML('beforeend', iconSvg(TEXT_ICONS.next, 'text-icon home-fold-go'));
      learn.appendChild(fold);
      return;
    }

    const head = el('div', 'home-learn-head');
    head.append(el('h3', 'home-head', 'Getting to know the office'), el('span', 'home-progress', progressLabel(saved)));
    learn.appendChild(head);
    for (const group of HOME_GROUPS) {
      learn.appendChild(el('h4', 'home-group', group.title));
      const list = el('ul', 'home-list');
      for (const item of group.items) {
        const done = saved.done.includes(item.id);
        const row = el('li', `home-item${done ? ' done' : ''}`);
        row.dataset.item = item.id;
        const mark = button('', 'home-tick', null, () => {
          keep(withToggled(saved, item.id));
          // The list is drawn again, so a keyboard user's place is put back.
          home.querySelector<HTMLElement>(`.home-item[data-item="${item.id}"] .home-tick`)?.focus();
        });
        mark.setAttribute('role', 'checkbox');
        mark.setAttribute('aria-checked', String(done));
        mark.setAttribute('aria-label', item.label);
        if (done) mark.innerHTML = iconSvg(TEXT_ICONS.check, 'text-icon');
        const label = el('span', 'home-label', item.label);
        const show = button('Show me', 'btn small ghost home-show', why[item.id], () => showMe(item.id));
        show.setAttribute('aria-label', `Show me: ${item.label}`);
        row.append(mark, label, show);
        list.appendChild(row);
      }
      learn.appendChild(list);
    }
    learn.appendChild(button('Hide checklist', 'link-button home-toggle', null, () => keep({ ...saved, hidden: true })));
  }

  let was = store.state;
  store.subscribe((state) => {
    // What the office can see was done, and what was just done on screen.
    const ids = seenInOffice(state.agents, state.previous, hasSkill, state.spaces.length);
    if (state.view !== was.view) ids.push('views');
    if (state.ideasOpen) ids.push('ideas');
    // As diff.ts has it, Changes open only for a worker with a branch.
    if (state.diffOpen && state.diffMode === 'changes' && store.selectedAgent()?.branch) ids.push('diff');
    was = state;
    const next = withDone(saved, ids);
    if (next) save(next);

    const classic = state.view === 'classic';
    const host = classic ? classicBody : body;
    if (home.parentElement !== host) host.appendChild(home);
    classicSpot.hidden = !classic || !!state.selectedAgentId;
    // Under any other panel, as each one opening closes the rest; back when it closes.
    panel.hidden = classic || !state.homeOpen || state.ticketPanelOpen || state.workersOpen || state.goalsOpen || state.ideasOpen || state.settingsOpen || state.messagesOpen;
    draw(state);
    drawPickUp(state);
  });
}
