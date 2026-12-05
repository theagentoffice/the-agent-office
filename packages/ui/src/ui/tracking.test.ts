import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { TrackingErrorCode, TrackingFact } from '@shared';
import {
  flushTracking,
  recordTracking,
  reportErrorShown,
  TRACKING_HOUR_MS,
  TRACKING_QUEUE_LIMIT,
  due,
  enqueueFact,
  freshQueue,
  markFlushed,
  outgoing,
  progressLines,
  progressView,
  readQueue,
  startTracking,
  stopTrackingTimer,
  takeInstallMilestone,
  UI_CRASH_LIMIT,
  watchUiCrashes,
  writeQueue,
} from './tracking.js';

const fact = (id: string, name: TrackingFact['name'] = 'message_sent'): TrackingFact => ({
  id,
  workerId: null,
  name,
  occurredAt: '2026-10-08T15:00:00.000Z',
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
  origin: null,
  error: null,
  trackers: null,
  phones: null,
  tickets: null,
  spaces: null,
  signature: null,
  fingerprint: null,
  phase: null,
  runnerVersion: null,
  osVersion: null,
  errorCode: null,
  frames: null,
});

function memory(): Storage {
  const values = new Map<string, string>();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, value); },
    removeItem: (key) => { values.delete(key); },
    clear: () => { values.clear(); },
    key: () => null,
    get length() { return values.size; },
  };
}

describe('tracking queue', () => {
  it('waits an hour before the next ingest', () => {
    const now = 1_000_000;
    const queue = enqueueFact(freshQueue(now, '22222222-2222-4222-8222-222222222222'), fact('11111111-1111-4111-8111-111111111111'));
    assert.equal(due(queue, now), false);
    assert.equal(due(queue, now + TRACKING_HOUR_MS), true);
  });

  it('keeps one copy of an event id and drops the oldest past the bound', () => {
    let queue = freshQueue(0, '22222222-2222-4222-8222-222222222222');
    const first = fact('11111111-1111-4111-8111-111111111111');
    queue = enqueueFact(queue, first);
    queue = enqueueFact(queue, first);
    assert.equal(queue.events.length, 1);
    for (let i = 0; i < TRACKING_QUEUE_LIMIT; i++) {
      queue = enqueueFact(queue, fact(`33333333-3333-4333-8333-${String(i).padStart(12, '0')}`));
    }
    assert.equal(queue.events.length, TRACKING_QUEUE_LIMIT);
    assert.equal(queue.events[0]?.id, '33333333-3333-4333-8333-000000000000');
  });

  it('remembers the queue across a reload', () => {
    const storage = memory();
    const queue = enqueueFact(freshQueue(0, '22222222-2222-4222-8222-222222222222'), fact('11111111-1111-4111-8111-111111111111'));
    writeQueue(storage, queue);
    assert.equal(readQueue(storage, 0).events.length, 1);
  });

  it('records a new installation once without backdating existing queues', () => {
    const storage = memory();
    assert.equal(takeInstallMilestone(storage, 1_000), true);
    assert.equal(takeInstallMilestone(storage, 1_001), false);

    const oldStorage = memory();
    oldStorage.setItem('agent-office.tracking', JSON.stringify({
      installationId: '22222222-2222-4222-8222-222222222222',
      nextFlushAt: 2_000,
      events: [],
    }));
    assert.equal(takeInstallMilestone(oldStorage, 1_000), false);
  });

  it('drops a poisoned event that carries message text when the queue is read back', () => {
    const storage = memory();
    storage.setItem('agent-office.tracking', JSON.stringify({
      installationId: '22222222-2222-4222-8222-222222222222',
      nextFlushAt: 0,
      events: [{ ...fact('11111111-1111-4111-8111-111111111111'), name: 'typed_prompt', text: 'secret prompt' }],
    }));
    assert.equal(readQueue(storage, 0).events.length, 0);
  });

  it('moves the hour forward only for events a request accepted', () => {
    const now = 5_000;
    const queue = enqueueFact(freshQueue(0, '22222222-2222-4222-8222-222222222222'), fact('11111111-1111-4111-8111-111111111111'));
    const next = markFlushed(queue, 1, now);
    assert.equal(next.events.length, 0);
    assert.equal(next.nextFlushAt, now + TRACKING_HOUR_MS);
  });

  it('sends only the category, fingerprint and versions of an error when Share error details is off', () => {
    const errored: TrackingFact = {
      ...fact('11111111-1111-4111-8111-111111111111', 'worker_errored'),
      error: 'unknown',
      signature: 'Error: ENOENT: no such file or directory, open <text>',
      fingerprint: '3fa9c01b',
      phase: 'turn',
      runnerVersion: '0.9.12',
      osVersion: '15.4',
      errorCode: '137',
    };
    const crashed: TrackingFact = { ...fact('44444444-4444-4444-8444-444444444444', 'app_crashed'), choice: 'main', signature: 'TypeError: boom', fingerprint: '0a1b2c3d', frames: ['AgentManager.fail'] };
    const other = fact('33333333-3333-4333-8333-333333333333');
    assert.deepEqual(outgoing([errored, crashed, other], true), [errored, crashed, other]);
    const [off, crashOff, untouched] = outgoing([errored, crashed, other], false);
    assert.deepEqual({ ...off }, { ...errored, signature: null, phase: null, errorCode: null, frames: null });
    assert.deepEqual([crashOff?.signature, crashOff?.frames, crashOff?.fingerprint, crashOff?.choice], [null, null, '0a1b2c3d', 'main']);
    assert.equal(untouched, other);
  });
});

