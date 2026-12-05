import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import type { PreviewApps, PreviewState } from '../protocol.js';

// The config is in the state folder, so the tests get their own.
const home = mkdtempSync(join(tmpdir(), 'agent-office-preview-route-'));
process.env.HOME = home;
process.env.AGENT_OFFICE_HOME = join(home, '.agent-office');
delete process.env.AGENT_OFFICE_CONFIG;
mkdirSync(process.env.AGENT_OFFICE_HOME, { recursive: true });
writeFileSync(join(process.env.AGENT_OFFICE_HOME, 'config.json'), '{}');
const { EventBus } = await import('../bus.js');
const { DEFAULT_CONFIG, previewPorts } = await import('../config.js');
const { openDb, Repositories } = await import('../db/index.js');
const { buildServer } = await import('./server.js');
const { SESSION_HEADER } = await import('../session.js');

after(() => rmSync(home, { recursive: true, force: true }));

async function office() {
  const cfg = structuredClone(DEFAULT_CONFIG);
  cfg.port = 0;
  cfg.repos = { ...cfg.repos, default: null, byProject: {}, known: [], roots: [] };
  const db = openDb(':memory:');
  /** A worker with a folder of its own, unless `branch` is empty; one that has left has `ended`. */
  const hire = (id: string, opts: { branch?: string; ended?: boolean; repo?: string } = {}) => {
    const dir = mkdtempSync(join(home, `${id}-`));
    db.prepare(
      `INSERT INTO agents (id, ticket_key, name, desk_index, status, repo_path, worktree_path, branch, base_branch, created_at, ended_at)
       VALUES (?, ?, ?, 0, 'idle', ?, ?, ?, 'main', '2026-11-22T00:00:00.000Z', ?)`,
    ).run(id, id, id, opts.repo ?? '', dir, opts.branch ?? 'work', opts.ended ? '2026-11-22T01:00:00.000Z' : null);
    return dir;
  };
  const token = 'test-token';
  const app = await buildServer({
    cfg,
    repos: new Repositories(db),
    bus: new EventBus(),
    game: {} as never,
    agents: { modelMenu: { models: [], efforts: [] } } as never,
    pollers: [],
    factory: {} as never,
    factoryPoller: {} as never,
    token,
    health: () => ({}) as never,
  });
  const post = (url: string, payload: object) => app.inject({ method: 'POST', url, payload, headers: { [SESSION_HEADER]: token } });
  return { app, cfg, hire, post };
}

describe('the port Preview tries first, over HTTP (ASK-260)', () => {
  it('keeps a port for a repo’s app folder, shared by its workers, clears it with null, and refuses what isn’t one', async () => {
    const { app, cfg, hire, post } = await office();
    hire('ada', { repo: join(home, 'sample-app') });
    hire('bea', { repo: join(home, 'sample-app') });
    hire('cy', { repo: join(home, 'other') });
    const set = async (id: string, payload: object) => {
      const res = await post(`/api/agents/${id}/preview/port`, payload);
      return { status: res.statusCode, body: res.json<PreviewApps & { error?: string }>() };
    };

    assert.deepEqual((await set('ada', { folder: 'flow-ui', port: 4200 })).body.ports, { 'flow-ui': 4200 });
    const apps = await app.inject({ method: 'GET', url: '/api/agents/bea/preview/apps', headers: { [SESSION_HEADER]: 'test-token' } });
    assert.deepEqual(apps.json<PreviewApps>().ports, { 'flow-ui': 4200 }, 'another worker on the repo gets it');
    assert.deepEqual(previewPorts(cfg, join(home, 'other')), {}, 'another repo does not');
    assert.deepEqual(JSON.parse(readFileSync(join(home, '.agent-office', 'config.json'), 'utf8')).repos.previewPorts, { [join(home, 'sample-app')]: { 'flow-ui': 4200 } });

    for (const [payload, error] of [
      [{ folder: 'flow-ui', port: 70000 }, /port should be a whole number from 1 to 65535/],
      [{ folder: 'flow-ui', port: '4200' }, /port should be/],
      [{ folder: 'flow-ui', port: 42.5 }, /port should be/],
      [{ folder: '../elsewhere', port: 4200 }, /folder should be/],
      [{ folder: '/etc', port: 4200 }, /folder should be/],
      [{ port: 4200 }, /folder should be/],
    ] as const) {
      const res = await set('ada', payload);
      assert.equal(res.status, 400, JSON.stringify(payload));
      assert.match(res.body.error ?? '', error);
    }
    assert.equal((await set('nobody', { folder: '', port: 1 })).status, 404);
    assert.deepEqual((await set('ada', { folder: 'flow-ui', port: null })).body.ports, {});
    await app.close();
  });
});

