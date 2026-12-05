import {
  levelForXp,
  sanitizeTrackingFact,
  type ProgressSnapshot,
  type TrackingChoice,
  type TrackingErrorCode,
  type TrackingFact,
  type TrackingPlatform,
} from '@shared';
import { loadTrackingProgress, sendTrackingBatch, signedInUserId, takeJustSignedIn, takeSignInFailures } from './auth.js';
import { api } from '../net/client.js';

export const TRACKING_HOUR_MS = 60 * 60 * 1000;
export const TRACKING_BATCH = 100;
export const TRACKING_QUEUE_LIMIT = 500;
const QUEUE_KEY = 'agent-office.tracking';
const ERROR_DETAILS_KEY = 'agent-office.share-error-details';

function queueKey(): string {
  const userId = signedInUserId();
  return userId ? `${QUEUE_KEY}.${userId}` : QUEUE_KEY;
}

export interface StoredQueue {
  installationId: string;
  installRecorded: boolean;
  nextFlushAt: number;
  events: TrackingFact[];
}

export interface DayTotal {
  day: string;
  hired: number;
  completed: number;
}

export interface ProgressView {
  totals: ProgressSnapshot;
  source: 'cloud' | 'this office';
  days: DayTotal[];
}

type QueueStorage = Pick<Storage, 'getItem' | 'setItem'>;

export function freshQueue(now: number, installationId = crypto.randomUUID()): StoredQueue {
  return { installationId, installRecorded: false, nextFlushAt: now + TRACKING_HOUR_MS, events: [] };
}

export function readQueue(storage: QueueStorage, now: number): StoredQueue {
  try {
    const stored = storage.getItem(queueKey());
    const parsed = JSON.parse(stored ?? '') as Partial<StoredQueue>;
    if (!parsed || typeof parsed.installationId !== 'string' || !Array.isArray(parsed.events)) return freshQueue(now);
    return {
      installationId: parsed.installationId,
      // Queues written before this milestone shipped represent existing installs,
      // so do not report their upgrade day as their installation day.
      installRecorded: parsed.installRecorded ?? true,
      nextFlushAt: typeof parsed.nextFlushAt === 'number' ? parsed.nextFlushAt : now + TRACKING_HOUR_MS,
      events: parsed.events.flatMap((item) => {
        const fact = sanitizeTrackingFact(item);
        return fact ? [fact] : [];
      }),
    };
  } catch {
    return freshQueue(now);
  }
}

export function writeQueue(storage: QueueStorage, queue: StoredQueue): void {
  storage.setItem(queueKey(), JSON.stringify(queue));
}

export function enqueueFact(queue: StoredQueue, fact: TrackingFact): StoredQueue {
  if (queue.events.some((item) => item.id === fact.id)) return queue;
  const events = [...queue.events, fact];
  const overflow = events.length - TRACKING_QUEUE_LIMIT;
  return { ...queue, events: overflow > 0 ? events.slice(overflow) : events };
}

export function due(queue: StoredQueue, now: number): boolean {
  return queue.events.length > 0 && now >= queue.nextFlushAt;
}

/** Drops the events a successful request accepted and waits another hour. */
export function markFlushed(queue: StoredQueue, sent: number, now: number): StoredQueue {
  return { ...queue, events: queue.events.slice(sent), nextFlushAt: now + TRACKING_HOUR_MS };
}

/** Settings → Privacy → Share error details: on until turned off. */
export function shareErrorDetails(): boolean {
  try {
    return localStorage.getItem(ERROR_DETAILS_KEY) !== 'false';
  } catch {
    return true;
  }
}

export function setShareErrorDetails(on: boolean): void {
  try {
    localStorage.setItem(ERROR_DETAILS_KEY, String(on));
  } catch {
    // Storage blocked: stays on for this session.
  }
}

/**
 * The events as they leave this computer. With error details off, an error
 * keeps only its category, fingerprint and versions: its signature, phase,
 * code and stack frames go, including on one queued before the setting was
 * turned off.
 */
export function outgoing(events: TrackingFact[], details: boolean): TrackingFact[] {
  if (details) return events;
  return events.map((event) => (event.signature || event.phase || event.errorCode || event.frames
    ? { ...event, signature: null, phase: null, errorCode: null, frames: null }
    : event));
}

type SignError = (text: string) => Promise<{ signature: string | null; fingerprint: string | null }>;

