import type { Store } from '../state/store.js';
import { splitOpen } from './classic.js';
import { $, BUTTON_ICONS, el, iconSvg } from './dom.js';
import { CLASSIC_SIDE_SIZE } from './panel-resize.js';

export type SideTab = 'tickets' | 'workers' | 'goals';

/** Each tab's flag in the store. */
const OPEN_KEYS = { tickets: 'ticketPanelOpen', workers: 'workersOpen', goals: 'goalsOpen' } as const;

type SideOpen = { ticketPanelOpen: boolean; workersOpen: boolean; goalsOpen: boolean };

/** Set once the person hides the left pane themselves, so the Classic view does not open it again on its own until the next launch. */
const HIDDEN_KEY = 'agent-office.sideHidden';

/** How far the middle pane's edge is dragged right, with the left pane hidden, to bring it out. */
const REVEAL_AFTER = 24;

/** The tab a key moves to along the strip, as a tablist does: the arrows round it, Home and End to its ends. Null for any other key. */
export function tabMove<T>(ids: readonly T[], current: T, key: string): T | null {
  const at = ids.indexOf(current);
  if (key === 'ArrowRight') return ids[(at + 1) % ids.length]!;
  if (key === 'ArrowLeft') return ids[(at - 1 + ids.length) % ids.length]!;
  if (key === 'Home') return ids[0]!;
  if (key === 'End') return ids[ids.length - 1]!;
  return null;
}

/** The patch the toggle makes: hide the open one of Hire, Workers and Goals, or else open the one last shown. */
export function sideToggle(open: SideOpen, last: SideTab): SideOpen {
  if (open.ticketPanelOpen || open.workersOpen || open.goalsOpen) return { ticketPanelOpen: false, workersOpen: false, goalsOpen: false };
  return { ticketPanelOpen: last === 'tickets', workersOpen: last === 'workers', goalsOpen: last === 'goals' };
}

/**
 * Hire, Workers and Goals as tabs of one pane on the left of the Classic view. Each
 * panel gets the strip, and a tab clicks the button that opens its panel, which
 * closes the other, so the shortcuts, Home and the hire flow all still work. The
 * toggle in the title bar hides the pane, and brings back the tab it showed last.
 */
