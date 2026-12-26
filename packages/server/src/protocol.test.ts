import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CLAUDE_MODEL_MENU, OPUS_5_5, OPUS_NEWEST_HINT, RUNNER_CHOICES, SIGN_IN, TICKET_SORT_FIELDS, TICKET_SORTS, listedModel, newestFirst, reviewerPreset, sortTickets, sortWorkers, type Agent, type ModelMenu, type TicketSort, type WorkersSort } from './protocol.js';
import { signInHint } from './agents/runner.js';

describe('newest ticket first', () => {
  const keyed = (keys: string[]) => keys.map((key) => ({ key }));

  it('lists the highest ticket number first, comparing numbers rather than text', () => {
    assert.deepEqual(newestFirst(keyed(['jira:WO-9', 'jira:WO-100', 'jira:WO-10'])).map((t) => t.key), ['jira:WO-100', 'jira:WO-10', 'jira:WO-9']);
  });

  it('reads the number at the end of a GitHub key, and orders equal numbers by key', () => {
    assert.deepEqual(newestFirst(keyed(['github:acme/app#9', 'github:acme/app#12', 'jira:B-5', 'jira:A-5'])).map((t) => t.key), ['github:acme/app#12', 'github:acme/app#9', 'jira:A-5', 'jira:B-5']);
  });
});

describe('the Tickets order', () => {
  const ticket = (key: string, summary: string, status: string | null) => ({ key, summary, status });
  const board = [
    ticket('jira:A-3', 'bravo', 'To Do'),
    ticket('jira:A-10', 'Alpha', null),
    ticket('jira:A-1', 'alpha', 'done'),
    ticket('jira:A-7', 'Charlie', 'To Do'),
  ];
  const order = (sort: TicketSort) => sortTickets(board, sort).map((t) => t.key);

  it('lists newest first, or oldest first', () => {
    assert.deepEqual(order('newest'), ['jira:A-10', 'jira:A-7', 'jira:A-3', 'jira:A-1']);
    assert.deepEqual(order('oldest'), ['jira:A-1', 'jira:A-3', 'jira:A-7', 'jira:A-10']);
  });

  it('lists by title ignoring case, newest first among the same title', () => {
    assert.deepEqual(order('title'), ['jira:A-10', 'jira:A-1', 'jira:A-3', 'jira:A-7']);
  });

  it('lists by status, newest first within each, and tickets with no status last', () => {
    assert.deepEqual(order('status'), ['jira:A-1', 'jira:A-7', 'jira:A-3', 'jira:A-10']);
  });

  it('lists Z–A by title or status, still newest first among ties and with no status last', () => {
    assert.deepEqual(order('title-desc'), ['jira:A-7', 'jira:A-3', 'jira:A-10', 'jira:A-1']);
    assert.deepEqual(order('status-desc'), ['jira:A-7', 'jira:A-3', 'jira:A-1', 'jira:A-10']);
  });

  it('gives each field two directions, the default first', () => {
    for (const { id } of TICKET_SORT_FIELDS) assert.equal(TICKET_SORTS.filter((s) => s.field === id).length, 2, id);
    assert.equal(TICKET_SORTS[0]?.value, 'newest');
  });

  it('leaves the list it was given alone', () => {
    sortTickets(board, 'title');
    assert.equal(board[0]?.key, 'jira:A-3');
  });
});

describe('the Workers order', () => {
  const worker = (id: string, createdAt: string, patch: Partial<Pick<Agent, 'builtInPam' | 'status' | 'pendingPermission' | 'pendingQuestion'>> = {}) => ({
    id,
    createdAt,
    builtInPam: false,
    status: 'working' as Agent['status'],
    pendingPermission: null,
    pendingQuestion: null,
    ...patch,
  });
  const office = [
    worker('newer', '2026-11-03T00:00:00Z'),
    worker('pam', '2026-11-05T00:00:00Z', { builtInPam: true }),
    worker('older', '2026-11-01T00:00:00Z'),
    worker('waiting', '2026-11-04T00:00:00Z', { status: 'needs_you' }),
    worker('asking', '2026-11-02T00:00:00Z', { pendingQuestion: {} as Agent['pendingQuestion'] }),
  ];
  const order = (sort: WorkersSort) => sortWorkers(office, sort).map((w) => w.id);

  it('pins Pam first and lists the rest oldest hire first', () => {
    assert.deepEqual(order('oldest'), ['pam', 'older', 'asking', 'newer', 'waiting']);
  });

  it('lists the newest hire first, Pam still first', () => {
    assert.deepEqual(order('newest'), ['pam', 'waiting', 'newer', 'asking', 'older']);
  });

  it('puts those waiting on you, by status or a question, first, oldest first in each group', () => {
    assert.deepEqual(order('needs_you'), ['pam', 'asking', 'waiting', 'older', 'newer']);
  });

  it('leaves the list it was given alone', () => {
    sortWorkers(office, 'newest');
    assert.equal(office[0]!.id, 'newer');
  });
});

describe('the sign-in command to copy', () => {
  it('is the command the not-signed-in message tells the user to run, for every agent', () => {
    for (const id of RUNNER_CHOICES) assert.ok(signInHint(id).includes(`\`${SIGN_IN[id]}\``), id);
  });
});

describe('Opus 5.5 beside Opus 5.6 (ASK-386)', () => {
  const cursor: ModelMenu = {
    models: [{ value: 'claude-opus-5-6[effort=medium]', label: 'Claude Opus 5.6' }, { value: 'gpt-6.2', label: 'GPT-6.2' }],
    efforts: [],
  };

  it('offers both on Claude Code, and keeps each as saved', () => {
    assert.deepEqual(CLAUDE_MODEL_MENU.models.map((m) => m.value), ['fable', OPUS_5_5, 'opus', 'sonnet', 'haiku']);
    assert.equal(listedModel(OPUS_5_5, CLAUDE_MODEL_MENU), OPUS_5_5);
    assert.equal(listedModel('opus', CLAUDE_MODEL_MENU), 'opus');
  });

  it("says what Opus 5.6 keeps on business accounts, that Pro and Max plans are unchanged, and where to read more", () => {
    const hint = CLAUDE_MODEL_MENU.models.find((m) => m.value === 'opus')!.hint!;
    assert.equal(hint, OPUS_NEWEST_HINT);
    assert.match(hint, /On Claude API and business accounts, Anthropic keeps prompts and outputs for at least 30 days/);
    assert.match(hint, /unless your organization is eligible for zero data retention/);
    assert.match(hint, /Claude Free, Pro, Max and Ultra plans are unchanged/);
    assert.match(hint, /claude\.com\/changelog\/claude-opus-5-6-data-retention/);
    assert.equal(CLAUDE_MODEL_MENU.models.find((m) => m.value === OPUS_5_5)!.hint, 'Everyday complex tasks');
  });

  it("reads a saved Opus 5.5 on Cursor as Cursor's own Opus, and leaves Cursor's names alone", () => {
    assert.equal(listedModel(OPUS_5_5, cursor), 'claude-opus-5-6[effort=medium]');
    assert.equal(listedModel('gpt-6.2', cursor), 'gpt-6.2');
  });

  it('starts a Claude Code reviewer on Opus 5.5, and a Cursor one on Opus, before and after Cursor lists its models', () => {
    assert.equal(reviewerPreset('claude', null), OPUS_5_5);
    assert.equal(reviewerPreset('acp', null), 'opus');
    assert.equal(reviewerPreset('print', cursor), 'claude-opus-5-6[effort=medium]');
  });
});
