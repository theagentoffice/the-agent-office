import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { agentsInSpace, baseRoom, boardSource, filtersOf, filtersPatch, loadClassicStyle, loadRoom, loadSpace, loadTurn, loadView, NOTHING_FOUND, roomOf, saveClassicStyle, saveRoom, saveSpace, saveTurn, saveView, spaceFull, Store, takeOldFilters, trackerQuery, trackerSearch, type TrackerFound } from './store.js';
import type { Agent, Health, Message, Snapshot, SourceStatus, Space, Ticket, TicketQuery, Toast } from '@shared';

function memory(): Pick<Storage, 'getItem' | 'setItem'> {
  const items = new Map<string, string>();
  return { getItem: (k) => items.get(k) ?? null, setItem: (k, v) => void items.set(k, v) };
}

describe('ticket filters', () => {
  const NONE = { filterSource: null, filterStatuses: [], filterRepos: [], filterMine: false, filterUnassigned: false, ticketSort: 'newest' as const };
  const KEY = 'agent-office.ticket-filters';
  const storage = (saved?: string) => {
    const items = new Map<string, string>(saved === undefined ? [] : [[KEY, saved]]);
    return { getItem: (k: string) => items.get(k) ?? null, removeItem: (k: string) => void items.delete(k), items };
  };

  it('are a space’s saved ones, and the defaults for a space with none', () => {
    assert.deepEqual(filtersOf({ filterSource: '8090', filterStatuses: ['done'], filterMine: true, runner: 'codex' }), { filterSource: '8090', filterStatuses: ['done'], filterRepos: [], filterMine: true, filterUnassigned: false, ticketSort: 'newest' });
    assert.deepEqual(filtersOf(undefined), NONE);
  });

  it('keep a saved choice of no source, and save it', () => {
    assert.equal(filtersOf({ filterSource: 'none' }).filterSource, 'none');
    assert.equal(filtersPatch({ ...NONE, filterSource: 'none' }).filterSource, 'none');
  });

  it('forget a saved source that is not one the office has', () => {
    assert.equal(filtersOf({ filterSource: 'trello' as never }).filterSource, null);
  });

  it('keep a saved sort, save it, and read one the office does not know as newest first', () => {
    assert.equal(filtersOf({ ticketSort: 'status' }).ticketSort, 'status');
    assert.equal(filtersOf({ ticketSort: 'random' as never }).ticketSort, 'newest');
    assert.equal(filtersPatch({ ...NONE, ticketSort: 'title' }).ticketSort, 'title');
  });

  it('save the ones at their default as cleared', () => {
    assert.deepEqual(filtersPatch(NONE), { filterSource: null, filterStatuses: null, filterRepos: null, filterMine: null, filterUnassigned: null, ticketSort: null });
    assert.deepEqual(filtersPatch({ ...NONE, filterSource: 'github', filterMine: true }), { filterSource: 'github', filterStatuses: null, filterRepos: null, filterMine: true, filterUnassigned: null, ticketSort: null });
  });

  it('kept for the whole office are taken once, and removed as they are', () => {
    const kept = storage(JSON.stringify({ filterSource: 'github', filterStatuses: ['open'], filterMine: true, filterUnassigned: false }));
    assert.deepEqual(takeOldFilters(kept), { filterSource: 'github', filterStatuses: ['open'], filterRepos: [], filterMine: true, filterUnassigned: false, ticketSort: 'newest' });
    assert.equal(kept.items.size, 0);
    assert.equal(takeOldFilters(kept), null);
  });

  it('kept from before ticking narrowed, or unreadable, are taken as none', () => {
    assert.deepEqual(takeOldFilters(storage(JSON.stringify({ hiddenSources: ['jira'], assignedToMeOnly: true }))), NONE);
    const broken = storage('{not json');
    assert.equal(takeOldFilters(broken), null);
    assert.equal(takeOldFilters(storage()), null);
    assert.equal(takeOldFilters(), null);
  });
});

