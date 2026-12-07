import { hashString } from './look.js';

/**
 * Seasons: a decoration layer that goes on over whatever skin the office is
 * already in, for a window of dates, and takes itself off again.
 *
 * A season is deliberately not a skin. Skins replace the room, and nobody
 * should have to give up their office to join in; a season only dresses the
 * one they already have. The window is read from the viewer's own calendar,
 * so Halloween ends on the 31st wherever they are, with no server involved.
 */

export type SeasonId = 'halloween' | 'thanksgiving' | 'christmas' | 'newyear';

/** A month and day in the viewer's own calendar, both 1-based. */
export type MonthDay = [number, number];

export interface Season {
  id: SeasonId;
  name: string;
  /** The first day it shows, inclusive. */
  from: MonthDay;
  /** The last day it shows, inclusive. A window may wrap the new year. */
  to: MonthDay;
  /** The dates, for the limited-time row in Settings. */
  window: string;
  description: string;
}

/**
 * The seasons the office knows, in the order they come round. Halloween runs
 * over the last three weeks of October: long enough that people find it
 * before the 31st, and off the morning of November 1st. Thanksgiving is the
 * fourth Thursday of November, which always falls between the 22nd and the
 * 28th, so a window that ends on the 28th always has it in. Christmas runs
 * through Boxing Day, and the New Year from the next day over the turn of the
 * year to the 2nd. No two windows share a day: the office shows one season at
 * a time.
 */
export const SEASONS: readonly Season[] = [
  {
    id: 'halloween',
    name: 'Halloween',
    from: [10, 10],
    to: [10, 31],
    window: 'Oct 10 – Oct 31',
    description: 'Limited time: jack-o’-lanterns, cobwebs and costumes over your office.',
  },
  {
    id: 'thanksgiving',
    name: 'Thanksgiving',
    from: [11, 8],
    to: [11, 28],
    window: 'Nov 8 – Nov 28',
    description: 'Limited time: autumn leaves, a cornucopia and costumes over your office.',
  },
  {
    id: 'christmas',
    name: 'Christmas',
    from: [12, 1],
    to: [12, 26],
    window: 'Dec 1 – Dec 26',
    description: 'Limited time: a tree, stockings, snow and costumes over your office.',
  },
  {
    id: 'newyear',
    name: 'New Year',
    from: [12, 27],
    to: [1, 2],
    window: 'Dec 27 – Jan 2',
    description: 'Limited time: streamers, balloons, a mirror ball and party hats over your office.',
  },
];

/** Where a date falls in the year, as a number that sorts: October 31st is 1031. */
function markOf(date: Date): number {
  return (date.getMonth() + 1) * 100 + date.getDate();
}

const mark = ([month, day]: MonthDay): number => month * 100 + day;

/** Whether a date is inside a season's window, which may wrap the new year. */
export function inWindow(season: Season, date: Date): boolean {
  const d = markOf(date);
  const from = mark(season.from);
  const to = mark(season.to);
  return from <= to ? d >= from && d <= to : d >= from || d <= to;
}

/** The season whose window today falls in, decoration setting aside. */
export function seasonOn(date: Date = new Date()): Season | null {
  return SEASONS.find((s) => inWindow(s, date)) ?? null;
}

/** The next season to begin after `date`: the soonest whose first day is still to come, into next year if need be. */
export function nextSeason(date: Date = new Date()): Season {
  const d = markOf(date);
  const ahead = (s: Season): number => (mark(s.from) - d + 1300) % 1300 || 1300;
  return [...SEASONS].sort((a, b) => ahead(a) - ahead(b))[0] as Season;
}

