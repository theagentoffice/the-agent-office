import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Agent, Space } from '@shared';
import { SPACE_NAME_MAX } from '@shared';
import { api } from '../net/client.js';
import type { Store } from '../state/store.js';
import { canDrop, deleteRefusal, fitTabs, movable, moveSpace, overflowWaiting, reordered, shortName, spaceAtDigit, spaceSummary, tabTitle, TAB_MIN, WORKER_DRAG } from './spaces.js';
import { toastText } from './toasts.js';

describe("a space's tab", () => {
  const worker = (id: string, deskIndex: number, spaceId: string, status = 'working', reviewingId?: string) =>
    ({ id, builtInPam: false, deskIndex, spaceId, status, ...(reviewingId ? { reviewingId } : {}) }) as Agent;
  const pam = { id: 'pam', builtInPam: true, deskIndex: -1, spaceId: 'main', status: 'needs_you' } as Agent;

  it('counts the desks taken and who needs you or hit an error, not Pam, with a reviewer in its worker’s space', () => {
    const agents = [pam, worker('a-ada', 0, 'main', 'needs_you'), worker('a-bo', 3, 'main', 'error'), worker('a-cy', 0, 's-billing'), worker('r-lu', -1, 'main', 'needs_you', 'a-cy')];
    assert.deepEqual(spaceSummary(agents, 'main', 16), { seated: 2, waiting: 2, full: false });
    assert.deepEqual(spaceSummary(agents, 's-billing', 16), { seated: 1, waiting: 1, full: false });
  });

  it('says a space with a worker at every desk is full', () => {
    const crew = Array.from({ length: 16 }, (_, i) => worker(`a-${i}`, i, 'main', 'idle'));
    assert.deepEqual(spaceSummary(crew, 'main', 16), { seated: 16, waiting: 0, full: true });
  });
});

describe('moving a worker', () => {
  it('is for a worker on its own: not Pam, who is in every space, nor a reviewer or helper, who goes with its worker', () => {
    assert.equal(movable({ builtInPam: false, reviewingId: null }), true);
    assert.equal(movable({ builtInPam: true, reviewingId: null }), false);
    assert.equal(movable({ builtInPam: false, reviewingId: 'a-ada' }), false);
    assert.equal(movable({ builtInPam: false, reviewingId: null, helpingId: 'a-ada' }), false);
  });
});

describe('a toast about a worker in another space', () => {
  it('names the space, and says nothing more for one in the space on screen', () => {
    assert.equal(toastText('Ada needs you.', { name: 'Billing' }), 'Ada needs you. (in Billing)');
    assert.equal(toastText('Ada needs you.', null), 'Ada needs you.');
  });
});

describe('fitting the tabs to the row', () => {
  const room = { add: 40, overflow: 60, gap: 2 };

  it('shows every tab when they fit', () => {
    assert.deepEqual(fitTabs([120, 140, 100], 800, 0, room), { shown: [0, 1, 2], hidden: [] });
  });

  it('shrinks them to TAB_MIN before folding any, but for the current one, so a row that fits them shrunk shows them all', () => {
    // 200 + 2 × 96 + gaps + 40 = 438, under 440, though their own widths come to 600.
    assert.deepEqual(fitTabs([200, 200, 200], 440, 0, room), { shown: [0, 1, 2], hidden: [] });
    assert.deepEqual(fitTabs([200, 200, 200], 430, 0, room).hidden, [2]);
  });

  it('folds the last ones into the overflow tab, leaving room for it and +', () => {
    const fit = fitTabs([150, 150, 150, 150, 150], 450, 0, room);
    assert.deepEqual(fit, { shown: [0, 1, 2], hidden: [3, 4] });
    // What shows, the current tab at its width and the others shrunk, the overflow tab and + all fit the row.
    assert.ok(150 + room.gap + (fit.shown.length - 1) * (TAB_MIN + room.gap) + room.add + room.overflow + room.gap <= 450);
  });

  it('keeps the current tab, in its place, even where it would fold', () => {
    assert.deepEqual(fitTabs([150, 150, 150, 150, 150], 450, 4, room), { shown: [0, 1, 4], hidden: [2, 3] });
  });

  it('never lets the tabs take the room + needs: with room for only one tab, only the current one shows', () => {
    assert.deepEqual(fitTabs([150, 150, 150], 210, 1, room), { shown: [1], hidden: [0, 2] });
    // However narrow, the current tab still shows.
    assert.deepEqual(fitTabs([150, 150, 150], 50, 2, room), { shown: [2], hidden: [0, 1] });
  });

  it('shows one space alone with nothing folded', () => {
    assert.deepEqual(fitTabs([150], 400, 0, room), { shown: [0], hidden: [] });
    assert.deepEqual(fitTabs([150], 60, 0, room), { shown: [0], hidden: [] });
  });

  it('badges the overflow tab with everyone who needs you in the spaces folded into it', () => {
    assert.equal(overflowWaiting([1, 0, 2, 3], [2, 3]), 5);
    assert.equal(overflowWaiting([4, 0], []), 0);
  });
});

