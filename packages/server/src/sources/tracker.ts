import {
  TRACKERS,
  trackerName,
  type IssueType,
  type TrackerHealth,
  type TrackerId,
  type TrackerProject,
  type TrackerSettings,
  type TrackerSettingsUpdate,
} from '../protocol.js';
import { saveConfigValue, type Config } from '../config.js';
import type { TicketPoller } from './poller.js';
import type { WorkSource } from './work-source.js';
import type { Ticket, TicketQuery } from '../protocol.js';

/** What becomes a new ticket, in whichever tracker is active. */
export interface NewTicket {
  /** A Jira project key or a Linear team key. */
  project: string;
  issueType: string;
  summary: string;
  description: string;
  labels: string[];
  priority: string | null;
  /**
   * Labels the ticket has to carry, such as `unconfirmed` on a bug nobody
   * could reproduce (issue #574): made where the tracker makes labels, and
   * reported back in `unlabelled` where it only takes those it has.
   */
  required?: string[];
}

/** A ticket the tracker made, and which of the required labels it could not put on it. */
export interface MadeTicket {
  key: string;
  url: string;
  unlabelled?: string[];
}

/** What the Idea board needs to turn a draft into a ticket. */
export interface TicketMaker {
  readonly id: TrackerId;
  readonly name: string;
  issueTypes(project: string): Promise<IssueType[]>;
  createIssue(input: NewTicket): Promise<MadeTicket>;
}

/** A work source the user can pick as the office's tracker in Settings. */
export interface TrackerSource extends WorkSource, TicketMaker {
  readonly id: TrackerId;
  searchProjects(search: string): Promise<TrackerProject[]>;
  /**
   * Whether one ticket is finished, by the tracker's own state and never the
   * status text. Looks it up directly, so it works for tickets off the board.
   * Throws when the lookup fails; that is not the same as open.
   */
  isFinished(key: string): Promise<boolean>;
  /**
   * Open tickets matching a key or words and the Assignment boxes, for
   * picking work that is not on the board, which holds a limited number.
   */
  searchTickets?(query: TicketQuery): Promise<Ticket[]>;
}

/** One tracker's settings, sign-in, and polling. */
export interface TrackerSettingsService {
  view(): Promise<TrackerSettings>;
  update(patch: TrackerSettingsUpdate): Promise<TrackerSettings>;
  /** `session` is the office sign-in's access token, for a tracker whose code exchange runs in an Edge Function. */
  connect(opts?: { session?: string | null }): Promise<{ url: string | null }>;
  finishConnect(code: string, state: string | null): Promise<void>;
  disconnect(): Promise<void>;
  /** Polls when this tracker is the active one and turned on; stops and clears its tickets otherwise. */
  apply(): Promise<void>;
  /** Whether it is turned on, active or not. */
  enabled(): boolean;
}

export interface Tracker {
  source: TrackerSource;
  poller: TicketPoller;
  settings: TrackerSettingsService;
}

/**
 * The trackers the office supports, of which one is active: the one whose
 * tickets reach the board and in which ideas become tickets.
 */
export class Trackers implements TicketMaker {
  private readonly byId = new Map<TrackerId, Tracker>();

  constructor(
    private readonly cfg: Config,
    trackers: Tracker[],
  ) {
    for (const t of trackers) this.byId.set(t.source.id, t);
  }

  all(): Tracker[] {
    return [...this.byId.values()];
  }

  get id(): TrackerId {
    return this.cfg.tracker;
  }

  get name(): string {
    return trackerName(this.cfg.tracker);
  }

  /** The tracker by id, or an error that says it is not one the office has. */
  get(id: string): Tracker {
    const t = this.byId.get(id as TrackerId);
    if (!t) throw new Error(`${TRACKERS.find((x) => x.id === id)?.name ?? id} is not supported yet.`);
    return t;
  }

  /** The active tracker, or null when it is one the office cannot use yet. */
  active(): Tracker | null {
    return this.byId.get(this.cfg.tracker) ?? null;
  }

  isActive(id: TrackerId): boolean {
    return this.cfg.tracker === id;
  }

  /** Switches the office to another tracker: the old one stops polling and its tickets leave the board. */
  async setActive(id: unknown): Promise<void> {
    const choice = TRACKERS.find((t) => t.id === id);
    if (!choice) throw new Error(`Pick one of ${TRACKERS.map((t) => t.name).join(', ')}.`);
    if (!choice.available || !this.byId.has(choice.id)) throw new Error(`${choice.name} is not supported yet.`);
    if (this.cfg.tracker === choice.id) return;
    this.cfg.tracker = choice.id;
    saveConfigValue('tracker', choice.id);
    for (const t of this.all()) await t.settings.apply();
  }

  /** Starts every enabled tracker's poller; the selected tracker remains the default for new tickets. */
  async start(): Promise<void> {
    for (const t of this.all()) await t.settings.apply();
  }

  /** Health for every supported tracker, including trackers not implemented in this process. */
  healths(): Record<TrackerId, TrackerHealth> {
    return Object.fromEntries(TRACKERS.map(({ id }) => {
      const t = this.byId.get(id);
      return [id, t?.settings.enabled() ? t.poller.getHealth() : { id, status: 'disabled', error: null, lastPoll: null }];
    })) as Record<TrackerId, TrackerHealth>;
  }

  health(): TrackerHealth {
    const t = this.active();
    if (!t || !t.settings.enabled()) return { id: this.cfg.tracker, status: 'disabled', error: null, lastPoll: null };
    return { id: this.cfg.tracker, ...t.poller.getHealth() };
  }

  async issueTypes(project: string): Promise<IssueType[]> {
    return this.connected().issueTypes(project);
  }

  async createIssue(input: NewTicket): Promise<MadeTicket> {
    return this.connected().createIssue(input);
  }

  private connected(): TrackerSource {
    const t = this.active();
    if (!t) throw new Error(`${this.name} is not supported yet. Pick another tracker in Settings.`);
    if (!t.settings.enabled()) throw new Error(`${this.name} is not connected. Connect it in Settings.`);
    return t.source;
  }
}