describe('each space’s hire settings', () => {
  const realFetch = globalThis.fetch;
  const realStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  afterEach(() => {
    globalThis.fetch = realFetch;
    if (realStorage) Object.defineProperty(globalThis, 'localStorage', realStorage);
    else delete (globalThis as { localStorage?: Storage }).localStorage;
  });

  /** The office's answers, and what was saved to each space. */
  function office() {
    const saved: Array<{ id: string; hire: unknown }> = [];
    globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'PATCH') {
        const id = decodeURIComponent(url.split('/api/spaces/')[1]!);
        saved.push({ id, hire: (JSON.parse(String(init.body)) as { hire: unknown }).hire });
      }
      return new Response(JSON.stringify({ ok: true, tickets: [], errors: [] }), { status: 200 });
    }) as typeof fetch;
    return saved;
  }

  const spaces = (): Space[] => [
    { id: 'main', name: 'Default', style: 'office', sort: 0, hire: { filterSource: 'github', filterMine: true } },
    { id: 's-billing', name: 'Billing', style: 'office', sort: 1, hire: { filterSource: 'jira', filterStatuses: ['to do'], runner: 'codex' } },
    { id: 's-new', name: 'New', style: 'office', sort: 2 },
    { id: 's-notes', name: 'Notes', style: 'office', sort: 3, hire: { filterSource: 'none' } },
  ];

  function opened(list = spaces()): Store {
    const store = new Store();
    store.applySnapshot({
      tickets: [], agents: [], previous: [], messages: [], done: [], game: store.state.game, health: health({ jira: 'ok', github: 'ok' }),
      limits: store.state.limits, workerDefaults: store.state.workerDefaults, personas: [], ideas: [], ticketTarget: store.state.ticketTarget,
      onboarding: store.state.onboarding, messageStyle: store.state.messageStyle, queue: [], runner: store.state.runner, spaces: list,
    } as unknown as Snapshot);
    store.switchSpace('main');
    return store;
  }

  const filters = (store: Store) => {
    const { filterSource, filterStatuses, filterMine, filterUnassigned } = store.state;
    return { filterSource, filterStatuses, filterMine, filterUnassigned };
  };

  it('shows each space’s own filters, and the defaults in a new space', () => {
    office();
    const store = opened();
    assert.deepEqual(filters(store), { filterSource: 'github', filterStatuses: [], filterMine: true, filterUnassigned: false });
    store.switchSpace('s-billing');
    assert.deepEqual(filters(store), { filterSource: 'jira', filterStatuses: ['to do'], filterMine: false, filterUnassigned: false });
    store.switchSpace('s-new');
    assert.deepEqual(filters(store), { filterSource: null, filterStatuses: [], filterMine: false, filterUnassigned: false });
  });

  it('brings back a space’s choice of no source, and picking it saves it there', () => {
    office();
    const store = opened();
    store.switchSpace('s-notes');
    assert.equal(store.state.filterSource, 'none');
    store.switchSpace('s-new');
    store.patch({ filterSource: 'none' });
    assert.deepEqual(store.spaceHire(), { filterSource: 'none' });
    store.switchSpace('main');
    assert.equal(store.state.filterSource, 'github');
    store.switchSpace('s-new');
    assert.equal(store.state.filterSource, 'none');
  });

  it('saves a filter change to the space on screen at once, and leaves the others alone', () => {
    const saved = office();
    const store = opened();
    store.switchSpace('s-billing');
    store.patch({ filterStatuses: ['to do', 'done'] });
    assert.deepEqual(saved, [{ id: 's-billing', hire: { filterSource: 'jira', filterStatuses: ['to do', 'done'], filterRepos: null, filterMine: null, filterUnassigned: null, ticketSort: null } }]);
    assert.deepEqual(store.spaceHire(), { filterSource: 'jira', filterStatuses: ['to do', 'done'], runner: 'codex' });
    store.switchSpace('main');
    assert.deepEqual(store.state.filterStatuses, []);
    store.switchSpace('s-billing');
    assert.deepEqual(store.state.filterStatuses, ['to do', 'done']);
  });

  it('saves a sort to the space on screen, and brings each space’s own back', () => {
    const saved = office();
    const store = opened();
    store.patch({ ticketSort: 'oldest' });
    assert.deepEqual(saved.map((x) => (x.hire as { ticketSort: unknown }).ticketSort), ['oldest']);
    store.switchSpace('s-billing');
    assert.equal(store.state.ticketSort, 'newest');
    store.switchSpace('main');
    assert.equal(store.state.ticketSort, 'oldest');
  });

  it('saves the GitHub repos ticked to the space on screen, and brings each space’s own back', () => {
    const saved = office();
    const store = opened();
    store.patch({ filterRepos: ['acme/web'] });
    assert.deepEqual(saved, [{ id: 'main', hire: { filterSource: 'github', filterStatuses: null, filterRepos: ['acme/web'], filterMine: true, filterUnassigned: null, ticketSort: null } }]);
    store.switchSpace('s-new');
    assert.deepEqual(store.state.filterRepos, []);
    store.patch({ filterSource: 'github', filterRepos: ['acme/api'] });
    store.switchSpace('main');
    assert.deepEqual(store.state.filterRepos, ['acme/web']);
    store.switchSpace('s-new');
    assert.deepEqual(store.state.filterRepos, ['acme/api']);
    assert.deepEqual(filtersOf({ filterRepos: ['acme/web', 7 as never] }).filterRepos, ['acme/web']);
  });

  it('does not save the filters it loads, nor clear a space’s statuses for another space’s source', () => {
    const saved = office();
    const store = opened();
    store.switchSpace('s-billing');
    store.patch({ ticketPanelOpen: false });
    store.patch({ ticketPanelOpen: true });
    assert.deepEqual(saved, []);
    assert.deepEqual(store.state.filterStatuses, ['to do']);
  });

  it('reads the space’s settings again when Hire opens, so a change from the phone shows', () => {
    office();
    const store = opened();
    store.apply({ type: 'spaces.updated', seq: 1, spaces: spaces().map((s) => (s.id === 'main' ? { ...s, hire: { filterStatuses: ['open'] } } : s)) });
    assert.equal(store.state.filterMine, true);
    store.patch({ ticketPanelOpen: true });
    assert.deepEqual(filters(store), { filterSource: null, filterStatuses: ['open'], filterMine: false, filterUnassigned: false });
  });

  it('saves an agent picked for the space', () => {
    const saved = office();
    const store = opened();
    store.switchSpace('s-billing');
    store.saveHire({ runner: 'codex' });
    store.saveHire({ runner: 'claude' });
    assert.deepEqual(store.spaceHire(), { filterSource: 'jira', filterStatuses: ['to do'], runner: 'claude' });
    assert.deepEqual(saved.map((s) => s.id), ['s-billing', 's-billing']);
  });

  it('saves to the space a hire went to, though another is on screen by the time it lands', () => {
    const saved = office();
    const store = opened();
    store.switchSpace('s-billing');
    store.saveHire({ repo: '/code/app' }, 'main');
    assert.deepEqual(saved, [{ id: 'main', hire: { repo: '/code/app' } }]);
    assert.equal(store.spaceHire().repo, undefined);
    store.switchSpace('main');
    assert.equal(store.spaceHire().repo, '/code/app');
  });

  it('copies the filters this browser kept for the whole office into Default, once', () => {
    const saved = office();
    const items = new Map([['agent-office.ticket-filters', JSON.stringify({ filterSource: 'jira', filterStatuses: ['open'], filterMine: false, filterUnassigned: false })]]);
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: { getItem: (k: string) => items.get(k) ?? null, setItem: (k: string, v: string) => void items.set(k, v), removeItem: (k: string) => void items.delete(k) },
    });
    const store = opened(spaces().map((s) => (s.id === 'main' ? { ...s, hire: { runner: 'codex' } } : s)));
    assert.deepEqual(filters(store), { filterSource: 'jira', filterStatuses: ['open'], filterMine: false, filterUnassigned: false });
    assert.deepEqual(saved, [{ id: 'main', hire: { filterSource: 'jira', filterStatuses: ['open'], filterRepos: null, filterMine: null, filterUnassigned: null, ticketSort: null } }]);
    assert.equal(items.has('agent-office.ticket-filters'), false);
  });

  it('keeps Default’s own filters over the ones this browser kept', () => {
    const saved = office();
    const items = new Map([['agent-office.ticket-filters', JSON.stringify({ filterSource: 'jira' })]]);
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: { getItem: (k: string) => items.get(k) ?? null, setItem: (k: string, v: string) => void items.set(k, v), removeItem: (k: string) => void items.delete(k) },
    });
    const store = opened();
    assert.equal(store.state.filterSource, 'github');
    assert.deepEqual(saved, []);
    assert.equal(items.has('agent-office.ticket-filters'), false);
  });
});

