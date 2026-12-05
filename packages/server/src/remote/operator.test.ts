import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Agent, Ticket } from '../protocol.js';
import { HireError } from '../agents/manager.js';
import { hireWorker, matchTickets, messageWorker } from './operator.js';

function worker(name: string, patch: Partial<Agent> = {}): Agent {
  return { id: `a-${name.toLowerCase()}`, builtInPam: false, ticketKey: 'ASK-1', name, ...patch } as Agent;
}

function ticket(key: string, summary: string, patch: Partial<Ticket> = {}): Ticket {
  return {
    key,
    source: (key.split(':')[0] ?? 'github') as Ticket['source'],
    summary,
    description: null,
    type: null,
    status: 'Open',
    phase: null,
    points: null,
    url: null,
    assignees: [],
    assignedToMe: false,
    repo: null,
    fetchedAt: '2026-10-13T00:00:00Z',
    ...patch,
  };
}

function office() {
  const sent: Array<{ id: string; text: string }> = [];
  const ada = worker('Ada');
  const pam = worker('Pam', { id: 'pam', builtInPam: true });
  const access = {
    resolveWorker: (ref: string) => [pam, ada].find((a) => a.name.toLowerCase() === ref.toLowerCase()) ?? `No worker called ${ref}.`,
    sendMessage: async (id: string, text: string) => {
      sent.push({ id, text });
    },
  };
  return { access, sent };
}

describe('messageWorker', () => {
  it('sends as the user, trimmed', async () => {
    const { access, sent } = office();
    const result = await messageWorker(access as never, 'Ada', '  Go with option 2 ');
    assert.equal(result.ok, true);
    assert.deepEqual(sent, [{ id: 'a-ada', text: 'Go with option 2' }]);
    assert.deepEqual(await messageWorker(access as never, 'Ada', ' '), { ok: false, error: 'Say what to tell them.' });
  });

  it('reaches Pam too, but not a worker who is not here', async () => {
    const { access, sent } = office();
    assert.equal((await messageWorker(access as never, 'Pam', 'hi')).ok, true);
    assert.deepEqual(await messageWorker(access as never, 'Zed', 'hi'), { ok: false, error: 'No worker called Zed.' });
    assert.deepEqual(sent, [{ id: 'pam', text: 'hi' }]);
  });

  it('says why a message did not go', async () => {
    const { access } = office();
    access.sendMessage = async () => {
      throw new Error('Ada has left');
    };
    assert.deepEqual(await messageWorker(access as never, 'Ada', 'hi'), { ok: false, error: 'Ada has left' });
  });
});

describe('hireWorker', () => {
  it('hires, and counts a queued hire as done', async () => {
    const hired = await hireWorker({ hire: async () => worker('Grace', { ticketKey: 'jira:ENG-4' }) } as never, { ticketKey: 'jira:ENG-4' });
    assert.deepEqual(hired.ok && hired.text, 'Grace was hired for ENG-4.');
    const queued = await hireWorker({ hire: async () => { throw new HireError('Full.', 'queued'); } } as never, { ticketKey: 'jira:ENG-4' });
    assert.deepEqual(queued, { ok: true, text: 'ENG-4 is queued, and starts when a desk frees up.', worker: null });
    const failed = await hireWorker({ hire: async () => { throw new HireError('No such repo.'); } } as never, { task: 'x' });
    assert.deepEqual(failed, { ok: false, error: 'No such repo.' });
  });
});

describe('matchTickets', () => {
  const board = [
    ticket('github:acme/app#12', 'Login page crashes', { assignees: ['ari'], assignedToMe: true }),
    ticket('github:acme/app#13', 'Dark mode', { status: 'In progress' }),
    ticket('jira:ENG-4', 'Billing export'),
  ];

  it('narrows by tracker, text and assignment', () => {
    assert.deepEqual(matchTickets(board, { source: 'jira' }).map((t) => t.key), ['jira:ENG-4']);
    assert.deepEqual(matchTickets(board, { query: 'in progress' }).map((t) => t.key), ['github:acme/app#13']);
    assert.deepEqual(matchTickets(board, { query: 'ARI' }).map((t) => t.key), ['github:acme/app#12']);
    assert.deepEqual(matchTickets(board, { mine: true }).map((t) => t.key), ['github:acme/app#12']);
    assert.equal(matchTickets(board).length, 3);
  });
});
