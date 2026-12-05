import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import type { OfficeLogins, SavedLogins, SecretNames } from '../protocol.js';

// The config is in the state folder, so the tests get their own.
const home = mkdtempSync(join(tmpdir(), 'agent-office-secrets-route-'));
process.env.HOME = home;
process.env.AGENT_OFFICE_HOME = join(home, '.agent-office');
delete process.env.AGENT_OFFICE_CONFIG;
mkdirSync(process.env.AGENT_OFFICE_HOME, { recursive: true });
writeFileSync(join(process.env.AGENT_OFFICE_HOME, 'config.json'), '{}');
const { EventBus } = await import('../bus.js');
const { DEFAULT_CONFIG } = await import('../config.js');
const { openDb, Repositories } = await import('../db/index.js');
const { buildServer } = await import('./server.js');
const { SESSION_HEADER } = await import('../session.js');
const { SecretStore } = await import('../secrets.js');

after(() => rmSync(home, { recursive: true, force: true }));

const cipher = { encrypt: async (v: string) => `x${Buffer.from(v).toString('hex')}`, decrypt: async (v: string) => Buffer.from(v.slice(1), 'hex').toString() };

async function office(store = new SecretStore(cipher, null)) {
  const cfg = structuredClone(DEFAULT_CONFIG);
  cfg.port = 0;
  const db = openDb(':memory:');
  const repos = new Repositories(db);
  const hire = (id: string, repo: string) =>
    db.prepare(
      `INSERT INTO agents (id, ticket_key, name, desk_index, status, repo_path, worktree_path, branch, created_at, built_in_pam)
       VALUES (?, ?, ?, 0, 'idle', ?, '/tmp/w', '', '2026-11-05T00:00:00.000Z', 0)`,
    ).run(id, id, id, repo);
  const saved: Array<[string, string]> = [];
  const masked: Array<[string, string]> = [];
  const token = 'test-token';
  const app = await buildServer({
    cfg,
    repos,
    bus: new EventBus(),
    game: {} as never,
    agents: { modelMenu: { models: [], efforts: [] }, secretSaved: (repo: string, name: string) => saved.push([repo, name]), maskLoginPassword: (repo: string, password: string) => masked.push([repo, password]) } as never,
    pollers: [],
    factory: {} as never,
    factoryPoller: {} as never,
    token,
    health: () => ({}) as never,
    secrets: store,
  });
  const ask = (method: 'GET' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: unknown) =>
    app.inject({ method, url, headers: { [SESSION_HEADER]: token }, ...(payload === undefined ? {} : { payload: payload as object }) });
  return { ask, hire, saved, masked, store };
}

describe("a worker's repo's secrets over HTTP", () => {
  it('saves, replaces and removes by name, and never gives a value back', async () => {
    const { ask, hire, saved, store } = await office();
    hire('ada', '/repos/api');
    hire('bea', '/repos/web');

    let res = await ask('PUT', '/api/agents/ada/secrets/API_TOKEN', { value: 'first-value-123' });
    assert.equal(res.statusCode, 200, res.body);
    assert.deepEqual(res.json(), { available: true, names: ['API_TOKEN'] } satisfies SecretNames);
    assert.deepEqual(saved, [['/repos/api', 'API_TOKEN']]);

    res = await ask('PUT', '/api/agents/ada/secrets/API_TOKEN', { value: 'second-value-456' });
    assert.doesNotMatch(res.body, /value-/);
    assert.equal((await store.values('/repos/api', ['API_TOKEN'])).get('API_TOKEN'), 'second-value-456');

    res = await ask('GET', '/api/agents/ada/secrets');
    assert.deepEqual(res.json(), { available: true, names: ['API_TOKEN'] });
    assert.doesNotMatch(res.body, /value-/);
    // Another repo's worker sees only its own repo's.
    assert.deepEqual((await ask('GET', '/api/agents/bea/secrets')).json(), { available: true, names: [] });

    res = await ask('DELETE', '/api/agents/ada/secrets/API_TOKEN');
    assert.deepEqual(res.json(), { available: true, names: [] });
    assert.equal((await ask('DELETE', '/api/agents/ada/secrets/API_TOKEN')).statusCode, 404);
  });

  it('turns away a bad name, a missing value or a worker with no repo', async () => {
    const { ask, hire, saved } = await office();
    hire('ada', '/repos/api');
    hire('cy', '');
    assert.equal((await ask('PUT', '/api/agents/ada/secrets/bad%20name', { value: 'v' })).statusCode, 400);
    assert.equal((await ask('PUT', '/api/agents/ada/secrets/API_TOKEN', {})).statusCode, 400);
    assert.equal((await ask('GET', '/api/agents/cy/secrets')).statusCode, 404);
    assert.equal((await ask('GET', '/api/agents/nobody/secrets')).statusCode, 404);
    assert.deepEqual(saved, []);
  });

  it('says saving needs the desktop app when there is none', async () => {
    const { ask, hire } = await office(new SecretStore(null, null));
    hire('ada', '/repos/api');
    const listed = (await ask('GET', '/api/agents/ada/secrets')).json() as SecretNames;
    assert.equal(listed.available, false);
    assert.match(listed.reason!, /desktop app/);
    const res = await ask('PUT', '/api/agents/ada/secrets/API_TOKEN', { value: 'v' });
    assert.equal(res.statusCode, 409);
    assert.match(res.body, /desktop app/);
  });
});