function health(statuses: Partial<Record<'jira' | 'linear' | 'github' | '8090', SourceStatus>>, tracker: 'jira' | 'linear' | 'github' = 'jira'): Health {
  const h = (id: 'jira' | 'linear' | 'github') => ({ id, status: statuses[id] ?? 'disabled', error: null, lastPoll: null });
  return { factory: statuses['8090'] ?? 'disabled', factoryError: null, factoryLastPoll: null, tracker: h(tracker), trackers: { jira: h('jira'), linear: h('linear'), github: h('github') } } as Health;
}

describe('hire panel source', () => {
  it('is the one picked while it is connected', () => {
    assert.equal(boardSource(health({ jira: 'ok', github: 'ok' }), 'github'), 'github');
  });

  it('falls back to the default tracker, then the first connected source, when none is picked or the pick is gone', () => {
    assert.equal(boardSource(health({ jira: 'ok', github: 'ok' }, 'github'), null), 'github');
    assert.equal(boardSource(health({ jira: 'ok', github: 'ok' }, 'github'), 'linear'), 'github');
    assert.equal(boardSource(health({ github: 'ok', '8090': 'ok' }, 'jira'), null), 'github');
    assert.equal(boardSource(health({ '8090': 'connecting' }, 'jira'), null), '8090');
    assert.equal(boardSource(health({}), null), null);
  });

  it('is none when that is picked, connected or not', () => {
    assert.equal(boardSource(health({ jira: 'ok', github: 'ok' }), 'none'), 'none');
    assert.equal(boardSource(health({}), 'none'), 'none');
  });
});

describe('a chat message the office sends again', () => {
  it('replaces the one already shown, as a filed ticket card does, and adds a new one after it', () => {
    const store = new Store();
    const message = (id: number, agentId: string, text: string) => ({ id, agentId, conversationId: 1, role: 'agent', text, createdAt: '' }) as Message;
    store.apply({ type: 'agent.message', seq: 0, message: message(7, 'pam', 'Ticket draft') });
    store.apply({ type: 'agent.message', seq: 0, message: message(7, 'w1', 'Other agent') });
    store.apply({ type: 'agent.message', seq: 0, message: message(7, 'pam', 'Filed as QA-7') });
    store.apply({ type: 'agent.message', seq: 0, message: message(8, 'pam', 'Next') });
    assert.deepEqual(store.state.messages.map((m) => `${m.agentId}:${m.text}`), ['pam:Filed as QA-7', 'w1:Other agent', 'pam:Next']);
  });
});

describe('board search when the picked source disconnects', () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  const found = (key: string): Ticket => ({
    key, source: key.startsWith('github') ? 'github' : 'jira', summary: 'login', description: null, type: null, status: null,
    phase: null, points: null, url: null, assignees: [], assignedToMe: false, repo: null, fetchedAt: '',
  });

  function trackers() {
    const asked: string[] = [];
    let answerGitHub: () => void = () => {};
    globalThis.fetch = (async (input: string | URL) => {
      const source = new URL(String(input), 'http://office').searchParams.get('source') ?? 'all';
      asked.push(source);
      if (source === 'github') await new Promise<void>((resolve) => (answerGitHub = resolve));
      return new Response(JSON.stringify({ tickets: [found(`${source}:X-1`)], errors: [] }), { status: 200 });
    }) as typeof fetch;
    return { asked, answerGitHub: () => answerGitHub() };
  }

  const searched = 500;

  const snapshot = (store: Store, h: Health): Snapshot => {
    const s = store.state;
    return {
      tickets: [], agents: [], previous: [], messages: [], done: [], game: s.game, health: h,
      limits: s.limits, workerDefaults: s.workerDefaults, personas: [], ideas: [], ticketTarget: s.ticketTarget,
      onboarding: s.onboarding, messageStyle: s.messageStyle, queue: [], runner: s.runner,
    } as unknown as Snapshot;
  };

  it('searches the source the board falls back to, and ignores the late answer from the one that went', async () => {
    const { asked, answerGitHub } = trackers();
    const store = new Store();
    store.patch({ health: health({ jira: 'ok', github: 'ok' }, 'github'), filterSource: 'github' });
    store.patch({ ticketSearch: 'login' });
    await new Promise((r) => setTimeout(r, searched));
    assert.deepEqual(asked, ['github']);

    store.apply({ type: 'health', seq: 1, health: health({ jira: 'ok' }, 'github') });
    await new Promise((r) => setTimeout(r, searched));
    answerGitHub();
    await new Promise((r) => setTimeout(r, 20));

    assert.deepEqual(asked, ['github', 'jira']);
    assert.deepEqual(store.state.trackerFound.tickets.map((t) => t.key), ['jira:X-1']);
  });

  it('does the same when a fresh snapshot moves the source', async () => {
    const { asked } = trackers();
    const store = new Store();
    store.patch({ health: health({ jira: 'ok', github: 'ok' }, 'github'), filterSource: 'github', ticketSearch: 'login' });
    await new Promise((r) => setTimeout(r, searched));
    store.applySnapshot(snapshot(store, health({ jira: 'ok' }, 'github')));
    await new Promise((r) => setTimeout(r, searched));
    assert.deepEqual(asked, ['github', 'jira']);
  });

  it('clears the ticked statuses when a health update moves the source, as they were the old source\'s', () => {
    trackers();
    const store = new Store();
    store.patch({ loaded: true, health: health({ jira: 'ok', github: 'ok' }, 'github'), filterSource: 'github', filterStatuses: ['open'] });
    store.apply({ type: 'health', seq: 1, health: health({ jira: 'ok' }, 'github') });
    assert.equal(boardSource(store.state.health, store.state.filterSource), 'jira');
    assert.deepEqual(store.state.filterStatuses, []);
  });

  it('clears them when a fresh snapshot moves the source too', () => {
    trackers();
    const store = new Store();
    store.patch({ loaded: true, health: health({ jira: 'ok', github: 'ok' }, 'github'), filterSource: 'github', filterStatuses: ['open'] });
    store.applySnapshot(snapshot(store, health({ jira: 'ok' }, 'github')));
    assert.deepEqual(store.state.filterStatuses, []);
  });

  it('keeps the space’s saved statuses through a snapshot', () => {
    trackers();
    const store = new Store();
    const spaces = [{ id: 'main', name: 'Default', style: null, sort: 0, hire: { filterSource: 'github' as const, filterStatuses: ['open'] } }];
    store.applySnapshot({ ...snapshot(store, health({ jira: 'ok', github: 'ok' }, 'github')), spaces });
    assert.deepEqual(store.state.filterStatuses, ['open']);
    store.applySnapshot({ ...snapshot(store, health({ jira: 'ok', github: 'ok' }, 'jira')), spaces });
    assert.deepEqual(store.state.filterStatuses, ['open']);
  });

  it('keeps them when an update leaves the source where it was', () => {
    trackers();
    const store = new Store();
    store.patch({ loaded: true, health: health({ jira: 'ok', github: 'ok' }, 'jira'), filterStatuses: ['to do'] });
    store.apply({ type: 'health', seq: 1, health: health({ jira: 'ok', github: 'error' }, 'jira') });
    assert.deepEqual(store.state.filterStatuses, ['to do']);
  });

  it('asks nothing new when an update leaves the source where it was', async () => {
    const { asked } = trackers();
    const store = new Store();
    store.patch({ health: health({ jira: 'ok', github: 'ok' }, 'jira'), ticketSearch: 'login' });
    await new Promise((r) => setTimeout(r, searched));
    store.apply({ type: 'health', seq: 1, health: health({ jira: 'ok', github: 'error' }, 'jira') });
    await new Promise((r) => setTimeout(r, searched));
    assert.deepEqual(asked, ['jira']);
  });
});

