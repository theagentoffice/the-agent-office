import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import type { Ticket, TicketQuery } from '../protocol.js';

const home = mkdtempSync(join(tmpdir(), 'agent-office-ticket-search-'));
process.env.AGENT_OFFICE_HOME = home;
delete process.env.AGENT_OFFICE_CONFIG;

const { EventBus } = await import('../bus.js');
const { DEFAULT_CONFIG } = await import('../config.js');
const { openDb, Repositories } = await import('../db/index.js');
const { buildServer } = await import('./server.js');
const { SESSION_HEADER } = await import('../session.js');

after(() => rmSync(home, { recursive: true, force: true }));

const ticket = (key: string): Ticket => ({
  key, source: 'jira', summary: key, description: null, type: null, status: 'Backlog', phase: null, points: null,
  url: null, assignees: [], assignedToMe: false, repo: null, fetchedAt: '',
});

async function searching(factoryStatus: 'ok' | 'unconfigured', off: string[] = []) {
  const asked: Array<{ source: string; query: TicketQuery }> = [];
  const searchable = (id: string, status: string) => ({
    source: { id, name: id, searchTickets: async (query: TicketQuery) => (asked.push({ source: id, query }), [ticket(`${id.toUpperCase()}-1`)]) },
    poller: { getHealth: () => ({ status }) },
    settings: { enabled: () => !off.includes(id) },
  });
  const jira = searchable('jira', 'ok');
  const factory = searchable('8090', factoryStatus);
  const token = 'test-token';
  const cfg = structuredClone(DEFAULT_CONFIG);
  cfg.port = 0;
  cfg.factory.enabled = !off.includes('8090');
  const app = await buildServer({
    cfg,
    repos: new Repositories(openDb(':memory:')),
    bus: new EventBus(),
    game: {} as never,
    agents: {} as never,
    pollers: [],
    factory: factory.source as never,
    factoryPoller: factory.poller as never,
    trackers: { all: () => [jira] } as never,
    token,
    health: () => ({}) as never,
    refreshCliHealth: () => {},
  });
  const get = async (query: string) => {
    const res = await app.inject({ method: 'GET', url: `/api/tickets/search?${query}`, headers: { [SESSION_HEADER]: token } });
    return res.json() as { tickets: Ticket[]; errors: string[] };
  };
  return { app, asked, get };
}

describe('ticket search', () => {
  it('passes the Assignment boxes to every connected tracker and 8090', async () => {
    const { app, asked, get } = await searching('ok');
    try {
      const { tickets } = await get('q=MP-732&mine=1&unassigned=0');
      assert.deepEqual(tickets.map((t) => t.key), ['jira:JIRA-1', '8090:8090-1']);
      assert.deepEqual(asked, [
        { source: 'jira', query: { text: 'MP-732', mine: true, unassigned: false } },
        { source: '8090', query: { text: 'MP-732', mine: true, unassigned: false } },
      ]);
    } finally {
      await app.close();
    }
  });

  it('asks only the source picked on the board', async () => {
    const { app, asked, get } = await searching('ok');
    try {
      const { tickets } = await get('q=login&mine=0&unassigned=0&source=8090');
      assert.deepEqual(tickets.map((t) => t.key), ['8090:8090-1']);
      assert.deepEqual(asked.map((a) => a.source), ['8090']);
    } finally {
      await app.close();
    }
  });

  it('never asks a tracker that is turned off, even when its idle poller still says ok', async () => {
    const { app, asked, get } = await searching('ok', ['jira', '8090']);
    try {
      assert.deepEqual(await get('q=login&mine=0&unassigned=0'), { tickets: [], errors: [] });
      assert.deepEqual(await get('q=login&mine=0&unassigned=0&source=jira'), { tickets: [], errors: [] });
      assert.deepEqual(asked, []);
    } finally {
      await app.close();
    }
  });

  it('answers an empty search only when Unassigned is ticked', async () => {
    const { app, asked, get } = await searching('unconfigured');
    try {
      assert.deepEqual(await get('q=&mine=0&unassigned=0'), { tickets: [], errors: [] });
      assert.deepEqual(await get('q='), { tickets: [], errors: [] });
      assert.equal(asked.length, 0);
      const { tickets } = await get('q=&mine=0&unassigned=1');
      assert.deepEqual(tickets.map((t) => t.key), ['jira:JIRA-1'], 'a disconnected 8090 is not asked');
      assert.deepEqual(asked[0]?.query, { text: '', mine: false, unassigned: true });
    } finally {
      await app.close();
    }
  });

  it('searches everyone\'s tickets when the boxes are not sent, as the getting-started picker does', async () => {
    const { app, asked, get } = await searching('ok');
    try {
      await get('q=login');
      assert.deepEqual(asked[0]?.query, { text: 'login', mine: false, unassigned: false });
    } finally {
      await app.close();
    }
  });
});
