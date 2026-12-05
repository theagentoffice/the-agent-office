/**
 * How often workers used each Toolkit item lately, as the Toolkit tab shows
 * it: the line under an item's name, the Sort menu and the Unused filter.
 * The counts are kept on this Mac only.
 */

import type { ToolkitKind, ToolkitUsageInfo } from '@shared';

export type UsageSort = 'name' | 'most' | 'least';

export const USAGE_SORTS: ReadonlyArray<{ value: UsageSort; label: string }> = [
  { value: 'name', label: 'Name' },
  { value: 'most', label: 'Most used' },
  { value: 'least', label: 'Least used' },
];

/** The uses over the last `days`, by `kind:itemKey`. */
export interface UsageIndex {
  days: number;
  byKey: Map<string, ToolkitUsageInfo>;
}

export function usageIndex(days: number, usage: ToolkitUsageInfo[]): UsageIndex {
  return { days, byKey: new Map(usage.map((u) => [`${u.kind}:${u.itemKey}`, u])) };
}

export function usageOf(index: UsageIndex, kind: ToolkitKind, itemKey: string): ToolkitUsageInfo | null {
  return index.byKey.get(`${kind}:${itemKey}`) ?? null;
}

/** "Used 12 times in 30 days · Last used 2 days ago", or "Not used in 30 days". */
export function usageText(use: ToolkitUsageInfo | null, days: number, now = new Date()): string {
  if (!use || use.count <= 0) return `Not used in ${days} days`;
  const times = use.count === 1 ? 'once' : `${use.count} times`;
  return `Used ${times} in ${days} days · Last used ${daysAgo(use.lastUsedAt, now)}`;
}

/** "today", "yesterday" or "3 days ago", by the user's calendar days rather than 24-hour spans. */
export function daysAgo(iso: string, now = new Date()): string {
  const then = new Date(iso);
  const days = Math.round((startOfDay(now) - startOfDay(then)) / 86_400_000);
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  return `${days} days ago`;
}

function startOfDay(d: Date): number {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/**
 * The rows a table shows: only the unused ones when the filter is on, in the
 * picked order. Ties keep to their names.
 */
export function shownByUsage<T>(
  items: readonly T[],
  opts: { sort: UsageSort; unusedOnly: boolean },
  countOf: (item: T) => number,
  nameOf: (item: T) => string,
): T[] {
  const byName = (a: T, b: T) => nameOf(a).localeCompare(nameOf(b), undefined, { sensitivity: 'base' });
  const rows = opts.unusedOnly ? items.filter((item) => countOf(item) === 0) : [...items];
  if (opts.sort === 'name') return rows.sort(byName);
  const order = opts.sort === 'most' ? -1 : 1;
  return rows.sort((a, b) => order * (countOf(a) - countOf(b)) || byName(a, b));
}