describe('tracker search', () => {
  const ticket = (key: string): Ticket => ({
    key, source: 'jira', summary: key, description: null, type: null, status: null, phase: null, points: null,
    url: null, assignees: [], assignedToMe: false, repo: null, fetchedAt: '',
  });
  const query = (text: string, unassigned = false): TicketQuery => ({ text, mine: false, unassigned });
  const settle = (ms: number) => new Promise((r) => setTimeout(r, ms));

  it('sends words of two letters or more, the Assignment boxes, and the picked source', () => {
    const both = health({ jira: 'ok', github: 'ok' });
    assert.deepEqual(
      trackerQuery({ ticketSearch: ' MP-732 ', filterMine: true, filterUnassigned: false, filterSource: null, health: both }),
      { text: 'MP-732', mine: true, unassigned: false, source: 'jira' },
    );
    assert.deepEqual(
      trackerQuery({ ticketSearch: 'm', filterMine: false, filterUnassigned: true, filterSource: 'github', health: both }),
      { text: '', mine: false, unassigned: true, source: 'github' },
      'only the picked source is searched',
    );
    assert.deepEqual(
      trackerQuery({ ticketSearch: 'login', filterMine: false, filterUnassigned: false, filterSource: null, health: health({}) }),
      { text: 'login', mine: false, unassigned: false },
    );
  });

  it('asks for nothing with no source, even for a typed word or Unassigned', () => {
    assert.deepEqual(
      trackerQuery({ ticketSearch: 'login', filterMine: false, filterUnassigned: true, filterSource: 'none', health: health({ jira: 'ok' }) }),
      { text: '', mine: false, unassigned: false },
    );
  });

  it('waits for typing to pause, then asks once with what was typed last', async () => {
    const asked: TicketQuery[] = [];
    const applied: TrackerFound[] = [];
    const search = trackerSearch(async (q) => (asked.push(q), { tickets: [ticket('MP-732')], errors: [] }), (f) => applied.push(f), 10);
    search(query('M'), NOTHING_FOUND);
    search(query('MP'), NOTHING_FOUND);
    search(query('MP-7'), NOTHING_FOUND);
    assert.equal(asked.length, 0, 'nothing is asked while typing');
    assert.ok(applied.every((f) => f.busy));
    await settle(30);
    assert.deepEqual(asked, [query('MP-7')]);
    assert.deepEqual(applied.at(-1), { text: 'MP-7', tickets: [ticket('MP-732')], busy: false, errors: [] });
  });

  it('ignores an earlier answer that arrives after a newer one', async () => {
    const answers: Array<(tickets: Ticket[]) => void> = [];
    const applied: TrackerFound[] = [];
    const search = trackerSearch(
      () => new Promise((resolve) => answers.push((tickets) => resolve({ tickets, errors: [] }))),
      (f) => applied.push(f),
      0,
    );
    search(query('old'), NOTHING_FOUND);
    await settle(5);
    search(query('new'), NOTHING_FOUND);
    await settle(5);
    answers[1]!([ticket('NEW-1')]);
    await settle(1);
    answers[0]!([ticket('OLD-1')]);
    await settle(1);
    assert.deepEqual(applied.at(-1), { text: 'new', tickets: [ticket('NEW-1')], busy: false, errors: [] });
  });

  it('asks nothing, and forgets what was found, with no words and Unassigned not ticked', async () => {
    let asked = 0;
    const applied: TrackerFound[] = [];
    const search = trackerSearch(async () => (asked++, { tickets: [], errors: [] }), (f) => applied.push(f), 0);
    search(query(''), { text: 'x', tickets: [ticket('A-1')], busy: false, errors: [] });
    await settle(5);
    assert.equal(asked, 0);
    assert.deepEqual(applied, [NOTHING_FOUND]);
  });

  it('says why a search failed', async () => {
    const applied: TrackerFound[] = [];
    const search = trackerSearch(async () => Promise.reject(new Error('offline')), (f) => applied.push(f), 0);
    search(query('', true), NOTHING_FOUND);
    await settle(5);
    assert.deepEqual(applied.at(-1), { text: '', tickets: [], busy: false, errors: ['offline'] });
  });
});

describe('view mode', () => {
  it('comes back as it was saved', () => {
    const storage = memory();
    saveView('cards', storage);
    assert.equal(loadView(storage), 'cards');
    saveView('classic', storage);
    assert.equal(loadView(storage), 'classic');
    saveView('office', storage);
    assert.equal(loadView(storage), 'office');
  });

  it('is the office when nothing, or something unknown, was saved', () => {
    assert.equal(loadView(memory()), 'office');
    const storage = memory();
    storage.setItem('agent-office.view', 'hologram');
    assert.equal(loadView(storage), 'office');
    assert.equal(loadView(), 'office');
  });
});