describe("a worker's repo's Preview logins over HTTP", () => {
  it('saves, replaces and deletes by site, masks the password for the repo, and never gives it back', async () => {
    const { ask, hire, masked, store } = await office();
    hire('ada', '/repos/web');
    hire('bea', '/repos/web');
    hire('cy', '/repos/api');

    let res = await ask('PUT', '/api/agents/ada/logins', { origin: 'http://localhost:5173', username: 'ada@example.com', password: 'first-pass-123' });
    assert.equal(res.statusCode, 200, res.body);
    assert.deepEqual(res.json(), { available: true, logins: [{ origin: 'http://localhost:5173', username: 'ada@example.com' }] } satisfies SavedLogins);
    assert.deepEqual(masked, [['/repos/web', 'first-pass-123']]);

    res = await ask('PUT', '/api/agents/bea/logins', { origin: 'http://localhost:5173/', username: 'qa@example.com', password: 'second-pass-456' });
    assert.doesNotMatch(res.body, /pass-/);
    assert.deepEqual(await store.login('/repos/web', 'http://localhost:5173'), { username: 'qa@example.com', password: 'second-pass-456' });

    res = await ask('GET', '/api/agents/ada/logins');
    assert.deepEqual(res.json(), { available: true, logins: [{ origin: 'http://localhost:5173', username: 'qa@example.com' }] });
    assert.deepEqual((await ask('GET', '/api/agents/cy/logins')).json(), { available: true, logins: [] });

    res = await ask('DELETE', `/api/agents/ada/logins?origin=${encodeURIComponent('http://localhost:5173')}`);
    assert.deepEqual(res.json(), { available: true, logins: [] });
    assert.equal((await ask('DELETE', `/api/agents/ada/logins?origin=${encodeURIComponent('http://localhost:5173')}`)).statusCode, 404);
  });

  it('turns away a missing field, a bad site, a worker with no repo, or no desktop app', async () => {
    const { ask, hire, masked } = await office();
    hire('ada', '/repos/web');
    hire('cy', '');
    assert.equal((await ask('PUT', '/api/agents/ada/logins', { origin: 'http://localhost:5173', username: 'ada' })).statusCode, 400);
    assert.equal((await ask('PUT', '/api/agents/ada/logins', { origin: 'javascript:alert(1)', username: 'ada', password: 'pw-123456' })).statusCode, 400);
    assert.equal((await ask('PUT', '/api/agents/ada/logins', { origin: 'http://localhost:5173', username: 'ada', password: '' })).statusCode, 400);
    assert.equal((await ask('GET', '/api/agents/cy/logins')).statusCode, 404);
    assert.equal((await ask('DELETE', '/api/agents/ada/logins')).statusCode, 404);
    assert.deepEqual(masked, []);

    const off = await office(new SecretStore(null, null));
    off.hire('ada', '/repos/web');
    const res = await off.ask('PUT', '/api/agents/ada/logins', { origin: 'http://localhost:5173', username: 'ada', password: 'pw-123456' });
    assert.equal(res.statusCode, 409);
    assert.match(res.body, /desktop app/);
  });
});

