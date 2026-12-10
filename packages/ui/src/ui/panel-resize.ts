/**
 * Drag a panel's inner edge to make it wider. Today's width is the floor and
 * twice that is the ceiling; the last width sticks across reloads, but for the
 * chat beside a diff, the files or a preview, which keeps it until the next launch. The chat
 * panel is pinned on the right, so its grip is on its left edge; the Ideas
 * panel is pinned on the left, with its grip on the right. Docked beside the
 * Classic view's list, the chat fills the room there until it is dragged, and
 * with a diff or a preview open on its right there it takes half the room
 * beside the left panels, its grip on its right edge. The panels on that view's
 * left, Hire, Workers, Messages and the ideas, share one width, and another
 * beside a diff, the files or a preview, which they take from the chat.
 */

export const MIN_WIDTH = 520;
export const MAX_WIDTH = MIN_WIDTH * 2;
export const WIDTH_KEY = 'chatPanelWidth';
const KEY_STEP = 40;

export interface PanelSize {
  /** Where the width is kept between visits. */
  key: string;
  min: number;
  max: number;
  /** The edge the grip is on, the one away from the side the panel is pinned to. */
  edge: 'left' | 'right';
  /** The custom property the width is set in, for the panel's CSS to read; --panel-width unless it says. */
  prop?: string;
  /** With no width kept, the property is left unset and the panel's CSS sizes it. A double-click goes back to that. */
  cssSized?: boolean;
  /** That CSS size fills the room the panel has, so a width asked beyond the room is dropped, and it fills again. */
  fills?: boolean;
  /** The property is set on #app rather than the panel, for every panel that reads it. */
  shared?: boolean;
  /**
   * The panel with this id, while it shows, gives up what this one gains and takes back what it loses, set
   * in `size`, so the edge beyond it stays put, and this one stops where that one is at its floor.
   */
  takesFrom?: { id: string; size: PanelSize };
}

export const CHAT_SIZE: PanelSize = { key: WIDTH_KEY, min: MIN_WIDTH, max: MAX_WIDTH, edge: 'left' };
export const IDEAS_SIZE: PanelSize = { key: 'ideasPanelWidth', min: 400, max: 800, edge: 'right' };
/**
 * The chat docked beside the Classic view's list: as narrow as it goes over the
 * room, and as wide as the room beside the list, which it fills until dragged.
 * Kept apart from the Office view's, where the chat floats over the room.
 */
export const CLASSIC_CHAT_SIZE: PanelSize = {
  key: 'classicChatWidth', min: MIN_WIDTH, max: Number.POSITIVE_INFINITY, edge: 'left', prop: '--classic-width', cssSized: true, fills: true,
};
/**
 * The same chat with a diff, the files or a preview on its right, which take half the
 * room until it is dragged. It is pinned on its left, beside the left panels, so its grip
 * is on its right edge. Set on #app, where the panel on its right reads it too. Kept apart,
 * so the chat goes back to its own width when they close, and the dragged width is there
 * again when the right pane opens, until the next launch (see resetSplitWidth).
 */
export const CLASSIC_SPLIT_SIZE: PanelSize = {
  key: 'classicSplitWidth', min: 400, max: Number.POSITIVE_INFINITY, edge: 'right', prop: '--classic-split', cssSized: true, shared: true,
};
/**
 * Hire, Workers, Messages and the ideas on the Classic view's left, one width for
 * the four while no chat is open. Each keeps its own width until that is dragged.
 * From 200px to 400px, which the chat beside them fills the rest of.
 */
export const CLASSIC_SIDE_SIZE: PanelSize = {
  key: 'classicSideWidth', min: 200, max: 400, edge: 'right', prop: '--classic-side', cssSized: true, shared: true,
};
/**
 * The same four with a diff, the files or a preview open right of the chat, one width for them
 * there, kept apart, so they go back to their own when those close. Until it is dragged they keep
 * the width they had beside the chat. The room comes out of the chat, so the diff stays put.
 */
