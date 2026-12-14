import type { Store } from '../state/store.js';
import { splitOpen } from './classic.js';
import { $, BUTTON_ICONS, el, iconSvg } from './dom.js';
import { CLASSIC_SIDE_SPLIT_SIZE, CLASSIC_SPLIT_SIZE, resetSplitWidth, saveWidth, setWidth } from './panel-resize.js';

/** Set once the person hides the right pane themselves, so it stays hidden until the next launch. */
const HIDDEN_KEY = 'agent-office.toolsHidden';

/** As narrow as a diff, the files, a preview or a terminal go right of the chat (styles.css); dragged in past that, the pane is hidden. */
const TOOLS_MIN = 400;
/** The room right of the left pane they need, with the chat at its 400px, short of which they go over the chat instead (--split-cover in styles.css). */
const SPLIT_ROOM = 800;

/** The panels the pane's tiles open, which take its place while one is open. */
const TOOL_PANELS = ['diffPanel', 'previewPanel', 'terminalPanel'];

export interface ToolsPlace {
  /** The Classic view, with room for the chat and the pane side by side. */
  beside: boolean;
  /** A worker's chat is open, rather than Home. */
  chat: boolean;
  /** A diff, the files, a preview or a terminal is open. */
  tool: boolean;
  /** The person hid the pane. */
  hidden: boolean;
}

/** Whether the tiles show right of the chat: beside a chat, with no tool open in their place, unless hidden. */
export function tilesShown(p: ToolsPlace): boolean {
  return p.beside && p.chat && !p.tool && !p.hidden;
}

/** Whether the right pane is on screen, as its tiles or as the tool open in their place. */
export function paneShown(p: ToolsPlace): boolean {
  return p.beside && p.chat && (p.tool || !p.hidden);
}

/** Why a tile cannot open its tool, from the button in the chat's top row it clicks, or null when it can. */
export function tileBlocked(button: Pick<HTMLButtonElement, 'hidden' | 'disabled' | 'title'>, whyHidden: string): string | null {
  if (button.hidden) return whyHidden;
  if (button.disabled) return button.title || 'Not available yet';
  return null;
}

/**
 * The Classic view's right pane, which stays open beside a worker's chat as the
 * left pane does, so the chat keeps its width whether a tool is open or not.
 * With none open it holds a tile for each, which clicks the chat's own button for
 * it. A diff, the files, a preview or a terminal take its place, and their room,
 * and closing them brings the tiles back. The toggle on the right of the title bar
 * hides it, as does dragging the chat's right edge across it, until the next launch
 * or until a tool is opened from the chat.
 */
