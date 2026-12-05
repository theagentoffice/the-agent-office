import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Agent } from '@shared';
import { movable, spaceSummary } from './spaces.js';
import { toastText } from './toasts.js';

describe("a space's pill", () => {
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
