/**
 * Spaces (issues #521 and #25): a row of tabs in the HUD, left of the level,
 * one per space as in Chrome, that switches between them, with a + tab last
 * to add one. A tab's
 * pencil edits its space (name, skin and delete); the tabs that don't fit fold
 * into one overflow tab with the rest in a list. A worker dropped on a tab
 * moves there, and a tab dragged along the row moves its space.
 */
import type { Agent, Space } from '@shared';
import { MAIN_SPACE_ID, MAX_SPACES, SPACE_NAME_MAX, parentOf } from '@shared';
import { api } from '../net/client.js';
import { roomPreview } from '../scene/preview.js';
import { ROOM_NAMES, ROOM_PICKS, roomOf, spaceFull, spaceOfAgent, userOfficeId, userRoom, type RoomChoice, type RoomPick, type Store } from '../state/store.js';
import { $, ACTION_ICONS, actionIcon, BUTTON_ICONS, el, iconSvg } from './dom.js';
import { roomUnlockLevels } from './room-locks.js';
import { MOD, modOnly, onShortcut } from './shortcuts.js';
import { showError, showToast } from './toasts.js';
import { recordTracking } from './tracking.js';

/** What a dragged worker carries, so a tab can tell it from a dragged tab. */
export const WORKER_DRAG = 'application/x-agent-office-worker';
/** Beside it, the space it is dragged from, as a type: a tab can only read the types until the drop. */
const FROM_SPACE = `${WORKER_DRAG}-from-`;
/** What a dragged tab carries: its space's id. */
const SPACE_DRAG = 'application/x-agent-office-space';

/** The event that opens the + tab's box to name a new space, as Home's Show me asks. */
export const ADD_SPACE = 'add-space';

/** How much of a name a tab shows; the whole name is in its tooltip. */
export const TAB_NAME_MAX = 18;
/** How narrow a tab gets before tabs fold into the overflow tab. */
export const TAB_MIN = 96;

/** What a space's tab says about it: the desks taken, who needs you or hit an error, and whether it is full. */
export function spaceSummary(
  agents: readonly Agent[],
  spaceId: string,
  deskCount: number,
): { seated: number; waiting: number; full: boolean } {
  const here = agents.filter((a) => !a.builtInPam && spaceOfAgent(a, agents) === spaceId);
  return {
    seated: here.filter((a) => a.deskIndex >= 0).length,
    waiting: here.filter((a) => a.status === 'needs_you' || a.status === 'error').length,
    full: spaceFull(agents, spaceId, deskCount),
  };
}

/** A space's name as its tab shows it: cut to TAB_NAME_MAX characters, the last an ellipsis. */
export function shortName(name: string): string {
  return name.length > TAB_NAME_MAX ? `${name.slice(0, TAB_NAME_MAX - 1).trimEnd()}…` : name;
}

/** A tab's tooltip: the whole name, and the shortcut to its place. */
export function tabTitle(name: string, index: number): string {
  return index < 9 ? `${name} (${MOD} + ${index + 1})` : name;
}

/**
 * Which tabs show and which fold into the overflow tab, from each tab's
 * natural width and the row's. They all show while they fit at TAB_MIN each,
 * shrunk, but for the current tab, which keeps its width; past that the first
 * ones show, in order, with the overflow tab and the + tab always given their
 * room, and the current tab always among them.
 */
export function fitTabs(
  widths: readonly number[],
  available: number,
  currentIndex: number,
  room: { add?: number; overflow?: number; gap?: number; min?: number } = {},
): { shown: number[]; hidden: number[] } {
  const { add = 0, overflow = 0, gap = 0, min = TAB_MIN } = room;
  const all = widths.map((_, i) => i);
  const shrunk = widths.map((w, i) => (i === currentIndex ? w : Math.min(w, min)));
  const sum = (ws: readonly number[]): number => ws.reduce((n, w) => n + w + gap, 0);
  if (sum(shrunk) + add <= available) return { shown: all, hidden: [] };
  const space = available - add - overflow - gap;
  const shown = new Set(widths[currentIndex] === undefined ? [] : [currentIndex]);
  let used = sum([...shown].map((i) => shrunk[i]!));
  for (const i of all) {
    if (shown.has(i)) continue;
    if (used + shrunk[i]! + gap > space) break;
    shown.add(i);
    used += shrunk[i]! + gap;
  }
  return { shown: all.filter((i) => shown.has(i)), hidden: all.filter((i) => !shown.has(i)) };
}