export function mountToolsPane(store: Store): void {
  const panel = $<HTMLElement>('toolsPanel');
  const tiles = $<HTMLElement>('toolsTiles');
  const toggle = $<HTMLButtonElement>('toolsToggle');
  const chat = $<HTMLElement>('agentPanel');
  const app = $<HTMLElement>('app');
  const left = ['ticketPanel', 'workersPanel', 'goalsPanel', 'messagesPanel', 'ideasPanel'].map((id) => $<HTMLElement>(id));
  toggle.innerHTML = iconSvg(BUTTON_ICONS.sidebarRight);
  const wide = window.matchMedia('(min-width: 761px)');
  const desktop = !!(globalThis as { desktop?: { preview?: unknown } }).desktop?.preview;

  const kinds = [
    { button: 'viewPreview', label: 'Preview', line: "Run the worker's app and point at what to change", hidden: desktop ? 'No preview for this worker' : 'Preview runs in the desktop app' },
    { button: 'viewTerminal', label: 'Terminal', line: "A shell in the worker's own folder", hidden: 'This worker has no folder of its own' },
    { button: 'viewFiles', label: 'Files', line: "Browse and open the worker's files", hidden: 'This worker has left' },
    { button: 'viewDiff', label: 'Changes', line: 'See what the worker changed', hidden: 'This worker has left' },
  ];
  const drawTiles = () => {
    tiles.replaceChildren(
      ...kinds.map((kind) => {
        const source = $<HTMLButtonElement>(kind.button);
        const why = tileBlocked(source, kind.hidden);
        const tile = el('button', 'tools-tile');
        tile.type = 'button';
        tile.disabled = !!why;
        const icon = source.querySelector('svg')?.cloneNode(true);
        if (icon instanceof SVGElement) {
          icon.setAttribute('class', 'tools-tile-icon');
          tile.appendChild(icon);
        }
        const words = el('span', 'tools-tile-words');
        words.append(el('b', null, kind.label), el('span', null, why ?? kind.line));
        tile.appendChild(words);
        tile.addEventListener('click', () => source.click());
        return tile;
      }),
    );
  };
  // The buttons are shown, hidden and enabled per worker by the panels they open.
  const watchButtons = new MutationObserver(drawTiles);
  for (const kind of kinds) watchButtons.observe($(kind.button), { attributes: true, attributeFilter: ['hidden', 'disabled', 'title'] });
  drawTiles();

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
  const toolOpen = () => TOOL_PANELS.some((id) => !$(id).hidden);
  /** Whether the chat and the pane fit side by side right of the left pane, less the gaps round them, which the IDE style has not. */
  const fits = () => {
    const box = app.getBoundingClientRect();
    const open = left.find((p) => !p.hidden)?.getBoundingClientRect();
    // Beside the right pane the left pane takes the width kept for it there, so it is measured at that width, or the pane opening could take away the room it opened for.
    const split = splitOpen() ? NaN : parseFloat(app.style.getPropertyValue(CLASSIC_SIDE_SPLIT_SIZE.prop!));
    const from = open ? open.left + (Number.isFinite(split) ? split : open.width) : box.left;
    const gaps = document.documentElement.dataset.classic === 'ide' ? 0 : 36;
    return box.right - from - gaps >= SPLIT_ROOM;
  };
  const place = (): ToolsPlace => ({ beside: store.state.view === 'classic' && wide.matches && fits(), chat: !chat.hidden, tool: toolOpen(), hidden: hidden() });
  const closeTools = () => store.patch({ diffOpen: false, previewOpen: false, terminalOpen: false });

  // Run in the same turn as the panels open and close, so the chat never sees the right pane gone for a moment and gives up its width beside it.
  const draw = () => {
    // A tool opened from the chat brings the pane back with it.
    if (toolOpen()) hidden(false);
    const now = place();
    panel.hidden = !tilesShown(now);
    toggle.hidden = !(now.beside && now.chat);
    const shown = paneShown(now);
    toggle.setAttribute('aria-pressed', String(shown));
    toggle.title = shown ? 'Hide the right pane' : 'Show the right pane';
    toggle.setAttribute('aria-label', toggle.title);
  };
  store.subscribe(draw);
  window.addEventListener('resize', draw);
  // The left pane dragged wider, or a narrower one opened in its place, leaves the chat more or less room.
  const watch = new ResizeObserver(draw);
  for (const p of left) watch.observe(p);
  draw();

  toggle.addEventListener('click', () => {
    const hide = paneShown(place());
    hidden(hide);
    if (hide) closeTools();
    draw();
  });

  // With the right pane showing, the chat's grip is on its right edge. Dragged across the pane past its narrowest, the pane is gone from sight at once, and hidden for good when the drag lets go there.
  const grip = $('agentResize');
  grip.addEventListener('pointerdown', (e) => {
    const pane = [panel, ...TOOL_PANELS.map((id) => $(id))].find((p) => !p.hidden);
    if (store.state.view !== 'classic' || e.button !== 0 || !pane || !wide.matches) return;
    const box = pane.getBoundingClientRect();
    const before = parseFloat(app.style.getPropertyValue(CLASSIC_SPLIT_SIZE.prop!));
    const paneWidth = (ev: PointerEvent) => box.right - (box.left + ev.clientX - e.clientX);
    const put = (gone: boolean) => pane.style.setProperty('visibility', gone ? 'hidden' : '');
    const move = (ev: PointerEvent) => put(paneWidth(ev) < TOOLS_MIN);
    const end = (ev: PointerEvent) => {
      grip.removeEventListener('pointermove', move);
      grip.removeEventListener('pointerup', end);
      grip.removeEventListener('pointercancel', end);
      const gone = ev.type === 'pointerup' && paneWidth(ev) < TOOLS_MIN;
      put(false);
      if (!gone) return;
      // The chat's grip kept where it was let go, across the pane, so the toggle opens it at the width it had before this drag instead.
      if (Number.isFinite(before)) {
        setWidth(app, CLASSIC_SPLIT_SIZE, before);
        saveWidth(before, globalThis.localStorage, CLASSIC_SPLIT_SIZE);
      } else resetSplitWidth(app);
      hidden(true);
      closeTools();
      draw();
    };
    grip.addEventListener('pointermove', move);
    grip.addEventListener('pointerup', end);
    grip.addEventListener('pointercancel', end);
  });
}
