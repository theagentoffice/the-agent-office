/**
 * Perk state management — which item perks are enabled.
 * Stored in localStorage, read by the 3D scene.
 */

const PERKS_KEY = 'agent-office-perks';

/** Listeners notified when enabled perks change. */
const listeners = new Set<(perks: Set<string>) => void>();

export function loadEnabledPerks(): Set<string> {
  try {
    const raw = localStorage.getItem(PERKS_KEY);
    if (!raw) return new Set();
    const arr = JSON.parse(raw) as unknown;
    return Array.isArray(arr) ? new Set(arr.filter((x): x is string => typeof x === 'string')) : new Set();
  } catch {
    return new Set();
  }
}

export function saveEnabledPerks(perks: Set<string>): void {
  try {
    localStorage.setItem(PERKS_KEY, JSON.stringify([...perks]));
    // Notify listeners
    for (const fn of listeners) fn(perks);
  } catch {
    // Storage blocked
  }
}

export function onPerksChange(fn: (perks: Set<string>) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