/** The overflow tab's badge: everyone who needs you in the spaces folded into it. */
export function overflowWaiting(waiting: readonly number[], hidden: readonly number[]): number {
  return hidden.reduce((n, i) => n + (waiting[i] ?? 0), 0);
}

/** Whether a drag can be dropped on a space: a worker, unless the space is full or the worker's own. */
export function canDrop(types: readonly string[], spaceId: string, full: boolean): boolean {
  return types.includes(WORKER_DRAG) && !full && !types.includes(`${FROM_SPACE}${spaceId}`);
}

/** The spaces' ids with one moved to another place. */
export function reordered(ids: readonly string[], id: string, to: number): string[] {
  const rest = ids.filter((i) => i !== id);
  if (rest.length === ids.length) return [...ids];
  rest.splice(Math.max(0, Math.min(to, rest.length)), 0, id);
  return rest;
}

/** The space Cmd+1–9 shows: the one at that place in the tabs. */
export function spaceAtDigit<T>(spaces: readonly T[], code: string): T | undefined {
  return /^Digit[1-9]$/.test(code) ? spaces[Number(code.slice(5)) - 1] : undefined;
}

/**
 * Moves a space's tab to another place, on screen at once and then in the
 * office, which sends the order back to every window; refused, the old order
 * comes back.
 */
export async function moveSpace(store: Store, id: string, to: number): Promise<void> {
  const before = store.state.spaces;
  const ids = reordered(before.map((s) => s.id), id, to);
  if (ids.every((s, i) => s === before[i]?.id)) return;
  store.patch({ spaces: ids.map((s) => before.find((b) => b.id === s)!) });
  try {
    await api.reorderSpaces(ids);
  } catch (err) {
    store.patch({ spaces: before });
    showError((err as Error).message, 'spaces');
  }
}

/** Why a space can't be deleted from its editor: someone is still in it. Default has no Delete at all. */
export function deleteRefusal(agents: readonly Agent[], space: Space): string | null {
  return agents.some((a) => !a.builtInPam && spaceOfAgent(a, agents) === space.id) ? `Move or fire everyone in ${space.name} first.` : null;
}

/** Starts dragging a worker, from its bubble or card, towards a space's tab. */
export function dragWorker(e: DragEvent, agent: Agent, agents: readonly Agent[]): void {
  if (!e.dataTransfer) return;
  e.dataTransfer.setData(WORKER_DRAG, agent.id);
  e.dataTransfer.setData(`${FROM_SPACE}${spaceOfAgent(agent, agents)}`, '');
  e.dataTransfer.effectAllowed = 'move';
}

/** Whether a worker can be moved on its own: not Pam, who is in every space, nor a reviewer or helper, who goes with its worker. */
export function movable(agent: Pick<Agent, 'builtInPam' | 'reviewingId' | 'helpingId'>): boolean {
  return !agent.builtInPam && !parentOf(agent);
}

/**
 * Moves a worker to another space and says where it went. Its chat closes,
 * as it does when its space is switched away from; Go there follows it.
 */
export async function moveWorker(store: Store, agentId: string, spaceId: string): Promise<void> {
  try {
    const moved = await api.moveAgent(agentId, spaceId);
    const space = store.state.spaces.find((s) => s.id === spaceId);
    if (store.state.selectedAgentId === agentId && spaceId !== store.state.currentSpaceId) store.selectAgent(null);
    if (space && spaceId !== store.state.currentSpaceId) {
      showToast(`${moved.name} is in ${space.name} now.`, 'info', { label: 'Go there', run: () => store.switchSpace(spaceId, 'toast') });
    }
  } catch (err) {
    showError((err as Error).message, 'spaces');
  }
}

/** A small picture of the style a space is drawn in, so spaces can be told apart before switching. */
function swatch(store: Store, space: Space): HTMLElement {
  return roomPicture(store, roomOf(space, store.state.room), 'space-swatch');
}

/** A built-in room's preview, or a generated office's thumbnail. */
function roomPicture(store: Store, room: RoomChoice, className: string): HTMLElement {
  const img = el('img', className);
  img.alt = '';
  const office = userOfficeId(room);
  if (office === null) {
    void roomPreview(room as RoomPick).then((src) => void (img.src = src)).catch(() => {});
  } else {
    const summary = store.state.offices.find((o) => o.id === office);
    if (summary?.hasThumbnail) img.src = api.officeThumbnailUrl(office, summary.updatedAt);
  }
  return img;
}

