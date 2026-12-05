/**
 * A worker's Preview popped out (issue #697): the office's page in a window
 * of its own, showing only that worker's Preview with every control the tab
 * has. packages/desktop/src/popout.ts opens it on an address that says whose
 * it is and the tabs it starts on.
 */

import { MAX_TABS } from './preview-tabs.js';

export interface PopOutPage {
  agentId: string;
  urls: string[];
  current: number;
  /** The app's address the tabs were opened on while it ran, which Stop closes them on. */
  app: string | null;
}

/** The pop-out this page is, from its address's query; null for the office itself. */
export function popOutPage(search: string): PopOutPage | null {
  const query = new URLSearchParams(search);
  const agentId = query.get('popout');
  if (!agentId || !/^[\w-]+$/.test(agentId)) return null;
  const urls = query.getAll('tab').slice(0, MAX_TABS);
  const current = Number(query.get('current'));
  return {
    agentId,
    urls,
    current: Number.isInteger(current) && current >= 0 && current < urls.length ? current : 0,
    app: query.get('app') || null,
  };
}

/** The lowest the pop-out's Network and Console panel goes, and how much of the window it leaves the page at most. */
export const DOCK_MIN = 120;
const PAGE_MIN = 160;
export const DOCK_KEY = 'previewDockHeight';

const DOCK_START = 260;
const KEY_STEP = 40;

/** The panel's height as dragged, kept between DOCK_MIN and what leaves the page PAGE_MIN of the window's `room`. */
export function dockHeight(height: number, room: number): number {
  const max = Math.max(DOCK_MIN, room - PAGE_MIN);
  return Math.round(Math.min(max, Math.max(DOCK_MIN, Number.isFinite(height) ? height : DOCK_MIN)));
}

/** Dragging the grip on the panel's top edge makes it taller; the height sticks across pop-outs, and a double-click resets it. */
export function mountDockResize(dock: HTMLElement, grip: HTMLElement): void {
  // The window's, before the Preview shows and has a height of its own.
  const room = () => dock.parentElement?.getBoundingClientRect().height || window.innerHeight;
  let height = DOCK_START;
  const apply = (h: number) => {
    height = dockHeight(h, room());
    dock.style.setProperty('--dock-height', `${height}px`);
  };
  const save = () => {
    try {
      localStorage.setItem(DOCK_KEY, String(height));
    } catch {}
  };
  try {
    apply(Number(localStorage.getItem(DOCK_KEY)) || DOCK_START);
  } catch {
    apply(DOCK_START);
  }
  grip.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    grip.setPointerCapture(e.pointerId);
    grip.classList.add('dragging');
    // The page's <webview> would take the pointer as it passes over it.
    dock.parentElement?.classList.add('resizing');
    const bottom = dock.getBoundingClientRect().bottom;
    const held = height - (bottom - e.clientY);
    const move = (ev: PointerEvent) => apply(bottom - ev.clientY + held);
    const end = () => {
      grip.classList.remove('dragging');
      dock.parentElement?.classList.remove('resizing');
      grip.removeEventListener('pointermove', move);
      grip.removeEventListener('pointerup', end);
      grip.removeEventListener('pointercancel', end);
      save();
    };
    grip.addEventListener('pointermove', move);
    grip.addEventListener('pointerup', end);
    grip.addEventListener('pointercancel', end);
  });
  grip.addEventListener('keydown', (e) => {
    const delta = e.key === 'ArrowUp' ? KEY_STEP : e.key === 'ArrowDown' ? -KEY_STEP : 0;
    if (!delta) return;
    e.preventDefault();
    apply(height + delta);
    save();
  });
  grip.addEventListener('dblclick', () => {
    apply(DOCK_START);
    save();
  });
}
