import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MAIN_SPACE_ID, sortWorkers, type Agent, type Snapshot, type WorkersSort } from '@shared';
import { filterWorkerRows, helpingLine, homeSpace, inSpace, nestedOrder, shownPrevious, sortPicker, workerMatches } from './workers.js';
import { Store } from '../state/store.js';

const agent = (id: string, deskIndex: number, reviewingId: string | null = null, builtInPam = false) =>
  ({ id, deskIndex, reviewingId, builtInPam }) as Agent;
const helper = (id: string, helpingId: string) => ({ id, deskIndex: -1, reviewingId: null, helpingId, builtInPam: false }) as Agent;

const order = (agents: Agent[]) => nestedOrder(agents).map((r) => (r.nested ? `  ${r.agent.id}` : r.agent.id));

describe('the Workers list order', () => {
  const pam = agent('pam', -1, null, true);

  it('puts a reviewer straight under the worker it is reviewing', () => {
    assert.deepEqual(order([pam, agent('rex', -1, 'ada'), agent('ada', 0), agent('bob', 1)]), ['pam', 'ada', '  rex', 'bob']);
  });

  it('keeps several workers and their reviewers in desk order', () => {
    const agents = [pam, agent('rex', -1, 'bob'), agent('rio', -1, 'ada'), agent('ada', 0), agent('bob', 1), agent('cy', 2)];
    assert.deepEqual(order(agents), ['pam', 'ada', '  rio', 'bob', '  rex', 'cy']);
  });

  it('puts a reviewer whose worker is gone last, not nested', () => {
    assert.deepEqual(order([pam, agent('rex', -1, 'gone'), agent('ada', 0)]), ['pam', 'ada', 'rex']);
  });

  it('keeps Pam first', () => {
    assert.deepEqual(order([pam, agent('rex', -1, 'ada'), agent('ada', 0)])[0], 'pam');
  });

  it('leaves desk order alone when nobody is reviewing', () => {
    assert.deepEqual(order([pam, agent('ada', 0), agent('bob', 1)]), ['pam', 'ada', 'bob']);
  });

  it('puts helpers under their lead, with its reviewer, in the order they came', () => {
    const agents = [pam, helper('hal', 'ada'), agent('rex', -1, 'ada'), helper('ivy', 'ada'), agent('ada', 0), helper('kit', 'bob'), agent('bob', 1)];
    assert.deepEqual(order(agents), ['pam', 'ada', '  hal', '  rex', '  ivy', 'bob', '  kit']);
  });

  it('puts a helper whose lead is gone last, not nested', () => {
    assert.deepEqual(order([pam, helper('hal', 'gone'), agent('ada', 0)]), ['pam', 'ada', 'hal']);
  });
});

describe('which space the Workers list shows a worker in', () => {
  const spaces = [{ id: MAIN_SPACE_ID }, { id: 'lab' }];
  const at = (id: string, spaceId: string, fields: Partial<Agent> = {}) =>
    ({ id, spaceId, reviewingId: null, helpingId: null, builtInPam: false, ...fields }) as Agent;
  const ada = at('ada', 'lab');
  const bob = at('bob', MAIN_SPACE_ID);
  const gone = at('gus', 'deleted');
  const pam = at('pam', MAIN_SPACE_ID, { builtInPam: true });
  const rex = at('rex', MAIN_SPACE_ID, { reviewingId: 'ada' });
  const agents = [ada, bob, gone, pam, rex];
  const shown = (spaceId: string) => agents.filter((a) => inSpace(a, agents, spaces, spaceId)).map((a) => a.id);

  it("shows each space's own workers, with Pam in every one", () => {
    assert.deepEqual(shown('lab'), ['ada', 'pam', 'rex']);
    assert.deepEqual(shown(MAIN_SPACE_ID), ['bob', 'gus', 'pam']);
  });

  it('puts a worker whose space was deleted in the main space', () => {
    assert.equal(homeSpace(gone, agents, spaces), MAIN_SPACE_ID);
  });

  it('keeps a reviewer with the worker it reviews', () => {
    assert.equal(homeSpace(rex, agents, spaces), 'lab');
  });

  it('gives Pam no space of her own', () => {
    assert.equal(homeSpace(pam, agents, spaces), null);
  });
});