export const CLASSIC_SIDE_SPLIT_SIZE: PanelSize = {
  key: 'classicSideSplitWidth', min: 200, max: 400, edge: 'right', prop: '--classic-side-split', cssSized: true, shared: true,
  takesFrom: { id: 'agentPanel', size: CLASSIC_SPLIT_SIZE },
};
/** The changed-files list and the Files tree beside a diff, one width for both, dragged from their right edge. */
export const DIFF_SIDE_SIZE: PanelSize = {
  key: 'diffSideWidth', min: 200, max: Number.POSITIVE_INFINITY, edge: 'right', prop: '--diff-side', cssSized: true,
};

type WidthStore = Pick<Storage, 'getItem' | 'setItem'>;

export function clampWidth(w: number, min = MIN_WIDTH, max = MAX_WIDTH): number {
  if (!Number.isFinite(w)) return min;
  return Math.round(Math.min(max, Math.max(min, w)));
}

/** The width kept for `size`, or null with none kept. */
export function keptWidth(store: WidthStore | undefined = globalThis.localStorage, size: PanelSize = CHAT_SIZE): number | null {
  try {
    const raw = store?.getItem(size.key);
    return raw ? clampWidth(Number(raw), size.min, size.max) : null;
  } catch {
    return null;
  }
}

export function loadWidth(store: WidthStore | undefined = globalThis.localStorage, size: PanelSize = CHAT_SIZE): number {
  return keptWidth(store, size) ?? size.min;
}

export function saveWidth(w: number, store: WidthStore | undefined = globalThis.localStorage, size: PanelSize = CHAT_SIZE): void {
  try {
    store?.setItem(size.key, String(clampWidth(w, size.min, size.max)));
  } catch {
    return;
  }
}

/**
 * The width to keep once the grip lets go: what it was asked for, or null, for
 * its CSS to size it again, when it was asked for none, or when a panel that fills
 * was asked for more than it shows, as its room held it back.
 */
export function widthToKeep(size: PanelSize, asked: number | null, shown: number): number | null {
  if (asked === null || (size.fills && shown < asked - 1)) return null;
  return asked;
}

/**
 * How wide a panel that takes its room from another goes when asked `w`, as wide as the two
 * were (`mine`, `theirs`) when its grip was taken hold of: no wider than leaves that one `floor`.
 */
export function widthBeside(w: number, mine: number, theirs: number, floor: number): number {
  return Math.min(w, mine + theirs - floor);
}

/** Drops the width kept for `size`, so its CSS sizes it again. */
export function forgetWidth(store: Pick<Storage, 'removeItem'> | undefined = globalThis.localStorage, size: PanelSize = CHAT_SIZE): void {
  try {
    store?.removeItem(size.key);
  } catch {
    return;
  }
}

/** Drops the chat's dragged width beside a diff, the files or a preview, from `app` and from the store, so the next one opens at half. */
export function resetSplitWidth(app: HTMLElement, store: Pick<Storage, 'removeItem'> | undefined = globalThis.localStorage): void {
  app.style.removeProperty(CLASSIC_SPLIT_SIZE.prop ?? '--panel-width');
  forgetWidth(store, CLASSIC_SPLIT_SIZE);
}

/** Sets `size`'s width on `host`, held to its floor and ceiling, or with null drops it, for its CSS to size it. */
export function setWidth(host: HTMLElement, size: PanelSize, w: number | null): void {
  const prop = size.prop ?? '--panel-width';
  if (w === null) host.style.removeProperty(prop);
  else host.style.setProperty(prop, `${clampWidth(w, size.min, size.max)}px`);
}

/**
 * Sizes `panel` from `handle`. A panel sized more than one way, as the chat is
 * over the room, beside the Classic view's list and beside a diff there, passes
 * each, kept apart in its own property, and `pick`, which says the one on screen
 * when the grip is taken hold of.
 */
