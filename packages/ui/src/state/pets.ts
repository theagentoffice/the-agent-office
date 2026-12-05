/**
 * Office pets: whether Byte the cat (and any pet after it) roams the office.
 *
 * On unless it has been turned off in Settings, like the seasonal
 * decorations: a pet turns up by itself, and the switch is how to send it home.
 */

const PETS_KEY = 'agent-office.pets';

/** Listeners notified when pets are switched on or off. */
const listeners = new Set<(on: boolean) => void>();

/** The choice made this visit, which holds until a reload even where storage is blocked. */
let chosen: boolean | undefined;

/** The choice kept in this browser, as a new visit finds it: on unless it was turned off. */
export function savedPetsEnabled(storage?: Pick<Storage, 'getItem'>): boolean {
  try {
    return (storage ?? localStorage).getItem(PETS_KEY) !== 'off';
  } catch {
    return true;
  }
}

/** Whether pets are in the office: the choice made this visit, or else the one kept. */
export function petsEnabled(): boolean {
  return chosen ?? savedPetsEnabled();
}

export function setPetsEnabled(on: boolean, storage?: Pick<Storage, 'setItem'>): void {
  chosen = on;
  try {
    (storage ?? localStorage).setItem(PETS_KEY, on ? 'on' : 'off');
  } catch {
    // Storage blocked: the choice lasts until the page reloads.
  }
  for (const fn of listeners) fn(on);
}

export function onPetsChange(fn: (on: boolean) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
