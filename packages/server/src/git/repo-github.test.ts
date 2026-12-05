import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { DEFAULT_CONFIG } from '../config.js';
import { RunError, type RunResult } from '../util.js';
import { RepoGitHub, type RepoSignIn } from './repo-github.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/**
 * A pretend GitHub and Mac. `sees` says which repos each token can read; gh
 * is signed in as `gh` (login → token), the first one active. `answers`
 * overrides one repo's status for every token.
 */
function world(opts: { sees: Record<string, string[]>; gh?: Record<string, string>; answers?: Record<string, number>; workers?: Record<string, string | null> }) {
  const dir = mkdtempSync(join(tmpdir(), 'repo-github-'));
  dirs.push(dir);
  const sent: string[] = [];
  /** Set to answer the next request 401, as GitHub does a token that has been revoked; or to be offline. */
  const flaky = { revokeNext: false, offline: false };
  const logins = new Map(Object.entries(opts.gh ?? {}).map(([login, token]) => [token, login]));
  const fakeFetch = (async (url: string | URL, init?: RequestInit) => {
    const path = new URL(String(url)).pathname;
    const token = String((init?.headers as Record<string, string>).authorization).replace('Bearer ', '');
    sent.push(`${init?.method ?? 'GET'} ${path} ${token}`);
    if (flaky.offline) throw new TypeError('fetch failed');
    if (flaky.revokeNext) {
      flaky.revokeNext = false;
      return Response.json({ message: 'Bad credentials' }, { status: 401 });
    }
    if (path === '/user') return Response.json({ login: logins.get(token) ?? token.replace(/-token$/, '') });
    const repo = /^\/repos\/([^/]+\/[^/]+)/.exec(path)?.[1] ?? '';
    const forced = opts.answers?.[repo];
    if (forced) return Response.json({ message: forced === 403 ? 'API rate limit exceeded' : 'nope' }, { status: forced });
    if (!(token in opts.sees)) return Response.json({ message: 'Bad credentials' }, { status: 401 });
    if (!opts.sees[token]!.includes(repo)) return Response.json({ message: 'Not Found' }, { status: 404 });
    return Response.json({ full_name: repo, path, method: init?.method ?? 'GET' });
  }) as typeof fetch;
  const ran: string[] = [];
  const run = async (cmd: string, args: string[]): Promise<RunResult> => {
    ran.push(`${cmd} ${args.join(' ')}`);
    const user = args.includes('--user') ? args[args.indexOf('--user') + 1]! : Object.keys(opts.gh ?? {})[0];
    const token = user ? opts.gh?.[user] : undefined;
    if (!token) throw new RunError('gh failed', { stdout: '', stderr: `no account found for ${user}`, code: 1 });
    return { stdout: `${token}\n`, stderr: '', code: 0 };
  };
  const started: Array<{ repo: string; login?: string }> = [];
  const signIn: RepoSignIn = {
    start: async (_session, o) => (started.push(o), `https://github.com/login/oauth/authorize?state=s-${o.repo}`),
    finishRepo: async (code, state) => ({ repo: state!.replace(/^s-/, ''), accessToken: code }),
    repoOf: (state) => (state?.startsWith('s-') ? state.slice(2) : null),
  };
  const cfg = structuredClone(DEFAULT_CONFIG);
  cfg.github.apiUrl = 'http://github.test';
  const workers = opts.workers ?? {};
  const github = new RepoGitHub(cfg, signIn, async (repo) => workers[repo] ?? null, { fetch: fakeFetch, run, dir });
  return { github, dir, sent, ran, started, flaky, workers };
}

