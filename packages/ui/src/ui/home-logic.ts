import { MAX_SPACES, type Agent, type Onboarding } from '@shared';

/** The things to try in "Getting to know the office", by id. */
export type HomeItemId = 'views' | 'mention' | 'space' | 'answer' | 'diff' | 'consult' | 'verify' | 'second' | 'study' | 'skill' | 'ideas';

/** The checklist, in its three groups. */
export const HOME_GROUPS: ReadonlyArray<{ title: string; items: ReadonlyArray<{ id: HomeItemId; label: string }> }> = [
  {
    title: 'Getting around',
    items: [
      { id: 'views', label: 'Try another look (Office, Cards, Classic)' },
      { id: 'mention', label: 'Mention a worker or Pam with @' },
      { id: 'space', label: 'Create a new space for another project or team' },
    ],
  },
  {
    title: 'Working with workers',
    items: [
      { id: 'answer', label: "Answer or approve a worker that's waiting on you" },
      { id: 'diff', label: "Look at a worker's changes" },
      { id: 'consult', label: 'Have a worker hire a helper to talk it through (Consult)' },
      { id: 'verify', label: 'Have a worker hire a helper to check its work (Verify)' },
      { id: 'second', label: 'Hire a second worker' },
    ],
  },
  {
    title: 'Memory & tools',
    items: [
      { id: 'study', label: 'Have the office learn from your past PRs' },
      { id: 'skill', label: 'Add a coding-principles skill for every worker' },
      { id: 'ideas', label: 'Browse or ask for Ideas' },
    ],
  },
];

export const HOME_ITEMS: readonly HomeItemId[] = HOME_GROUPS.flatMap((g) => g.items.map((i) => i.id));

/** Pick your view's cards, in the view switcher's order. */
export const HOME_VIEWS: ReadonlyArray<{ view: 'office' | 'cards' | 'classic'; title: string; line: string }> = [
  { view: 'office', title: 'Office', line: 'Watch your workers at their desks in a room you can turn.' },
  { view: 'cards', title: 'Cards', line: 'See every worker at once as a card, with nothing behind them.' },
  { view: 'classic', title: 'Classic', line: "One worker's chat at a time, full height, with nothing behind it." },
];

/** What this browser remembers of Home: what is done, what was unticked by hand, whether the checklist was hidden, whether Home opens at startup, and whether the Auto mode card was put away. */
export interface HomeSaved {
  done: HomeItemId[];
  /** Items unticked by hand, which the office does not tick again until they are ticked by hand. */
  unticked: HomeItemId[];
  hidden: boolean;
  startup: boolean;
  autoModeSeen: boolean;
}

const HOME_KEY = 'agent-office.home';

/** Home as saved here; anything missing, unreadable or unknown reads as a fresh start, which opens at startup. */
export function loadHome(storage?: Pick<Storage, 'getItem'>): HomeSaved {
  try {
    const saved = JSON.parse((storage ?? localStorage).getItem(HOME_KEY) ?? '{}') as Partial<HomeSaved> | null;
    const done = Array.isArray(saved?.done) ? HOME_ITEMS.filter((id) => saved.done!.includes(id)) : [];
    const unticked = Array.isArray(saved?.unticked) ? HOME_ITEMS.filter((id) => saved.unticked!.includes(id)) : [];
    return { done, unticked, hidden: saved?.hidden === true, startup: saved?.startup !== false, autoModeSeen: saved?.autoModeSeen === true };
  } catch {
    return { done: [], unticked: [], hidden: false, startup: true, autoModeSeen: false };
  }
}

/** Keeps the checklist in this browser. A storage that refuses only means it is forgotten. */
export function saveHome(saved: HomeSaved, storage?: Pick<Storage, 'setItem'>): void {
  try {
    (storage ?? localStorage).setItem(HOME_KEY, JSON.stringify(saved));
  } catch {
    // Private mode or a full disk: the ticks last until the page reloads.
  }
}

/** The event that ticks an item, for what only the place it was done can see. */
export const HOME_SEEN = 'home-seen';

/** Ticks an item on Home's checklist: called where it was just done, as when an @-mention is sent. */
export function markSeen(id: HomeItemId): void {
  window.dispatchEvent(new CustomEvent(HOME_SEEN, { detail: id }));
}

/** The saved checklist with these items ticked, or null when they all were already or were unticked by hand. */
export function withDone(saved: HomeSaved, ids: Iterable<HomeItemId>): HomeSaved | null {
  const next = new Set(saved.done);
  for (const id of ids) if (!saved.unticked.includes(id)) next.add(id);
  if (next.size === saved.done.length) return null;
  return { ...saved, done: HOME_ITEMS.filter((id) => next.has(id)) };
}

/** The saved checklist with an item ticked or unticked by hand, which the office then leaves as it is. */
export function withToggled(saved: HomeSaved, id: HomeItemId): HomeSaved {
  const on = !saved.done.includes(id);
  const done = on ? [...saved.done, id] : saved.done.filter((d) => d !== id);
  const unticked = on ? saved.unticked.filter((u) => u !== id) : [...saved.unticked, id];
  return { ...saved, done: HOME_ITEMS.filter((d) => done.includes(d)), unticked: HOME_ITEMS.filter((u) => unticked.includes(u)) };
}

