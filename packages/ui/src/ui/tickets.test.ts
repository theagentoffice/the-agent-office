import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CLAUDE_MODEL_MENU, fitsAssignment, type Agent, type Health, type RunnerChoice, type RunnerDefaults, type SourceStatus, type SpaceHire, type Ticket } from '@shared';
import { boardEmpty, cardInputs, cardSetup, filterBoard, fitsRepo, fitsStatus, foundFor, hiddenMatchHint, sourceSummary, spaceSetup, ticketRepoKey, withFound } from './tickets.js';

describe('hire panel source summary', () => {
  for (const status of ['disabled', 'unconfigured', 'connecting', 'error'] satisfies SourceStatus[]) {
    it(`shows connected Jira and GitHub without ${status} Linear`, () => {
      const now = new Date().toISOString();
      const health = {
        factory: 'disabled',
        factoryError: null,
        factoryLastPoll: null,
        tracker: { id: 'jira', status: 'ok', error: null, lastPoll: now },
        trackers: {
          jira: { id: 'jira', status: 'ok', error: null, lastPoll: now },
          linear: { id: 'linear', status, error: null, lastPoll: null },
          github: { id: 'github', status: 'ok', error: null, lastPoll: now },
        },
      } as Health;

      assert.equal(sourceSummary(health), 'Jira polled just now · GitHub polled just now');
    });
  }
});

describe('hire panel tracker results', () => {
  const ticket = (key: string, assignees: string[] = [], assignedToMe: boolean | null = null, summary = key): Ticket => ({
    key, source: 'jira', summary, description: null, type: null, status: null, phase: null, points: null,
    url: null, assignees, assignedToMe, repo: null, fetchedAt: '',
  });

  it('adds what the trackers found after the board, once each', () => {
    const merged = withFound([ticket('jira:MP-1', ['The user'], true, 'board copy')], [ticket('jira:MP-1', ['The user'], true, 'found copy'), ticket('jira:MP-732')]);
    assert.deepEqual(merged.map((t) => [t.key, t.summary]), [['jira:MP-1', 'board copy'], ['jira:MP-732', 'jira:MP-732']]);
  });

  it('trusts the trackers\' match only for the words they were asked about', () => {
    const found = { text: 'login', tickets: [ticket('jira:MP-9')], busy: false, errors: [] };
    assert.deepEqual([...foundFor(found, 'login')], ['jira:MP-9']);
    assert.deepEqual([...foundFor(found, 'logout')], []);
    assert.deepEqual([...foundFor({ ...found, text: '' }, '')], []);
  });

  it('says the Assignment box hides a ticket that matched the search', () => {
    assert.equal(hiddenMatchHint([ticket('jira:MP-732')]), '1 matching ticket is hidden by the Assignment ticked under Filter. Untick it to see it.');
    assert.equal(
      hiddenMatchHint([ticket('a', ['Ada'], false), ticket('b', ['Bo'], false)]),
      '2 matching tickets are hidden by the Assignment ticked under Filter. Untick it to see them.',
    );
  });

  it('shows every ticket with no Assignment ticked, and narrows to what is ticked', () => {
    const mine = ticket('a', ['The user'], true);
    const theirs = ticket('b', ['Ada'], false);
    const unknown = ticket('c', ['Ada'], null);
    const nobody = ticket('d', [], false);
    const shown = (onlyMine: boolean, unassigned: boolean) =>
      [mine, theirs, unknown, nobody].filter((t) => fitsAssignment(t, { mine: onlyMine, unassigned })).map((t) => t.key);
    assert.deepEqual(shown(false, false), ['a', 'b', 'c', 'd']);
    assert.deepEqual(shown(false, true), ['d']);
    assert.deepEqual(shown(true, false), ['a', 'c']);
    assert.deepEqual(shown(true, true), ['a', 'c', 'd']);
  });

  it('shows every status with none ticked, and only the ticked ones otherwise', () => {
    const statuses = [{ status: 'Open' }, { status: 'In_Progress' }, { status: null }];
    const shown = (ticked: string[]) => statuses.filter((t) => fitsStatus(t, ticked)).map((t) => t.status);
    assert.deepEqual(shown([]), ['Open', 'In_Progress', null]);
    assert.deepEqual(shown(['open']), ['Open']);
    assert.deepEqual(shown(['open', 'in progress']), ['Open', 'In_Progress']);
  });

  it('shows every repo with none ticked, and only the ticked ones otherwise, whatever their case', () => {
    const tickets = [{ key: 'github:Acme/Web#12' }, { key: 'acme/api#3' }, { key: 'github:acme/web-old#4' }];
    const shown = (ticked: string[]) => tickets.filter((t) => fitsRepo(t, ticked)).map((t) => t.key);
    assert.deepEqual(shown([]), ['github:Acme/Web#12', 'acme/api#3', 'github:acme/web-old#4']);
    assert.deepEqual(shown(['acme/web']), ['github:Acme/Web#12']);
    assert.deepEqual(shown(['acme/web', 'acme/api']), ['github:Acme/Web#12', 'acme/api#3']);
  });
});