export function mountSidePane(store: Store): void {
  const toggle = $<HTMLButtonElement>('sideToggle');
  toggle.innerHTML = iconSvg(BUTTON_ICONS.sidebar);
  if ((window as unknown as { desktop?: { titleBar?: string } }).desktop?.titleBar === 'inset') document.documentElement.dataset.titlebar = 'inset';
  const tabs: { id: SideTab; label: string; panel: string; button: string }[] = [
    { id: 'tickets', label: 'Hire', panel: 'ticketPanel', button: 'openTickets' },
    { id: 'workers', label: 'Workers', panel: 'workersPanel', button: 'openWorkers' },
    { id: 'goals', label: 'Missions', panel: 'goalsPanel', button: 'openGoals' },
  ];
  for (const own of tabs) {
    const strip = el('div', 'side-tabs');
    strip.setAttribute('role', 'tablist');
    strip.setAttribute('aria-label', 'Left pane');
    for (const tab of tabs) {
      const button = el('button', 'tab', tab.label);
      button.type = 'button';
      button.setAttribute('role', 'tab');
      button.setAttribute('aria-selected', String(tab.id === own.id));
      button.setAttribute('aria-controls', tab.panel);
      button.dataset.tab = tab.id;
      // Only the tab shown is in the Tab order; the arrows move along the strip.
      button.tabIndex = tab.id === own.id ? 0 : -1;
      // Clicking the one already shown does nothing; the toggle is what hides the pane.
      button.addEventListener('click', () => tab.id !== own.id && $(tab.button).click());
      strip.appendChild(button);
    }
    strip.addEventListener('keydown', (e) => {
      const to = tabMove(tabs.map((t) => t.id), own.id, e.key);
      if (!to) return;
      e.preventDefault();
      const tab = tabs.find((t) => t.id === to)!;
      if (to !== own.id) $(tab.button).click();
      // Each panel has its own strip, so the keyboard lands on the same tab in the one now shown.
      $(tab.panel).querySelector<HTMLElement>(`.side-tabs [data-tab="${to}"]`)?.focus();
    });
    $(own.panel).prepend(strip);
  }

  // Blocked storage (private mode) throws on access, so every use of it is guarded.
  const hidden = (set?: boolean): boolean => {
    try {
      const storage = globalThis.sessionStorage;
      if (set === true) storage.setItem(HIDDEN_KEY, '1');
      else if (set === false) storage.removeItem(HIDDEN_KEY);
      return !!storage.getItem(HIDDEN_KEY);
    } catch {
      return false;
    }
  };
  let last: SideTab = 'workers';
  const showing = (): boolean => store.state.ticketPanelOpen || store.state.workersOpen || store.state.goalsOpen;
  toggle.addEventListener('click', () => {
    const hide = showing();
    store.patch({ ...sideToggle(store.state, last), settingsOpen: false, ideasOpen: false, messagesOpen: false, memoryOpen: false });
    hidden(hide);
  });

  // On the Classic view alone: elsewhere Hire and Workers are overlays, not the left pane.
  // Dragged in past its narrowest the pane disappears, and stays hidden when the drag lets go there. The chat's grip is the pane's edge while a chat is open.
  for (const id of ['ticketResize', 'workersResize', 'goalsResize', 'agentResize', 'homeResize']) {
    const grip = $(id);
    grip.addEventListener('pointerdown', (e) => {
      const pane = [$('ticketPanel'), $('workersPanel'), $('goalsPanel')].find((p) => !p.hidden);
      // Beside a diff, a preview or the right pane's tiles the chat's grip is on its right edge, and sizes the chat alone.
      if (store.state.view !== 'classic' || e.button !== 0 || !pane || (id !== 'ticketResize' && id !== 'workersResize' && id !== 'goalsResize' && splitOpen())) return;
      const box = pane.getBoundingClientRect();
      // The pane's right edge follows the pointer, less where on the grip it was taken hold of.
      const reach = (ev: PointerEvent) => ev.clientX + (box.right - e.clientX) - box.left;
      // Past its narrowest the pane is gone from sight at once, and closed for good when the drag lets go there.
      const put = (gone: boolean) => pane.style.setProperty('visibility', gone ? 'hidden' : '');
      const move = (ev: PointerEvent) => put(reach(ev) < CLASSIC_SIDE_SIZE.min);
      const end = (ev: PointerEvent) => {
        grip.removeEventListener('pointermove', move);
        grip.removeEventListener('pointerup', end);
        grip.removeEventListener('pointercancel', end);
        const gone = ev.type === 'pointerup' && reach(ev) < CLASSIC_SIDE_SIZE.min;
        put(false);
        if (!gone) return;
        store.patch({ ticketPanelOpen: false, workersOpen: false, goalsOpen: false });
        hidden(true);
      };
      grip.addEventListener('pointermove', move);
      grip.addEventListener('pointerup', end);
      grip.addEventListener('pointercancel', end);
    });
  }

  // With the pane hidden, the middle pane's edge dragged right brings it out again, on the tab it had.
  for (const id of ['agentResize', 'homeResize']) {
    const grip = $(id);
    grip.addEventListener('pointerdown', (e) => {
      if (store.state.view !== 'classic' || e.button !== 0 || showing() || splitOpen()) return;
      const move = (ev: PointerEvent) => {
        if (ev.clientX - e.clientX < REVEAL_AFTER) return;
        end();
        store.patch({ [OPEN_KEYS[last]]: true, settingsOpen: false, ideasOpen: false, messagesOpen: false, memoryOpen: false });
        hidden(false);
      };
      const end = () => {
        grip.removeEventListener('pointermove', move);
        grip.removeEventListener('pointerup', end);
        grip.removeEventListener('pointercancel', end);
      };
      grip.addEventListener('pointermove', move);
      grip.addEventListener('pointerup', end);
      grip.addEventListener('pointercancel', end);
    });
  }

  let view = '';
  store.subscribe((s) => {
    if (s.ticketPanelOpen) last = 'tickets';
    else if (s.workersOpen) last = 'workers';
    else if (s.goalsOpen) last = 'goals';
    toggle.setAttribute('aria-pressed', String(showing()));
    toggle.title = showing() ? 'Hide the left pane' : 'Show the left pane';
    toggle.setAttribute('aria-label', toggle.title);
    // Entering Classic opens the pane, unless something else holds the left edge or the person hid it.
    if (s.view === view) return;
    view = s.view;
    if (view !== 'classic' || showing() || s.settingsOpen || s.ideasOpen || s.messagesOpen || s.memoryOpen) return;
    if (hidden()) return;
    store.patch({ [OPEN_KEYS[last]]: true });
  });
}
