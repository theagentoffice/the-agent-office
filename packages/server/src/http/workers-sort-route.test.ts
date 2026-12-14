import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import type { ServerEvent } from '../protocol.js';

// config.json is in the state folder, which is read once on import, so these tests get their own.
const home = mkdtempSync(join(tmpdir(), 'agent-office-workers-sort-'));
process.env.AGENT_OFFICE_HOME = home;
delete process.env.AGENT_OFFICE_CONFIG;
const { EventBus } = await import('../bus.js');
const { DEFAULT_CONFIG } = await import('../config.js');
const { openDb, Repositories } = await import('../db/index.js');
const { buildServer } = await import('./server.js');
const { SESSION_HEADER } = await import('../session.js');
const { CLAUDE_MODEL_MENU } = await import('../protocol.js');

const token = 'test-token';
after(() => rmSync(home, { recursive: true, force: true }));

describe('the Workers sort setting', () => {
  const start = async () => {
    const cfg = structuredClone(DEFAULT_CONFIG);
    cfg.port = 0;
    const bus = new EventBus();
    const events: ServerEvent[] = [];
    bus.subscribe((e) => events.push(e));
    const app = await buildServer({
      cfg,
      repos: new Repositories(openDb(':memory:')),
      bus,
      game: { state: () => ({}) } as never,
      // Just enough of the office for a snapshot.
      agents: { listAgents: () => [], listSpaces: () => [], listPrevious: () => [], limits: {}, queueView: () => [], reviewQueueView: () => [], goals: { list: () => [] }, modelMenu: CLAUDE_MODEL_MENU } as never,
      pollers: [],
      factory: {} as never,
      factoryPoller: {} as never,
      token,
      health: () => ({}) as never,
    });
    const call = (method: 'GET' | 'PUT', url: string, body?: unknown) =>
      app.inject({
        method,
        url,
        headers: { [SESSION_HEADER]: token, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
        ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
      });
    return { app, cfg, call, events };
  };

  it('starts oldest first', async () => {
    const { app, call } = await start();
    try {
      assert.equal((await call('GET', '/api/state')).json().workersSort, 'oldest');
    } finally {
      await app.close();
    }
  });

  it('saves the order picked and tells every tab and the phone', async () => {
    const { app, cfg, call, events } = await start();
    try {
      const res = await call('PUT', '/api/settings/workers-sort', { sort: 'needs_you' });
      assert.equal(res.statusCode, 200, res.body);
      assert.deepEqual(res.json(), { sort: 'needs_you' });
      assert.equal(cfg.workersSort, 'needs_you');
      assert.equal(JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')).workersSort, 'needs_you');
      const sent = events.find((e) => e.type === 'snapshot');
      assert.equal(sent?.type === 'snapshot' && sent.snapshot.workersSort, 'needs_you');
    } finally {
      await app.close();
    }
  });

  it('keeps the order it had when config.json cannot be saved', async () => {
    const { app, cfg, call, events } = await start();
    const file = join(home, 'config.json');
    writeFileSync(file, '{ not json');
    try {
      const res = await call('PUT', '/api/settings/workers-sort', { sort: 'newest' });
      assert.equal(res.statusCode, 500, res.body);
      assert.match(res.json().message, /not valid JSON, so settings were not saved/);
      assert.equal(cfg.workersSort, 'oldest');
      assert.equal((await call('GET', '/api/state')).json().workersSort, 'oldest');
      assert.equal(events.some((e) => e.type === 'snapshot'), false);
    } finally {
      rmSync(file, { force: true });
      await app.close();
    }
  });

  it('refuses any other order, and keeps the one saved', async () => {
    const { app, cfg, call } = await start();
    try {
      for (const body of [{ sort: 'alphabetical' }, { sort: 1 }, {}]) {
        const res = await call('PUT', '/api/settings/workers-sort', body);
        assert.equal(res.statusCode, 400, JSON.stringify(body));
        assert.deepEqual(res.json(), { error: 'sort must be oldest, newest or needs_you.' });
      }
      assert.equal(cfg.workersSort, 'oldest');
    } finally {
      await app.close();
    }
  });
});
