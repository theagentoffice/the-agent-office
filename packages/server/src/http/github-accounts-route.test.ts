import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import type { RepoGitHubAccounts } from '../protocol.js';

// config.json is in the state folder, which is read once on import, so these tests get their own.
const home = mkdtempSync(join(tmpdir(), 'agent-office-gh-accounts-'));
process.env.AGENT_OFFICE_HOME = home;
delete process.env.AGENT_OFFICE_CONFIG;
writeFileSync(join(home, 'config.json'), '{}');
const { EventBus } = await import('../bus.js');
const { DEFAULT_CONFIG } = await import('../config.js');
const { openDb, Repositories } = await import('../db/index.js');
const { buildServer } = await import('./server.js');
const { SESSION_HEADER } = await import('../session.js');
const { GitHubAuth } = await import('../sources/github/oauth.js');
const { RepoGitHub } = await import('../git/repo-github.js');
const { GitHubAccounts } = await import('../git/github-accounts.js');
const { forgetRepoCache } = await import('../git/repos.js');
const { run } = await import('../util.js');

after(() => {
  rmSync(home, { recursive: true, force: true });
  forgetRepoCache();
});

describe('GET /api/repos/github-accounts', () => {
  it("reads each repo as its own account, and connects one without touching GitHub Issues", async () => {
    const root = join(home, 'code');
    const repo = (name: string, origin?: string) => {
      const path = join(root, name);
      mkdirSync(path, { recursive: true });
      execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: path });
      if (origin) execFileSync('git', ['remote', 'add', 'origin', origin], { cwd: path });
    };
    repo('app', 'https://github.com/acme/app.git');
    repo('secret', 'https://github.com/acme/secret.git');
    repo('flaky', 'https://github.com/acme/flaky.git');
    repo('scratch');

    const cfg = structuredClone(DEFAULT_CONFIG);
    cfg.port = 0;
    cfg.repos = { ...cfg.repos, default: null, byProject: {}, known: [], roots: [root] };
    forgetRepoCache();

    // GitHub, and the sign-in service: gh's token sees acme/app, the one connected later sees
    // acme/secret too, and acme/flaky gets no answer at all.
    const sees: Record<string, string[]> = { 'local-token': ['acme/app'], 'work-token': ['acme/app', 'acme/secret'] };
    const fakeGitHub = (async (url: string | URL, init?: RequestInit) => {
      const u = new URL(String(url));
      if (u.pathname === '/functions/v1/github-oauth') {
        const body = JSON.parse(String(init?.body)) as { action: string; code?: string };
        return Response.json(body.action === 'client' ? { clientId: 'Iv1.abc' } : { accessToken: body.code, scope: 'repo' });
      }
      const token = String((init?.headers as Record<string, string>).authorization).replace('Bearer ', '');
      if (u.pathname === '/user') return Response.json({ login: token === 'work-token' ? 'ari-work' : 'ari-local' });
      if (u.pathname === '/repos/acme/flaky') return Response.json({ message: 'Service unavailable' }, { status: 503 });
      const repo = u.pathname.replace('/repos/', '');
      return sees[token]?.includes(repo) ? Response.json({ full_name: repo }) : Response.json({ message: 'Not Found' }, { status: 404 });
    }) as typeof fetch;
    cfg.github.apiUrl = 'http://github.test';
    // git itself runs for real; gh is signed in as ari-local, who pushes to every repo.
    const fakeRun: typeof run = async (cmd, args, opts) => {
      if (cmd === 'gh' && args[0] === 'auth') return { stdout: 'local-token\n', stderr: '', code: 0 };
      if (cmd === 'gh' && args[1] === 'user') return { stdout: 'ari-local\n', stderr: '', code: 0 };
      if (cmd === 'gh') return { stdout: `${args[1]}\n`, stderr: '', code: 0 };
      return run(cmd, args, opts);
    };
    const issues = new GitHubAuth(cfg, { fetch: fakeGitHub, dir: join(home, 'auth-github') });
    const repoGitHub = new RepoGitHub(cfg, issues, async () => 'ari-local', { fetch: fakeGitHub, run: fakeRun, dir: join(home, 'auth-github-repos') });
    const githubAccounts = new GitHubAccounts(cfg, repoGitHub, { run: fakeRun });

    const token = 'test-token';
    const app = await buildServer({
      cfg,
      repos: new Repositories(openDb(':memory:')),
      bus: new EventBus(),
      game: {} as never,
      agents: {} as never,
      pollers: [],
      factory: {} as never,
      factoryPoller: {} as never,
      token,
      health: () => ({}) as never,
      githubAccounts,
      repoGitHub,
    });
    const headers = { [SESSION_HEADER]: token };
    const accounts = async () => {
      const res = await app.inject({ method: 'GET', url: '/api/repos/github-accounts', headers });
      assert.equal(res.statusCode, 200);
      return Object.fromEntries((res.json() as { repos: RepoGitHubAccounts[] }).repos.map((r) => [r.name, r]));
    };

    let byName = await accounts();
    assert.deepEqual(byName.app!.workers, { login: 'ari-local', access: true, via: 'gh', alias: null });
    assert.deepEqual(byName.app!.watcher, { login: 'ari-local', access: true, via: 'gh' });
    assert.deepEqual(byName.secret!.watcher, { login: 'ari-local', access: false, via: 'gh' });
    assert.deepEqual(byName.flaky!.watcher, { login: 'ari-local', access: null, via: 'gh' });
    assert.equal(byName.scratch!.github, null);

    // Connect to GitHub on acme/secret: GitHub's page, then its callback, which GitHub Issues shares.
    const connect = await app.inject({
      method: 'POST', url: '/api/repos/github/connect', headers: { ...headers, 'content-type': 'application/json' },
      payload: JSON.stringify({ repo: 'acme/secret', session: 'jwt', login: 'ari-work' }),
    });
    assert.equal(connect.statusCode, 200);
    const consent = new URL((connect.json() as { url: string }).url);
    assert.equal(consent.searchParams.get('login'), 'ari-work');
    const back = await app.inject({ method: 'GET', url: `/auth/github/callback?code=work-token&state=${consent.searchParams.get('state')}` });
    assert.match(back.body, /Connected acme\/secret as ari-work/);

    byName = await accounts();
    assert.deepEqual(byName.secret!.watcher, { login: 'ari-work', access: true, via: 'connected' });
    assert.deepEqual(byName.app!.watcher, { login: 'ari-local', access: true, via: 'gh' });
    // GitHub Issues is just as it was: off, and with no token.
    assert.equal(cfg.github.enabled, false);
    assert.equal(issues.hasToken(), false);

    const off = await app.inject({ method: 'DELETE', url: '/api/repos/github/ari-work', headers });
    assert.equal(off.statusCode, 200);
    assert.deepEqual((await accounts()).secret!.watcher, { login: 'ari-local', access: false, via: 'gh' });
    await app.close();
  });

  it("says when the repo's organisation blocks The Agent Office, and reads the repo as a gh account that can", async () => {
    const root = join(home, 'org');
    const path = join(root, 'sap-flow');
    mkdirSync(path, { recursive: true });
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: path });
    execFileSync('git', ['remote', 'add', 'origin', 'https://github.com/ey-org/sap-flow.git'], { cwd: path });
    const cfg = structuredClone(DEFAULT_CONFIG);
    cfg.port = 0;
    cfg.repos = { ...cfg.repos, default: null, byProject: {}, known: [], roots: [root] };
    cfg.github.apiUrl = 'http://github.test';
    forgetRepoCache();

    // gh is signed in as ari-home, active, and ari-corp, which ey-org shares sap-flow with. ey-org has not approved the office's app.
    const fakeGitHub = (async (url: string | URL, init?: RequestInit) => {
      const u = new URL(String(url));
      if (u.pathname === '/functions/v1/github-oauth') {
        const body = JSON.parse(String(init?.body)) as { action: string; code?: string };
        return Response.json(body.action === 'client' ? { clientId: 'Iv1.abc' } : { accessToken: body.code, scope: 'repo' });
      }
      const token = String((init?.headers as Record<string, string>).authorization).replace('Bearer ', '');
      if (u.pathname === '/user') return Response.json({ login: { 'office-token': 'ari-corp', 'home-token': 'ari-home' }[token] });
      if (token === 'office-token') {
        const message = 'Although you appear to have the correct authorization credentials, the `ey-org` organization has enabled OAuth App access restrictions, meaning that data access to third-parties is limited.';
        return Response.json({ message }, { status: 403 });
      }
      return token === 'corp-token' ? Response.json({ full_name: 'ey-org/sap-flow' }) : Response.json({ message: 'Not Found' }, { status: 404 });
    }) as typeof fetch;
    const fakeRun: typeof run = async (cmd, args, opts) => {
      if (cmd === 'gh' && args[1] === 'status') return { stdout: 'ari-home\nari-corp\n', stderr: '', code: 0 };
      if (cmd === 'gh' && args[1] === 'token') return { stdout: args.includes('ari-corp') ? 'corp-token\n' : 'home-token\n', stderr: '', code: 0 };
      if (cmd === 'gh' && args[1] === 'user') return { stdout: 'ari-home\n', stderr: '', code: 0 };
      if (cmd === 'gh') throw new Error('HTTP 404');
      return run(cmd, args, opts);
    };
    const issues = new GitHubAuth(cfg, { fetch: fakeGitHub, dir: join(home, 'org-auth-github') });
    let githubAccounts: InstanceType<typeof GitHubAccounts>;
    const repoGitHub = new RepoGitHub(cfg, issues, async (repo) => githubAccounts.workersLogin(repo, [{ name: 'sap-flow', path, baseBranch: 'main', isDefault: false }]), {
      fetch: fakeGitHub,
      run: fakeRun,
      dir: join(home, 'org-auth-github-repos'),
    });
    githubAccounts = new GitHubAccounts(cfg, repoGitHub, { run: fakeRun });
    const token = 'test-token';
    const app = await buildServer({
      cfg,
      repos: new Repositories(openDb(':memory:')),
      bus: new EventBus(),
      game: {} as never,
      agents: {} as never,
      pollers: [],
      factory: {} as never,
      factoryPoller: {} as never,
      token,
      health: () => ({}) as never,
      githubAccounts,
      repoGitHub,
    });
    const headers = { [SESSION_HEADER]: token };
    const connect = await app.inject({
      method: 'POST', url: '/api/repos/github/connect', headers: { ...headers, 'content-type': 'application/json' },
      payload: JSON.stringify({ repo: 'ey-org/sap-flow', session: 'jwt' }),
    });
    const state = new URL((connect.json() as { url: string }).url).searchParams.get('state');
    const back = await app.inject({ method: 'GET', url: `/auth/github/callback?code=office-token&state=${state}` });
    assert.match(back.body, /signed in to GitHub as ari-corp, but the ey-org organization has to approve The Agent Office/);
    assert.match(back.body, /the office reads ey-org\/sap-flow as ari-corp, an account gh is signed in as that can/);

    const res = await app.inject({ method: 'GET', url: '/api/repos/github-accounts', headers });
    const [row] = (res.json() as { repos: RepoGitHubAccounts[] }).repos;
    assert.deepEqual(row!.workers, { login: 'ari-home', access: false, via: 'gh', alias: null });
    assert.deepEqual(row!.watcher, { login: 'ari-corp', access: true, via: 'gh', orgBlocked: { org: 'ey-org', login: 'ari-corp' } });
    await app.close();
  });

  it('removes a repo from the office, and Add repo brings it back', async () => {
    const root = join(home, 'remove');
    const path = join(root, 'old');
    mkdirSync(path, { recursive: true });
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: path });
    const cfg = structuredClone(DEFAULT_CONFIG);
    cfg.port = 0;
    cfg.repos = { ...cfg.repos, default: null, byProject: {}, known: [], hidden: [], roots: [root] };
    forgetRepoCache();
    const token = 'test-token';
    const app = await buildServer({
      cfg,
      repos: new Repositories(openDb(':memory:')),
      bus: new EventBus(),
      game: {} as never,
      agents: { offerPrStudy: async () => {} } as never,
      pollers: [],
      factory: {} as never,
      factoryPoller: {} as never,
      token,
      health: () => ({}) as never,
    });
    const post = (url: string, body: unknown) =>
      app.inject({ method: 'POST', url, headers: { [SESSION_HEADER]: token, 'content-type': 'application/json' }, payload: JSON.stringify(body) });
    const saved = () => (JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')) as { repos?: { hidden?: string[] } }).repos?.hidden;

    const removed = await post('/api/repos/remove', { path });
    assert.equal(removed.statusCode, 200);
    assert.deepEqual((removed.json() as { repos: unknown[] }).repos, []);
    assert.deepEqual(saved(), [path]);
    assert.equal((await post('/api/repos/remove', {})).statusCode, 400);

    const added = await post('/api/repos/add', { path });
    assert.equal(added.statusCode, 200);
    assert.deepEqual((added.json() as { repos: Array<{ path: string }> }).repos.map((r) => r.path), [path]);
    assert.deepEqual(saved(), []);

    const other = join(root, 'other');
    mkdirSync(other, { recursive: true });
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: other });
    forgetRepoCache();
    const both = await post('/api/repos/remove-many', { paths: [path, other] });
    assert.equal(both.statusCode, 200);
    assert.deepEqual((both.json() as { repos: unknown[] }).repos, []);
    assert.deepEqual(saved(), [path, other]);
    assert.equal((await post('/api/repos/remove-many', { paths: [] })).statusCode, 400);
    assert.equal((await post('/api/repos/remove-many', { paths: [path, 3] })).statusCode, 400);
    assert.equal((await post('/api/repos/remove-many', {})).statusCode, 400);
    await app.close();
  });
});