describe("a helper's line in the Workers list", () => {
  const agents = [{ id: 'ada', name: 'Ada' }];

  it('says who it helps, with the part a split helper owns', () => {
    assert.equal(helpingLine({ helpingId: 'ada', helperOwns: 'API · services/orders' }, agents), 'Helping Ada · API · services/orders');
    assert.equal(helpingLine({ helpingId: 'ada', helperOwns: null }, agents), 'Helping Ada');
  });

  it('is none for a worker who helps nobody', () => {
    assert.equal(helpingLine({ helpingId: null, helperOwns: null }, agents), null);
  });
});

describe('the Workers search', () => {
  const worker = (id: string, name: string, fields: Partial<Agent> = {}) =>
    ({ id, name, deskIndex: 0, reviewingId: null, builtInPam: false, status: 'working', ticketKey: 'jira:ASK-7', ticketSummary: 'Fix the login page', ...fields }) as Agent;

  it('matches the name, ticket key, ticket summary and status', () => {
    const ada = worker('ada', 'Ada', { status: 'needs_you' });
    assert.ok(workerMatches(ada, 'ada'));
    assert.ok(workerMatches(ada, 'ask-7'));
    assert.ok(workerMatches(ada, 'login'));
    assert.ok(workerMatches(ada, 'needs you'));
    assert.ok(!workerMatches(ada, 'billing'));
  });

  it('needs every word, in any order and any case', () => {
    const ada = worker('ada', 'Ada');
    assert.ok(workerMatches(ada, 'LOGIN ada'));
    assert.ok(!workerMatches(ada, 'login billing'));
  });

  it('matches a previous worker by the outcome it is given', () => {
    const ada = worker('ada', 'Ada', { status: 'done' });
    assert.ok(workerMatches(ada, 'fired', 'Fired'));
    assert.ok(!workerMatches(ada, 'fired', 'Done'));
  });

  const rows = () =>
    nestedOrder([
      worker('ada', 'Ada', { ticketSummary: 'Fix the login page' }),
      worker('rex', 'Rex', { reviewingId: 'ada', ticketSummary: 'Fix the login page' }),
      worker('bob', 'Bob', { ticketKey: 'jira:ASK-9', ticketSummary: 'Billing export' }),
      worker('hal', 'Hal', { helpingId: 'bob', ticketKey: 'HELP-jira:ASK-9', ticketSummary: 'Exporter' }),
    ]);
  const ids = (query: string) => filterWorkerRows(rows(), query).map((r) => (r.nested ? `  ${r.agent.id}` : r.agent.id));

  it('keeps the worker a matching reviewer is reviewing', () => {
    assert.deepEqual(ids('rex'), ['ada', '  rex']);
  });

  it('keeps the lead a matching helper helps', () => {
    assert.deepEqual(ids('hal'), ['bob', '  hal']);
  });

  it('drops a reviewer that does not match under a worker that does', () => {
    assert.deepEqual(ids('ada'), ['ada']);
  });

  it('shows everyone for an empty or blank query', () => {
    assert.deepEqual(ids(''), ['ada', '  rex', 'bob', '  hal']);
    assert.deepEqual(ids('   '), ['ada', '  rex', 'bob', '  hal']);
  });

  it('shows nobody when nothing matches', () => {
    assert.deepEqual(ids('nobody'), []);
  });
});

describe('the Workers sort', () => {
  const hired = (id: string, day: number, patch: Partial<Agent> = {}) =>
    ({ id, name: id, createdAt: `2026-11-0${day}T00:00:00Z`, builtInPam: false, status: 'working', reviewingId: null, helpingId: null, spaceId: MAIN_SPACE_ID, ...patch }) as Agent;
  const pam = hired('pam', 9, { builtInPam: true });
  const floor = [hired('bob', 3), hired('rex', 2, { reviewingId: 'bob' }), pam, hired('ada', 1), hired('cy', 4, { status: 'needs_you' })];
  const rows = (sort: WorkersSort) => order(sortWorkers(floor, sort));

  it('lists the oldest hire first, with Pam first and a reviewer under its worker', () => {
    assert.deepEqual(rows('oldest'), ['pam', 'ada', 'bob', '  rex', 'cy']);
  });

  it('lists the newest hire first, with the reviewer still under its worker', () => {
    assert.deepEqual(rows('newest'), ['pam', 'cy', 'bob', '  rex', 'ada']);
  });

  it('lists who needs you first, then the rest oldest first', () => {
    assert.deepEqual(rows('needs_you'), ['pam', 'cy', 'ada', 'bob', '  rex']);
  });

  it('keeps the sorted order through a search', () => {
    const found = filterWorkerRows(nestedOrder(sortWorkers(floor, 'newest')), 'x').map((r) => r.agent.id);
    assert.deepEqual(found, ['bob', 'rex']);
  });

  it('sorts the Previous tab by hire too, oldest first when Needs you first is picked', () => {
    const state = (workersSort: WorkersSort) => ({
      previous: [hired('old', 1, { status: 'done' }), hired('new', 3, { status: 'idle' }), hired('mid', 2, { status: 'done' })],
      spaces: [{ id: MAIN_SPACE_ID, name: 'Main', style: null, sort: 0 }],
      currentSpaceId: MAIN_SPACE_ID,
      workersSort,
    });
    const listed = (sort: WorkersSort) => shownPrevious(state(sort), '').map((a) => a.id);
    assert.deepEqual(listed('oldest'), ['old', 'mid', 'new']);
    assert.deepEqual(listed('newest'), ['new', 'mid', 'old']);
    assert.deepEqual(listed('needs_you'), ['old', 'mid', 'new']);
  });
});

