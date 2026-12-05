/**
 * The Preview tab's tab strip (issue #693): each of the worker's tabs with
 * its page's title and a close button, and + for a new tab on the app. A page
 * that opens a window, as a link with target=_blank or a sign-in popup does,
 * opens a tab here instead (packages/desktop/src/main.ts). The strip is there
 * whether or not the app runs, so any page can open at any time (ASK-265).
 */

import { BUTTON_ICONS, clear, closeButton, el, iconSvg } from './dom.js';

/** The most tabs a worker's Preview opens; packages/desktop/src/tabs.ts holds it to the same. */
export const MAX_TABS = 8;

/** What a tab with no page yet loads. */
export const BLANK = 'about:blank';

/** Whether a tab has no page yet: a new one, or a window a page opened before it had an address. */
export function isBlank(url: string): boolean {
  return !url || url === BLANK;
}

/** Whether a page is on the app's own address, by its origin. */
function onApp(url: string, appUrl: string): boolean {
  try {
    return new URL(url).origin === new URL(appUrl).origin;
  } catch {
    return false;
  }
}

/**
 * The tabs Stop leaves, by index: those no longer on the app's address. The
 * one in front stays in front when it is kept, else the nearest kept one
 * before it, else the first; with none kept, the caller opens a blank tab.
 */
export function afterStop(urls: readonly string[], current: number, appUrl: string): { keep: number[]; current: number } {
  const keep = urls.flatMap((url, i) => (onApp(url, appUrl) ? [] : [i]));
  const before = keep.filter((i) => i <= current).length;
  return { keep, current: Math.max(0, before - 1) };
}

export function inSession(tabs: readonly { partition: string }[], partition: string): boolean {
  return tabs.every((tab) => tab.partition === partition);
}

/**
 * Where Start opens the app's page: in place of a blank tab in front; once
 * MAX_TABS are open, in place of a blank one elsewhere, or else of the one in
 * front; null for a new tab beside the others.
 */
export function startInto(urls: readonly string[], current: number): number | null {
  if (isBlank(urls[current] ?? '')) return current;
  if (urls.length < MAX_TABS) return null;
  const blank = urls.findIndex(isBlank);
  return blank >= 0 ? blank : current;
}

/** The tab in front once the one at `closed` goes: the same one when it stays, else the one before, or the one after when the first went. */
export function afterClose(count: number, closed: number, current: number): number {
  if (current < closed) return current;
  if (current > closed) return current - 1;
  return Math.max(0, Math.min(closed - 1, count - 2));
}

/** What a tab says: its page's title, or its address without the scheme while it has none. */
export function tabTitle(title: string, url: string): string {
  if (title.trim()) return title.trim();
  try {
    const { host, pathname } = new URL(url);
    // A blank window a page opened, as a sign-in popup does before it has an address.
    if (!host) return 'New tab';
    return `${host}${pathname === '/' ? '' : pathname}`;
  } catch {
    return url || 'New tab';
  }
}

export interface StripTab {
  title: string;
  url: string;
}

export function drawTabStrip(
  strip: HTMLElement,
  tabs: readonly StripTab[],
  current: number,
  on: { select: (index: number) => void; close: (index: number) => void; add: () => void },
): void {
  clear(strip);
  tabs.forEach((tab, i) => {
    const item = el('div', `preview-tab${i === current ? ' current' : ''}`);
    const label = tabTitle(tab.title, tab.url);
    const pick = el('button', 'preview-tab-title', label);
    pick.type = 'button';
    pick.title = label;
    pick.setAttribute('role', 'tab');
    pick.setAttribute('aria-selected', String(i === current));
    pick.addEventListener('click', () => on.select(i));
    item.appendChild(pick);
    // The last tab stays, so there is always one to type an address in.
    if (tabs.length > 1) {
      const close = closeButton('preview-tab-close', 'Close tab');
      close.title = 'Close tab';
      close.addEventListener('click', () => on.close(i));
      item.appendChild(close);
    }
    strip.appendChild(item);
  });
  if (tabs.length >= MAX_TABS) return;
  const add = el('button', 'preview-tab-new');
  add.type = 'button';
  add.title = 'New tab';
  add.setAttribute('aria-label', 'New tab');
  add.innerHTML = iconSvg(BUTTON_ICONS.plus);
  add.addEventListener('click', on.add);
  strip.appendChild(add);
}