describe('what the space’s Filter lets through, for Hire and Home', () => {
  const health = {
    factory: 'disabled',
    tracker: { id: 'github', status: 'ok', error: null, lastPoll: null },
    trackers: {
      jira: { id: 'jira', status: 'ok', error: null, lastPoll: null },
      linear: { id: 'linear', status: 'unconfigured', error: null, lastPoll: null },
      github: { id: 'github', status: 'ok', error: null, lastPoll: null },
    },
  } as Health;
  const ticket = (key: string, more: Partial<Ticket> = {}): Ticket => ({
    key, source: key.startsWith('jira:') ? 'jira' : 'github', summary: key, description: null, type: null, status: 'Open', phase: null, points: null,
    url: null, assignees: [], assignedToMe: false, repo: null, fetchedAt: '', ...more,
  });
  const tickets = [
    ticket('acme/web#3'),
    ticket('acme/web#12', { assignees: ['Ada'] }),
    ticket('acme/api#7', { status: 'In_Progress' }),
    ticket('acme/web#9'),
    ticket('jira:MP-50'),
  ];
  const state = {
    health, tickets, agents: [{ ticketKey: 'acme/web#9' }] as Agent[],
    filterSource: null, filterMine: false, filterUnassigned: false, filterRepos: [], filterStatuses: [], ticketSort: 'newest',
  } satisfies Parameters<typeof filterBoard>[0];
  const keys = (s: Parameters<typeof filterBoard>[0]) => filterBoard(s, s.tickets).inStatus.map((t) => t.key);

  it('lists the picked source’s tickets newest first, leaving out ones with a worker', () => {
    assert.deepEqual(keys(state), ['acme/web#12', 'acme/api#7', 'acme/web#3']);
    assert.deepEqual(keys({ ...state, filterSource: 'jira' }), ['jira:MP-50']);
  });

  it('narrows by Assignment, Repo and Status', () => {
    assert.deepEqual(keys({ ...state, filterUnassigned: true }), ['acme/api#7', 'acme/web#3']);
    assert.deepEqual(keys({ ...state, filterRepos: ['acme/web'] }), ['acme/web#12', 'acme/web#3']);
    assert.deepEqual(keys({ ...state, filterStatuses: ['in progress'] }), ['acme/api#7']);
  });

  it('lists them in the space’s Sort order, after the Filter', () => {
    assert.deepEqual(keys({ ...state, ticketSort: 'oldest' }), ['acme/web#3', 'acme/api#7', 'acme/web#12']);
    assert.deepEqual(keys({ ...state, ticketSort: 'status' }), ['acme/api#7', 'acme/web#12', 'acme/web#3']);
  });

  it('says why nothing fits, in Hire’s words', () => {
    const empty = (s: Parameters<typeof filterBoard>[0]) => boardEmpty(s, filterBoard(s, s.tickets));
    assert.equal(empty(state), null);
    assert.equal(empty({ ...state, filterSource: 'none' }), 'No ticket source for this space.');
    assert.equal(empty({ ...state, filterMine: true }), 'No available ticket fits the Assignment ticked under Filter. Untick it to see everything.');
    assert.equal(empty({ ...state, filterStatuses: ['done'] }), 'No available ticket fits the Status ticked under Filter. Untick them to see everything.');
    assert.equal(empty({ ...state, agents: tickets.map((t) => ({ ticketKey: t.key })) as Agent[] }), 'Every ticket on the board already has a worker.');
  });
});

