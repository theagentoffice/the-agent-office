import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';

// The state folder is read once on import, so these tests get their own.
const home = mkdtempSync(join(tmpdir(), 'agent-office-tracker-tracking-'));
process.env.AGENT_OFFICE_HOME = home;
delete process.env.AGENT_OFFICE_CONFIG;

const { EventBus } = await import('../bus.js');
const { DEFAULT_CONFIG } = await import('../config.js');
const { openDb, Repositories } = await import('../db/index.js');
const { buildServer } = await import('./server.js');
const { SESSION_HEADER } = await import('../session.js');
const { noteCrash } = await import('../tracking/crashes.js');

after(() => rmSync(home, { recursive: true, force: true }));

async function serve(known: { names: string[]; secrets: string[] } | null = { names: ['acme'], secrets: ['hunter2-acme'] }) {
  const settings = {
    finishConnect: async () => {
      throw new Error('Linear said no for acme-workspace');
    },
    disconnect: async () => {},
  };
  const bus = new EventBus();
  const facts: Array<Record<string, unknown>> = [];
  bus.subscribe((e) => {
    if (e.type === 'tracking') facts.push(e.fact as unknown as Record<string, unknown>);
  });
  const token = 'test-token';
  const cfg = structuredClone(DEFAULT_CONFIG);
  cfg.port = 0;
  const app = await buildServer({
    cfg,
    repos: new Repositories(openDb(':memory:')),
    bus,
    game: {} as never,
    agents: { errorKnown: async () => known } as never,
    pollers: [],
    factory: {} as never,
    factoryPoller: {} as never,
    trackers: { get: () => ({ source: { id: 'linear', name: 'Linear' }, settings }), all: () => [] } as never,
    token,
    health: () => ({}) as never,
    refreshCliHealth: () => {},
  });
  return { app, facts, headers: { [SESSION_HEADER]: token } };
}

describe('tracker connections in usage', () => {
  it('records a failed connect and a disconnect by source, without the reason', async () => {
    const { app, facts, headers } = await serve();
    try {
      await app.inject({ method: 'GET', url: '/auth/linear/callback?code=abc&state=xyz' });
      await app.inject({ method: 'DELETE', url: '/api/trackers/linear', headers });
      assert.deepEqual(facts.map((f) => [f.name, f.source, f.result]), [
        ['tracker_connected', 'linear', 'failure'],
        ['tracker_disconnected', 'linear', null],
      ]);
      assert.equal(JSON.stringify(facts).includes('acme'), false);
    } finally {
      await app.close();
    }
  });

  it('hands the window the crashes since it last asked, once, each error scrubbed', async () => {
    const { app, headers } = await serve();
    try {
      noteCrash(home, 'server', new Date('2026-11-10T10:00:00Z'));
      const err = new Error('boom in /Users/me/acme/index.js');
      err.stack = 'Error: boom in /Users/me/acme/index.js\n    at AgentManager.fail (/Users/me/acme/manager.js:1:1)';
      noteCrash(home, 'server', new Date('2026-11-10T11:00:00Z'), err);
      const first = await app.inject({ method: 'POST', url: '/api/tracking/crashes', headers });
      const [plain, scrubbed] = first.json().crashes;
      assert.deepEqual(plain, { process: 'server', at: '2026-11-10T10:00:00.000Z', signature: null, fingerprint: null, frames: [] });
      assert.equal(scrubbed.signature, 'Error: boom in <path>');
      assert.deepEqual(scrubbed.frames, ['AgentManager.fail']);
      assert.equal(JSON.stringify(first.json()).includes('/Users'), false);
      const again = await app.inject({ method: 'POST', url: '/api/tracking/crashes', headers });
      assert.deepEqual(again.json(), { crashes: [] });
    } finally {
      await app.close();
    }
  });

  it('signs a toast’s text with the saved secrets and worker names removed exactly, and refuses anything else', async () => {
    const { app, headers } = await serve();
    try {
      const sign = (payload: unknown) => app.inject({ method: 'POST', url: '/api/tracking/signature', headers, payload: payload as Record<string, unknown> });
      const signed = await sign({ text: "Could not link acme's skills into the worktree: failed for key hunter2-acme" });
      assert.equal(signed.statusCode, 200);
      assert.equal(signed.json().signature, 'Could not link <name>\'s skills into the worktree: failed for key <secret>');
      assert.match(signed.json().fingerprint, /^[0-9a-f]{8}$/);
      for (const bad of [{}, { text: '' }, { text: 42 }, { text: 'x'.repeat(4001) }]) assert.equal((await sign(bad)).statusCode, 400, JSON.stringify(bad).slice(0, 40));
    } finally {
      await app.close();
    }
  });

  it('signs nothing when the saved secrets cannot be read', async () => {
    const { app, headers } = await serve(null);
    try {
      const signed = await app.inject({ method: 'POST', url: '/api/tracking/signature', headers, payload: { text: 'failed for key hunter2-acme' } });
      assert.deepEqual(signed.json(), { signature: null, fingerprint: null });
    } finally {
      await app.close();
    }
  });
});
