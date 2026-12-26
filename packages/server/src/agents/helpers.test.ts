import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { helperEvent, isOpen, openHelpers, reduceHelpers, type Helper, type HelperEvent } from './helpers.js';

const T0 = '2026-11-09T12:00:00.000Z';
const T1 = '2026-11-09T12:01:00.000Z';
const T2 = '2026-11-09T12:02:00.000Z';

/** Runs events in order, each at the next time given, starting from none. */
function run(events: HelperEvent[], at: string[] = []): ReadonlyMap<string, Helper> {
  return events.reduce<ReadonlyMap<string, Helper>>((helpers, e, i) => reduceHelpers(helpers, e, at[i] ?? T0), new Map());
}
const spawned = (id: string, name = id): HelperEvent => ({ kind: 'spawned', id, name, task: '' });
const state = (id: string, s: Helper['state'] | null): HelperEvent => ({ kind: 'state', id, state: s });
const lost: HelperEvent = { kind: 'lost' };
const states = (helpers: ReadonlyMap<string, Helper>) => Object.fromEntries([...helpers.values()].map((h) => [h.id, h.state]));

describe('the agents a worker sent off', () => {
  it('tracks parallel ones apart, each to its own outcome', () => {
    const helpers = run([spawned('a'), spawned('b'), spawned('c'), state('b', 'completed'), state('a', 'failed')]);
    assert.deepEqual(states(helpers), { a: 'failed', b: 'completed', c: 'running' });
    assert.deepEqual(openHelpers(helpers).map((h) => h.name), ['c']);
  });

  it('tracks a nested one, started by another, as one of its own', () => {
    // The CLI reports a helper's helper on the same connection, under its own id.
    const helpers = run([spawned('a'), spawned('a/1'), state('a/1', 'completed')]);
    assert.deepEqual(states(helpers), { a: 'running', 'a/1': 'completed' });
  });

  it('keeps a cancelled one cancelled', () => {
    assert.deepEqual(states(run([spawned('a'), state('a', 'cancelled')])), { a: 'cancelled' });
  });

  it('ignores a duplicate start, keeping the first time and name', () => {
    const helpers = run([spawned('a', 'First'), spawned('a', 'Second')], [T0, T1]);
    assert.equal(helpers.get('a')?.name, 'First');
    assert.equal(helpers.get('a')?.since, T0);
  });

  it('returns the same map for an update that changes nothing', () => {
    const before = run([spawned('a')]);
    assert.equal(reduceHelpers(before, state('a', 'running'), T1), before);
    assert.equal(reduceHelpers(before, state('a', null), T1), before);
  });

  it('never brings a finished one back: not by a late, duplicate or replayed update', () => {
    for (const outcome of ['completed', 'failed', 'cancelled'] as const) {
      const done = run([spawned('a'), state('a', outcome)]);
      for (const late of [spawned('a'), state('a', 'running'), state('a', 'unknown'), state('a', 'completed'), lost]) {
        assert.equal(reduceHelpers(done, late, T2), done, `${outcome} then ${JSON.stringify(late)}`);
      }
    }
  });

  it('records one first heard of already finished as finished, out of order', () => {
    // The outcome arrived before the start.
    const helpers = run([state('a', 'completed'), spawned('a'), state('a', 'running')]);
    assert.deepEqual(states(helpers), { a: 'completed' });
    assert.equal(isOpen(helpers, 'a'), false);
  });

  it('makes one with no outcome unknown when the worker ends its turn while it runs, never succeeded', () => {
    const helpers = run([spawned('a'), spawned('b'), state('b', 'completed'), lost], [T0, T0, T1, T2]);
    assert.deepEqual(states(helpers), { a: 'unknown', b: 'completed' });
    assert.equal(helpers.get('a')?.endedAt, T2);
    assert.deepEqual(openHelpers(helpers), []);
  });

  it('keeps an unknown one unknown after a running update, but takes a real outcome', () => {
    const gone = run([spawned('a'), lost]);
    assert.equal(reduceHelpers(gone, state('a', 'running'), T2), gone);
    assert.equal(reduceHelpers(gone, spawned('a'), T2), gone);
    assert.deepEqual(states(reduceHelpers(gone, state('a', 'failed'), T2)), { a: 'failed' });
  });

  it('lets one the CLI itself called unknown carry on, since it is still out', () => {
    const helpers = run([spawned('a'), state('a', 'unknown'), state('a', 'running')]);
    assert.deepEqual(states(helpers), { a: 'running' });
    assert.equal(isOpen(helpers, 'a'), true);
  });

  it('changes nothing on a lost connection when every one has an outcome', () => {
    const done = run([spawned('a'), state('a', 'completed')]);
    assert.equal(reduceHelpers(done, lost, T2), done);
  });
});