describe("the office's Preview logins over HTTP, for Settings", () => {
  it('lists every repo\'s logins and deletes one by repo and site, never giving a password back', async () => {
    const { ask, store } = await office();
    await store.saveLogin('/repos/web', 'http://localhost:5173', 'ada@example.com', 'web-pass-123');
    await store.saveLogin('/repos/api', 'http://localhost:5173', 'cy@example.com', 'api-pass-456');

    let res = await ask('GET', '/api/logins');
    assert.equal(res.statusCode, 200, res.body);
    assert.deepEqual(res.json(), {
      available: true,
      logins: [
        { repo: '/repos/api', origin: 'http://localhost:5173', username: 'cy@example.com' },
        { repo: '/repos/web', origin: 'http://localhost:5173', username: 'ada@example.com' },
      ],
    } satisfies OfficeLogins);
    assert.doesNotMatch(res.body, /pass-/);

    res = await ask('DELETE', `/api/logins?repo=${encodeURIComponent('/repos/api')}&origin=${encodeURIComponent('http://localhost:5173')}`);
    assert.deepEqual(res.json(), { available: true, logins: [{ repo: '/repos/web', origin: 'http://localhost:5173', username: 'ada@example.com' }] });
    assert.ok(await store.login('/repos/web', 'http://localhost:5173'), "the other repo's login for the same site stays");
  });

  it('changes a login\'s username and password, keeping the password when left blank', async () => {
    const { ask, hire, masked, store } = await office();
    hire('ada', '/repos/web');
    await store.saveLogin('/repos/web', 'https://auth.example.com', 'ada', 'web-pass-123');
    let res = await ask('PATCH', '/api/logins', { repo: '/repos/web', origin: 'https://auth.example.com', username: 'ada@example.com', password: '' });
    assert.equal(res.statusCode, 200, res.body);
    assert.deepEqual(res.json(), { available: true, logins: [{ repo: '/repos/web', origin: 'https://auth.example.com', username: 'ada@example.com' }] } satisfies OfficeLogins);
    assert.deepEqual(await store.login('/repos/web', 'https://auth.example.com'), { username: 'ada@example.com', password: 'web-pass-123' });
    assert.deepEqual(masked, []);

    res = await ask('PATCH', '/api/logins', { repo: '/repos/web', origin: 'https://auth.example.com', password: 'next-pass-456' });
    assert.doesNotMatch(res.body, /pass-/);
    assert.deepEqual(masked, [['/repos/web', 'next-pass-456']]);
    assert.equal((await store.login('/repos/web', 'https://auth.example.com'))!.password, 'next-pass-456');
    res = await ask('PATCH', '/api/logins', { repo: '/repos/web', origin: 'https://auth.example.com', site: 'https://login.example.com', username: 'ada@example.com', password: '' });
    assert.deepEqual(res.json(), { available: true, logins: [{ repo: '/repos/web', origin: 'https://login.example.com', username: 'ada@example.com' }] });
    assert.equal((await store.login('/repos/web', 'https://login.example.com'))!.password, 'next-pass-456');
  });

  it('turns away a change to a login not saved, or with bad input, saying why', async () => {
    const { ask, store } = await office();
    await store.saveLogin('/repos/web', 'https://auth.example.com', 'ada', 'web-pass-123');
    const change = (body: unknown) => ask('PATCH', '/api/logins', body);
    assert.equal((await change({ repo: '/repos/web', origin: 'https://nope.example.com', username: 'x' })).statusCode, 404);
    assert.equal((await change({ origin: 'https://auth.example.com', username: 'x' })).statusCode, 400);
    assert.equal((await change({ repo: '/repos/web', origin: 'https://auth.example.com', username: 7 })).statusCode, 400);
    const res = await change({ repo: '/repos/web', origin: 'https://auth.example.com', password: 'abc' });
    assert.equal(res.statusCode, 400);
    assert.match(res.json().error, /shorter than 4/);
    const site = await change({ repo: '/repos/web', origin: 'https://auth.example.com', site: 'file:///etc/passwd' });
    assert.equal(site.statusCode, 400);
    assert.match(site.json().error, /http or https/);
    assert.equal((await change({ repo: '/repos/web', origin: 'https://auth.example.com', site: 7 })).statusCode, 400);
    assert.deepEqual(await store.login('/repos/web', 'https://auth.example.com'), { username: 'ada', password: 'web-pass-123' });
    assert.equal((await (await office(new SecretStore(null, null))).ask('PATCH', '/api/logins', { repo: '/repos/web', origin: 'https://auth.example.com' })).statusCode, 409);
  });

  it('turns away a delete with no repo, no site, or one not saved, and says when there is no desktop app', async () => {
    const { ask, store } = await office();
    await store.saveLogin('/repos/web', 'http://localhost:5173', 'ada', 'web-pass-123');
    assert.equal((await ask('DELETE', '/api/logins')).statusCode, 404);
    assert.equal((await ask('DELETE', `/api/logins?origin=${encodeURIComponent('http://localhost:5173')}`)).statusCode, 404);
    assert.equal((await ask('DELETE', `/api/logins?repo=${encodeURIComponent('/repos/web')}&origin=not-a-site`)).statusCode, 404);
    assert.equal((await ask('DELETE', `/api/logins?repo=${encodeURIComponent('/repos/other')}&origin=${encodeURIComponent('http://localhost:5173')}`)).statusCode, 404);
    assert.equal(store.allLogins().length, 1);

    const off = await office(new SecretStore(null, null));
    const listed = (await off.ask('GET', '/api/logins')).json() as OfficeLogins;
    assert.equal(listed.available, false);
    assert.match(listed.reason!, /desktop app/);
  });
});
