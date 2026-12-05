import { agentsRunning, agentsUnknown, helperRunning, runnerLabel, waitingOnAgents, type Agent } from '@shared';

/** How long a thinking worker may say nothing before the panel mentions it. */
export const QUIET_AFTER_MS = 90_000;

export interface LiveClock {
  /** What the clock counts from. */
  since: number;
  /** Whether the panel should say there have been no recent updates. Never an error: silence is not failure. */
  stalled: boolean;
}

/**
 * What the clock on a working worker counts, and whether to raise the alarm.
 *
 * Nothing comes back from the CLI while a command runs, and nothing comes back
 * while the model thinks either, so a moving counter is the only evidence a
 * worker is alive. Which moment it counts from depends on which question is
 * the live one:
 *
 * - A tool is running: how long has this been going. Timed from its start, and
 *   never called stalled however long it takes, because silence there is
 *   expected — a pre-commit hook on a large repo can run for ten minutes.
 * - No tool is running: is this still happening. Timed from when anything was
 *   last heard, and called stalled once that passes ninety seconds. That can
 *   still be healthy: a command the CLI sent to the background reports as
 *   finished, and the wait on it sends nothing, so this only ever informs.
 * - Agents it started are running: how long have they been out. Timed from
 *   the first to start, and never stalled, since the CLI may say nothing
 *   until the last one finishes. Ahead of a running tool, because their own
 *   steps start and stop that one. One whose state is unknown is not known
 *   to be running, so it does not count.
 * - The office found commands running behind the silence: how long has it
 *   been waiting on them. Timed from the first to start, and never stalled.
 *
 * A worker that is thinking is heard from about once a second, so it is not
 * called stalled while the thinking goes on. The last thought stays on screen
 * after that, and does not count: a stream that hangs after a thought is the
 * very silence this is looking for.
 */
export function liveClock(agent: Agent, heardAt: number | undefined, now: number): LiveClock {
  const helpers = (agent.backgroundAgents ?? []).filter(helperRunning);
  if (helpers.length) {
    return { since: Math.min(...helpers.map((h) => new Date(h.since).getTime())), stalled: false };
  }
  if (agent.runningSince) {
    return { since: new Date(agent.runningSince).getTime(), stalled: false };
  }
  const commands = agent.backgroundCommands ?? [];
  if (commands.length) {
    return { since: Math.min(...commands.map((c) => new Date(c.since).getTime())), stalled: false };
  }
  const since = heardAt ?? now;
  return { since, stalled: now - since >= QUIET_AFTER_MS };
}

/** A duration a person can read at a glance. */
export function elapsed(since: number, now: number): string {
  const total = Math.max(0, Math.round((now - since) / 1000));
  if (total < 60) return `${total}s`;
  return `${Math.floor(total / 60)}m ${String(total % 60).padStart(2, '0')}s`;
}

/** The heading of the note under a worker with nothing known running that has said nothing a while. */
export const QUIET_HEADING = 'No recent updates';

/** What the note says under that heading. */
export const QUIET_NOTE = 'The agent may still be thinking or waiting on background work.';

/** How long since anything was heard, which is not how long the turn has run. */
export function lastUpdate(heardAt: number, now: number): string {
  return `Last update ${elapsed(heardAt, now)} ago`;
}

/** "Working · 4m 10s so far · Last update 12s ago": the status line over a working worker. */
export function runLine(agent: Agent, heardAt: number | undefined, now: number): string {
  const startedAt = agent.run ? new Date(agent.run.startedAt).getTime() : NaN;
  return ['Working', Number.isNaN(startedAt) ? null : `${elapsed(startedAt, now)} so far`, lastUpdate(heardAt ?? now, now)].filter(Boolean).join(' · ');
}

/**
 * The heading over the agents a worker sent off. "Waiting on" only when its
 * CLI is known to hold the turn for them; one whose state is unknown is said
 * to be, not counted as running.
 */
export function helperHeading(agent: Agent): string {
  const helpers = agent.backgroundAgents ?? [];
  const running = helpers.filter(helperRunning).length;
  const unknown = helpers.length - running;
  const head = running ? (agent.waitingOnAgents ? waitingOnAgents(running) : agentsRunning(running)) : '';
  const lost = unknown ? agentsUnknown(unknown) : '';
  return [head, lost].filter(Boolean).join(', ');
}

/**
 * What the office's checks found on a worker that looks stuck, shown beside
 * Stop and retry; null when nothing was found. The clock counts from when the
 * problem started.
 */
export function stuckLine(agent: Agent, now: number): string | null {
  const stuck = agent.looksStuck;
  if (!stuck) return null;
  const since = elapsed(new Date(stuck.since).getTime(), now);
  switch (stuck.reason) {
    case 'exited':
      return `${agent.name}'s CLI has stopped running.`;
    case 'no_answer':
      return `${agent.name}'s CLI is running but has not answered the office's checks for ${since}.`;
    case 'silent':
      return `Nothing heard from ${agent.name} for ${since}, and ${runnerLabel(agent.runnerMode)} gives the office no way to check on it.`;
  }
}

/** What the panel says under a worker waiting on commands running behind its silence. */
export function commandNote(agent: Agent): string {
  return `${runnerLabel(agent.runnerMode)} may say nothing while a command runs in the background. Stop ends the turn and that command.`;
}

/** The heading over commands running behind its silence. They are listed apart from its agents. */
export function commandsRunning(count: number): string {
  return count === 1 ? '1 background command running' : `${count} background commands running`;
}

/** What the panel says under a worker waiting on agents it started, or null when it is not known to be waiting. */
export function helperNote(agent: Agent): string | null {
  return agent.waitingOnAgents ? `${runnerLabel(agent.runnerMode)} says nothing until they all finish. Stop ends them too.` : null;
}

/** What Stop and retry asks before it does anything. */
export const STOP_AND_RETRY_WARNING = 'This interrupts the current run. Unfinished background work may be lost.';