describe('Classic style', () => {
  it('comes back as it was saved, apart from the view', () => {
    const storage = memory();
    saveClassicStyle('dark', storage);
    saveView('cards', storage);
    assert.equal(loadClassicStyle(storage), 'dark');
    assert.equal(loadView(storage), 'cards');
    saveClassicStyle('light', storage);
    assert.equal(loadClassicStyle(storage), 'light');
    saveClassicStyle('standard', storage);
    assert.equal(loadClassicStyle(storage), 'standard');
  });

  it('comes back as Dark or Light, as the Mac is set now, where the old IDE style was saved', () => {
    const storage = memory();
    storage.setItem('agent-office.classic', 'ide');
    assert.equal(loadClassicStyle(storage, () => true), 'dark');
    assert.equal(loadClassicStyle(storage, () => false), 'light');
  });

  it('is Standard when nothing, or something unknown, was saved', () => {
    assert.equal(loadClassicStyle(memory()), 'standard');
    const storage = memory();
    storage.setItem('agent-office.classic', 'terminal');
    assert.equal(loadClassicStyle(storage), 'standard');
    assert.equal(loadClassicStyle(), 'standard');
  });
});

describe('view turn', () => {
  it('comes back as it was saved, after any number of turns either way', () => {
    const storage = memory();
    for (const [turned, saved] of [[1, 1], [3, 3], [4, 0], [-1, 3], [-6, 2]] as const) {
      saveTurn(turned, storage);
      assert.equal(loadTurn(storage), saved, `turned ${turned}`);
    }
  });

  it('is the first corner when nothing, or something unknown, was saved', () => {
    const storage = memory();
    assert.equal(loadTurn(storage), 0);
    for (const bad of ['4', '-1', '1.5', 'left', '']) {
      storage.setItem('agent-office.turn', bad);
      assert.equal(loadTurn(storage), 0, `saved ${JSON.stringify(bad)}`);
    }
  });
});

describe('room style', () => {
  it('comes back as it was saved, apart from the view', () => {
    const storage = memory();
    saveRoom('garage', storage);
    saveView('cards', storage);
    assert.equal(loadRoom(storage), 'garage');
    assert.equal(loadView(storage), 'cards');
    saveRoom('scranton', storage);
    assert.equal(loadRoom(storage), 'scranton');
    saveRoom('imperial', storage);
    assert.equal(loadRoom(storage), 'imperial');
    saveRoom('cyberpunk', storage);
    assert.equal(loadRoom(storage), 'cyberpunk');
  });

  it('carries over a room saved as the view before rooms moved to Settings', () => {
    const storage = memory();
    storage.setItem('agent-office.view', 'future');
    assert.equal(loadRoom(storage), 'future');
    assert.equal(loadView(storage), 'office');
    // Once it has been saved as the room, switching the view no longer loses it.
    saveRoom(loadRoom(storage), storage);
    saveView('cards', storage);
    assert.equal(loadRoom(storage), 'future');
  });

  it('keeps a generated office as user:<id>, and nothing that is not one', () => {
    const storage = memory();
    saveRoom('user:below-deck', storage);
    assert.equal(loadRoom(storage), 'user:below-deck');
    for (const bad of ['user:', 'user:A', 'user:ab', 'user:-x-y', 'user:a b c', 'user:../../etc/passwd', 'user:' + 'a'.repeat(65)]) {
      storage.setItem('agent-office.room', bad);
      assert.equal(loadRoom(storage), 'office', bad);
    }
  });

  it('is Retro when nothing, or something unknown, was saved', () => {
    assert.equal(loadRoom(memory()), 'office');
    const storage = memory();
    storage.setItem('agent-office.room', 'castle');
    assert.equal(loadRoom(storage), 'office');
    assert.equal(loadRoom(), 'office');
  });
});

describe('generated offices in the store', () => {
  const summary = (id: string) => ({ id, name: id, description: '', tags: [], base: 'garage', source: { kind: 'generated' }, createdAt: '', updatedAt: '', hasThumbnail: false, listingId: null }) as never;

  it('takes the list from the offices.updated event', () => {
    const store = new Store();
    assert.equal(store.state.officesLoaded, false);
    store.apply({ type: 'offices.updated', seq: 1, offices: [summary('below-deck')], generations: [] });
    assert.deepEqual(store.state.offices.map((o) => o.id), ['below-deck']);
    assert.equal(store.state.officesLoaded, true);
  });

  it('keeps a chosen office while it is listed and goes back to the office once it is not', () => {
    const store = new Store();
    store.patch({ room: 'user:below-deck' });
    store.apply({ type: 'offices.updated', seq: 1, offices: [summary('below-deck')], generations: [] });
    assert.equal(store.state.room, 'user:below-deck');
    store.apply({ type: 'offices.updated', seq: 2, offices: [], generations: [] });
    assert.equal(store.state.room, 'office');
  });

  it('leaves a built-in room alone', () => {
    const store = new Store();
    store.patch({ room: 'garage' });
    store.apply({ type: 'offices.updated', seq: 1, offices: [], generations: [] });
    assert.equal(store.state.room, 'garage');
  });

  it('draws a generated office in its base room where only built-ins are known', () => {
    assert.equal(baseRoom('user:below-deck', [{ id: 'below-deck', base: 'garage' }]), 'garage');
    assert.equal(baseRoom('user:unlisted'), 'office');
    assert.equal(baseRoom('future'), 'future');
  });
});

describe('an error with no worker panel open', () => {
  it('shows as a toast every time it happens', () => {
    const store = new Store();
    const toasts: Toast[] = [];
    store.onToast((t) => toasts.push(t));
    store.patch({ lastError: 'Codex is not logged in.' });
    store.patch({ lastError: 'Codex is not logged in.' });
    assert.deepEqual(toasts.map((t) => [t.kind, t.text]), [['error', 'Codex is not logged in.'], ['error', 'Codex is not logged in.']]);
  });

  it('stays in the panel when a worker is open', () => {
    const store = new Store();
    const toasts: Toast[] = [];
    store.onToast((t) => toasts.push(t));
    store.patch({ selectedAgentId: 'a-1', lastError: 'Something broke.' });
    assert.deepEqual(toasts, []);
  });
});

