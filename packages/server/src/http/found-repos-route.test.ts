import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';

// config.json is in the state folder, which is read once on import, and the repos are looked for under HOME.
const state = mkdtempSync(join(tmpdir(), 'agent-office-found-repos-'));
const home = mkdtempSync(join(tmpdir(), 'agent-office-found-home-'));
const realHome = process.env.HOME;
process.env.AGENT_OFFICE_HOME = state;
process.env.HOME = home;
delete process.env.AGENT_OFFICE_CONFIG;
const { EventBus } = await import('../bus.js');
const { DEFAULT_CONFIG } = await import('../config.js');
const { openDb, Repositories } = await import('../db/index.js');
const { forgetRepoCache } = await import('../git/repos.js');
const { buildServer } = await import('./server.js');
const { SESSION_HEADER } = await import('../session.js');

const token = 'test-token';
after(() => {
  process.env.HOME = realHome;
  rmSync(state, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
});

function repo(path: string): void {
  mkdirSync(path, { recursive: true });
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: path });
}

describe('GET /api/repos/found', () => {
  const start = async () => {
    const cfg = structuredClone(DEFAULT_CONFIG);
    cfg.port = 0;
    cfg.repos = { ...cfg.repos, default: null, byProject: {}, roots: [], hidden: [], known: [{ path: join(home, 'work', 'api'), baseBranch: 'main' }] };
    forgetRepoCache();
    const app = await buildServer({
      cfg,
      repos: new Repositories(openDb(':memory:')),
      bus: new EventBus(),
      game: { state: () => ({}) } as never,
      agents: {} as never,
      pollers: [],
      factory: {} as never,
      factoryPoller: {} as never,
      token,
      health: () => ({}) as never,
    });
    const get = (url: string) => app.inject({ method: 'GET', url, headers: { [SESSION_HEADER]: token } });
    return { app, get };
  };

  repo(join(home, 'work', 'api'));
  repo(join(home, 'work', 'web'));
  repo(join(home, 'Documents', 'clients', 'one'));

  it('lists the repos under the home folder the office does not have yet', async () => {
    const { app, get } = await start();
    try {
      const res = await get('/api/repos/found');
      assert.equal(res.statusCode, 200, res.body);
      assert.deepEqual(res.json(), { repos: [{ name: 'web', path: join(home, 'work', 'web'), label: '~/work/web' }] });
    } finally {
      await app.close();
    }
  });

  it('looks in a picked folder', async () => {
    const { app, get } = await start();
    try {
      const res = await get(`/api/repos/found?folder=${encodeURIComponent(join(home, 'Documents'))}`);
      assert.equal(res.statusCode, 200, res.body);
      assert.deepEqual(res.json().repos.map((r: { name: string }) => r.name), ['one']);
    } finally {
      await app.close();
    }
  });

  it('refuses a folder that is blank or not there', async () => {
    const { app, get } = await start();
    try {
      const blank = await get('/api/repos/found?folder=%20');
      assert.equal(blank.statusCode, 400);
      assert.equal(blank.json().error, 'Say which folder to look in.');
      const missing = await get(`/api/repos/found?folder=${encodeURIComponent(join(home, 'nowhere'))}`);
      assert.equal(missing.statusCode, 400);
      assert.match(missing.json().error, /is not a folder on this Mac/);
    } finally {
      await app.close();
    }
  });
});