describe('picking a Workers order', () => {
  /** A snapshot from the server holding this order, as every save sends to every tab. */
  const sent = (store: Store, workersSort: WorkersSort) =>
    store.applySnapshot({
      tickets: [], agents: [], previous: [], messages: [], done: [], game: store.state.game, health: store.state.health,
      limits: store.state.limits, workerDefaults: store.state.workerDefaults, personas: [], ideas: [], ticketTarget: store.state.ticketTarget,
      onboarding: store.state.onboarding, messageStyle: store.state.messageStyle, queue: [], runner: store.state.runner, workersSort,
    } as unknown as Snapshot);

  /** A picker whose saves each wait until the test settles them, in any order; one that saves sends its snapshot. */
  const office = () => {
    const store = new Store();
    const saves: Array<(ok: boolean) => void> = [];
    const pick = sortPicker(store, (sort) => new Promise<void>((resolve, reject) => saves.push((ok) => {
      if (!ok) return reject(new Error('Could not save.'));
      sent(store, sort);
      resolve();
    })));
    const settle = async (n: number, ok: boolean) => {
      saves[n]!(ok);
      await new Promise((resolve) => setImmediate(resolve));
    };
    return { store, pick, settle };
  };

  it('shows the order at once, and puts the saved one back when its save fails', async () => {
    const { store, pick, settle } = office();
    void pick('newest');
    assert.equal(store.state.workersSort, 'newest');
    await settle(0, false);
    assert.equal(store.state.workersSort, 'oldest');
    assert.equal(store.state.lastError, 'Could not save.');
  });

  it('keeps a newer pick that saved when an older pick fails after it', async () => {
    const { store, pick, settle } = office();
    void pick('newest');
    void pick('needs_you');
    await settle(1, true);
    await settle(0, false);
    assert.equal(store.state.workersSort, 'needs_you');
  });

  it('goes back to the saved order when both quick picks fail, in either order', async () => {
    for (const order of [[0, 1], [1, 0]]) {
      const { store, pick, settle } = office();
      void pick('newest');
      void pick('needs_you');
      for (const n of order) await settle(n, false);
      assert.equal(store.state.workersSort, 'oldest', `failed in order ${order}`);
    }
  });

  it('keeps the last of Newest, Oldest, Newest when the first fails last', async () => {
    const { store, pick, settle } = office();
    void pick('newest');
    void pick('oldest');
    void pick('newest');
    await settle(1, true);
    await settle(2, true);
    await settle(0, false);
    assert.equal(store.state.workersSort, 'newest');
  });

  it('shows an earlier pick that saved after the latest one failed', async () => {
    const { store, pick, settle } = office();
    void pick('newest');
    void pick('needs_you');
    await settle(1, false);
    assert.equal(store.state.workersSort, 'oldest');
    await settle(0, true);
    assert.equal(store.state.workersSort, 'newest');
  });

  it('keeps the order another tab saved while this pick was saving, when this one fails', async () => {
    const { store, pick, settle } = office();
    void pick('newest');
    sent(store, 'needs_you');
    await settle(0, false);
    assert.equal(store.state.workersSort, 'needs_you');
  });

  it('starts from the order another tab saved after the last picks settled', async () => {
    const { store, pick, settle } = office();
    void pick('newest');
    await settle(0, true);
    sent(store, 'needs_you');
    void pick('oldest');
    await settle(1, false);
    assert.equal(store.state.workersSort, 'needs_you');
  });
});
