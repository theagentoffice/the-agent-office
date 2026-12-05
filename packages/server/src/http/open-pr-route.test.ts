import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';

// The config and the Toolkit are in the state folder, so the tests get their own.
const home = mkdtempSync(join(tmpdir(), 'agent-office-open-pr-route-'));
process.env.HOME = home;
process.env.AGENT_OFFICE_HOME = join(home, '.agent-office');
delete process.env.AGENT_OFFICE_CONFIG;
mkdirSync(process.env.AGENT_OFFICE_HOME, { recursive: true });
writeFileSync(join(process.env.AGENT_OFFICE_HOME, 'config.json'), '{}');
const { EventBus } = await import('../bus.js');
const { DEFAULT_CONFIG } = await import('../config.js');
const { openDb, Repositories } = await import('../db/index.js');
const { HireError } = await import('../agents/manager.js');
const { buildServer } = await import('./server.js');
const { SESSION_HEADER } = await import('../session.js');
const { forgetRepoCache } = await import('../git/repos.js');

after(() => {
  rmSync(home, { recursive: true, force: true });
  forgetRepoCache();
});

/** An office whose manager knows Ada, stuck after her review, and Bo, who has a PR. */
async function office() {
  const cfg = structuredClone(DEFAULT_CONFIG);
  cfg.port = 0;
  cfg.repos = { ...cfg.repos, default: null, byProject: {}, known: [], roots: [] };
  forgetRepoCache();
  const told: string[] = [];
  const openPr = async (id: string) => {
    if (id === 'a-bo') throw new HireError('Bo already has a PR.');
    if (id !== 'a-ada') throw new HireError(`No agent ${id} is at a desk.`, 'not_found');
    told.push(id);
  };
  const token = 'test-token';
  const app = await buildServer({
    cfg,
    repos: new Repositories(openDb(':memory:')),
    bus: new EventBus(),
    game: {} as never,
    agents: { modelMenu: { models: [], efforts: [] }, openPr } as never,
    pollers: [],
    factory: {} as never,
    factoryPoller: {} as never,
    token,
    health: () => ({}) as never,
  });
  const post = (id: string) => app.inject({ method: 'POST', url: `/api/agents/${id}/open-pr`, headers: { [SESSION_HEADER]: token } });
  return { app, told, post };
}

describe('Open the PR over HTTP (ASK-284)', () => {
  it('tells the worker to open its PR', async () => {
    const { app, told, post } = await office();
    const res = await post('a-ada');
    assert.equal(res.statusCode, 200, res.body);
    assert.deepEqual(res.json(), { ok: true });
    assert.deepEqual(told, ['a-ada']);
    await app.close();
  });

  it('refuses a worker that has a PR, and one it does not know', async () => {
    const { app, told, post } = await office();
    const bo = await post('a-bo');
    assert.equal(bo.statusCode, 400);
    assert.match(bo.json().error, /already has a PR/);
    assert.equal((await post('a-nobody')).statusCode, 404);
    assert.deepEqual(told, []);
    await app.close();
  });
});
