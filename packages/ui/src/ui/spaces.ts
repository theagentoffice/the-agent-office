/**
 * Spaces (issue #521): a pill in the HUD, next to the level, for the space on
 * screen, whose list switches between them as Mac Spaces does, and adds,
 * edits (name and skin) and deletes them. A worker dropped on a space in the list
 * moves there.
 */
import type { Agent, Space } from '@shared';
import { MAIN_SPACE_ID, MAX_SPACES, SPACE_NAME_MAX, parentOf } from '@shared';
import { api } from '../net/client.js';
import { roomPreview } from '../scene/preview.js';
import { ROOM_NAMES, ROOM_PICKS, roomOf, spaceFull, spaceOfAgent, userOfficeId, userRoom, type RoomChoice, type RoomPick, type Store } from '../state/store.js';
import { $, ACTION_ICONS, actionIcon, BUTTON_ICONS, el, iconSvg, iconText } from './dom.js';
import { roomUnlockLevels } from './room-locks.js';
import { MOD, modOnly, onShortcut } from './shortcuts.js';
import { showError, showToast } from './toasts.js';
import { recordTracking } from './tracking.js';

/** What a dragged worker carries, so a pill can tell it from a dragged pill. */
export const WORKER_DRAG = 'application/x-agent-office-worker';
/** Beside it, the space it is dragged from, as a type: a pill can only read the types until the drop. */
const FROM_SPACE = `${WORKER_DRAG}-from-`;

/** The event that opens the list of spaces on the box to name a new one, as Home's Show me asks. */
export const ADD_SPACE = 'add-space';

/** What a space's pill says about it: the desks taken, who needs you or hit an error, and whether it is full. */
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

