/**
 * Same 32-bit hash the server uses, so a worker's colors agree on both sides
 * and survive a restart.
 */
export function hashString(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/**
 * One of `choices` for a worker, seeded from its id the way its colours are,
 * so it is the same every time it is asked for. From its own slice of the
 * hash: the shirt is drawn from the bottom bits, and the same bits would hand
 * the choices out by shirt colour.
 */
export function seededPick<T>(choices: readonly T[], id: string): T {
  return choices[(hashString(id) >>> 9) % choices.length] as T;
}