/**
 * Records error_shown for a toast: its code, and its text as a signature the
 * office makes, with every worker's names and the saved secrets and filled-in
 * values removed exactly; the text never goes past this computer's office.
 * When the office can't make one, only the code is sent. A worker's error and
 * an MCP server that did not start get none: their worker_errored has one.
 */
export async function reportErrorShown(code: TrackingErrorCode, text: string, sign: SignError = api.signError): Promise<void> {
  const signed = code === 'worker' || code === 'mcp' || !text.trim() ? null : await sign(text).catch(() => null);
  recordTracking({ name: 'error_shown', error: code, signature: signed?.signature ?? null, fingerprint: signed?.fingerprint ?? null });
}

function utcDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** Seven UTC days, oldest first, with hired and finished counts filled from the daily rollup. */
export function progressView(
  local: ProgressSnapshot,
  remote: ProgressSnapshot | null,
  rows: Array<{ day: string; name: string; eventCount: number }>,
  now = new Date(),
): ProgressView {
  const days: DayTotal[] = [];
  for (let ago = 6; ago >= 0; ago--) {
    const day = utcDay(new Date(now.getTime() - ago * 86_400_000));
    const sum = (name: string) => rows.filter((row) => row.day === day && row.name === name).reduce((total, row) => total + row.eventCount, 0);
    days.push({ day, hired: sum('worker_hired') + sum('rehire'), completed: sum('work_completed') });
  }
  // Use the higher XP between local and remote (handles multi-computer sync)
  const xp = remote ? Math.max(local.xp, remote.xp) : local.xp;
  const level = levelForXp(xp);
  const totals = remote ? { ...remote, xp, level } : local;
  return { totals, source: remote ? 'cloud' : 'this office', days };
}

export function progressLines(view: ProgressView): string[] {
  const totals = view.totals;
  return [
    `${totals.xp.toLocaleString()} xp`,
    `${totals.workersHired.toLocaleString()} workers hired`,
    `${totals.completedWork.toLocaleString()} finished`,
    `${totals.completedPrs.toLocaleString()} pull requests`,
    `${totals.streak.toLocaleString()} day streak`,
    ...view.days.map((day) => `${day.day.slice(5)} ${day.hired} hired, ${day.completed} finished`),
  ];
}

function platform(): TrackingPlatform {
  const value = navigator.platform.toLowerCase();
  if (value.includes('mac')) return 'mac';
  if (value.includes('win')) return 'windows';
  if (value.includes('linux')) return 'linux';
  return 'other';
}

async function appVersion(): Promise<string> {
  const desktop = (window as unknown as { desktop?: { updateState?: () => Promise<{ current?: string } | null> } }).desktop;
  try {
    const state = await desktop?.updateState?.();
    if (state?.current && /^[0-9A-Za-z._+-]{1,32}$/.test(state.current)) return state.current;
  } catch {
    // The desktop bridge is absent in a browser tab.
  }
  return 'dev';
}

let latestProgress: ProgressSnapshot | null = null;
let sending = false;
let timer = 0;

export function noteProgress(progress: ProgressSnapshot): void {
  latestProgress = progress;
}

export function recordTracking(input: Partial<TrackingFact> & Pick<TrackingFact, 'name'>): void {
  const fact = sanitizeTrackingFact({
    id: crypto.randomUUID(),
    occurredAt: new Date().toISOString(),
    workerId: null,
    runner: null,
    workerKind: null,
    source: null,
    permission: null,
    model: null,
    effort: null,
    persona: null,
    result: null,
    choice: null,
    count: 1,
    hasPr: null,
    ...input,
  });
  if (!fact) return;
  const queue = enqueueFact(readQueue(localStorage, Date.now()), fact);
  writeQueue(localStorage, queue);
  if (due(queue, Date.now())) void flushTracking();
}

export async function flushTracking(force = false): Promise<void> {
  if (sending) return;
  sending = true;
  try {
    let forceThis = force;
    for (;;) {
      const now = Date.now();
      const queue = readQueue(localStorage, now);
      if (!queue.events.length || (!forceThis && !due(queue, now))) return;
      const slice = queue.events.slice(0, TRACKING_BATCH);
      const ok = await sendTrackingBatch({
        installationId: queue.installationId,
        appVersion: await appVersion(),
        platform: platform(),
        events: outgoing(slice, shareErrorDetails()),
        progress: latestProgress,
      }, force);
      // Read again: an event recorded while the request was out, such as an
      // error_shown waiting on its signature, stays queued behind the slice.
      const latest = readQueue(localStorage, now);
      if (!ok) {
        writeQueue(localStorage, { ...latest, nextFlushAt: now + TRACKING_HOUR_MS });
        return;
      }
      const next = markFlushed(latest, slice.length, now);
      writeQueue(localStorage, next);
      forceThis = true;
      if (!next.events.length) return;
    }
  } catch {
    const now = Date.now();
    writeQueue(localStorage, { ...readQueue(localStorage, now), nextFlushAt: now + TRACKING_HOUR_MS });
  } finally {
    sending = false;
  }
}