export function mountSpaces(store: Store): void {
  const strip = $<HTMLElement>('spaces');
  /** The space being renamed in its tab, or null while a new one is named in the + tab; undefined while neither is. */
  let editing: string | null | undefined;
  /** The space whose editor is open under its tab, and whether its Delete is asking to be sure. */
  let editorFor: string | undefined;
  let confirming = false;
  /** Whether the overflow tab's list is open, and whether a dragged worker opened it. */
  let open = false;
  let openedByDrag = false;
  /** The spaces folded into the overflow tab, by id, as the row last fitted them. */
  let hidden: string[] = [];
  /** The tab last clicked and when, so a second click on it renames it even when the first redrew the row. */
  let lastClick = { id: '', at: 0 };
  let drawn = '';

  const fail = (err: unknown): void => showError((err as Error).message, 'spaces');
  const setOpen = (next: boolean, byDrag = false): void => {
    open = next;
    openedByDrag = next && byDrag;
    redraw();
  };
  const done = (): void => {
    editing = undefined;
    editorFor = undefined;
    confirming = false;
    redraw();
  };

  /** The name box, in a space's editor, in its tab while it is renamed, or standing in for + while a new space is named. */
  const nameField = (space: Space | null): { input: HTMLInputElement; finish: (save: boolean) => Promise<void> } => {
    const input = el('input', 'space-name-input');
    input.maxLength = SPACE_NAME_MAX;
    input.value = space?.name ?? '';
    input.placeholder = 'Name the space';
    input.setAttribute('aria-label', space ? `Rename ${space.name}` : 'Name the new space');
    // Done, the focus goes back to the space's tab, or to + for a new one.
    input.dataset.focus = space ? space.id : 'add';
    let finished = false;
    const finish = async (save: boolean): Promise<void> => {
      if (finished) return;
      finished = true;
      const name = input.value.trim();
      try {
        if (save && name && name !== space?.name) {
          if (space) await api.updateSpace(space.id, { name });
          else await store.createSpace(name);
        }
      } catch (err) {
        fail(err);
      }
      done();
    };
    input.addEventListener('keydown', (e) => {
      // The key is for the box: Esc must not close a panel too, nor an arrow move between tabs.
      e.stopPropagation();
      if (e.key !== 'Enter' && e.key !== 'Escape') return;
      // Done at once, the focus goes back to + or the tab, which must not take this Enter as a click too.
      e.preventDefault();
      void finish(e.key === 'Enter');
    });
    requestAnimationFrame(() => {
      input.focus();
      input.select();
    });
    return { input, finish };
  };

  /** Draws a space in a skin: the one on screen at once, as Settings does, another when it is next shown. */
  const pickSkin = (space: Space, room: RoomChoice): void => {
    if (space.id === store.state.currentSpaceId) store.pickRoom(room);
    else void api.updateSpace(space.id, { style: room }).catch(fail);
    if (userOfficeId(room) === null) recordTracking({ name: 'office_style_changed', choice: room as RoomPick });
  };

  /** Delete at the foot of a space's editor, then "Delete name?" to be sure; greyed out with why while anyone is in it. */
  const deleteStep = (space: Space, finish: (save: boolean) => Promise<void>): HTMLElement => {
    const foot = el('div', 'space-delete');
    if (confirming) {
      foot.append(el('span', 'space-delete-ask', `Delete ${space.name}?`));
      const yes = el('button', 'btn small danger filled', 'Delete');
      yes.type = 'button';
      yes.dataset.focus = `delete:${space.id}`;
      yes.addEventListener('click', () => {
        void api.deleteSpace(space.id).catch(fail).finally(() => void finish(false));
      });
      const no = el('button', 'btn small', 'Cancel');
      no.type = 'button';
      no.dataset.focus = `cancel:${space.id}`;
      no.addEventListener('click', () => {
        confirming = false;
        const back = deleteStep(space, finish);
        foot.after(back);
        back.querySelector('button')?.focus();
        foot.remove();
      });
      foot.append(yes, no);
      return foot;
    }
    const refusal = deleteRefusal(store.state.agents, space);
    const b = el('button', 'btn small danger', 'Delete');
    b.type = 'button';
    b.dataset.focus = `ask:${space.id}`;
    b.disabled = refusal !== null;
    b.title = refusal ?? `Delete ${space.name}`;
    b.setAttribute('aria-label', `Delete ${space.name}`);
    b.addEventListener('click', () => {
      confirming = true;
      const ask = deleteStep(space, finish);
      // Focus to Cancel before the button goes, so the editor keeps it and stays open.
      foot.after(ask);
      ask.querySelector<HTMLElement>(`[data-focus="cancel:${space.id}"]`)?.focus();
      foot.remove();
    });
    foot.appendChild(b);
    if (refusal) foot.appendChild(el('span', 'space-delete-why', refusal));
    return foot;
  };

  /**
   * A space's editor, under its tab: its name, the skins to draw it in, the
   * built-in rooms locked below their level as in Settings, then the generated
   * offices, and Delete. It is done once the focus leaves it.
   */
  const editor = (space: Space): HTMLElement => {
    const box = el('div', 'space-editor space-pop');
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-label', `Edit ${space.name}`);
    const { input, finish } = nameField(space);
    const skins = el('div', 'space-skins');
    skins.setAttribute('role', 'radiogroup');
    skins.setAttribute('aria-label', `Skin for ${space.name}`);
    let picked = roomOf(space, store.state.room);
    const mark = (): void =>
      skins.querySelectorAll<HTMLButtonElement>('.space-skin').forEach((b) => {
        b.classList.toggle('on', b.dataset.room === picked);
        b.setAttribute('aria-checked', String(b.dataset.room === picked));
      });
    const skin = (room: RoomChoice, name: string, lockedAt: number | null): HTMLButtonElement => {
      const b = el('button', `space-skin${lockedAt === null ? '' : ' locked'}`);
      b.type = 'button';
      b.dataset.room = room;
      b.setAttribute('role', 'radio');
      b.disabled = lockedAt !== null;
      b.title = lockedAt === null ? name : `${name} unlocks at level ${lockedAt}`;
      const label = el('span', 'space-skin-name', name);
      if (lockedAt !== null) label.appendChild(el('span', 'perk-lock', `Lvl ${lockedAt}`));
      b.append(roomPicture(store, room, 'space-skin-pic'), label);
      b.addEventListener('click', () => {
        picked = room;
        mark();
        pickSkin(space, room);
      });
      return b;
    };
    void roomUnlockLevels().then((unlockAt) => {
      const level = store.state.game.level;
      skins.append(
        ...ROOM_PICKS.map((room) => skin(room, ROOM_NAMES[room], level >= unlockAt(room) ? null : unlockAt(room))),
        ...store.state.offices.map((o) => skin(userRoom(o.id), o.name, null)),
      );
      mark();
    });
    box.append(input, skins);
    if (space.id !== MAIN_SPACE_ID) box.appendChild(deleteStep(space, finish));
    box.addEventListener('focusout', (e) => {
      if (!box.contains(e.relatedTarget as Node | null)) void finish(true);
    });
    box.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      void finish(false);
    });
    return box;
  };

  /** What can be dropped on a space: a worker, unless it is full or the worker's own. */
  const takes = (e: DragEvent, space: Space, full: boolean): boolean => canDrop([...(e.dataTransfer?.types ?? [])], space.id, full);

  /** Takes a worker dropped on a space's tab or row, and moves it there. */
  const dropWorker = (target: HTMLElement, space: Space, full: boolean): void => {
    target.addEventListener('dragover', (e) => {
      if (!takes(e, space, full)) return;
      e.preventDefault();
      target.classList.add('drop');
    });
    target.addEventListener('dragleave', () => target.classList.remove('drop'));
    target.addEventListener('drop', (e) => {
      target.classList.remove('drop');
      if (!takes(e, space, full)) return;
      e.preventDefault();
      const worker = e.dataTransfer?.getData(WORKER_DRAG);
      if (worker) {
        if (open) setOpen(false);
        void moveWorker(store, worker, space.id);
      }
    });
  };

  /** The pencil that opens a space's editor under its tab, or under the overflow tab for a space folded into it. */
  const editButton = (space: Space, className: string): HTMLButtonElement => {
    const edit = actionIcon(`Edit ${space.name}`, ACTION_ICONS.edit);
    edit.classList.add(className);
    edit.dataset.focus = `edit:${space.id}`;
    edit.addEventListener('click', () => {
      open = false;
      editing = undefined;
      confirming = false;
      editorFor = space.id;
      redraw();
    });
    return edit;
  };

  /** A space's tab: its skin, name, count and who needs you, its pencil, a worker dropped on it, and dragged to move it. */
  const tab = (space: Space, index: number): HTMLElement => {
    const { agents, currentSpaceId, limits } = store.state;
    const { seated, waiting, full } = spaceSummary(agents, space.id, limits.deskCount);
    const current = space.id === currentSpaceId;
    const wrap = el('div', `space-tab-wrap${current ? ' on' : ''}`);
    wrap.setAttribute('role', 'presentation');
    wrap.dataset.id = space.id;
    wrap.dataset.full = String(full);
    if (editing === space.id) {
      const { input, finish } = nameField(space);
      input.addEventListener('blur', () => void finish(true));
      wrap.appendChild(input);
      return wrap;
    }
    const b = el('button', 'space-tab');
    b.type = 'button';
    b.dataset.focus = space.id;
    b.setAttribute('role', 'tab');
    b.setAttribute('aria-selected', String(current));
    b.append(swatch(store, space), el('span', 'space-name', shortName(space.name)));
    b.appendChild(el('span', 'space-count', full ? `${seated}/${limits.deskCount}` : String(seated)));
    if (waiting) b.appendChild(el('span', 'space-badge', String(waiting)));
    b.setAttribute('aria-label', `${space.name}: ${seated} at desks${full ? ', full' : ''}${waiting ? `, ${waiting} need you` : ''}`);
    b.title = tabTitle(space.name, index);
    b.addEventListener('click', () => {
      const now = performance.now();
      const again = lastClick.id === space.id && now - lastClick.at < 450;
      lastClick = { id: space.id, at: now };
      if (again) {
        editing = space.id;
        redraw();
      } else if (!current) store.switchSpace(space.id, 'menu');
    });
    b.addEventListener('keydown', (e) => {
      // Cmd+Shift+← / → moves the tab, as dragging it does.
      if ((e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') || !(MOD === 'Cmd' ? e.metaKey : e.ctrlKey) || !e.shiftKey || e.altKey) return;
      e.preventDefault();
      e.stopPropagation();
      void moveSpace(store, space.id, index + (e.key === 'ArrowLeft' ? -1 : 1));
    });
    wrap.append(b, editButton(space, 'space-tab-edit'));

    wrap.draggable = true;
    wrap.addEventListener('dragstart', (e) => {
      if (!e.dataTransfer) return;
      e.dataTransfer.setData(SPACE_DRAG, space.id);
      e.dataTransfer.effectAllowed = 'move';
      wrap.classList.add('dragging');
    });
    wrap.addEventListener('dragend', () => wrap.classList.remove('dragging'));
    // A tab dragged over this one goes before it or after it, by which half it is over.
    const side = (e: DragEvent): 'before' | 'after' => {
      const r = wrap.getBoundingClientRect();
      return e.clientX < r.left + r.width / 2 ? 'before' : 'after';
    };
    wrap.addEventListener('dragover', (e) => {
      if (![...(e.dataTransfer?.types ?? [])].includes(SPACE_DRAG)) return;
      e.preventDefault();
      wrap.classList.toggle('drop-before', side(e) === 'before');
      wrap.classList.toggle('drop-after', side(e) === 'after');
    });
    wrap.addEventListener('dragleave', () => wrap.classList.remove('drop-before', 'drop-after'));
    wrap.addEventListener('drop', (e) => {
      wrap.classList.remove('drop-before', 'drop-after');
      const id = e.dataTransfer?.getData(SPACE_DRAG);
      if (!id) return;
      e.preventDefault();
      const ids = store.state.spaces.map((s) => s.id);
      const target = ids.filter((s) => s !== id).indexOf(space.id);
      if (target < 0) return;
      void moveSpace(store, id, target + (side(e) === 'after' ? 1 : 0));
    });
    dropWorker(wrap, space, full);
    return wrap;
  };

  /** A space's row in the overflow tab's list: switch to it, edit it, or drop a worker on it. */
  const row = (space: Space, index: number): HTMLElement => {
    const { agents, currentSpaceId, limits } = store.state;
    const { seated, waiting, full } = spaceSummary(agents, space.id, limits.deskCount);
    const current = space.id === currentSpaceId;
    const wrap = el('div', `space-row${current ? ' on' : ''}`);
    wrap.dataset.full = String(full);
    const b = el('button', `space-item${current ? ' on' : ''}`);
    b.type = 'button';
    b.dataset.focus = `row:${space.id}`;
    b.setAttribute('role', 'menuitemradio');
    b.setAttribute('aria-checked', String(current));
    // The badge before the count, so the counts line up down the list.
    b.append(swatch(store, space), el('span', 'space-name', space.name));
    if (waiting) b.appendChild(el('span', 'space-badge', String(waiting)));
    b.appendChild(el('span', 'space-count', full ? `${seated}/${limits.deskCount}` : String(seated)));
    b.setAttribute('aria-label', `${space.name}: ${seated} at desks${full ? ', full' : ''}${waiting ? `, ${waiting} need you` : ''}`);
    b.title = tabTitle(space.name, index);
    b.addEventListener('click', () => {
      open = false;
      store.switchSpace(space.id, 'menu');
      redraw();
      strip.querySelector<HTMLElement>(`[data-focus="${space.id}"]`)?.focus();
    });
    wrap.append(b, editButton(space, 'space-row-action'));
    dropWorker(wrap, space, full);
    return wrap;
  };

  /** The overflow tab's list: the spaces folded into it, in their order. */
  const menu = (): HTMLElement => {
    const list = el('div', 'space-menu space-pop');
    list.setAttribute('role', 'menu');
    list.setAttribute('aria-label', 'More spaces');
    const { spaces } = store.state;
    list.append(...spaces.flatMap((space, i) => (hidden.includes(space.id) ? [row(space, i)] : [])));
    list.addEventListener('keydown', (e) => {
      const items = [...list.querySelectorAll<HTMLButtonElement>('.space-item:not([disabled])')];
      const at = items.indexOf(document.activeElement as HTMLButtonElement);
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
        strip.querySelector<HTMLElement>('.space-more')?.focus();
      } else if (e.key === 'ArrowDown' && items.length) {
        e.preventDefault();
        items[(at + 1) % items.length]?.focus();
      } else if (e.key === 'ArrowUp' && items.length) {
        e.preventDefault();
        items[(at - 1 + items.length) % items.length]?.focus();
      }
    });
    return list;
  };

  /** The overflow tab, "+N ▾" with everyone waiting in the spaces in it; layout() fills it in. */
  const moreTab = (): HTMLButtonElement => {
    const b = el('button', 'space-tab space-more');
    b.type = 'button';
    b.dataset.focus = 'more';
    b.setAttribute('aria-haspopup', 'menu');
    b.setAttribute('aria-expanded', String(open));
    b.addEventListener('click', () => setOpen(!open));
    b.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowDown') return;
      e.preventDefault();
      if (!open) setOpen(true);
      strip.querySelector<HTMLElement>('.space-menu .space-item')?.focus();
    });
    // A worker dragged over it opens the list, to be dropped on a space in it.
    b.addEventListener('dragenter', (e) => {
      if (!open && [...(e.dataTransfer?.types ?? [])].includes(WORKER_DRAG)) setOpen(true, true);
    });
    return b;
  };

  /** The + tab, always last, or the box to name the new space in its place. */
  const addTab = (): HTMLElement => {
    if (editing === null) {
      const { input, finish } = nameField(null);
      input.classList.add('space-add-input');
      input.addEventListener('blur', () => void finish(true));
      return input;
    }
    const b = el('button', 'space-tab space-add');
    b.type = 'button';
    b.dataset.focus = 'add';
    b.disabled = store.state.spaces.length >= MAX_SPACES;
    b.title = b.disabled ? `An office has at most ${MAX_SPACES} spaces.` : 'Add a space, for another set of workers';
    b.setAttribute('aria-label', 'Add a space');
    b.innerHTML = iconSvg(BUTTON_ICONS.plus, 'btn-icon');
    b.addEventListener('click', () => {
      open = false;
      editorFor = undefined;
      editing = null;
      redraw();
    });
    return b;
  };

  /** The tabs, the overflow tab and +, as one row: ← and → move between them. */
  const bar = (): HTMLElement => {
    const row = el('div', 'space-bar');
    const list = el('div', 'space-tabs');
    list.setAttribute('role', 'tablist');
    list.setAttribute('aria-label', 'Spaces');
    list.append(...store.state.spaces.map((space, i) => tab(space, i)));
    row.append(list, moreTab(), addTab());
    row.addEventListener('keydown', (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
      const stops = [...row.querySelectorAll<HTMLButtonElement>('.space-tab')].filter((b) => !b.disabled && b.offsetParent !== null);
      const at = stops.indexOf(document.activeElement as HTMLButtonElement);
      if (at < 0) return;
      e.preventDefault();
      const next = e.key === 'Home' ? 0 : e.key === 'End' ? stops.length - 1 : (at + (e.key === 'ArrowLeft' ? -1 : 1) + stops.length) % stops.length;
      stops[next]?.focus();
    });
    return row;
  };

  /** Puts a popover under the tab it is for, kept inside the row. */
  const place = (pop: HTMLElement, anchor: HTMLElement | null): void => {
    if (!anchor) return;
    const left = anchor.getBoundingClientRect().left - strip.getBoundingClientRect().left;
    pop.style.left = `${Math.max(0, Math.min(left, strip.clientWidth - pop.offsetWidth))}px`;
  };

  /**
   * Fits the tabs to the row: each at its natural width while they fit,
   * shrunk to TAB_MIN next, then folding the last ones into the overflow tab,
   * never the current one; and puts the open list or editor under its tab.
   */
  function layout(): void {
    const list = strip.querySelector<HTMLElement>('.space-tabs');
    const more = strip.querySelector<HTMLButtonElement>('.space-more');
    const add = strip.querySelector<HTMLElement>('.space-add, .space-add-input');
    const row = strip.querySelector<HTMLElement>('.space-bar');
    if (!list || !more || !add || !row) return;
    const tabs = [...list.querySelectorAll<HTMLElement>('.space-tab-wrap')];
    const { spaces, currentSpaceId, agents, limits } = store.state;
    const waiting = spaces.map((s) => spaceSummary(agents, s.id, limits.deskCount).waiting);
    row.classList.add('measuring');
    for (const t of tabs) t.hidden = false;
    more.hidden = false;
    more.replaceChildren(el('span', 'space-more-count', `+${spaces.length}`));
    more.insertAdjacentHTML('beforeend', iconSvg(BUTTON_ICONS.chevron, 'btn-icon space-chevron'));
    const widths = tabs.map((t) => t.getBoundingClientRect().width);
    const style = getComputedStyle(row);
    const gap = parseFloat(style.columnGap) || 0;
    const chrome = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight) + parseFloat(style.borderLeftWidth) + parseFloat(style.borderRightWidth);
    const fit = fitTabs(widths, strip.clientWidth - chrome, spaces.findIndex((s) => s.id === currentSpaceId), {
      add: add.getBoundingClientRect().width + gap,
      overflow: more.getBoundingClientRect().width + gap,
      gap: parseFloat(getComputedStyle(list).columnGap) || 0,
    });
    row.classList.remove('measuring');
    const next = fit.hidden.map((i) => spaces[i]!.id);
    tabs.forEach((t, i) => (t.hidden = fit.hidden.includes(i)));
    more.hidden = next.length === 0;
    const badge = overflowWaiting(waiting, fit.hidden);
    more.replaceChildren(el('span', 'space-more-count', `+${next.length}`));
    more.insertAdjacentHTML('beforeend', iconSvg(BUTTON_ICONS.chevron, 'btn-icon space-chevron'));
    if (badge) more.appendChild(el('span', 'space-badge', String(badge)));
    more.setAttribute('aria-label', `${next.length} more spaces${badge ? `, ${badge} need you` : ''}`);
    more.title = next.map((id) => spaces.find((s) => s.id === id)!.name).join(', ');
    const changed = next.join() !== hidden.join();
    hidden = next;
    if (open && !hidden.length) open = false;
    const pop = strip.querySelector<HTMLElement>('.space-menu');
    if (pop && (changed || !open)) pop.replaceWith(...(open ? [menu()] : []));
    const editorPop = strip.querySelector<HTMLElement>('.space-editor');
    if (editorPop && editorFor) place(editorPop, hidden.includes(editorFor) ? more : list.querySelector<HTMLElement>(`[data-id="${editorFor}"]`));
    const menuPop = strip.querySelector<HTMLElement>('.space-menu');
    if (menuPop) place(menuPop, more);
  }

  function draw(): void {
    // Kept on the same control across a redraw, as the counts change under an open list.
    const focused = strip.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.focus : undefined;
    const { spaces, currentSpaceId } = store.state;
    // Nothing until the office says which spaces it has.
    const current = spaces.find((s) => s.id === currentSpaceId);
    if (!current) {
      strip.replaceChildren();
      return;
    }
    const editingSpace = spaces.find((s) => s.id === editorFor);
    if (!editingSpace) editorFor = undefined;
    strip.replaceChildren(bar(), ...(open ? [menu()] : []), ...(editingSpace ? [editor(editingSpace)] : []));
    layout();
    // A deleted space's tab takes its button with it; the current tab has the focus then.
    if (focused) (strip.querySelector<HTMLElement>(`[data-focus="${focused}"]:not([hidden])`) ?? strip.querySelector<HTMLElement>('.space-tab-wrap.on .space-tab'))?.focus();
  }

  function redraw(): void {
    drawn = '';
    draw();
  }

  // A click outside closes the list, and so does a drag that opened it ending anywhere.
  document.addEventListener('pointerdown', (e) => {
    if (!open || strip.contains(e.target as Node)) return;
    setOpen(false);
  }, true);
  document.addEventListener('dragend', () => {
    if (openedByDrag) setOpen(false);
  });

  // The row is refitted as it is widened or narrowed, and as the IDE style changes the tabs' type.
  if ('ResizeObserver' in window) new ResizeObserver(() => layout()).observe(strip);
  new MutationObserver(() => layout()).observe(document.documentElement, { attributes: true, attributeFilter: ['data-classic'] });

  store.subscribe((state) => {
    // A redraw would take the box being typed in, or the space's editor, away.
    if (editing !== undefined || editorFor !== undefined) return;
    const summaries = state.spaces.map((s) => [s.id, s.name, roomOf(s, state.room), spaceSummary(state.agents, s.id, state.limits.deskCount)]);
    const key = JSON.stringify([summaries, state.currentSpaceId, state.view, state.offices.map((o) => [o.id, o.updatedAt, o.hasThumbnail])]);
    if (key === drawn) return;
    drawn = key;
    draw();
  });

  window.addEventListener(ADD_SPACE, () => {
    if (store.state.spaces.length >= MAX_SPACES) return;
    open = false;
    openedByDrag = false;
    editorFor = undefined;
    editing = null;
    redraw();
  });

  // Cmd+1–9 (Ctrl elsewhere) switches to a space by its place in the tabs.
  window.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || !modOnly(e)) return;
    if (document.querySelector('dialog[open], [role="dialog"]:not([hidden]):not(.space-editor)')) return;
    const space = spaceAtDigit(store.state.spaces, e.code);
    if (!space) return;
    e.preventDefault();
    store.switchSpace(space.id, 'shortcut');
  });
  onShortcut('prevSpace', () => store.stepSpace(-1));
  onShortcut('nextSpace', () => store.stepSpace(1));
}

