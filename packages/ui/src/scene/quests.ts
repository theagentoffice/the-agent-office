import { QUESTS, displayKey, type Onboarding, type QuestId, type Ticket } from '@shared';

/** Where in the room each first-day step shows: the thing it brings to life. */
export const QUEST_SPOTS: Record<QuestId, { x: number; y: number; z: number }> = {
  // The ceiling lamps, which come on once a coding agent is signed in.
  power: { x: -0.2, y: 1.8, z: -7.4 },
  // The shelves, which fill once there is code to work in.
  code: { x: -4.8, y: 2.45, z: -7.7 },
  // The ticket board, where work is picked and handed out.
  hire: { x: 4.9, y: 2.6, z: -7.6 },
};

/** The "+100 XP" on a step: none on a replay, which pays nothing again, or on a step that pays nothing. */
export function questXpLabel(xp: number, replaying: boolean): string | null {
  return replaying || xp <= 0 ? null : `+${xp} XP`;
}

export function questFinished(o: Onboarding, id: QuestId): boolean {
  return o.done.includes(id) || o.skipped.includes(id);
}

/** The next quest to do, or null once every one is done or skipped. */
export function nextQuest(o: Onboarding): QuestId | null {
  if (o.tourReplay) return o.tourReplay;
  return QUESTS.find((q) => !questFinished(o, q.id))?.id ?? null;
}

/**
 * Whether the first-day card is up: until a first worker is hired, unless it
 * was sent away, and again whenever Settings restarts it.
 */
export function firstDayShown(o: Pick<Onboarding, 'done' | 'tourDismissed' | 'tourReplay'>): boolean {
  if (o.tourDismissed) return false;
  return o.tourReplay !== null || !o.done.includes('hire');
}

export type StepState = 'done' | 'now' | 'later';

/**
 * Each step's state, read from the office as it is now: a step is done when
 * what it sets up is there, and the first one that is not is the one to do.
 */
export function stepStates(ready: { agent: boolean; code: boolean; hired: boolean }): Record<QuestId, StepState> {
  const order: Array<[QuestId, boolean]> = [['power', ready.agent], ['code', ready.code], ['hire', ready.hired]];
  let current = false;
  const states = {} as Record<QuestId, StepState>;
  for (const [id, done] of order) {
    if (done) states[id] = 'done';
    else if (!current) {
      states[id] = 'now';
      current = true;
    } else states[id] = 'later';
  }
  return states;
}

/**
 * Whether a coding agent is signed in, for the first day: the step is
 * recorded, or the agent answers now. The card's first step and the room's
 * lights both read this, so they never disagree.
 */
export function agentReady(o: Pick<Onboarding, 'done'>, cli: 'ok' | 'error' | 'checking'): boolean {
  return o.done.includes('power') || cli === 'ok';
}

/** Whether a ticket matches what was typed: its key or words in its title. */
export function ticketMatches(ticket: Ticket, search: string): boolean {
  const q = search.trim().toLowerCase();
  if (!q) return true;
  return displayKey(ticket.key).toLowerCase().includes(q) || ticket.summary.toLowerCase().includes(q);
}

/** A line on the first-day card, and whether it says something went wrong. */
export interface Hint {
  text: string;
  bad: boolean;
}

/** The repos in the first-day checklist matching what was typed in its filter: by name or folder. */
export function reposMatching<T extends { label: string }>(repos: T[], filter: string): T[] {
  const q = filter.trim().toLowerCase();
  return q ? repos.filter((r) => r.label.toLowerCase().includes(q)) : repos;
}

/** What the first-day checklist says once the home folder is looked through: what to do, that it found none, or why it could not look. */
export function foundReposHint(found: unknown[] | Error): Hint {
  if (found instanceof Error) return { text: `Couldn't look for repos on your Mac: ${found.message}`, bad: true };
  return found.length
    ? { text: 'Found on your Mac. Tick the repos workers can work in:', bad: false }
    : { text: 'No repos found in your home folder yet.', bad: false };
}

/** What it says after the Mac's folder picker: no folder picked, nothing new in it, the repo or repos it found, or why that failed. */
export function pickedReposHint(path: string | null, found: Array<{ name: string }> | Error = []): Hint {
  if (found instanceof Error) return { text: found.message, bad: true };
  if (!path) return { text: 'No folder picked.', bad: false };
  if (!found.length) return { text: `No repos in ${path} that the office doesn't have yet.`, bad: true };
  if (found.length === 1) return { text: `Found ${found[0]!.name}, ticked below.`, bad: false };
  return { text: `Found ${found.length} repos in ${path}. Tick the ones to add.`, bad: false };
}

/**
 * The tickets to pick a first task from. With nothing typed, the ones
 * assigned to you on the board. With a search, matching tickets from the
 * board and from the trackers' own search, whoever has them, each once.
 */
export function ticketsToShow(board: Ticket[], found: Ticket[], search: string): { heading: string; tickets: Ticket[] } {
  if (!search.trim()) {
    const mine = board.filter((t) => t.assignedToMe !== false);
    return { heading: 'Assigned to you', tickets: mine };
  }
  const seen = new Set<string>();
  const tickets = [...board.filter((t) => ticketMatches(t, search)), ...found].filter((t) => {
    if (seen.has(t.key)) return false;
    seen.add(t.key);
    return true;
  });
  return { heading: 'Matching tickets', tickets };
}