describe("a tab's name", () => {
  it('shows up to 18 characters, a longer name cut with "…", and the whole name in the tooltip', () => {
    assert.equal(shortName('Billing'), 'Billing');
    assert.equal(shortName('x'.repeat(18)), 'x'.repeat(18));
    const long = 'Platform reliability team';
    assert.equal(shortName(long), 'Platform reliabil…');
    assert.equal(shortName(long).length, 18);
    assert.match(tabTitle(long, 1), /^Platform reliability team \((Cmd|Ctrl) \+ 2\)$/);
  });

  it('is capped at 30 characters', () => {
    assert.equal(SPACE_NAME_MAX, 30);
  });
});

describe('dropping a worker on a tab', () => {
  it('is taken by another space with room, and refused by a full one or the worker’s own', () => {
    const types = [WORKER_DRAG, `${WORKER_DRAG}-from-main`];
    assert.equal(canDrop(types, 's-billing', false), true);
    assert.equal(canDrop(types, 's-billing', true), false);
    assert.equal(canDrop(types, 'main', false), false);
    assert.equal(canDrop(['text/plain'], 's-billing', false), false);
  });
});

describe('deleting a space', () => {
  it('is refused while anyone but Pam is in it', () => {
    const space = { id: 's-ops', name: 'Ops' } as Space;
    const pam = { id: 'pam', builtInPam: true, deskIndex: -1, spaceId: 's-ops' } as Agent;
    assert.equal(deleteRefusal([pam], space), null);
    assert.equal(deleteRefusal([pam, { id: 'a-ada', builtInPam: false, deskIndex: 0, spaceId: 's-ops' } as Agent], space), 'Move or fire everyone in Ops first.');
  });
});

describe('reordering the tabs', () => {
  const spaces = [{ id: 'main', name: 'Default' }, { id: 's-ops', name: 'Ops' }, { id: 's-docs', name: 'Docs' }] as Space[];

  it('moves a space to its new place', () => {
    assert.deepEqual(reordered(['main', 's-ops', 's-docs'], 's-docs', 0), ['s-docs', 'main', 's-ops']);
    assert.deepEqual(reordered(['main', 's-ops', 's-docs'], 'main', 9), ['s-ops', 's-docs', 'main']);
    assert.deepEqual(reordered(['main', 's-ops'], 's-nothing', 0), ['main', 's-ops']);
  });

  it('sends the new order to the office and shows it at once, and Cmd+1–9 follows it', async () => {
    const sent: string[][] = [];
    const original = api.reorderSpaces;
    api.reorderSpaces = async (ids) => {
      sent.push(ids);
      return { ok: true };
    };
    const store = { state: { spaces }, patch(p: { spaces: Space[] }) { this.state = { ...this.state, ...p }; } };
    try {
      await moveSpace(store as unknown as Store, 's-docs', 0);
      assert.deepEqual(sent, [['s-docs', 'main', 's-ops']]);
      assert.deepEqual(store.state.spaces.map((s) => s.id), ['s-docs', 'main', 's-ops']);
      assert.equal(spaceAtDigit(store.state.spaces, 'Digit1')?.id, 's-docs');
      assert.equal(spaceAtDigit(store.state.spaces, 'Digit3')?.id, 's-ops');
      assert.equal(spaceAtDigit(store.state.spaces, 'Digit4'), undefined);
      // Put back where it was, nothing is sent.
      await moveSpace(store as unknown as Store, 's-docs', 0);
      assert.equal(sent.length, 1);
    } finally {
      api.reorderSpaces = original;
    }
  });

  it('puts the old order back when the office refuses it', async () => {
    const original = api.reorderSpaces;
    api.reorderSpaces = async () => {
      throw new Error('Pass every space’s id once, in the new order.');
    };
    const store = { state: { spaces }, patch(p: { spaces: Space[] }) { this.state = { ...this.state, ...p }; } };
    try {
      // The order is put back before the error's toast, which has no page to go on here.
      await moveSpace(store as unknown as Store, 's-docs', 0).catch(() => {});
      assert.deepEqual(store.state.spaces.map((s) => s.id), ['main', 's-ops', 's-docs']);
    } finally {
      api.reorderSpaces = original;
    }
  });
});