describe('RepoGitHub', () => {
  it("reads a repo as gh's token for the workers' login, else gh's active account", async () => {
    const { github } = world({
      gh: { 'ari-corp': 'corp-token', 'ari-home': 'home-token' },
      sees: { 'corp-token': ['corp/app'], 'home-token': ['ari-home/office'] },
    });
    assert.deepEqual(await github.check('ari-home/office', 'ari-home'), { login: 'ari-home', via: 'gh', access: true });
    assert.deepEqual(await github.check('corp/app', 'ari-corp'), { login: 'ari-corp', via: 'gh', access: true });
    // No checkout here to say who works it: gh's active account, and its login asked of GitHub.
    assert.deepEqual(await github.check('corp/app', null), { login: 'ari-corp', via: 'gh', access: true });
    // gh is not signed in as them: the active account again, which cannot see it.
    assert.deepEqual(await github.check('ari-home/office', 'someone-else'), { login: 'ari-corp', via: 'gh', access: false });
  });

  it('says no account when gh has none and nothing is connected', async () => {
    const { github } = world({ sees: {} });
    assert.equal(await github.check('acme/app', 'ari'), null);
  });

  it("tells GitHub's no apart from no answer: 404 and 403 are no, 503 and a used-up rate limit unknown", async () => {
    const { github } = world({ gh: { ari: 'ari-token' }, sees: { 'ari-token': [] }, answers: { 'acme/down': 503, 'acme/limited': 403 } });
    assert.equal((await github.check('acme/hidden', 'ari'))?.access, false);
    assert.equal((await github.check('acme/down', 'ari'))?.access, null);
    assert.equal((await github.check('acme/limited', 'ari'))?.access, null);
  });

  it("connects a repo apart from GitHub Issues, suggesting the workers' login, and reads it as that account from then on", async () => {
    const { github, dir, started } = world({ gh: { ari: 'ari-token' }, sees: { 'ari-token': [], 'work-token': ['acme/app', 'acme/other'] } });
    const url = await github.connect('acme/app', 'jwt', 'work');
    assert.match(url, /state=s-acme\/app/);
    assert.deepEqual(started, [{ repo: 'acme/app', login: 'work' }]);
    assert.equal(github.owns('s-acme/app'), true);
    assert.equal(github.owns('an-issues-state'), false);

    const before = github.version();
    assert.deepEqual(await github.finish('work-token', 's-acme/app'), { repo: 'acme/app', login: 'work' });
    assert.notEqual(github.version(), before);
    assert.equal(statSync(join(dir, 'work.json')).mode & 0o777, 0o600);
    assert.deepEqual(JSON.parse(readFileSync(join(dir, 'repos.json'), 'utf8')), { 'acme/app': 'work' });
    assert.equal(existsSync(join(dir, 'token.json')), false);

    // The repo it was connected for, whoever works it, and any other repo worked as that login.
    assert.deepEqual(await github.check('acme/app', 'ari'), { login: 'work', via: 'connected', access: true });
    assert.deepEqual(await github.check('acme/other', 'work'), { login: 'work', via: 'connected', access: true });
    assert.deepEqual(await github.check('acme/other', 'ari'), { login: 'ari', via: 'gh', access: false });

    github.disconnect('work');
    assert.equal(existsSync(join(dir, 'work.json')), false);
    assert.deepEqual(JSON.parse(readFileSync(join(dir, 'repos.json'), 'utf8')), {});
    assert.deepEqual(await github.check('acme/app', 'ari'), { login: 'ari', via: 'gh', access: false });
  });

  it('refuses a repo that is not owner/repo, and a login that is not one', async () => {
    const { github } = world({ sees: {} });
    await assert.rejects(github.connect('not a repo', 'jwt'), /not a GitHub repo/);
    assert.throws(() => github.disconnect('../token'), /not a GitHub login/);
  });

  it("gives the PR watcher each repo's own account, and asks gh again when its token stops working", async () => {
    const w = world({
      gh: { 'ari-corp': 'corp-token', 'ari-home': 'home-token' },
      sees: { 'corp-token': ['corp/app'], 'home-token': ['ari-home/office'] },
      workers: { 'corp/app': 'ari-corp', 'ari-home/office': 'ari-home' },
    });
    const api = w.github.api();
    assert.equal((await api.fetch<{ full_name: string }>('/repos/corp/app/pulls/3'))?.full_name, 'corp/app');
    assert.equal((await api.fetch<{ full_name: string }>('/repos/ari-home/office/pulls/9'))?.full_name, 'ari-home/office');
    assert.ok(w.sent.includes('GET /repos/corp/app/pulls/3 corp-token'));
    assert.ok(w.sent.includes('GET /repos/ari-home/office/pulls/9 home-token'));
    assert.equal((await api.patch<{ method: string }>('/repos/corp/app/pulls/3', { body: 'x' })).method, 'PATCH');
    await assert.rejects(api.patch('/repos/ari-home/hidden/pulls/1', {}), /GitHub refused PATCH \/repos\/ari-home\/hidden\/pulls\/1 \(404\)/);
    assert.equal(await api.fetch('/user'), null);

    // The gh token is held between polls; a 401 drops it and asks gh again.
    const asks = () => w.ran.filter((r) => r.includes('--user ari-corp')).length;
    assert.equal(asks(), 1);
    w.flaky.revokeNext = true;
    assert.equal((await api.fetch<{ full_name: string }>('/repos/corp/app/pulls/3'))?.full_name, 'corp/app');
    assert.equal(asks(), 2);
  });

  it("throws rather than giving the watcher null unless the repo's own account is refused, so a PR is not dropped by mistake", async () => {
    const w = world({
      gh: { 'ari-corp': 'corp-token', 'ari-home': 'home-token' },
      sees: { 'corp-token': ['corp/app'], 'home-token': ['ari-home/office'] },
      answers: { 'ari-home/down': 503 },
      workers: { 'ari-home/office': 'ari-home', 'ari-home/down': 'ari-home', 'ari-home/gone': 'ari-home' },
    });
    const api = w.github.api();
    // The repo's own account says no: gone, as far as the watcher can tell.
    assert.equal(await api.fetch('/repos/ari-home/gone/pulls/1'), null);
    await assert.rejects(api.fetch('/repos/ari-home/down/pulls/1'), /GitHub refused GET \/repos\/ari-home\/down\/pulls\/1 \(503\)/);
    // No checkout to say who works it: the active account is a stand-in, so its no is not taken as gone.
    await assert.rejects(api.fetch('/repos/ari-home/elsewhere/pulls/1'), /\(404\) as ari-corp/);
    w.flaky.offline = true;
    await assert.rejects(api.fetch('/repos/ari-home/office/pulls/1'), /did not answer/);
  });

  it("remembers a repo's workers' login when finding it fails, as when GitHub's SSH is down", async () => {
    const w = world({ gh: { 'ari-corp': 'corp-token', 'ari-home': 'home-token' }, sees: { 'corp-token': [], 'home-token': ['ari-home/office'] }, workers: { 'ari-home/office': 'ari-home' } });
    const api = w.github.api();
    assert.ok(await api.fetch('/repos/ari-home/office/pulls/1'));
    w.workers['ari-home/office'] = null;
    assert.ok(await api.fetch('/repos/ari-home/office/pulls/1'));
    assert.ok(w.sent.filter((s) => s.endsWith('home-token')).length === 2);
  });
});