/** The seasons Settings lists on `date`: the one on now, if any, and the next to come. */
export function listedSeasons(date: Date = new Date()): Season[] {
  const now = seasonOn(date);
  return now ? [now, nextSeason(date)] : [nextSeason(date)];
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** A season's first day the way its window is written: "Dec 1". */
export function startsOn(season: Season): string {
  return `${MONTHS[season.from[0] - 1]} ${season.from[1]}`;
}

const SEASON_KEY = 'agent-office.seasonal';

/** Listeners notified when the seasonal setting is switched. */
const listeners = new Set<(season: Season | null) => void>();

/**
 * Whether seasonal decorations are wanted at all. On unless it has been turned
 * off: a season appears by itself, and the setting is how to opt out of it.
 * One setting covers every season.
 */
export function seasonalEnabled(): boolean {
  try {
    return localStorage.getItem(SEASON_KEY) !== 'off';
  } catch {
    return true;
  }
}

export function setSeasonalEnabled(on: boolean): void {
  try {
    localStorage.setItem(SEASON_KEY, on ? 'on' : 'off');
  } catch {
    // Storage blocked: the choice lasts until the page reloads.
  }
  for (const fn of listeners) fn(activeSeason());
}

export function onSeasonChange(fn: (season: Season | null) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** The season decorating the office right now: in its window, and not turned off. */
export function activeSeason(date: Date = new Date(), enabled: boolean = seasonalEnabled()): Season | null {
  return enabled ? seasonOn(date) : null;
}

/* ---------- The app's icon ---------- */

/** The desktop app's side of the seasonal icon (packages/desktop/src/season-icon.ts). */
export interface SeasonIconBridge {
  setSeasonIcon?: (id: SeasonId | null) => Promise<unknown>;
}

/**
 * Tells the desktop app which season's icon to show: today's, unless seasons
 * are turned off. Only the date and the setting decide it, not the room, so a
 * generated office still gets the Christmas icon. It says so only when the
 * answer changes, and the browser, with no app, is never told.
 */
export function seasonIconSender(desktop: SeasonIconBridge | undefined): ((date?: Date, enabled?: boolean) => void) | null {
  const setSeasonIcon = desktop?.setSeasonIcon;
  if (!setSeasonIcon) return null;
  let sent: SeasonId | null | undefined;
  return (date = new Date(), enabled = seasonalEnabled()) => {
    const id = activeSeason(date, enabled)?.id ?? null;
    if (id === sent) return;
    sent = id;
    void setSeasonIcon(id).catch(() => {
      // The app couldn't swap it: its icon stays as it is.
    });
  };
}

/** The seasonal icon in the desktop app: from the start, on the Seasonal switch, and as a season begins or ends while it's open. */
export function mountSeasonIcon(desktop = (globalThis as { desktop?: SeasonIconBridge }).desktop): void {
  const send = seasonIconSender(desktop);
  if (!send) return;
  send();
  onSeasonChange(() => send());
  setInterval(() => send(), 60_000);
}

/** Today in the viewer's own calendar, as the key a once-a-day greeting is kept under. */
export function dayKey(date: Date = new Date()): string {
  const m = `${date.getMonth() + 1}`.padStart(2, '0');
  const d = `${date.getDate()}`.padStart(2, '0');
  return `${date.getFullYear()}-${m}-${d}`;
}

/* ---------- Pam's greeting ---------- */

/** One of a season's lines for a day: the same one all day, a different one tomorrow. */
export function lineFor(lines: readonly string[], day: string): string {
  return lines[hashString(day) % lines.length] as string;
}

/** Whether the greeting is still owed today. */
export function shouldGreet(greetedOn: string | null, day: string): boolean {
  return greetedOn !== day;
}

/** Where the day a season's greeting was last said is kept: its own key, so one season's greeting never stands in for the next's. */
const greetedKey = (id: SeasonId): string => `agent-office.${id}-greeted`;

/**
 * Pam's line for today, the first time it is asked for, and null every time
 * after that. Reading it is what marks it said.
 */
export function greetOnce(id: SeasonId, line: string, day: string): string | null {
  let greetedOn: string | null = null;
  try {
    greetedOn = localStorage.getItem(greetedKey(id));
  } catch {
    // Storage blocked: she greets once a day for as long as the page is open instead.
  }
  if (!shouldGreet(greetedOn, day)) return null;
  try {
    localStorage.setItem(greetedKey(id), day);
  } catch {
    // Storage blocked.
  }
  return line;
}