describe('error_shown', () => {
  /** What reportErrorShown queued, with the office's signer standing in as `sign`. */
  async function shown(code: TrackingErrorCode, text: string, sign: (text: string) => Promise<{ signature: string | null; fingerprint: string | null }>) {
    const globals = globalThis as Record<string, unknown>;
    const storage = memory();
    globals.localStorage = storage;
    try {
      await reportErrorShown(code, text, sign);
      return readQueue(storage, Date.now()).events;
    } finally {
      delete globals.localStorage;
    }
  }

  it('sends a toast’s code with the signature the office made of its text, never the text', async () => {
    const asked: string[] = [];
    const queued = await shown('skills', "Could not link acme's skills: failed for key hunter2-acme", async (text) => {
      asked.push(text);
      return { signature: 'Could not link <text>s skills: failed for key <secret>', fingerprint: '5e6f7a8b' };
    });
    assert.deepEqual(asked, ["Could not link acme's skills: failed for key hunter2-acme"]);
    assert.deepEqual(queued.map((f) => [f.name, f.error, f.signature, f.fingerprint]), [['error_shown', 'skills', 'Could not link <text>s skills: failed for key <secret>', '5e6f7a8b']]);
    assert.equal(JSON.stringify(queued).includes('hunter2'), false);
  });

  it('sends only the code when the office cannot make a signature', async () => {
    for (const sign of [async () => ({ signature: null, fingerprint: null }), async () => { throw new Error('office down'); }]) {
      const queued = await shown('settings', 'Could not save the settings', sign);
      assert.deepEqual(queued.map((f) => [f.error, f.signature, f.fingerprint]), [['settings', null, null]]);
    }
  });

  it('keeps an event recorded while a send is out, instead of writing back the queue from before it', async () => {
    const globals = globalThis as Record<string, unknown>;
    const storage = memory();
    globals.localStorage = storage;
    // A browser tab, so the send gets as far as asking for a session.
    globals.window = {};
    try {
      writeQueue(storage, { ...freshQueue(0, '22222222-2222-4222-8222-222222222222'), installRecorded: true, nextFlushAt: 0, events: [fact('11111111-1111-4111-8111-111111111111')] });
      // Signed out here, so the send says no once it has looked for a session.
      const flushing = flushTracking(true);
      recordTracking({ name: 'error_shown', error: 'skills', signature: 'Could not link <name>s skills', fingerprint: '5e6f7a8b' });
      await flushing;
      assert.deepEqual(readQueue(storage, Date.now()).events.map((f) => f.name), ['message_sent', 'error_shown']);
    } finally {
      delete globals.localStorage;
      delete globals.window;
    }
  });

  it('asks for no signature for a worker’s error or an MCP server, which worker_errored already describes', async () => {
    const sign = async () => { throw new Error('should not be asked'); };
    for (const code of ['worker', 'mcp'] as const) {
      const queued = await shown(code, 'Priya hit an error: token tok-live-77 rejected', sign);
      assert.deepEqual(queued.map((f) => [f.error, f.signature]), [[code, null]]);
    }
  });
});

