/**
 * A worker's Preview popped out (issue #697): a window of the office's own
 * page that shows only that worker's Preview, with every control the tab
 * has. While it is open the worker's tabs are there, not in the office's
 * Preview tab, so its pages' news and the worker's steps go to it.
 */

/** What a pop-out opens on: whose Preview, its tabs' pages, the one in front, and the app's address they were opened while it ran at. */
export interface PopOutPage {
  agentId: string;
  urls: string[];
  current: number;
  app: string | null;
}

/** The office's page as the pop-out loads it; packages/ui/src/ui/preview-popout.ts reads it back. */
export function popOutAddress(officeUrl: string, page: PopOutPage): string {
  const url = new URL(officeUrl);
  url.search = '';
  url.hash = '';
  url.searchParams.set('popout', page.agentId);
  for (const tab of page.urls) url.searchParams.append('tab', tab);
  url.searchParams.set('current', String(page.current));
  if (page.app) url.searchParams.set('app', page.app);
  return url.href;
}

interface Win {
  isDestroyed(): boolean;
  webContents: { id: number };
}

/** Each worker's open pop-out, and the window each worker's Preview is in. */
export class PopOuts<W extends Win> {
  private readonly byAgent = new Map<string, W>();

  constructor(private readonly office: () => W | null) {}

  get(agentId: string): W | null {
    const win = this.byAgent.get(agentId);
    return win && !win.isDestroyed() ? win : null;
  }

  set(agentId: string, win: W): void {
    this.byAgent.set(agentId, win);
  }

  /** Forgets the worker's pop-out, when it is this one. */
  delete(agentId: string, win: W): void {
    if (this.byAgent.get(agentId) === win) this.byAgent.delete(agentId);
  }

  all(): W[] {
    return [...this.byAgent.values()].filter((win) => !win.isDestroyed());
  }

  /** The workers with a pop-out open, for an office window opened since. */
  agents(): string[] {
    return [...this.byAgent.keys()].filter((agentId) => this.get(agentId));
  }

  /** The window the worker's Preview is in: its pop-out while one is open, else the office's. */
  host(agentId: string): W | null {
    const office = this.office();
    return this.get(agentId) ?? (office && !office.isDestroyed() ? office : null);
  }

  /** Where the worker's waiting pins and calls go when they change in `senderId`'s window: the office's to the pop-out, the pop-out's to the office. */
  mirror(agentId: string, senderId: number): W | null {
    const out = this.get(agentId);
    const office = this.office();
    if (!out || !office || office.isDestroyed()) return null;
    if (senderId === office.webContents.id) return out;
    return senderId === out.webContents.id ? office : null;
  }
}