describe('side panels follow the worker they were opened for', () => {
  function office(): Store {
    const store = new Store();
    store.patch({ agents: [{ id: 'a', deskIndex: 0 }, { id: 'b', deskIndex: 1 }] as Agent[] });
    return store;
  }

  it('closes Preview on the next worker and opens it again back on the first', () => {
    const store = office();
    store.selectAgent('a');
    store.patch({ previewOpen: true });
    store.selectAgent('b');
    assert.equal(store.state.previewOpen, false);
    store.selectAgent('a');
    assert.equal(store.state.previewOpen, true);
  });

  it('brings back Changes or Files, whichever the worker had', () => {
    const store = office();
    store.selectAgent('a');
    store.patch({ diffOpen: true, diffMode: 'files' });
    store.selectAgent('b');
    assert.equal(store.state.diffOpen, false);
    store.patch({ diffOpen: true, diffMode: 'changes' });
    store.selectAgent('a');
    assert.deepEqual([store.state.diffOpen, store.state.diffMode, store.state.previewOpen], [true, 'files', false]);
    store.selectAgent('b');
    assert.deepEqual([store.state.diffOpen, store.state.diffMode], [true, 'changes']);
  });

  it('brings back the terminal on the worker it was opened for, in place of a diff or Preview', () => {
    const store = office();
    store.selectAgent('a');
    store.patch({ terminalOpen: true });
    store.selectAgent('b');
    assert.equal(store.state.terminalOpen, false);
    store.patch({ previewOpen: true });
    store.selectAgent('a');
    assert.deepEqual([store.state.terminalOpen, store.state.previewOpen, store.state.diffOpen], [true, false, false]);
    store.selectAgent('b');
    assert.deepEqual([store.state.terminalOpen, store.state.previewOpen], [false, true]);
  });

  it('keeps a worker’s panel when they are closed and opened again', () => {
    const store = office();
    store.selectAgent('a');
    store.patch({ previewOpen: true });
    store.selectAgent(null);
    assert.equal(store.state.previewOpen, false);
    store.selectAgent('a');
    assert.equal(store.state.previewOpen, true);
  });

  it('forgets the panel of a worker who leaves', () => {
    const store = office();
    store.selectAgent('a');
    store.patch({ previewOpen: true });
    store.apply({ type: 'agent.removed', agentId: 'a' } as never);
    assert.equal(store.state.previewOpen, false);
    store.patch({ agents: [{ id: 'a', deskIndex: 0 }] as Agent[] });
    store.selectAgent('a');
    assert.equal(store.state.previewOpen, false);
  });
});

describe('ended workers', () => {
  it('moves an ended worker out of the active list even if the removal event was missed', () => {
    const store = new Store();
    const agent = {
      id: 'a-1',
      name: 'Ada',
      status: 'done',
    } as never;
    store.patch({ agents: [agent], previous: [] });

    store.apply({ type: 'agent.ended', agent } as never);

    assert.equal(store.state.agents.some((a) => a.id === 'a-1'), false);
    assert.equal(store.state.previous.some((a) => a.id === 'a-1'), true);
  });
});

describe('a thought', () => {
  it('redraws only when it says something new, and counts as a sign of life either way', () => {
    const store = new Store();
    store.patch({ agents: [{ id: 'a-1', name: 'Ada', status: 'working' } as never] });
    let redraws = 0;
    store.subscribe(() => redraws++);

    store.apply({ type: 'agent.thought', seq: 1, agentId: 'a-1', text: null });
    assert.equal(redraws, 0);
    assert.ok(store.state.heardAt.get('a-1'));

    store.apply({ type: 'agent.thought', seq: 2, agentId: 'a-1', text: 'Reading the retry path' });
    store.apply({ type: 'agent.thought', seq: 3, agentId: 'a-1', text: 'Reading the retry path' });
    assert.equal(redraws, 1);
    assert.equal(store.state.agents[0]?.thought, 'Reading the retry path');
  });
});

describe('memory activity', () => {
  it('goes to the memory listeners without redrawing anything that watches the agents', () => {
    const store = new Store();
    const agent = { id: 'a-1', name: 'Ada', status: 'working' } as never;
    store.patch({ agents: [agent] });
    const heard: string[] = [];
    let redraws = 0;
    store.onMemory((agentId, memory) => heard.push(`${agentId}:${memory}`));
    store.subscribe(() => redraws++);

    store.apply({ type: 'agent.memory', seq: 1, agentId: 'a-1', memory: 'reading' });
    store.apply({ type: 'agent.memory', seq: 2, agentId: 'a-1', memory: 'idle' });

    assert.deepEqual(heard, ['a-1:reading', 'a-1:idle']);
    assert.equal(redraws, 0);
    assert.equal(store.state.agents[0], agent);
  });

  it("opens Settings on its Memory tab on a repo, over Hire and Workers and in place of Ideas and Messages", () => {
    const store = new Store();
    store.patch({ workersOpen: true, ticketPanelOpen: true, ideasOpen: true, messagesOpen: true, selectedAgentId: 'a-1' });
    store.openMemory('/code/app');
    assert.equal(store.state.settingsOpen, true);
    assert.equal(store.state.memoryOpen, true);
    assert.equal(store.state.messagesOpen, false);
    assert.equal(store.state.memoryRepo, '/code/app');
    assert.equal(store.state.workersOpen, true);
    assert.equal(store.state.ticketPanelOpen, true);
    assert.equal(store.state.ideasOpen, false);
    assert.equal(store.state.selectedAgentId, 'a-1', 'the worker stays open beside it');
  });

  it('opens the Memory tab on one lesson, and on the same one again', () => {
    const store = new Store();
    store.openMemory('/code/app', 7);
    const first = store.state.memoryFocus;
    assert.deepEqual(first, { id: 7 });
    store.openMemory('/code/app', 7);
    assert.notEqual(store.state.memoryFocus, first, 'a new ask, so the tab scrolls to it again');
    store.openMemory('/code/app');
    assert.equal(store.state.memoryFocus, null);
  });

  it("passes on a worker's usage changing, until told to stop", () => {
    const store = new Store();
    const heard: string[] = [];
    const stop = store.onWorkerUsage((id) => heard.push(id));
    store.apply({ type: 'worker.usage.changed', seq: 1, workerId: 'a-1' });
    stop();
    store.apply({ type: 'worker.usage.changed', seq: 2, workerId: 'a-2' });
    assert.deepEqual(heard, ['a-1']);
  });
});