describe('what a hire card starts on', () => {
  const codexMenu = { models: [{ value: null, label: 'Default' }, { value: 'gpt-5.5', label: 'GPT-5.5' }], efforts: [{ value: 'high', label: 'High' }, { value: 'low', label: 'Low' }] };
  const state = (ready: RunnerChoice[]) => ({
    enabledRunners: ['claude', 'codex'] as RunnerChoice[],
    runner: 'claude' as RunnerChoice,
    workerDefaults: { permission: 'standard' as const, model: 'sonnet', effort: 'medium' },
    runnerDefaults: { claude: { model: 'sonnet', effort: 'medium' }, acp: { model: null, effort: null }, copilot: { model: null, effort: null }, codex: { model: null, effort: 'low' } } as RunnerDefaults,
    health: {
      modelMenu: CLAUDE_MODEL_MENU,
      runners: {
        claude: { status: ready.includes('claude') ? 'ok' : 'error', error: null, version: null },
        acp: { status: 'error', error: null, version: null },
        copilot: { status: 'error', error: null, version: null },
        codex: { status: ready.includes('codex') ? 'ok' : 'error', error: null, version: null, modelMenu: codexMenu },
      },
    } as unknown as Health,
  });

  it('start a hire on the agent saved in the space, on its defaults from Settings, with that agent’s menu', () => {
    const got = spaceSetup(state(['claude', 'codex']), { runner: 'codex' });
    assert.deepEqual(got, { runner: 'codex', menu: codexMenu, setup: { permission: 'standard', model: null, effort: 'low' } });
  });

  it('pay no mind to a model and effort an older office saved in the space (ASK-226)', () => {
    const old = { runner: 'claude', model: 'opus', effort: 'high' } as SpaceHire;
    assert.deepEqual(spaceSetup(state(['claude', 'codex']), old).setup, { permission: 'standard', model: 'sonnet', effort: 'medium' });
  });

  it('start a space with nothing saved on the defaults from Settings', () => {
    assert.deepEqual(spaceSetup(state(['claude', 'codex']), {}), { runner: 'claude', menu: CLAUDE_MODEL_MENU, setup: { permission: 'standard', model: 'sonnet', effort: 'medium' } });
  });

  it('fall back to the Settings agent and its defaults when the saved agent is not ready', () => {
    const got = spaceSetup(state(['claude']), { runner: 'codex' });
    assert.deepEqual(got.runner, 'claude');
    assert.deepEqual(got.setup, { permission: 'standard', model: 'sonnet', effort: 'medium' });
  });

  it('keep a card’s model and effort only for the agent they were picked on, and its permission on any (ASK-252)', () => {
    const picked = { runner: 'claude' as const, setup: { permission: 'ask' as const, model: 'haiku', effort: null } };
    const claude = spaceSetup(state(['claude', 'codex']), {});
    assert.deepEqual(cardSetup(picked, claude.runner, claude.setup), { permission: 'ask', model: 'haiku', effort: null });
    // Agent for new hires switched to Codex: its own model and effort, never Claude's Haiku.
    const codex = spaceSetup(state(['claude', 'codex']), { runner: 'codex' });
    assert.deepEqual(cardSetup(picked, codex.runner, codex.setup), { permission: 'ask', model: null, effort: 'low' });
    // Back on Claude, the pick is there again.
    assert.deepEqual(cardSetup(picked, claude.runner, claude.setup), picked.setup);
    assert.deepEqual(cardSetup(undefined, codex.runner, codex.setup), codex.setup);
  });
});

describe('when the ticket cards are drawn again', () => {
  // One office, so only the worker differs between two snapshots of it.
  const office = {
    filterMine: false, filterUnassigned: false, filterSource: null, filterStatuses: [], filterRepos: [], tickets: [], repos: [], queue: [],
    health: {}, limits: { maxConcurrentAgents: 1, deskCount: 6 }, workerDefaults: {}, autoApprove: false, personas: [], repoPersonas: [],
    currentSpaceId: 'main', spaces: [], runner: null, runnerDefaults: {}, enabledRunners: [],
  };
  const state = (status: Agent['status']) => ({
    ...office,
    agents: [{ id: 'ava', ticketKey: 'QA-1', builtInPam: false, status, deskIndex: 0, spaceId: 'main' }],
  }) as unknown as Parameters<typeof cardInputs>[0];
  const same = (a: unknown[], b: unknown[]) => a.length === b.length && a.every((v, i) => v === b[i]);

  it('is when a worker stops counting against the running-worker limit, on the same ticket', () => {
    assert.equal(same(cardInputs(state('working')), cardInputs(state('idle'))), false);
    assert.equal(same(cardInputs(state('needs_you')), cardInputs(state('idle'))), false);
  });

  it('is not when a busy worker only goes on being busy', () => {
    assert.equal(same(cardInputs(state('working')), cardInputs(state('needs_you'))), true);
  });

  it('is when the Sort changes', () => {
    const sorted = { ...state('idle'), ticketSort: 'title' } as Parameters<typeof cardInputs>[0];
    assert.equal(same(cardInputs(state('idle')), cardInputs(sorted)), false);
  });
});

describe('a ticket card’s repo pick', () => {
  it('stays in the space it was made in for a ticket with no repo of its own, whose pick is the space’s', () => {
    assert.notEqual(ticketRepoKey({ key: 'jira:ENG-4', repo: null }, 's-billing'), ticketRepoKey({ key: 'jira:ENG-4', repo: null }, 'main'));
  });

  it('follows the ticket across spaces when it has a repo of its own', () => {
    assert.equal(ticketRepoKey({ key: 'jira:ENG-4', repo: '/code/app' }, 's-billing'), ticketRepoKey({ key: 'jira:ENG-4', repo: '/code/app' }, 'main'));
  });
});
