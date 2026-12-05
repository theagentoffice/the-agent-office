import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';

// The config and the Toolkit are in the state folder, so the tests get their own.
const home = mkdtempSync(join(tmpdir(), 'agent-office-publish-pr-route-'));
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

/** An office whose manager knows Dee, approved, Bo, awaiting review, Ada, not automated, and Cy, who has a PR. */
async function office() {
  const cfg = structuredClone(DEFAULT_CONFIG);
  cfg.port = 0;
  cfg.repos = { ...cfg.repos, default: null, byProject: {}, known: [], roots: [] };
  forgetRepoCache();
  const published: string[] = [];
  const publishPr = async (id: string) => {
    if (id === 'a-cy') throw new HireError('Cy already has a PR.');
    if (id === 'a-ada') throw new Error('This worker is not on automated work.');
    if (id !== 'a-dee' && id !== 'a-bo') throw new HireError(`No agent ${id} is at a desk.`, 'not_found');
    published.push(id);
    return { prUrl: id === 'a-dee' ? 'https://github.com/acme/app/pull/12' : null };
  };
  const token = 'test-token';
  const app = await buildServer({
    cfg,
    repos: new Repositories(openDb(':memory:')),
    bus: new EventBus(),
    game: {} as never,
    agents: { modelMenu: { models: [], efforts: [] }, publishPr } as never,
    pollers: [],
    factory: {} as never,
    factoryPoller: {} as never,
    token,
    health: () => ({}) as never,
  });
  const post = (id: string) => app.inject({ method: 'POST', url: `/api/agents/${id}/publish-pr`, headers: { [SESSION_HEADER]: token } });
  return { app, published, post };
}

describe('Publish the PR over HTTP (ASK-300)', () => {
  it('publishes approved work, and says when it waits on a review first', async () => {
    const { app, published, post } = await office();
    const dee = await post('a-dee');
    assert.equal(dee.statusCode, 200, dee.body);
    assert.deepEqual(dee.json(), { ok: true, prUrl: 'https://github.com/acme/app/pull/12' });
    assert.deepEqual((await post('a-bo')).json(), { ok: true, prUrl: null });
    assert.deepEqual(published, ['a-dee', 'a-bo']);
    await app.close();
  });

  it('refuses a worker with a PR, one not on automated work, and one it does not know', async () => {
    const { app, published, post } = await office();
    const cy = await post('a-cy');
    assert.equal(cy.statusCode, 400);
    assert.match(cy.json().error, /already has a PR/);
    const ada = await post('a-ada');
    assert.equal(ada.statusCode, 400);
    assert.match(ada.json().error, /not on automated work/);
    assert.equal((await post('a-nobody')).statusCode, 404);
    assert.deepEqual(published, []);
    await app.close();
  });
});
