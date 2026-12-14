import type { Store } from '../state/store.js';
import { $ } from './dom.js';
import { CLASSIC_CHAT_SIZE, CLASSIC_SIDE_SIZE, CLASSIC_SIDE_SPLIT_SIZE, keptWidth, mountPanelResize, saveWidth, setWidth, type PanelSize } from './panel-resize.js';

/** The window width from which the side panels sit beside the chat. */
const CLASSIC_BESIDE_MIN = 761;

/** Whether a diff, the files, a preview, a terminal or the tiles for them are open, right of the chat on the Classic view. */
export const splitOpen = (): boolean => !$('diffPanel').hidden || !$('previewPanel').hidden || !$('terminalPanel').hidden || !$('toolsPanel').hidden;

/** The width Hire, Workers, Messages and the ideas take on the Classic view's left now: theirs beside a diff, the files or a preview, else the one they share. */
export const classicSide = (): PanelSize => (splitOpen() ? CLASSIC_SIDE_SPLIT_SIZE : CLASSIC_SIDE_SIZE);

/** How wide the chat goes, `chat` wide now, for the panel beside it, `shown` wide now, to be `held` wide. */
export const heldChatWidth = (chat: number, shown: number, held: number): number => chat + shown - held;

/**
 * Hire, Workers, Messages and the ideas go up to the chat while it is open, and
 * when it closes keep the width they had there, which is kept as the width the
 * four share, rather than going back to their own. The open one's width is kept
 * in --side-width on #app too, where the CSS holds them to it while a diff or a
 * preview is open right of the chat, and places the chat beside them. It is not
 * taken while one is open, so a width dragged there goes back to it on a double-click.
 * From one worker's chat to another's, the open one keeps its width, with or without
 * a diff or a preview beside either chat, until the person next clicks or types: the
 * chat, or their width beside a diff, is set to hold it, and given back once that closes.
 */
export function mountSideWidth(store: Store): void {
  if (!('ResizeObserver' in window)) return;
  const app = $<HTMLElement>('app');
  const chat = $<HTMLElement>('agentPanel');
  const panels = ['ticketPanel', 'workersPanel', 'goalsPanel', 'messagesPanel', 'ideasPanel'].map((id) => $<HTMLElement>(id));
  // Narrower, the panels go over the chat in its place instead.
  const wide = window.matchMedia(`(min-width: ${CLASSIC_BESIDE_MIN}px)`);
  const beside = () => store.state.view === 'classic' && wide.matches && panels.find((p) => !p.hidden);
  /** The open panel's width while the chat was beside it. */
  let last: number | null = null;
  /** The open panel's width as last laid out, so a switch to another worker knows the one it had before. */
  let seen: number | null = null;
  /** That width, from a switch to another worker until the person next clicks or types, which the panel is held to. */
  let held: number | null = null;
  /** Whether the chat's width, or the panels' beside a diff, the files or a preview, is one set to hold them, rather than their own. */
  let chatHeld = false;
  let splitHeld = false;
  const storage = globalThis.localStorage;
  /** Holds the open panel to `held`, out of the chat, and gives back their own widths once what they were set for is gone. */
  const hold = () => {
    if (chatHeld && (splitOpen() || chat.hidden)) {
      setWidth(chat, CLASSIC_CHAT_SIZE, keptWidth(storage, CLASSIC_CHAT_SIZE));
      chatHeld = false;
    }
    if (splitHeld && !splitOpen()) {
      setWidth(app, CLASSIC_SIDE_SPLIT_SIZE, keptWidth(storage, CLASSIC_SIDE_SPLIT_SIZE));
      splitHeld = false;
    }
    const shown = beside();
    if (held === null || !shown || chat.hidden) return;
    const w = shown.getBoundingClientRect().width;
    if (Math.abs(w - held) < 1) return;
    if (splitOpen()) {
      setWidth(app, CLASSIC_SIDE_SPLIT_SIZE, held);
      splitHeld = true;
    } else {
      setWidth(chat, CLASSIC_CHAT_SIZE, heldChatWidth(chat.getBoundingClientRect().width, w, held));
      chatHeld = true;
      // As cards.ts sets it, but now, so the panel is not measured against the chat's old width.
      app.style.setProperty('--chat-space', `${chat.offsetWidth + 12}px`);
    }
  };
  const watch = new ResizeObserver(() => {
    hold();
    const shown = beside();
    seen = shown ? shown.getBoundingClientRect().width : null;
    if (splitOpen()) return;
    if (shown) app.style.setProperty('--side-width', `${shown.getBoundingClientRect().width}px`);
    const open = !chat.hidden && shown;
    if (open) last = open.getBoundingClientRect().width;
  });
  for (const p of panels) watch.observe(p);
  let selected = store.state.selectedAgentId;
  store.subscribe((s) => {
    if (s.selectedAgentId === selected) return;
    // From one worker's chat to another's, the panel keeps the width it had, whether or not either has a diff open beside it.
    if (selected && s.selectedAgentId) held = seen;
    selected = s.selectedAgentId;
  });
  const release = () => {
    held = null;
  };
  document.addEventListener('pointerdown', release, true);
  document.addEventListener('keydown', release, true);
  new ResizeObserver(() => {
    hold();
    if (!chat.hidden) return;
    if (last !== null && beside()) {
      setWidth(app, CLASSIC_SIDE_SIZE, last);
      saveWidth(last, globalThis.localStorage, CLASSIC_SIDE_SIZE);
    }
    last = null;
  }).observe(chat);
}

/**
 * Home, in the chat's place while none is open, has the chat's width and its grip, and
 * the two keep each other's, so a width dragged on one is the other's when it shows.
 */
export function mountHomeWidth(): void {
  const home = $<HTMLElement>('classicEmpty');
  const chat = $<HTMLElement>('agentPanel');
  mountPanelResize(home, $<HTMLElement>('homeResize'), [CLASSIC_CHAT_SIZE]);
  const prop = CLASSIC_CHAT_SIZE.prop!;
  const copy = (from: HTMLElement, to: HTMLElement) => {
    const width = from.style.getPropertyValue(prop);
    if (width === to.style.getPropertyValue(prop)) return;
    if (width) to.style.setProperty(prop, width);
    else to.style.removeProperty(prop);
  };
  new MutationObserver(() => copy(chat, home)).observe(chat, { attributes: true, attributeFilter: ['style'] });
  new MutationObserver(() => copy(home, chat)).observe(home, { attributes: true, attributeFilter: ['style'] });
}

/**
 * What a hire leaves open once Hire closes: Workers, when the chat can sit
 * beside it in Classic, so the new worker is listed next to their chat.
 */
export function afterHire(view: string, width = window.innerWidth): { workersOpen: true } | Record<string, never> {
  return view === 'classic' && width >= CLASSIC_BESIDE_MIN ? { workersOpen: true } : {};
}
