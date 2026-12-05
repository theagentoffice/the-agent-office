import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Agent } from '@shared';
import {
  QUIET_AFTER_MS,
  QUIET_HEADING,
  QUIET_NOTE,
  STOP_AND_RETRY_WARNING,
  commandNote,
  commandsRunning,
  elapsed,
  helperHeading,
  helperNote,
  lastUpdate,
  liveClock,
  runLine,
  stuckLine,
} from './live.js';

const NOW = Date.UTC(2026, 9, 5, 12, 0, 0);
const at = (msAgo: number): string => new Date(NOW - msAgo).toISOString();
const agent = (runningSince: string | null): Agent => ({ name: 'Ada', runningSince } as Agent);

/**
 * The panel's answer to "is this dead". Worth a test of its own because the
 * two cases pull in opposite directions: silence while a command runs is
 * normal and must never be flagged, and silence while only thinking is the
 * thing being looked for.
 */
describe('the clock on a working worker', () => {
  it('counts a running tool from when it started', () => {
    const { since, stalled } = liveClock(agent(at(45_000)), NOW - 1_000, NOW);
    assert.equal(since, NOW - 45_000);
    assert.equal(stalled, false);
  });

  it('never calls a running tool stalled, however long it takes', () => {
    // A pre-commit hook on a large repo really does run for ten minutes, and
    // the CLI says nothing at all for the whole of it.
    assert.equal(liveClock(agent(at(10 * 60_000)), NOW, NOW).stalled, false);
  });

  it('counts from the last sign of life when no tool is running', () => {
    const { since, stalled } = liveClock(agent(null), NOW - 20_000, NOW);
    assert.equal(since, NOW - 20_000);
    assert.equal(stalled, false);
  });

  it('calls it out once a thinking worker has been quiet too long', () => {
    assert.equal(liveClock(agent(null), NOW - QUIET_AFTER_MS, NOW).stalled, true);
    assert.equal(liveClock(agent(null), NOW - QUIET_AFTER_MS + 1, NOW).stalled, false);
    assert.equal(liveClock(agent(null), NOW - 5 * 60_000, NOW).stalled, true);
  });

  it('never calls a worker waiting on agents it sent off stalled, and counts from the first', () => {
    // Claude Code holds the turn and says nothing until every one is back.
    const waiting = {
      ...agent(null),
      backgroundAgents: [
        { name: 'B', task: '', since: at(30_000) },
        { name: 'A', task: '', since: at(10 * 60_000) },
      ],
    } as Agent;
    const { since, stalled } = liveClock(waiting, NOW - 5 * 60_000, NOW);
    assert.equal(since, NOW - 10 * 60_000);
    assert.equal(stalled, false);
  });

  it('counts the agents rather than their own steps', () => {
    const waiting = { ...agent(at(2_000)), backgroundAgents: [{ name: 'A', task: '', since: at(90_000) }] } as Agent;
    assert.equal(liveClock(waiting, NOW, NOW).since, NOW - 90_000);
  });

  it('says the CLI says nothing until they finish only when it is known to be waiting on them', () => {
    assert.equal(
      helperNote({ ...agent(null), runnerMode: 'claude', waitingOnAgents: true } as Agent),
      'Claude Code says nothing until they all finish. Stop ends them too.',
    );
    assert.equal(helperNote({ ...agent(null), runnerMode: 'claude', waitingOnAgents: false } as Agent), null);
  });

  it('does not let one of unknown state hold off the warning', () => {
    const lost = { ...agent(null), backgroundAgents: [{ name: 'A', task: '', since: at(10 * 60_000), state: 'unknown' }] } as Agent;
    const { since, stalled } = liveClock(lost, NOW - QUIET_AFTER_MS, NOW);
    assert.equal(since, NOW - QUIET_AFTER_MS);
    assert.equal(stalled, true);
  });

  it('never calls a worker waiting on a command in the background stalled, and counts from the first', () => {
    const waiting = {
      ...agent(null),
      backgroundCommands: [
        { command: 'sleep 120', since: at(40_000), cpu: 0 },
        { command: 'npm run dev', since: at(5 * 60_000), cpu: 2 },
      ],
    } as Agent;
    const { since, stalled } = liveClock(waiting, NOW - 5 * 60_000, NOW);
    assert.equal(since, NOW - 5 * 60_000);
    assert.equal(stalled, false);
  });

  it('calls a worker stalled once its last thought is too long ago, though the thought is still shown', () => {
    // A stream that hangs after a thought is the silence being looked for.
    const thought = { ...agent(null), thought: 'Weighing the retry against a queue' } as Agent;
    assert.equal(liveClock(thought, NOW - QUIET_AFTER_MS, NOW).stalled, true);
    assert.equal(liveClock(thought, NOW - 1_000, NOW).stalled, false);
  });

  it('says what commands are running behind the silence, naming the CLI', () => {
    assert.equal(commandsRunning(1), '1 background command running');
    assert.equal(commandsRunning(2), '2 background commands running');
    assert.equal(
      commandNote({ ...agent(null), runnerMode: 'claude' } as Agent),
      'Claude Code may say nothing while a command runs in the background. Stop ends the turn and that command.',
    );
  });

  it('starts the count now for a worker nothing is known about yet', () => {
    const { since, stalled } = liveClock(agent(null), undefined, NOW);
    assert.equal(since, NOW);
    assert.equal(stalled, false);
  });
});