/** Starts dragging a worker, from its bubble or card, towards a space's pill. */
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
  /** The space being renamed, or null while a new one is named; undefined while neither is. */
  let editing: string | null | undefined;
  /** Whether the list of spaces is open under the pill, and whether a dragged worker opened it. */
  let open = false;
  let openedByDrag = false;
  let hovering = false;
  let closing = 0;
  let drawn = '';

  const fail = (err: unknown): void => showError((err as Error).message, 'spaces');
  const setOpen = (next: boolean, byDrag = false): void => {
    open = next;
    openedByDrag = next && byDrag;
    redraw();
  };

  /** The name box, in a space's editor, or standing in for Add while a new space is named. */
  const nameField = (space: Space | null): { input: HTMLInputElement; finish: (save: boolean) => Promise<void> } => {
    const input = el('input', 'space-name-input');
    input.maxLength = SPACE_NAME_MAX;
    input.value = space?.name ?? '';
    input.placeholder = 'Name the space';
    input.setAttribute('aria-label', space ? `Rename ${space.name}` : 'Name the new space');
    // Done, the focus goes back to the space's row, or to the pill for a new one.
    input.dataset.focus = space ? space.id : 'trigger';
    let done = false;
    const finish = async (save: boolean): Promise<void> => {
      if (done) return;
      done = true;
      const name = input.value.trim();
      try {
        if (save && name && name !== space?.name) {
          if (space) await api.updateSpace(space.id, { name });
          else {
            await store.createSpace(name);
            open = false;
          }
        }
      } catch (err) {
        fail(err);
      }
      editing = undefined;
      redraw();
    };
    input.addEventListener('keydown', (e) => {
      // The key is for the box: Esc must not close a panel too.
      e.stopPropagation();
      if (e.key === 'Enter') void finish(true);
      else if (e.key === 'Escape') void finish(false);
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

  /**
   * A space's row while it is edited: its name, and the skins to draw it in,
   * the built-in rooms locked below their level as in Settings, then the
   * generated offices. It is done once the focus leaves it.
   */
  const editor = (space: Space): HTMLElement => {
    const box = el('div', 'space-editor');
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
  const takes = (e: DragEvent, space: Space, full: boolean): boolean => {
    const types = [...(e.dataTransfer?.types ?? [])];
    return types.includes(WORKER_DRAG) && !full && !types.includes(`${FROM_SPACE}${space.id}`);
  };

  /** The pill: the space on screen, its count, a badge for who needs you in the others, and the arrow that opens the list. */
  const trigger = (current: Space): HTMLButtonElement => {
    const { agents, limits, spaces } = store.state;
    const { seated, full } = spaceSummary(agents, current.id, limits.deskCount);
    const elsewhere = spaces.filter((s) => s.id !== current.id).reduce((n, s) => n + spaceSummary(agents, s.id, limits.deskCount).waiting, 0);
    const b = el('button', 'space-pill space-trigger');
    b.type = 'button';
    b.dataset.focus = 'trigger';
    b.setAttribute('aria-haspopup', 'menu');
    b.setAttribute('aria-expanded', String(open));
    b.append(swatch(store, current), el('span', 'space-name', current.name), el('span', 'space-count', full ? `${seated}/${limits.deskCount}` : String(seated)));
    if (elsewhere) b.appendChild(el('span', 'space-badge', String(elsewhere)));
    b.insertAdjacentHTML('beforeend', iconSvg(BUTTON_ICONS.chevron, 'btn-icon space-chevron'));
    b.setAttribute('aria-label', `Space: ${current.name}, ${seated} at desks${full ? ', full' : ''}${elsewhere ? `, ${elsewhere} need you in other spaces` : ''}`);
    b.addEventListener('click', () => {
      if (!hovering || !open) setOpen(!open);
      if (open) strip.querySelector<HTMLElement>('.space-item.on')?.focus();
    });
    b.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowDown' || open) return;
      e.preventDefault();
      setOpen(true);
      strip.querySelector<HTMLElement>('.space-item.on')?.focus();
    });
    // A worker dragged over the pill opens the list, to be dropped on a space in it.
    b.addEventListener('dragenter', (e) => {
      if (!open && [...(e.dataTransfer?.types ?? [])].includes(WORKER_DRAG)) setOpen(true, true);
    });
    return b;
  };

  /** A space's row in the list: switch to it, edit or delete it, or drop a worker on it. */
  const row = (space: Space, index: number): HTMLElement => {
    const { agents, currentSpaceId, limits, spaces } = store.state;
    const { seated, waiting, full } = spaceSummary(agents, space.id, limits.deskCount);
    const current = space.id === currentSpaceId;
    const wrap = el('div', `space-row${current ? ' on' : ''}`);
    wrap.dataset.full = String(full);
    const b = el('button', `space-item${current ? ' on' : ''}`);
    b.type = 'button';
    b.dataset.focus = space.id;
    b.setAttribute('role', 'menuitemradio');
    b.setAttribute('aria-checked', String(current));
    // The badge before the count, so the counts line up down the list.
    b.append(swatch(store, space), el('span', 'space-name', space.name));
    if (waiting) b.appendChild(el('span', 'space-badge', String(waiting)));
    b.appendChild(el('span', 'space-count', full ? `${seated}/${limits.deskCount}` : String(seated)));
    b.setAttribute('aria-label', `${space.name}: ${seated} at desks${full ? ', full' : ''}${waiting ? `, ${waiting} need you` : ''}`);
    b.title = `${space.name} (${MOD} + ${index + 1})`;
    b.addEventListener('click', () => {
      setOpen(false);
      store.switchSpace(space.id, 'menu');
      strip.querySelector<HTMLElement>('.space-trigger')?.focus();
    });
    const edit = actionIcon(`Edit ${space.name}`, ACTION_ICONS.edit);
    edit.classList.add('space-row-action');
    edit.dataset.focus = `edit:${space.id}`;
    edit.addEventListener('click', () => {
      editing = space.id;
      redraw();
    });
    wrap.append(b, edit);
    if (space.id !== MAIN_SPACE_ID) {
      const remove = actionIcon(`Delete ${space.name}`, ACTION_ICONS.delete);
      remove.classList.add('space-row-action');
      remove.dataset.focus = `delete:${space.id}`;
      remove.addEventListener('click', () => void api.deleteSpace(space.id).catch(fail));
      wrap.appendChild(remove);
    }

    wrap.addEventListener('dragover', (e) => {
      if (!takes(e, space, full)) return;
      e.preventDefault();
      wrap.classList.add('drop');
    });
    wrap.addEventListener('dragleave', () => wrap.classList.remove('drop'));
    wrap.addEventListener('drop', (e) => {
      wrap.classList.remove('drop');
      if (!takes(e, space, full)) return;
      e.preventDefault();
      const worker = e.dataTransfer?.getData(WORKER_DRAG);
      if (worker) {
        setOpen(false);
        void moveWorker(store, worker, space.id);
      }
    });
    return wrap;
  };

  /** Add a space, after a divider at the end of the list, or the box to name it in. */
  const addItem = (): HTMLElement => {
    if (editing === null) {
      const { input, finish } = nameField(null);
      input.addEventListener('blur', () => void finish(true));
      return input;
    }
    const b = el('button', 'space-item space-add-item');
    b.type = 'button';
    b.dataset.focus = 'add';
    b.setAttribute('role', 'menuitem');
    b.disabled = store.state.spaces.length >= MAX_SPACES;
    b.title = b.disabled ? `An office has at most ${MAX_SPACES} spaces.` : 'Add a space, for another set of workers';
    iconText(b, BUTTON_ICONS.plus, 'Add a space');
    b.addEventListener('click', () => {
      editing = null;
      redraw();
    });
    return b;
  };

  const menu = (): HTMLElement => {
    const list = el('div', 'space-menu');
    list.setAttribute('role', 'menu');
    list.setAttribute('aria-label', 'Spaces');
    const { spaces } = store.state;
    list.append(...spaces.map((space, i) => (editing === space.id ? editor(space) : row(space, i))));
    const divider = el('div', 'space-divider');
    divider.setAttribute('role', 'separator');
    list.append(divider, addItem());
    list.addEventListener('keydown', (e) => {
      const items = [...list.querySelectorAll<HTMLButtonElement>('.space-item:not([disabled])')];
      const at = items.indexOf(document.activeElement as HTMLButtonElement);
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
        strip.querySelector<HTMLElement>('.space-trigger')?.focus();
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

  function draw(): void {
    // Kept on the same control across a redraw, as the counts change under an open list.
    const focused = strip.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.focus : undefined;
    const { spaces, currentSpaceId } = store.state;
    // Nothing until the office says which spaces it has.
    const current = spaces.find((s) => s.id === currentSpaceId);
    strip.replaceChildren(...(current ? [trigger(current), ...(open ? [menu()] : [])] : []));
    // A deleted space's row takes its button with it; the pill has the focus then.
    if (focused) (strip.querySelector<HTMLElement>(`[data-focus="${focused}"]`) ?? strip.querySelector<HTMLElement>('.space-trigger'))?.focus();
  }

  function redraw(): void {
    drawn = '';
    draw();
  }

  // A click outside closes the list, and so does a drag that opened it ending anywhere.
  document.addEventListener('pointerdown', (e) => {
    if (!open || strip.contains(e.target as Node)) return;
    // A space being named or edited is saved as the focus leaves it, and that redraws the list closed.
    if (editing !== undefined) open = false;
    else setOpen(false);
  }, true);
  document.addEventListener('dragend', () => {
    if (openedByDrag) setOpen(false);
  });
  strip.addEventListener('pointerenter', (e) => {
    if (e.pointerType !== 'mouse') return;
    hovering = true;
    clearTimeout(closing);
    if (!open) setOpen(true);
  });
  strip.addEventListener('pointerleave', (e) => {
    if (e.pointerType !== 'mouse') return;
    hovering = false;
    clearTimeout(closing);
    closing = window.setTimeout(() => {
      if (open && !hovering && editing === undefined && !openedByDrag && !strip.querySelector(':focus-visible')) setOpen(false);
    }, 300);
  });

  store.subscribe((state) => {
    // A redraw would take the box being typed in, or the space's editor, away.
    if (editing !== undefined) return;
    const summaries = state.spaces.map((s) => [s.id, s.name, roomOf(s, state.room), spaceSummary(state.agents, s.id, state.limits.deskCount)]);
    const key = JSON.stringify([summaries, state.currentSpaceId, state.offices.map((o) => [o.id, o.updatedAt, o.hasThumbnail])]);
    if (key === drawn) return;
    drawn = key;
    draw();
  });

  window.addEventListener(ADD_SPACE, () => {
    if (store.state.spaces.length >= MAX_SPACES) return;
    open = true;
    openedByDrag = false;
    editing = null;
    redraw();
  });

  // Cmd+1–9 (Ctrl elsewhere) switches to a space by its place in the list.
  window.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || !modOnly(e) || !/^Digit[1-9]$/.test(e.code)) return;
    if (document.querySelector('dialog[open], [role="dialog"]:not([hidden])')) return;
    const space = store.state.spaces[Number(e.code.slice(5)) - 1];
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