describe('reading a helper report', () => {
  it('reads claude-agent-acp 0.86: subagent_spawned and subagent_state_update', () => {
    assert.deepEqual(helperEvent({ sessionUpdate: 'subagent_spawned', subagentSessionId: 'a1', name: ' Sleep A ', task: 'Sleep\n for 60', capabilities: {} }), {
      kind: 'spawned',
      id: 'a1',
      name: 'Sleep A',
      task: 'Sleep for 60',
    });
    assert.deepEqual(helperEvent({ sessionUpdate: 'subagent_spawned', subagentSessionId: 'a1' }), { kind: 'spawned', id: 'a1', name: 'Helper agent', task: '' });
    for (const s of ['running', 'completed', 'failed', 'cancelled'] as const) {
      assert.deepEqual(helperEvent({ sessionUpdate: 'subagent_state_update', subagentSessionId: 'a1', state: s }), { kind: 'state', id: 'a1', state: s });
    }
    // Lost touch with it: no outcome at all.
    assert.deepEqual(helperEvent({ sessionUpdate: 'subagent_state_update', subagentSessionId: 'a1', state: 'disconnected' }), { kind: 'state', id: 'a1', state: 'unknown' });
  });

  it('reads the draft subagent_update of claude-agent-acp 0.120', () => {
    const update = (rest: Record<string, unknown>) => helperEvent({ sessionUpdate: 'subagent_update', sessionId: 'a1', ...rest });
    assert.deepEqual(update({ title: 'Explore', description: 'Find it', state: { state: 'running' } }), { kind: 'state', id: 'a1', state: 'running', name: 'Explore', task: 'Find it' });
    assert.deepEqual(update({ state: { state: 'requires_action' } }), { kind: 'state', id: 'a1', state: 'running' });
    assert.deepEqual(update({ state: { state: 'idle', stopReason: 'end_turn' } }), { kind: 'state', id: 'a1', state: 'completed' });
    assert.deepEqual(update({ state: { state: 'idle' } }), { kind: 'state', id: 'a1', state: 'completed' });
    assert.deepEqual(update({ state: { state: 'idle', stopReason: 'cancelled' } }), { kind: 'state', id: 'a1', state: 'cancelled' });
    assert.deepEqual(update({ state: { state: 'idle', stopReason: 'refusal' } }), { kind: 'state', id: 'a1', state: 'failed' });
    // How 0.120's rfdEndState reports a failed child.
    assert.deepEqual(update({ state: { state: 'idle', stopReason: 'error', error: { code: -32603, message: 'boom' } } }), { kind: 'state', id: 'a1', state: 'failed' });
    assert.deepEqual(update({ state: { state: 'unknown' } }), { kind: 'state', id: 'a1', state: 'unknown' });
    assert.deepEqual(update({ state: { state: 'something_newer' } }), { kind: 'state', id: 'a1', state: 'unknown' });
    // Cleared is unconfirmed; left out keeps the last state.
    assert.deepEqual(update({ state: null }), { kind: 'state', id: 'a1', state: 'unknown' });
    assert.deepEqual(update({ title: 'Renamed' }), { kind: 'state', id: 'a1', state: null, name: 'Renamed' });
  });

  it('takes nothing from an update about something else, or one missing its id', () => {
    assert.equal(helperEvent({ sessionUpdate: 'agent_message_chunk', agentId: 'helper-1', content: { type: 'text', text: 'hi' } }), null);
    assert.equal(helperEvent({ sessionUpdate: 'subagent_spawned', name: 'A' }), null);
    assert.equal(helperEvent({ sessionUpdate: 'subagent_update', title: 'A' }), null);
  });
});