function arm(): void {
  const wait = Math.max(1_000, readQueue(localStorage, Date.now()).nextFlushAt - Date.now());
  timer = window.setTimeout(() => { void flushTracking().finally(arm); }, wait);
}

export function installationId(): string {
  return readQueue(localStorage, Date.now()).installationId;
}

/** Claims the first launch for a new local installation exactly once. */
export function takeInstallMilestone(storage: QueueStorage, now: number): boolean {
  const queue = readQueue(storage, now);
  if (queue.installRecorded) return false;
  writeQueue(storage, { ...queue, installRecorded: true });
  return true;
}

/** What app_opened carries: connected trackers, paired phones, the board's ticket count as a bucket, and how many spaces there are. */
export type LaunchSnapshot = Pick<TrackingFact, 'trackers' | 'phones' | 'tickets' | 'spaces'>;

/**
 * Starts the hourly send. Queued events from an earlier hour go out on launch,
 * with app_opened once the snapshot is in and any crash since the last launch.
 */
export function startTracking(snapshot: Promise<LaunchSnapshot>): void {
  const openedAt = new Date().toISOString();
  if (takeInstallMilestone(localStorage, Date.now())) recordTracking({ name: 'app_installed' });
  // Dated just before this launch: the failures came before it, so they do not end the session that follows.
  const failures = takeSignInFailures();
  if (failures) recordTracking({ name: 'sign_in_completed', result: 'failure', count: failures, occurredAt: new Date(Date.parse(openedAt) - 1).toISOString() });
  if (takeJustSignedIn()) recordTracking({ name: 'sign_in_completed', result: 'success' });
  window.addEventListener('pagehide', () => { void flushTracking(true); });
  const crashes = api.takeCrashes().then((r) => r.crashes, () => []);
  void Promise.all([snapshot.catch(() => null), crashes]).then(([snap, crashed]) => {
    for (const crash of crashed) {
      recordTracking({
        name: 'app_crashed', choice: crash.process, occurredAt: crash.at,
        signature: crash.signature ?? null, fingerprint: crash.fingerprint ?? null, frames: crash.frames ?? null,
      });
    }
    recordTracking({ name: 'app_opened', occurredAt: openedAt, ...snap });
    // App launch is an explicit opportunity to catch up any progress or hires
    // queued since the last hourly flush. Without force=true, the previous
    // hourly deadline could defer this batch for another hour.
    return flushTracking(true);
  }).finally(arm);
}

/** More than this many in one session is one fault repeating, not news. */
export const UI_CRASH_LIMIT = 5;
let uiCrashes = 0;

/** Counts uncaught errors and rejected promises by the screen they happened on. The error itself is not sent. */
export function watchUiCrashes(screen: () => TrackingChoice): void {
  const report = (): void => {
    if (uiCrashes >= UI_CRASH_LIMIT) return;
    uiCrashes++;
    recordTracking({ name: 'ui_crashed', choice: screen() });
  };
  window.addEventListener('error', report);
  window.addEventListener('unhandledrejection', report);
}

export async function cloudProgress(local: ProgressSnapshot): Promise<ProgressView> {
  try {
    const loaded = await loadTrackingProgress(installationId());
    const remote = loaded.progress ? {
      xp: loaded.progress.xp,
      level: loaded.progress.level,
      streak: loaded.progress.streak,
      workersHired: loaded.progress.workers_hired,
      completedWork: loaded.progress.completed_work,
      completedPrs: loaded.progress.completed_prs,
    } : null;
    // Sync local DB if cloud has higher XP (multi-computer sync)
    if (remote && remote.xp > local.xp) {
      api.syncXp(remote.xp).catch(() => {
        // Sync failure is non-fatal; the UI will still show the higher value
      });
    }
    return progressView(local, remote, loaded.days.map((row) => ({ day: row.day, name: row.name, eventCount: row.event_count })));
  } catch {
    return progressView(local, null, []);
  }
}

export function stopTrackingTimer(): void {
  window.clearTimeout(timer);
}