export function mountPanelResize(panel: HTMLElement, handle: HTMLElement, sizes: readonly PanelSize[] = [CHAT_SIZE], pick: () => PanelSize = () => sizes[0]!): void {
  const host = (size: PanelSize) => (size.shared && panel.closest<HTMLElement>('#app')) || panel;
  /** What is set for each, by this grip or another sharing it, or null while its CSS sizes it. */
  const width = (size: PanelSize) => {
    const w = parseFloat(host(size).style.getPropertyValue(size.prop ?? '--panel-width'));
    return Number.isFinite(w) ? w : null;
  };
  /** As wide as it is on screen, which a panel its CSS sizes, or holds back, is not told. */
  const shown = () => Math.round(panel.getBoundingClientRect().width);

  const label = () => {
    const now = pick();
    handle.setAttribute('aria-valuemin', String(now.min));
    handle.setAttribute('aria-valuemax', String(Number.isFinite(now.max) ? now.max : window.innerWidth));
    handle.setAttribute('aria-valuenow', String(width(now) ?? (shown() || now.min)));
  };
  const apply = (size: PanelSize, w: number | null) => setWidth(host(size), size, w);
  /** The panel `size` takes its room from, if it shows, with how wide it and this one are now. */
  const beside = (size: PanelSize) => {
    const other = size.takesFrom && document.getElementById(size.takesFrom.id);
    return other && !other.hidden ? { size: size.takesFrom!.size, mine: shown(), theirs: other.getBoundingClientRect().width } : null;
  };
  /** Sets `size` to `w`, and the panel it takes its room from, as wide as `from` says the two were, to what is left it. */
  const resize = (size: PanelSize, w: number | null, from = beside(size)) => {
    if (!from) return apply(size, w);
    apply(size, w === null ? null : widthBeside(w, from.mine, from.theirs, from.size.min));
    apply(from.size, from.theirs - (shown() - from.mine));
  };
  const save = (size: PanelSize) => {
    const keep = widthToKeep(size, width(size), shown());
    if (keep !== null) saveWidth(keep, globalThis.localStorage, size);
    else {
      apply(size, null);
      forgetWidth(globalThis.localStorage, size);
    }
    label();
  };
  for (const size of sizes) apply(size, size.cssSized ? keptWidth(globalThis.localStorage, size) : loadWidth(globalThis.localStorage, size));
  label();

  handle.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    handle.setPointerCapture(e.pointerId);
    handle.classList.add('dragging');
    const now = pick();
    // The width follows the pointer's distance from the edge the panel is
    // pinned to, which stays put while it is dragged, less wherever on the
    // grip it was taken hold of, so the edge does not jump to the pointer.
    const box = panel.getBoundingClientRect();
    const reach = (ev: PointerEvent) => (now.edge === 'left' ? box.right - ev.clientX : ev.clientX - box.left);
    const held = box.width - reach(e);
    const from = beside(now);
    const move = (ev: PointerEvent) => resize(now, reach(ev) + held, from);
    const end = () => {
      handle.classList.remove('dragging');
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', end);
      handle.removeEventListener('pointercancel', end);
      save(now);
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', end);
    handle.addEventListener('pointercancel', end);
  });

  handle.addEventListener('keydown', (e) => {
    const now = pick();
    // The arrow pointing away from the panel makes it wider.
    const wider = now.edge === 'left' ? 'ArrowLeft' : 'ArrowRight';
    const narrower = now.edge === 'left' ? 'ArrowRight' : 'ArrowLeft';
    const delta = e.key === wider ? KEY_STEP : e.key === narrower ? -KEY_STEP : 0;
    if (!delta) return;
    e.preventDefault();
    resize(now, shown() + delta);
    save(now);
  });

  handle.addEventListener('dblclick', () => {
    const now = pick();
    resize(now, now.cssSized ? null : now.min);
    save(now);
  });
  // A panel its CSS sizes is as wide as its room, which is only known once it is up.
  handle.addEventListener('focus', label);
}