/** Whether a skill is the coding-principles one the checklist asks for, by its id or its name. */
export function isPrinciplesSkill(skill: { id: string; name: string }): boolean {
  return [skill.id, skill.name].some((s) => /coding[-_\s]?principles/i.test(s));
}

type Seen = Pick<Agent, 'id' | 'builtInPam' | 'reviewingId' | 'helpingId' | 'helperMode' | 'prStudy'>;

/** A worker hired for work of its own: not Pam, a reviewer, a helper or a reader of past PRs. */
export function isLead(agent: Seen): boolean {
  return !agent.builtInPam && !agent.reviewingId && !agent.helpingId && !agent.prStudy;
}

/**
 * The items the office can already see were done, from the workers here and
 * the ones that have left: a helper of either kind, a past-PR study, a second
 * worker of one's own, a second space, and a general coding-principles skill
 * in the Toolkit.
 */
export function seenInOffice(agents: readonly Seen[], previous: readonly Seen[], hasSkill: boolean, spaceCount: number): HomeItemId[] {
  const everyone = [...new Map([...previous, ...agents].map((a) => [a.id, a])).values()];
  const seen: HomeItemId[] = [];
  if (everyone.some((a) => a.helperMode === 'consult')) seen.push('consult');
  if (everyone.some((a) => a.helperMode === 'verify')) seen.push('verify');
  if (everyone.filter(isLead).length >= 2) seen.push('second');
  if (everyone.some((a) => a.prStudy)) seen.push('study');
  if (spaceCount > 1) seen.push('space');
  if (hasSkill) seen.push('skill');
  return seen;
}

/** The same rule as one-time hints (hints.ts): while Pam's first-day card has nothing done or skipped, it has the floor. */
export function firstDayUnderway(onboarding: Pick<Onboarding, 'done' | 'skipped'>): boolean {
  return onboarding.done.length === 0 && onboarding.skipped.length === 0;
}

/** How the checklist shows: not yet, hidden by its link, all done (when it goes away), or open. */
export type ChecklistMode = 'setup' | 'hidden' | 'done' | 'open';

/** `asked`: Show checklist was clicked during the setup, so it shows anyway. */
export function checklistMode(onboarding: Pick<Onboarding, 'done' | 'skipped'>, saved: HomeSaved, asked = false): ChecklistMode {
  if (!asked && firstDayUnderway(onboarding)) return 'setup';
  if (saved.done.length >= HOME_ITEMS.length) return 'done';
  return saved.hidden ? 'hidden' : 'open';
}

/** The line under Home's welcome: an invitation while nobody is hired, then how many are at their desks. */
export function welcomeLine(workers: number): string {
  if (workers <= 0) return 'Hire your first worker to get started';
  return workers === 1 ? '1 worker at their desk' : `${workers} workers at their desks`;
}

export function progressLabel(saved: HomeSaved): string {
  return `${saved.done.length} of ${HOME_ITEMS.length}`;
}

type Target = Seen & Pick<Agent, 'status' | 'branch'>;

/**
 * The worker an item's Show me opens, for the items that need one: the first
 * waiting on you to answer, or else the open worker or the first of your own,
 * to ask for a helper, or for its changes once it has a branch to show them
 * from. Undefined for the other items.
 */
export function showMeWorker<A extends Target>(id: HomeItemId, agents: readonly A[], selectedId: string | null): A | null | undefined {
  if (id === 'answer') return agents.find((a) => !a.builtInPam && a.status === 'needs_you') ?? null;
  if (id !== 'diff' && id !== 'consult' && id !== 'verify') return undefined;
  const leads = agents.filter((a) => isLead(a) && (id !== 'diff' || !!a.branch));
  return leads.find((a) => a.id === selectedId) ?? leads[0] ?? null;
}

const BLOCKED: Partial<Record<HomeItemId, string>> = {
  answer: 'Nobody is waiting on you right now',
  diff: 'No worker has changes to show yet',
};

/** Why an item's Show me has nothing to open yet, for its tooltip, or null when it has. */
export function showMeBlocked(id: HomeItemId, agents: readonly Target[], selectedId: string | null): string | null {
  if (showMeWorker(id, agents, selectedId) !== null) return null;
  return BLOCKED[id] ?? 'Hire a worker first';
}

/** Why Show me for a new space has nothing to open: the office has all the spaces it can, or null. */
export function spaceBlocked(spaceCount: number): string | null {
  return spaceCount >= MAX_SPACES ? `An office has at most ${MAX_SPACES} spaces` : null;
}

/** How many of the newest tickets Home lists; See all in Hire shows the rest. */
export const PICK_UP_MAX = 5;

/**
 * The tickets Home offers to pick up, from those the Filter lets through,
 * newest first: none already queued at the door, which nobody can hire for
 * again, at most PICK_UP_MAX, and whether there are more to see in Hire.
 */
export function pickUpTickets<T extends { key: string }>(tickets: readonly T[], queue: ReadonlyArray<{ ticketKey: string }>): { shown: T[]; more: boolean } {
  const queued = new Set(queue.map((q) => q.ticketKey));
  const open = tickets.filter((t) => !queued.has(t.key));
  return { shown: open.slice(0, PICK_UP_MAX), more: open.length > PICK_UP_MAX };
}