describe('progress view', () => {
  it('uses the cloud totals and sums hires and finished work by day', () => {
    const local = { xp: 1, level: 1, streak: 0, workersHired: 0, completedWork: 0, completedPrs: 0 };
    const remote = { xp: 40, level: 1, streak: 2, workersHired: 3, completedWork: 1, completedPrs: 1 };
    const view = progressView(local, remote, [
      { day: '2026-10-08', name: 'worker_hired', eventCount: 2 },
      { day: '2026-10-08', name: 'rehire', eventCount: 1 },
      { day: '2026-10-07', name: 'work_completed', eventCount: 4 },
    ], new Date('2026-10-08T18:00:00.000Z'));
    assert.equal(view.source, 'cloud');
    assert.equal(view.totals.workersHired, 3);
    const today = view.days.at(-1);
    const yesterday = view.days.at(-2);
    assert.equal(today?.hired, 3);
    assert.equal(yesterday?.completed, 4);
    assert.equal(progressLines(view)[1], '3 workers hired');
  });

  it('uses the higher xp from local or remote and recalculates level', () => {
    // When remote XP is higher, use remote XP and recalculate level
    const local = { xp: 900, level: 3, streak: 0, workersHired: 0, completedWork: 0, completedPrs: 0 };
    const remote = { xp: 1400, level: 2, streak: 2, workersHired: 3, completedWork: 1, completedPrs: 1 };
    const view = progressView(local, remote, [], new Date('2026-10-08T18:00:00.000Z'));
    assert.equal(view.totals.xp, 1400); // max(900, 1400) = 1400
    assert.equal(view.totals.level, 3);  // levelForXp(1400) = 3
    assert.equal(view.totals.workersHired, 3);

    // When local XP is higher, use local XP and recalculate level
    // Level thresholds: L2=500, L3=1250, L4=2250 — so 2000 XP is level 3
    const local2 = { xp: 2000, level: 3, streak: 1, workersHired: 5, completedWork: 3, completedPrs: 2 };
    const remote2 = { xp: 1400, level: 3, streak: 2, workersHired: 3, completedWork: 1, completedPrs: 1 };
    const view2 = progressView(local2, remote2, [], new Date('2026-10-08T18:00:00.000Z'));
    assert.equal(view2.totals.xp, 2000); // max(2000, 1400) = 2000
    assert.equal(view2.totals.level, 3); // levelForXp(2000) = 3
  });

  it('falls back to this office when the cloud totals are missing', () => {
    const local = { xp: 20, level: 1, streak: 1, workersHired: 1, completedWork: 0, completedPrs: 0 };
    const view = progressView(local, null, [], new Date('2026-10-08T18:00:00.000Z'));
    assert.equal(view.source, 'this office');
    assert.equal(view.days.length, 7);
    assert.equal(progressLines(view)[0], '20 xp');
  });
});

describe('ui crashes', () => {
  it('queues ui_crashed with the screen only, a few times a session at most', () => {
    const globals = globalThis as Record<string, unknown>;
    const storage = memory();
    const page = new EventTarget();
    globals.localStorage = storage;
    globals.window = page;
    try {
      watchUiCrashes(() => 'settings');
      for (let i = 0; i < UI_CRASH_LIMIT + 3; i++) {
        page.dispatchEvent(Object.assign(new Event('error'), { message: 'TypeError at /Users/me/acme/app.ts' }));
      }
      page.dispatchEvent(new Event('unhandledrejection'));
      const queued = readQueue(storage, Date.now()).events;
      assert.equal(queued.length, UI_CRASH_LIMIT);
      assert.deepEqual([...new Set(queued.map((f) => `${f.name}:${f.choice}`))], ['ui_crashed:settings']);
      assert.equal(JSON.stringify(queued).includes('acme'), false);
    } finally {
      delete globals.localStorage;
      delete globals.window;
    }
  });
});

describe('launch', () => {
  it('dates failed sign-ins before app_opened, so the launch after them is not a session that ended on an error', async () => {
    const globals = globalThis as Record<string, unknown>;
    const storage = memory();
    const session = memory();
    session.setItem('agent-office.sign-in-failures', '2');
    const page = Object.assign(new EventTarget(), { setTimeout: () => 0, clearTimeout: () => {} });
    const fetchWas = globalThis.fetch;
    Object.assign(globals, { localStorage: storage, sessionStorage: session, window: page });
    globalThis.fetch = async () => { throw new Error('offline'); };
    try {
      startTracking(Promise.resolve({ trackers: ['jira'], phones: 0, tickets: '1-5', spaces: 2 }));
      for (let i = 0; i < 50 && !readQueue(storage, Date.now()).events.some((f) => f.name === 'app_opened'); i++) await new Promise((r) => setTimeout(r, 10));
      const events = readQueue(storage, Date.now()).events;
      const failed = events.find((f) => f.name === 'sign_in_completed' && f.result === 'failure');
      const opened = events.find((f) => f.name === 'app_opened');
      assert.equal(failed?.count, 2);
      assert.deepEqual(opened?.trackers, ['jira']);
      assert.equal(opened?.spaces, 2);
      assert.ok(Date.parse(failed!.occurredAt) < Date.parse(opened!.occurredAt));
    } finally {
      stopTrackingTimer();
      globalThis.fetch = fetchWas;
      for (const key of ['localStorage', 'sessionStorage', 'window']) delete globals[key];
    }
  });
});