describe('a turn that ends in an error', () => {
  it('drops what it streamed, so the chat shows only the error box', () => {
    const store = new Store();
    store.patch({ agents: [{ id: 'a-1', status: 'working' }, { id: 'a-2', status: 'working' }] as Agent[] });
    store.apply({ type: 'agent.message.delta', seq: 1, agentId: 'a-1', text: 'Error: socket hang up' });
    store.apply({ type: 'agent.message.delta', seq: 2, agentId: 'a-2', text: 'Still going' });

    store.apply({ type: 'agent.status', seq: 3, agentId: 'a-2', status: 'idle', lastError: null });
    assert.equal(store.state.streaming.get('a-2'), 'Still going');

    store.apply({ type: 'agent.status', seq: 4, agentId: 'a-1', status: 'error', lastError: 'Error: socket hang up', errorType: 'connection', errorAction: 'retry' });
    assert.equal(store.state.streaming.has('a-1'), false);
    assert.equal(store.state.streaming.get('a-2'), 'Still going');
  });
});

describe('errors the user sees', () => {
  it('counts a failed action and a server error toast by code, and leaves the text on screen only', () => {
    const store = new Store();
    const codes: string[] = [];
    const toasts: Toast[] = [];
    store.onErrorShown((code) => codes.push(code));
    store.onToast((t) => toasts.push(t));

    store.fail('hire', new Error('Every desk is taken.'));
    assert.equal(store.state.lastError, 'Every desk is taken.');
    store.apply({ type: 'toast', seq: 1, toast: { id: 't1', text: 'Ada hit an error: rate limit', kind: 'error', agentId: 'a-1', code: 'worker' } });
    store.apply({ type: 'toast', seq: 2, toast: { id: 't2', text: 'Done', kind: 'done', agentId: null } });

    assert.deepEqual(codes, ['hire', 'worker']);
    assert.deepEqual(toasts.map((t) => t.text), ['Every desk is taken.', 'Ada hit an error: rate limit', 'Done']);
  });
});