/**
 * The worker panel's Move to… button and its list of the other spaces, where
 * a full one is greyed out. Hidden for Pam, a reviewer, and in an office with
 * one space.
 */
export function moveMenu(store: Store): { node: HTMLElement; update: (agent: Agent | null) => void } {
  const wrap = el('div', 'move-menu');
  const trigger = el('button', 'btn small icon-only');
  trigger.type = 'button';
  trigger.innerHTML = iconSvg(BUTTON_ICONS.move);
  trigger.setAttribute('aria-label', 'Move to…');
  trigger.title = 'Move to…: seat this worker in another space';
  trigger.setAttribute('aria-haspopup', 'menu');
  trigger.setAttribute('aria-expanded', 'false');
  const list = el('div', 'move-menu-list');
  list.setAttribute('role', 'menu');
  list.hidden = true;
  wrap.append(trigger, list);
  let agent: Agent | null = null;
  let items: HTMLButtonElement[] = [];

  const outside = (e: Event): void => {
    if (!wrap.contains(e.target as Node)) close(false);
  };
  function close(refocus: boolean): void {
    list.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
    document.removeEventListener('pointerdown', outside, true);
    if (refocus) trigger.focus();
  }
  function open(): void {
    if (!agent) return;
    const worker = agent;
    const here = spaceOfAgent(worker, store.state.agents);
    items = store.state.spaces
      .filter((s) => s.id !== here)
      .map((space) => {
        const full = store.isSpaceFull(space.id);
        const b = el('button', 'move-menu-item', space.name);
        b.type = 'button';
        b.setAttribute('role', 'menuitem');
        b.disabled = full;
        if (full) {
          b.appendChild(el('span', 'move-menu-full', 'Full'));
          b.title = `${space.name} is full.`;
        }
        b.addEventListener('click', () => {
          close(true);
          void moveWorker(store, worker.id, space.id);
        });
        return b;
      });
    list.replaceChildren(...items);
    list.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
    document.addEventListener('pointerdown', outside, true);
    items.find((b) => !b.disabled)?.focus();
  }
  trigger.addEventListener('click', () => (list.hidden ? open() : close(true)));
  list.addEventListener('keydown', (e) => {
    const enabled = items.filter((b) => !b.disabled);
    const i = enabled.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close(true);
    } else if (e.key === 'ArrowDown' && enabled.length) {
      e.preventDefault();
      enabled[(i + 1) % enabled.length]?.focus();
    } else if (e.key === 'ArrowUp' && enabled.length) {
      e.preventDefault();
      enabled[(i - 1 + enabled.length) % enabled.length]?.focus();
    } else if (e.key === 'Tab') close(false);
  });

  return {
    node: wrap,
    update: (next) => {
      agent = next;
      wrap.hidden = !next || !movable(next) || store.state.spaces.length < 2;
      if (wrap.hidden && !list.hidden) close(false);
    },
  };
}
