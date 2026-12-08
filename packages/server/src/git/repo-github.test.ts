import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { DEFAULT_CONFIG } from '../config.js';
import { RunError, type RunResult } from '../util.js';
import { GitHubNoAnswer } from '../agents/pr-watcher.js';
import { RepoGitHub, type RepoSignIn } from './repo-github.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** GitHub's refusal of an OAuth app an organisation has not approved. */
const orgRestricted = (org: string) =>
  `Although you appear to have the correct authorization credentials, the \`${org}\` organization has enabled OAuth App access restrictions, meaning that data access to third-parties is limited.`;

/**
 * A pretend GitHub and Mac. `sees` says which repos each token can read; gh
 * is signed in as `gh` (login → token), the first one active. `answers`
 * overrides one repo's status for every token. `restricts` says which repos'
 * organisations refuse a token's OAuth app.
 */
function world(opts: {
  sees: Record<string, string[]>;
  gh?: Record<string, string>;
  answers?: Record<string, number>;
  restricts?: Record<string, string[]>;
  workers?: Record<string, string | null>;
}) {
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
    if (opts.restricts?.[token]?.includes(repo)) return Response.json({ message: orgRestricted(repo.split('/')[0]!) }, { status: 403 });
    if (!(token in opts.sees)) return Response.json({ message: 'Bad credentials' }, { status: 401 });
    if (!opts.sees[token]!.includes(repo)) return Response.json({ message: 'Not Found' }, { status: 404 });
    return Response.json({ full_name: repo, path, method: init?.method ?? 'GET' });
  }) as typeof fetch;
  const ran: string[] = [];
  const run = async (cmd: string, args: string[]): Promise<RunResult> => {
    ran.push(`${cmd} ${args.join(' ')}`);
    if (args[1] === 'status') return { stdout: Object.keys(opts.gh ?? {}).map((l) => `${l}\n`).join(''), stderr: '', code: 0 };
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
  return { github, dir, sent, ran, started, flaky, workers, sees: opts.sees };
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
    // gh is not signed in as them: every account gh is signed in as, until one can see it.
    assert.deepEqual(await github.check('ari-home/office', 'someone-else'), { login: 'ari-home', via: 'gh', access: true });
  });

  it("tries every account gh is signed in as when the workers' one can't read the repo, and keeps the one that can", async () => {
    // An HTTPS checkout pushed as gh's active account, which a work repo is not shared with.
    const w = world({
      gh: { 'ari-home': 'home-token', 'ari-corp': 'corp-token' },
      sees: { 'home-token': [], 'corp-token': ['corp/sap-flow'] },
      workers: { 'corp/sap-flow': 'ari-home' },
    });
    assert.deepEqual(await w.github.check('corp/sap-flow', 'ari-home'), { login: 'ari-corp', via: 'gh', access: true });
    const api = w.github.api();
    assert.equal((await api.fetch<{ full_name: string }>('/repos/corp/sap-flow/pulls/7'))?.full_name, 'corp/sap-flow');
    assert.equal((await api.fetch<{ full_name: string }>('/repos/corp/sap-flow/pulls/7'))?.full_name, 'corp/sap-flow');
    assert.ok(w.sent.includes('GET /repos/corp/sap-flow/pulls/7 corp-token'));
    // Found once, then remembered: the accounts are not tried again on every poll.
    assert.equal(w.sent.filter((s) => s.startsWith('GET /repos/corp/sap-flow ')).length, 2);
  });

  it('writes only as the repo\'s own accounts or gh\'s active one, never as another gh login it found by trying', async () => {
    const w = world({
      gh: { 'ari-home': 'home-token', 'ari-corp': 'corp-token' },
      sees: { 'home-token': [], 'corp-token': ['corp/sap-flow'] },
      workers: { 'corp/sap-flow': 'ari-home' },
    });
    const api = w.github.api();
    assert.equal((await api.fetch<{ full_name: string }>('/repos/corp/sap-flow/pulls/7'))?.full_name, 'corp/sap-flow');
    await assert.rejects(api.patch('/repos/corp/sap-flow/pulls/7', { body: 'x' }), /GitHub refused PATCH \/repos\/corp\/sap-flow\/pulls\/7 \(404\) as ari-home/);
    await assert.rejects(api.post('/repos/corp/sap-flow/issues/7/comments', { body: 'x' }), /\(404\) as ari-home/);
    await assert.rejects(api.put('/repos/corp/sap-flow/pulls/7/merge', {}), /\(404\) as ari-home/);
    assert.deepEqual(w.sent.filter((s) => !s.startsWith('GET') && s.endsWith('corp-token')), []);
  });

  it('remembers that every account said no, rather than asking them all again on every poll', async () => {
    const w = world({
      gh: { 'ari-home': 'home-token', 'ari-corp': 'corp-token' },
      sees: { 'home-token': [], 'corp-token': [] },
      workers: { 'corp/app': 'ari-home' },
    });
    const api = w.github.api();
    for (let i = 0; i < 3; i++) assert.equal(await api.fetch('/repos/corp/app/pulls/1'), null);
    assert.equal(w.sent.filter((s) => s.startsWith('GET /repos/corp/app ')).length, 2);
    assert.equal(w.sent.filter((s) => s.startsWith('GET /repos/corp/app/pulls/1 ')).length, 3);
    // Check again in Settings asks them all afresh.
    assert.equal((await w.github.check('corp/app', 'ari-home'))?.access, false);
    assert.equal(w.sent.filter((s) => s.startsWith('GET /repos/corp/app ')).length, 4);
    // So does the Watch PR switch, through forget, once an account can read it.
    w.sees['corp-token']!.push('corp/app');
    assert.equal(await api.fetch('/repos/corp/app/pulls/1'), null);
    api.forget('corp/app');
    assert.equal((await api.fetch<{ full_name: string }>('/repos/corp/app/pulls/1'))?.full_name, 'corp/app');
  });

  it("throws GitHubNoAnswer when GitHub gives no answer, apart from a no", async () => {
    const w = world({ gh: { ari: 'ari-token' }, sees: { 'ari-token': [] }, answers: { 'acme/down': 503 }, workers: { 'acme/down': 'ari', 'acme/hidden': 'ari' } });
    const api = w.github.api();
    await assert.rejects(api.fetch('/repos/acme/down/pulls/1'), GitHubNoAnswer);
    w.flaky.offline = true;
    await assert.rejects(api.fetch('/repos/acme/hidden/pulls/1'), GitHubNoAnswer);
    w.flaky.offline = false;
    await assert.rejects(api.patch('/repos/acme/hidden/pulls/1', {}), (err) => !(err instanceof GitHubNoAnswer) && /\(404\)/.test((err as Error).message));
  });

  it('moves past a saved connection that an organisation blocks to a gh account that can read the repo', async () => {
    const restricts: Record<string, string[]> = {};
    const w = world({
      gh: { 'ari-home': 'home-token', 'ari-corp': 'corp-token' },
      sees: { 'home-token': [], 'corp-token': ['corp/app'], 'work-token': ['corp/app'] },
      restricts,
      workers: { 'corp/app': 'ari-home' },
    });
    await w.github.finish('work-token', 's-corp/app');
    // corp turns on OAuth App access restrictions after the repo was connected.
    restricts['work-token'] = ['corp/app'];
    w.github.reset();
    assert.deepEqual(await w.github.check('corp/app', 'ari-home'), {
      login: 'ari-corp',
      via: 'gh',
      access: true,
      orgBlocked: { org: 'corp', login: 'work' },
    });
    assert.equal((await w.github.api().fetch<{ full_name: string }>('/repos/corp/app/pulls/2'))?.full_name, 'corp/app');
    assert.ok(w.sent.includes('GET /repos/corp/app/pulls/2 corp-token'));
  });

  it("says no only when every account does, and doesn't drop a PR an organisation's block hides", async () => {
    const w = world({
      gh: { 'ari-home': 'home-token' },
      sees: { 'home-token': [], 'work-token': ['corp/app'] },
      restricts: { 'work-token': ['corp/app'] },
      workers: { 'corp/app': 'ari-home' },
    });
    await w.github.finish('work-token', 's-other/thing');
    writeFileSync(join(w.dir, 'repos.json'), JSON.stringify({ 'corp/app': 'work' }));
    assert.deepEqual(await w.github.check('corp/app', 'ari-home'), {
      login: 'work',
      via: 'connected',
      access: false,
      orgBlocked: { org: 'corp', login: 'work' },
    });
    // The PR is not gone, only out of reach, so the watcher keeps it.
    await assert.rejects(w.github.api().fetch('/repos/corp/app/pulls/2'), {
      message: "corp hasn't approved The Agent Office for work. Ask an owner of corp to approve it, or sign in to gh as an account that can read corp/app.",
    });
  });

  it("doesn't save a connection the repo's organisation blocks, and says which gh account reads it instead", async () => {
    const w = world({
      gh: { 'ari-home': 'home-token', 'ari-corp': 'corp-token' },
      sees: { 'home-token': [], 'corp-token': ['corp/app'], 'work-token': [] },
      restricts: { 'work-token': ['corp/app'] },
      workers: { 'corp/app': 'ari-home' },
    });
    assert.deepEqual(await w.github.finish('work-token', 's-corp/app'), { repo: 'corp/app', login: 'work', blocked: { org: 'corp', readAs: 'ari-corp' } });
    assert.equal(existsSync(join(w.dir, 'work.json')), false);
    assert.equal(existsSync(join(w.dir, 'repos.json')), false);
    // The row says so too, until the office is restarted or the repo is connected again.
    assert.deepEqual(await w.github.check('corp/app', 'ari-home'), {
      login: 'ari-corp',
      via: 'gh',
      access: true,
      orgBlocked: { org: 'corp', login: 'work' },
    });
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
    assert.ok(w.sent.filter((s) => s === 'GET /repos/ari-home/office/pulls/1 home-token').length === 2);
  });
});