describe('spaces', () => {
  const pam = { id: 'pam', builtInPam: true, deskIndex: -1, spaceId: 'main', status: 'idle' } as Agent;
  const ada = { id: 'a-ada', builtInPam: false, deskIndex: 0, spaceId: 'main', status: 'working' } as Agent;
  const bo = { id: 'a-bo', builtInPam: false, deskIndex: 0, spaceId: 's-billing', status: 'needs_you' } as Agent;
  // Reviewing Bo, though its own record still says Main: it shows with Bo.
  const lu = { id: 'r-lu', builtInPam: false, deskIndex: -1, spaceId: 'main', reviewingId: 'a-bo', status: 'reviewing' } as Agent;
  const spaces = [
    { id: 'main', name: 'Main', style: 'office', sort: 0 },
    { id: 's-billing', name: 'Billing', style: 'future', sort: 1 },
  ];
  const office = (patch: Partial<Store['state']> = {}): Store => {
    const store = new Store();
    store.patch({ agents: [pam, ada, bo, lu], spaces, currentSpaceId: 'main', room: 'office', ...patch });
    return store;
  };

  it("shows a space's workers with Pam, and a reviewer with the worker it reviews", () => {
    assert.deepEqual(agentsInSpace([pam, ada, bo, lu], 'main').map((a) => a.id), ['pam', 'a-ada']);
    assert.deepEqual(agentsInSpace([pam, ada, bo, lu], 's-billing').map((a) => a.id), ['pam', 'a-bo', 'r-lu']);
  });

  it('shows a helper with its lead, wherever its own record says it is', () => {
    const hal = { id: 'h-hal', builtInPam: false, deskIndex: -1, spaceId: 'main', helpingId: 'a-bo', status: 'working' } as Agent;
    assert.deepEqual(agentsInSpace([pam, ada, bo, hal], 'main').map((a) => a.id), ['pam', 'a-ada']);
    assert.deepEqual(agentsInSpace([pam, ada, bo, hal], 's-billing').map((a) => a.id), ['pam', 'a-bo', 'h-hal']);
  });

  it('is full with a worker at every desk, busy or not; Pam and reviewers hold none', () => {
    const crew = Array.from({ length: 16 }, (_, i) => ({ ...ada, id: `a-${i}`, deskIndex: i, status: 'idle' }) as Agent);
    assert.equal(spaceFull([pam, lu, ...crew], 'main', 16), true);
    assert.equal(spaceFull([pam, lu, ...crew.slice(1)], 'main', 16), false);
    assert.equal(spaceFull(crew, 's-billing', 16), false);
    const store = office({ agents: [pam, ...crew] });
    assert.equal(store.isSpaceFull(), true);
    assert.equal(store.isSpaceFull('s-billing'), false);
  });

  it('draws a space in its own style, or in the saved room when it has none this build knows', () => {
    assert.equal(roomOf({ style: 'future' }, 'office'), 'future');
    assert.equal(roomOf({ style: 'user:below-deck' }, 'office'), 'user:below-deck');
    assert.equal(roomOf({ style: null }, 'garage'), 'garage');
    assert.equal(roomOf({ style: 'disco' }, 'garage'), 'garage');
    assert.equal(roomOf(undefined, 'mono'), 'mono');
  });

  it('switches the crew and the room in one update, and closes a chat from the space left', () => {
    const store = office({ selectedAgentId: 'a-ada' });
    const updates: Array<[string, string, string | null]> = [];
    store.subscribe((s) => updates.push([s.currentSpaceId, s.room, s.selectedAgentId]));
    store.switchSpace('s-billing');
    assert.deepEqual(updates, [['s-billing', 'future', null]]);
    assert.deepEqual(store.spaceAgents().map((a) => a.id), ['pam', 'a-bo', 'r-lu']);
    store.selectAgent('pam');
    store.switchSpace('main');
    assert.equal(store.state.selectedAgentId, 'a-ada');
    assert.equal(store.state.room, 'office');
  });

  it('opens a worker from anywhere in its own space', () => {
    const store = office();
    store.selectAgent('r-lu');
    assert.deepEqual([store.state.currentSpaceId, store.state.room, store.state.selectedAgentId], ['s-billing', 'future', 'r-lu']);
    store.selectAgent('pam');
    assert.equal(store.state.currentSpaceId, 's-billing');
  });

  it('steps to the next and previous space, round the ends, and not with one space', () => {
    const store = office();
    assert.equal(store.stepSpace(1), true);
    assert.equal(store.state.currentSpaceId, 's-billing');
    store.stepSpace(1);
    assert.equal(store.state.currentSpaceId, 'main');
    store.stepSpace(-1);
    assert.equal(store.state.currentSpaceId, 's-billing');
    store.patch({ spaces: spaces.slice(0, 1), currentSpaceId: 'main' });
    assert.equal(store.stepSpace(1), false);
  });

  it('counts a switch by how it came about, only when the space changes, and never one with no via', () => {
    const store = office();
    const vias: string[] = [];
    store.onSpaceSwitched((via) => vias.push(via));
    store.switchSpace('s-billing', 'menu');
    store.switchSpace('s-billing', 'menu');
    store.switchSpace('s-gone', 'shortcut');
    store.stepSpace(1);
    store.switchSpace('s-billing');
    store.selectAgent('a-ada', 'toast');
    store.selectAgent('a-ada', 'toast');
    store.selectAgent('a-bo');
    store.selectAgent('pam');
    store.switchSpace('main', 'toast');
    assert.deepEqual(vias, ['menu', 'shortcut', 'toast', 'worker', 'toast']);
  });

  it('sets the style of the space on screen only', () => {
    const store = office({ currentSpaceId: 's-billing', room: 'future' });
    store.pickRoom('garage');
    assert.equal(store.state.room, 'garage');
    assert.deepEqual(store.state.spaces.map((s) => s.style), ['office', 'garage']);
  });

  it('goes to the first space when the one on screen is deleted', () => {
    const store = office({ currentSpaceId: 's-billing', room: 'future' });
    store.apply({ type: 'spaces.updated', seq: 1, spaces: spaces.slice(0, 1) });
    assert.deepEqual([store.state.currentSpaceId, store.state.room], ['main', 'office']);
  });

  it('keeps the space on screen across a snapshot, in its style, while the office still has it', () => {
    const store = office({ currentSpaceId: 's-billing', room: 'future' });
    const snap = (list: typeof spaces) => ({ ...store.state, agents: [pam, ada, bo], previous: [], spaces: list }) as unknown as Snapshot;
    store.applySnapshot(snap(spaces));
    assert.deepEqual([store.state.currentSpaceId, store.state.room], ['s-billing', 'future']);
    store.applySnapshot(snap([{ ...spaces[0]!, style: 'garage' }]));
    assert.deepEqual([store.state.currentSpaceId, store.state.room], ['main', 'garage']);
  });

  it('is kept in this browser, Main until another was on screen', () => {
    const storage = memory();
    assert.equal(loadSpace(storage), 'main');
    saveSpace('s-billing', storage);
    assert.equal(loadSpace(storage), 's-billing');
  });

  it("reopens a worker's chat, and the panel it had, when its space is switched back to", () => {
    const store = office();
    store.selectAgent('a-ada');
    store.patch({ diffOpen: true, diffMode: 'changes' });
    store.switchSpace('s-billing');
    assert.equal(store.state.selectedAgentId, null);
    store.switchSpace('main');
    assert.equal(store.state.selectedAgentId, 'a-ada');
    assert.equal(store.state.diffOpen, true);
  });

  it("reopens Pam's chat when a space is switched back to, though another chat was open elsewhere", () => {
    const store = office();
    store.selectAgent('pam');
    store.switchSpace('s-billing');
    store.selectAgent('a-bo');
    store.switchSpace('main');
    assert.equal(store.state.selectedAgentId, 'pam');
    store.switchSpace('s-billing');
    assert.equal(store.state.selectedAgentId, 'a-bo');
  });

  it('does not reopen a chat whose worker was fired or moved to another space', () => {
    const store = office();
    store.selectAgent('a-ada');
    store.switchSpace('s-billing');
    store.patch({ agents: [pam, bo, lu] });
    store.switchSpace('main');
    assert.equal(store.state.selectedAgentId, null);

    store.patch({ agents: [pam, ada, bo, lu] });
    store.selectAgent('a-ada');
    store.switchSpace('s-billing');
    store.patch({ agents: [pam, { ...ada, spaceId: 's-billing' }, bo, lu] });
    store.switchSpace('main');
    assert.equal(store.state.selectedAgentId, null);
  });

  it('switches as it did to a space not visited before', () => {
    const store = office();
    store.selectAgent('pam');
    store.switchSpace('s-billing');
    assert.equal(store.state.selectedAgentId, 'pam');
  });

  it('restores a closed chat view, though Pam was opened in the other space', () => {
    const store = office();
    store.switchSpace('s-billing');
    store.selectAgent('pam');
    store.switchSpace('main');
    assert.equal(store.state.selectedAgentId, null);
  });

  it('reopens a chat already in Previous, unless it was moved since', () => {
    const old = { ...ada, id: 'a-old' } as Agent;
    const store = office({ agents: [pam, bo], previous: [old] });
    store.selectAgent('a-old');
    store.switchSpace('s-billing');
    store.selectAgent('a-bo');
    store.switchSpace('main');
    assert.equal(store.state.selectedAgentId, 'a-old');

    store.switchSpace('s-billing');
    store.patch({ previous: [{ ...old, spaceId: 's-billing' }] });
    store.switchSpace('main');
    assert.equal(store.state.selectedAgentId, null);
  });

  it("does not carry the other chat's History, approvals or Fire confirmation back", () => {
    const store = office();
    store.selectAgent('a-ada');
    store.switchSpace('s-billing');
    store.selectAgent('a-bo');
    store.patch({ showHistory: true, showApprovals: true, confirmFire: true });
    store.switchSpace('main');
    assert.deepEqual(
      [store.state.selectedAgentId, store.state.showHistory, store.state.showApprovals, store.state.confirmFire],
      ['a-ada', false, false, false],
    );
  });
});
