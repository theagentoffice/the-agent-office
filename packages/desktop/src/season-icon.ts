/**
 * The app's icon dressed for the season (issue #22): while the office's
 * decorations are on, the Dock (and Cmd-Tab) on a Mac, or each office window
 * elsewhere, shows the season's icon, and the normal one again once it ends.
 *
 * The bundled icon never changes: Finder, Launchpad and the installer keep
 * build/icon.png, and changing a file inside the signed app would break its
 * signature. The office says which season it is; the app only swaps the
 * picture while it runs.
 */

import { join } from 'node:path';

/** The office's seasons (packages/ui/src/state/season.ts). */
export type SeasonId = 'halloween' | 'thanksgiving' | 'christmas' | 'newyear';

/** Each season's icon, staged from build/ into the app's icons/ folder. A season left out keeps the normal icon. */
export const SEASON_ICONS: Partial<Record<SeasonId, string>> = {
  christmas: 'icon-christmas.png',
};

export const NORMAL_ICON = 'icon.png';

/** The file a season's icon is in, or null for no season, an unknown one, or one without an icon. */
export function seasonIconFile(id: unknown): string | null {
  return typeof id === 'string' && Object.hasOwn(SEASON_ICONS, id) ? (SEASON_ICONS[id as SeasonId] ?? null) : null;
}

/** The parts of Electron the swap uses. */
export interface IconWindow<Image> {
  isDestroyed(): boolean;
  setIcon(image: Image): void;
}

export interface IconHost<Image> {
  /** A picture from a file, or null when it is missing or not an image. */
  load(path: string): Image | null;
  /** The Dock, on a Mac. Elsewhere each office window shows the icon instead. */
  dock?: { setIcon(image: Image): void };
}

/**
 * The icon the app shows, swapped only when the office asks for a different
 * one. Until a seasonal icon has been shown the app is left as it started, so
 * outside a season nothing is ever changed.
 */
export class SeasonIcon<Image> {
  private shown: string | null = null;
  private image: Image | null = null;

  constructor(
    private readonly dir: string,
    private readonly host: IconHost<Image>,
  ) {}

  /** Shows a season's icon, or the normal one for anything else, including a season whose file is missing. */
  set(id: unknown, windows: Iterable<IconWindow<Image>>): void {
    const file = seasonIconFile(id);
    const seasonal = file ? this.host.load(join(this.dir, file)) : null;
    const wanted = seasonal ? file : NORMAL_ICON;
    if (wanted === this.shown || (wanted === NORMAL_ICON && this.shown === null)) return;
    const image = seasonal ?? this.host.load(join(this.dir, NORMAL_ICON));
    if (!image) return;
    this.shown = wanted;
    this.image = image;
    if (this.host.dock) this.host.dock.setIcon(image);
    else for (const win of windows) this.dress(win);
  }

  /** Gives a window opened later the icon showing now. The Dock needs nothing. */
  dress(win: IconWindow<Image>): void {
    if (this.image !== null && !this.host.dock && !win.isDestroyed()) win.setIcon(this.image);
  }
}

/** The `season:icon` handler: only the office's page may ask; a Preview page is ignored. */
export function seasonIconHandler<Image>(
  fromOffice: (url: string) => boolean,
  icon: SeasonIcon<Image>,
  windows: () => Iterable<IconWindow<Image>>,
): (event: { senderFrame?: { url: string } | null }, id: unknown) => void {
  return (event, id) => {
    const url = event.senderFrame?.url;
    if (url && fromOffice(url)) icon.set(id, windows());
  };
}
