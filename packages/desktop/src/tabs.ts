/**
 * A worker's open tabs in Preview (issue #693), in one place: the Preview
 * tab, the pop-out or the page out of sight. Each tab is a page's
 * webContents id; the list keeps their order and which one is in front.
 */

/** The most tabs a worker's Preview opens. */
export const MAX_TABS = 8;

export class TabList {
  ids: number[] = [];
  current: number | null = null;

  /** Adds a tab, in front from now; false when MAX_TABS are open already. */
  add(id: number): boolean {
    if (this.ids.includes(id)) return true;
    if (this.ids.length >= MAX_TABS) return false;
    this.ids.push(id);
    this.current = id;
    return true;
  }

  /** Takes a tab away. When it was in front, the one before it is now, or else the one after. */
  remove(id: number): void {
    const at = this.ids.indexOf(id);
    if (at < 0) return;
    this.ids.splice(at, 1);
    if (this.current === id) this.current = this.ids[Math.max(0, at - 1)] ?? null;
  }

  select(id: number): void {
    if (this.ids.includes(id)) this.current = id;
  }

  /** The tabs as the office lists them, which says itself which is in front. */
  set(ids: number[], current: number | null): void {
    this.ids = ids.slice(0, MAX_TABS);
    this.current = current !== null && this.ids.includes(current) ? current : (this.ids.at(-1) ?? null);
  }

  /** The tab's number for the worker, from 1, or 0 when it isn't here. */
  number(id: number): number {
    return this.ids.indexOf(id) + 1;
  }
}

/** The page a window a page asks for opens on as a tab: a web page, or a blank one for window.open() and about:blank; null for anything else. */
export function popupPage(url: string): string | null {
  if (/^https?:\/\//i.test(url)) return url;
  return url === '' || url === 'about:blank' ? 'about:blank' : null;
}

/**
 * The tabs the page out of sight opens on: the Preview tab's pages, with the
 * one in front, so a step while Preview is closed doesn't lose them; or the
 * app's own address when there are none.
 */
export function startPages(pages: ReadonlyArray<{ id: number; url: string }>, current: number | null, app: string): { urls: string[]; front: number } {
  const open = pages.filter((p) => popupPage(p.url) !== null).slice(0, MAX_TABS);
  if (!open.length) return { urls: [app], front: 0 };
  return { urls: open.map((p) => p.url), front: Math.max(0, open.findIndex((p) => p.id === current)) };
}