/**
 * The ninety seconds, on a clock the test holds. At the boundary and either
 * side of it, with signs of life moving it on, and with known work running.
 */
describe('the no recent updates warning, on a fake clock', () => {
  const quiet = (a: Agent, heardAt: number, now: number) => liveClock(a, heardAt, now).stalled;

  it('is not shown at 89.999 seconds, and is at 90', () => {
    assert.equal(quiet(agent(null), NOW - 89_999, NOW), false);
    assert.equal(quiet(agent(null), NOW - 90_000, NOW), true);
  });

  it('is put off by each thought or heartbeat, which moves the last update on', () => {
    // heardAt is moved by every event about the worker, a repeated thought included.
    let heardAt = NOW;
    let now = NOW;
    for (let beat = 0; beat < 10; beat++) {
      now += 60_000;
      assert.equal(quiet(agent(null), heardAt, now), false);
      heardAt = now;
    }
    assert.equal(liveClock(agent(null), heardAt, now + 5_000).since, heardAt);
  });

  it('clears the moment anything is heard, and counts the age from then', () => {
    const later = NOW + 5 * 60_000;
    assert.equal(quiet(agent(null), NOW, later), true);
    assert.equal(quiet(agent(null), later, later), false);
    assert.equal(lastUpdate(later, later + 12_000), 'Last update 12s ago');
  });

  it('is never shown while a tool, an agent or a command is known to be running', () => {
    const tool = agent(at(30 * 60_000));
    const helping = { ...agent(null), backgroundAgents: [{ name: 'A', task: '', since: at(30 * 60_000), state: 'running' }] } as Agent;
    const commanding = { ...agent(null), backgroundCommands: [{ command: 'sleep 600', since: at(30 * 60_000), cpu: 0 }] } as Agent;
    for (const a of [tool, helping, commanding]) assert.equal(quiet(a, NOW - 30 * 60_000, NOW), false);
  });

  it('is only ever a warning: the worker is still Working, however long the silence', () => {
    const working = { ...agent(null), run: { id: 'r1', startedAt: at(60 * 60_000) } } as Agent;
    assert.equal(runLine(working, NOW - 60 * 60_000, NOW), 'Working · 60m 00s so far · Last update 60m 00s ago');
    assert.equal(QUIET_HEADING, 'No recent updates');
    assert.equal(QUIET_NOTE, 'The agent may still be thinking or waiting on background work.');
  });

  it('keeps how long the run has gone on apart from the last update', () => {
    const working = { ...agent(null), run: { id: 'r1', startedAt: at(250_000) } } as Agent;
    assert.equal(runLine(working, NOW - 12_000, NOW), 'Working · 4m 10s so far · Last update 12s ago');
    assert.equal(runLine(agent(null), NOW - 12_000, NOW), 'Working · Last update 12s ago');
  });
});

