import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { onPetsChange, petsEnabled, savedPetsEnabled, setPetsEnabled } from './pets.js';

/** In memory, as localStorage would keep it. */
function storage(): Storage {
  const m = new Map<string, string>();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k), clear: () => m.clear(), key: () => null, length: 0 } as Storage;
}

/** A browser that refuses storage, as a locked-down one can. */
const blocked = {
  getItem: (): string | null => {
    throw new Error('blocked');
  },
  setItem: (): void => {
    throw new Error('blocked');
  },
};

describe('the office pets setting', () => {
  it('is on in a browser that has never chosen', () => {
    assert.equal(savedPetsEnabled(storage()), true);
  });

  it('is kept across a reload', () => {
    const s = storage();
    setPetsEnabled(false, s);
    assert.equal(savedPetsEnabled(s), false);
    setPetsEnabled(true, s);
    assert.equal(savedPetsEnabled(s), true);
  });

  it('tells whoever is listening at once, and stops when they stop listening', () => {
    const heard: boolean[] = [];
    const stop = onPetsChange((on) => heard.push(on));
    setPetsEnabled(false, storage());
    setPetsEnabled(true, storage());
    stop();
    setPetsEnabled(false, storage());
    assert.deepEqual(heard, [false, true]);
  });

  it('still switches with storage blocked, for the rest of the visit, and is on again after a reload', () => {
    const heard: boolean[] = [];
    const stop = onPetsChange((on) => heard.push(on));
    assert.doesNotThrow(() => setPetsEnabled(false, blocked));
    stop();
    assert.deepEqual(heard, [false]);
    assert.equal(petsEnabled(), false);
    assert.equal(savedPetsEnabled(blocked), true);
    setPetsEnabled(true, storage());
    assert.equal(petsEnabled(), true);
  });
});