describe('starting a preview against a backend over HTTP', () => {
  it('refuses itself, an unknown or departed worker, one with no folder, a backend with a backend, and a non-id', async () => {
    const { app, hire, post } = await office();
    for (const id of ['fe', 'be', 'other']) hire(id);
    hire('gone', { ended: true });
    hire('pam', { branch: '' });
    const start = (id: string, backendId: unknown) => post(`/api/agents/${id}/preview/start`, { backendId });

    const refused = async (id: string, backendId: unknown, error: RegExp) => {
      const res = await start(id, backendId);
      assert.equal(res.statusCode, 400, res.body);
      assert.match(res.json<{ error: string }>().error, error);
    };
    await refused('fe', 'fe', /its own backend/);
    await refused('fe', 'nobody', /no worker in the office with that id/);
    await refused('fe', 'gone', /no worker in the office with that id/);
    await refused('fe', 'pam', /pam has no folder of its own/);
    await refused('fe', 42, /backendId should be/);
    assert.equal((await post('/api/agents/be/preview/start', { backendId: 'other' })).statusCode, 200);
    await refused('fe', 'be', /be runs against a backend of its own/);

    // None of them was kept; an empty backendId clears one that was.
    const res = await start('be', null);
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(res.json<PreviewState>().backend, undefined);
    await app.close();
  });

  it('keeps a good pairing on the frontend, and names the frontend on the backend', async () => {
    const { app, hire, post } = await office();
    hire('fe');
    hire('be');
    const res = await post('/api/agents/fe/preview/start', { backendId: 'be' });
    assert.equal(res.statusCode, 200, res.body);
    // Neither folder has an app, so it fails, but the pairing stays.
    const state = res.json<PreviewState>();
    assert.equal(state.status, 'error');
    assert.deepEqual(state.backend?.agentId, 'be');
    const backend = await app.inject({ method: 'GET', url: '/api/agents/be/preview', headers: { [SESSION_HEADER]: 'test-token' } });
    assert.deepEqual(backend.json<PreviewState>().servingFor, ['fe']);
    await app.close();
  });
});

describe('the sign-in session of a preview over HTTP (issue #749)', () => {
  it('shares one partition between the workers on a repo, gives a fresh one on fresh true, takes it back on fresh false, and refuses a non-boolean', async () => {
    const { app, hire, post } = await office();
    hire('ada', { repo: join(home, 'sample-app') });
    hire('bea', { repo: join(home, 'sample-app') });
    hire('cy', { repo: join(home, 'other') });
    const start = async (id: string, payload: object) => {
      const res = await post(`/api/agents/${id}/preview/start`, payload);
      return { status: res.statusCode, body: res.json<PreviewState & { error?: string }>() };
    };

    const shared = (await start('ada', {})).body.partition;
    assert.match(shared ?? '', /^persist:preview-repo-[0-9a-f]{16}$/);
    assert.equal((await start('bea', {})).body.partition, shared);
    assert.notEqual((await start('cy', {})).body.partition, shared);

    assert.equal((await start('ada', { fresh: true })).body.partition, 'persist:preview-ada');
    assert.equal((await start('ada', {})).body.partition, 'persist:preview-ada', 'left out, as last time');
    assert.equal((await start('ada', { fresh: false })).body.partition, shared);

    for (const fresh of ['yes', 1, null]) {
      const res = await start('ada', { fresh });
      assert.equal(res.status, 400, String(fresh));
      assert.match(res.body.error ?? '', /fresh should be true/);
    }
    assert.equal((await start('ada', {})).body.partition, shared, 'a refused ask changes nothing');
    await app.close();
  });
});

describe('opening an address in Preview over HTTP (ASK-275)', () => {
  it('opens an http or https page for a worker with no folder, keeps its calls, and refuses anything else', async () => {
    const { app, hire, post } = await office();
    hire('qa', { branch: '' });
    const open = await post('/api/agents/qa/preview/open', { url: 'https://staging.example.com/orders' });
    assert.equal(open.statusCode, 200, open.body);
    assert.deepEqual(open.json<PreviewState>(), { status: 'running', url: 'https://staging.example.com/orders', command: null, error: null, partition: 'persist:preview-qa', address: true });
    const call = { id: 'c1', method: 'GET', url: 'https://staging.example.com/api/orders', status: 200, error: null, mime: 'application/json', ms: 3, requestBody: null, responseBody: '[]', responseSize: 2, binary: false };
    assert.equal((await post('/api/agents/qa/preview/calls', { call })).statusCode, 200);

    for (const url of ['file:///etc/passwd', 'javascript:alert(1)', 'staging.example.com', 'https://qa:s3cret@staging.example.com/', 42, undefined]) {
      const res = await post('/api/agents/qa/preview/open', { url });
      assert.equal(res.statusCode, 400, String(url));
      assert.match(res.json<{ error: string }>().error, /url should be an http or https address without a user name or password/);
    }
    assert.equal((await post('/api/agents/nobody/preview/open', { url: 'https://example.com' })).statusCode, 404);
    // Running an app from code still needs a folder.
    assert.match((await post('/api/agents/qa/preview/start', {})).json<{ error: string }>().error, /no folder of its own/);
    await app.close();
  });
});