describe('the heading over the agents a worker sent off', () => {
  const since = at(30_000);
  const sent = (states: Array<'running' | 'unknown'>, waitingOnAgents = false) =>
    ({ ...agent(null), waitingOnAgents, backgroundAgents: states.map((state, i) => ({ name: `H${i}`, task: '', since, state })) } as Agent);

  it('says they are running, and waiting on them only when that is known', () => {
    assert.equal(helperHeading(sent(['running'])), '1 background agent running');
    assert.equal(helperHeading(sent(['running', 'running'])), '2 background agents running');
    assert.equal(helperHeading(sent(['running', 'running'], true)), 'Waiting on 2 background agents');
  });

  it('says in words which ones have an unknown status', () => {
    assert.equal(helperHeading(sent(['running', 'unknown'])), '1 background agent running, 1 background agent with unknown status');
    assert.equal(helperHeading(sent(['unknown', 'unknown'], true)), '2 background agents with unknown status');
  });

  it('counts one from an older server, with no state, as running', () => {
    assert.equal(helperHeading({ ...agent(null), backgroundAgents: [{ name: 'A', task: '', since }] } as Agent), '1 background agent running');
  });
});

/**
 * Stop and retry is offered only when the office found a worker stuck, never
 * for a silence of any length on its own. The line beside it says what was found.
 */
describe('Stop and retry on a working worker', () => {
  const stuck = (reason: 'exited' | 'no_answer' | 'silent', msAgo: number): Agent =>
    ({ ...agent(null), runnerMode: 'claude', looksStuck: { reason, since: at(msAgo) } } as Agent);

  it('is not offered for a long silence the office found nothing wrong with', () => {
    assert.equal(stuckLine({ ...agent(null), looksStuck: null } as Agent, NOW), null);
    assert.equal(stuckLine(agent(at(30 * 60_000)), NOW), null);
  });

  it('says the CLI has stopped running', () => {
    assert.equal(stuckLine(stuck('exited', 0), NOW), "Ada's CLI has stopped running.");
  });

  it('says how long the CLI has answered no check, from the first it missed', () => {
    assert.equal(stuckLine(stuck('no_answer', 312_000), NOW), "Ada's CLI is running but has not answered the office's checks for 5m 12s.");
  });

  it('says how long nothing has been heard from a worker whose CLI cannot be asked', () => {
    assert.equal(stuckLine(stuck('silent', 15 * 60_000), NOW), 'Nothing heard from Ada for 15m 00s, and Claude Code gives the office no way to check on it.');
  });

  it('warns what Stop and retry does before it does it', () => {
    assert.equal(STOP_AND_RETRY_WARNING, 'This interrupts the current run. Unfinished background work may be lost.');
  });
});

describe('a duration read at a glance', () => {
  it('reads in seconds under a minute, then minutes and seconds', () => {
    assert.equal(elapsed(NOW, NOW), '0s');
    assert.equal(elapsed(NOW - 45_000, NOW), '45s');
    assert.equal(elapsed(NOW - 60_000, NOW), '1m 00s');
    assert.equal(elapsed(NOW - 312_000, NOW), '5m 12s');
    assert.equal(elapsed(NOW - 3_600_000, NOW), '60m 00s');
  });

  it('never counts backwards from a clock that disagrees', () => {
    assert.equal(elapsed(NOW + 5_000, NOW), '0s');
  });
});
