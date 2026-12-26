import type { BackgroundAgent, HelperState } from '../protocol.js';
import { truncate } from './events.js';

/**
 * The agents a worker's CLI started, each tracked by its own session id
 * apart from the turn that started it.
 *
 * Two shapes of report reach the office. claude-agent-acp 0.86 sends
 * `subagent_spawned` and then one `subagent_state_update` with the outcome.
 * The ACP subagents draft, which claude-agent-acp 0.120 and codex-acp 2.5
 * follow, sends `subagent_update` throughout: the child's id is `sessionId`,
 * its name `title`, and `state` a snapshot such as `{ state: 'idle',
 * stopReason: 'end_turn' }`. Both are turned into the same few events here.
 *
 * An outcome is final. A duplicate, late or replayed update cannot bring a
 * finished helper back. One the office gave up on, because the turn ended or
 * the CLI went away without saying, is 'unknown' and stays so, unless the CLI
 * does report how it ended after all.
 */
export interface Helper {
  id: string;
  name: string;
  task: string;
  /** ISO time it started. */
  since: string;
  state: HelperState;
  /** When it finished, or the office stopped expecting to hear about it; null while it may still be at work. */
  endedAt: string | null;
}

export type HelperEvent =
  | { kind: 'spawned'; id: string; name: string; task: string }
  /** A state the CLI reported, and any new name or task for it. */
  | { kind: 'state'; id: string; state: HelperState | null; name?: string; task?: string }
  /** The turn ended or the CLI went away: whatever has not reported an outcome becomes unknown. */
  | { kind: 'lost' };

const DONE: ReadonlySet<HelperState> = new Set(['completed', 'failed', 'cancelled']);

/** The fallback name of a helper the CLI did not name. */
export const UNNAMED_HELPER = 'Helper agent';

/**
 * Applies one event. Returns the same map when nothing changed, so a caller
 * can tell an update that mattered from one that did not.
 */
export function reduceHelpers(helpers: ReadonlyMap<string, Helper>, event: HelperEvent, at: string): ReadonlyMap<string, Helper> {
  if (event.kind === 'lost') {
    const open = [...helpers.values()].filter((h) => !h.endedAt);
    if (!open.length) return helpers;
    const next = new Map(helpers);
    for (const h of open) next.set(h.id, { ...h, state: 'unknown', endedAt: at });
    return next;
  }

  const known = helpers.get(event.id);
  if (event.kind === 'spawned') {
    // Announced once; a second announcement is a replay.
    if (known) return helpers;
    return new Map(helpers).set(event.id, { id: event.id, name: event.name, task: event.task, since: at, state: 'running', endedAt: null });
  }

  if (!known) {
    // The draft announces a child with its first update. One that arrives
    // already finished is recorded finished, so a later update cannot revive it.
    const state = event.state ?? 'unknown';
    return new Map(helpers).set(event.id, {
      id: event.id,
      name: event.name || UNNAMED_HELPER,
      task: event.task ?? '',
      since: at,
      state,
      endedAt: DONE.has(state) ? at : null,
    });
  }
  if (DONE.has(known.state)) return helpers;
  const renamed = { ...known, ...(event.name ? { name: event.name } : {}), ...(event.task !== undefined ? { task: event.task } : {}) };
  // Given up on: only a real outcome changes that.
  if (known.endedAt) {
    if (!event.state || !DONE.has(event.state)) return helpers;
    return new Map(helpers).set(known.id, { ...renamed, state: event.state });
  }
  const state = event.state ?? known.state;
  const next: Helper = { ...renamed, state, endedAt: DONE.has(state) ? at : null };
  if (next.state === known.state && next.name === known.name && next.task === known.task) return helpers;
  return new Map(helpers).set(known.id, next);
}

/** The helpers still out, running or of unknown state, as the panel lists them. */
export function openHelpers(helpers: ReadonlyMap<string, Helper>): BackgroundAgent[] {
  return [...helpers.values()].filter((h) => !h.endedAt).map((h) => ({ name: h.name, task: truncate(h.task, 200), since: h.since, state: h.state }));
}

/** Whether one this id is out, so its own steps are still the worker's to show. */
export function isOpen(helpers: ReadonlyMap<string, Helper>, id: string): boolean {
  const h = helpers.get(id);
  return !!h && !h.endedAt;
}

/**
 * The helper event in one `session/update`, from either shape of report, or
 * null for an update that is not about helpers or is missing its id.
 */
export function helperEvent(update: Record<string, unknown>): HelperEvent | null {
  switch (update['sessionUpdate']) {
    case 'subagent_spawned': {
      const id = update['subagentSessionId'];
      if (typeof id !== 'string') return null;
      return { kind: 'spawned', id, name: text(update['name']) || UNNAMED_HELPER, task: text(update['task']) };
    }
    case 'subagent_state_update': {
      const id = update['subagentSessionId'];
      if (typeof id !== 'string') return null;
      return { kind: 'state', id, state: legacyState(update['state']) };
    }
    case 'subagent_update': {
      const id = update['sessionId'];
      if (typeof id !== 'string') return null;
      const title = update['title'];
      const description = update['description'];
      return {
        kind: 'state',
        id,
        state: snapshotState(update['state']),
        ...(typeof title === 'string' && title.trim() ? { name: text(title) } : {}),
        ...(typeof description === 'string' ? { task: text(description) } : {}),
      };
    }
    default:
      return null;
  }
}

function text(raw: unknown): string {
  return typeof raw === 'string' ? raw.trim().replace(/\s+/g, ' ') : '';
}

/** claude-agent-acp 0.86's outcome names. 'disconnected' is no outcome at all. */
function legacyState(raw: unknown): HelperState | null {
  if (raw === 'running' || raw === 'completed' || raw === 'failed' || raw === 'cancelled') return raw;
  if (typeof raw === 'string') return 'unknown';
  return null;
}

/**
 * The draft's snapshot. Leaving `state` out keeps the last one; `null` clears
 * it to unconfirmed. Idle is the child done with what it was asked, and its
 * stop reason says how. claude-agent-acp 0.120 reports a failed child as
 * `{ state: 'idle', stopReason: 'error' }`.
 */
function snapshotState(raw: unknown): HelperState | null {
  if (raw === undefined) return null;
  if (raw === null || typeof raw !== 'object') return 'unknown';
  const snap = raw as Record<string, unknown>;
  switch (snap['state']) {
    case 'running':
    case 'requires_action':
      return 'running';
    case 'idle':
      return snap['stopReason'] === 'cancelled' ? 'cancelled' : snap['stopReason'] === 'refusal' || snap['stopReason'] === 'error' ? 'failed' : 'completed';
    default:
      return 'unknown';
  }
}
