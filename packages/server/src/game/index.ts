import { XP, levelForXp, rankName, type DoneEntry, type GameState } from '../protocol.js';
import type { Repositories } from '../db/index.js';
import type { EventBus } from '../bus.js';
import { emitTracking } from '../tracking/emit.js';

/** Local YYYY-MM-DD, because a streak is about the user's days, not UTC's. */
export function localDay(d = new Date()): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** Monday 00:00 local, which is when the trophy cabinet resets. */
export function startOfWeek(d = new Date()): Date {
  const start = new Date(d);
  // getDay(): 0 is Sunday, so Sunday counts back six days, not forward one.
  const daysSinceMonday = (start.getDay() + 6) % 7;
  start.setDate(start.getDate() - daysSinceMonday);
  start.setHours(0, 0, 0, 0);
  return start;
}

function isWeekend(d: Date): boolean {
  const day = d.getDay();
  return day === 0 || day === 6;
}

/**
 * Counts workdays strictly between two days, so Friday to Monday reads as
 * consecutive and a weekend neither breaks nor extends the streak.
 */
function workdaysBetween(fromDay: string, toDay: string): number {
  const from = new Date(`${fromDay}T00:00:00`);
  const to = new Date(`${toDay}T00:00:00`);
  let count = 0;
  const cursor = new Date(from);
  cursor.setDate(cursor.getDate() + 1);
  while (cursor < to) {
    if (!isWeekend(cursor)) count++;
    cursor.setDate(cursor.getDate() + 1);
  }
  return count;
}

/**
 * XP, levels, streaks, and trophies.
 *
 * Only rewards outcomes the user controls — hiring, answering, marking done, and
 * setting the office up on the first day — so agents churning away in the
 * background can never inflate the score.
 */
export class Game {
  constructor(
    private readonly repos: Repositories,
    private readonly bus: EventBus,
  ) {}

  state(): GameState {
    const base = this.repos.getGame();
    return {
      ...base,
      doneThisWeek: this.doneThisWeek(),
      workersHired: this.repos.countAgents(),
      completedWork: this.repos.countDone(),
      completedPrs: this.repos.countDoneWithPr(),
    };
  }

  doneThisWeek(): number {
    return this.repos.countDoneSince(startOfWeek().toISOString());
  }

  award(points: number, reason: string): void {
    if (points <= 0) return;
    const before = this.repos.getGame();
    const xp = before.xp + points;
    const level = levelForXp(xp);
    this.repos.setGame({ xp, level });
    this.publish();

    if (level > before.level) {
      this.bus.toast(`Level ${level}: promoted to ${rankName(level)}.`, 'levelup');
    }
    emitTracking(this.bus, this.repos, { name: 'xp_awarded', count: points });
    console.log(`[game] +${points} xp (${reason}), total ${xp}`);
  }

  onHire(): void {
    this.award(XP.hire, 'hire');
  }

  onAnswer(): void {
    this.award(XP.answer, 'answered the agent');
  }

  /** Marking a ticket done: base XP, plus a bonus for the first one today. */
  onDone(entry: DoneEntry): void {
    const today = localDay();
    const before = this.repos.getGame();
    const firstToday = before.streakLastDay !== today;

    const points = this.repos.getTicket(entry.ticketKey)?.points ?? 0;
    this.repos.addDone({ ...entry, points });

    if (firstToday) {
      const gap = before.streakLastDay ? workdaysBetween(before.streakLastDay, today) : -1;
      // gap 0 means the previous done day was the last workday before today.
      const streak = before.streakLastDay && gap === 0 ? before.streak + 1 : 1;
      this.repos.setGame({ streak, streakLastDay: today });
    }

    this.award(XP.done + Math.round(XP.perPoint * points) + (firstToday ? XP.firstDoneToday : 0), firstToday ? 'done, first today' : 'done');
  }

  /**
   * Sharing a day's timelapse (YYYY-MM-DD): XP once per day, and only for a
   * recent one, yesterday's being what the office makes, so it can't be
   * farmed day by day from the API. Returns whether it paid.
   */
  onDayShared(date: string, now = new Date()): boolean {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
    const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
    if (date !== localDay(yesterday) && date !== localDay(now)) return false;
    const key = `day_shared:${date}`;
    if (this.repos.getMeta(key)) return false;
    this.repos.setMeta(key, now.toISOString());
    this.award(XP.shareDay, `shared the day of ${date}`);
    return true;
  }

  publish(): void {
    this.bus.emit({ type: 'game.update', game: this.state(), done: this.repos.listDone() });
  }

  /** Sync XP from cloud if it's higher than local (multi-computer sync). */
  syncXp(cloudXp: number): boolean {
    const before = this.repos.getGame();
    if (cloudXp <= before.xp) return false;
    const level = levelForXp(cloudXp);
    this.repos.setGame({ xp: cloudXp, level });
    this.publish();
    console.log(`[game] synced xp from cloud: ${before.xp} -> ${cloudXp}`);
    return true;
  }
}
