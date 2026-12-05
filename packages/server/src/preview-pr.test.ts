import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { EventBus } from './bus.js';
import { Previews } from './preview.js';
import { parsePr, PrCopies, withoutSecrets, type PrAsk, type PrInfo, type PrRun } from './preview-pr.js';
import type { Agent, PreviewState } from './protocol.js';

describe('parsePr', () => {
  it('reads a GitHub pull request link, with or without a page after it, and owner/repo#12', () => {
    assert.deepEqual(parsePr('https://github.com/Acme/App/pull/12'), { repo: 'acme/app', number: 12 });
    assert.deepEqual(parsePr(' https://github.com/acme/app/pull/12/files?w=1 '), { repo: 'acme/app', number: 12 });
    assert.deepEqual(parsePr('github.com/acme/app.js/pull/3#discussion_r1'), { repo: 'acme/app.js', number: 3 });
    assert.deepEqual(parsePr('acme/app#7'), { repo: 'acme/app', number: 7 });
  });
  it('is null for anything else', () => {
    for (const text of ['https://github.com/acme/app', 'https://github.com/acme/app/issues/12', 'https://gitlab.com/acme/app/pull/1', 'acme/app#0', '#12', 'pull 12', '']) assert.equal(parsePr(text), null, text);
  });
});

describe('withoutSecrets', () => {
  it('takes the user name, password or token out of every address', () => {
    assert.equal(
      withoutSecrets("fatal: Authentication failed for 'https://x-access-token:ghp_abc123@github.com/acme/app.git/'\nssh://git@host/x"),
      "fatal: Authentication failed for 'https://github.com/acme/app.git/'\nssh://host/x",
    );
  });
});

describe('PrCopies', () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'agent-office-pr-')));
  after(() => rmSync(home, { recursive: true, force: true }));
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

  // A repo on "GitHub" (a bare repo here) whose pull request 1 is a branch with a version file, and the office's checkout of it.
  const origin = join(home, 'origin.git');
  const seed = join(home, 'seed');
  const local = join(home, 'local');
  git(home, 'init', '--quiet', '--bare', '-b', 'main', origin);
  git(home, 'init', '--quiet', '-b', 'main', seed);
  for (const [k, v] of [['user.email', 't@example.com'], ['user.name', 'T'], ['commit.gpgsign', 'false']]) git(seed, 'config', k!, v!);
  writeFileSync(
    join(seed, 'server.cjs'),
    "const s = require('http').createServer((q, r) => r.end(require('fs').readFileSync('version.txt', 'utf8'))).listen(0, () => console.log('Local: http://localhost:' + s.address().port + '/'));",
  );
  writeFileSync(join(seed, 'package.json'), JSON.stringify({ scripts: { dev: 'node server.cjs' } }));
  writeFileSync(join(seed, 'version.txt'), 'main');
  git(seed, 'add', '.');
  git(seed, 'commit', '--quiet', '-m', 'main');
  git(seed, 'push', '--quiet', origin, 'main');
  git(home, 'clone', '--quiet', origin, local);
  /** Puts a new commit saying `version` on pull request `number`, and answers its sha. */
  const pushPr = (version: string, number = 1): string => {
    writeFileSync(join(seed, 'version.txt'), version);
    git(seed, 'commit', '--quiet', '-am', version);
    git(seed, 'push', '--quiet', '--force', origin, `HEAD:refs/pull/${number}/head`);
    return git(seed, 'rev-parse', 'HEAD');
  };

  /** `opts` can be changed between runs: where the office's checkout is, and what GitHub says of each pull request. */
  const office = (opts: { local?: string | null; info?: (number: number) => PrInfo; remoteUrl?: string } = {}) => {
    const bus = new EventBus();
    const previews = new Previews(bus);
    const root = join(home, `copies-${Math.random().toString(36).slice(2)}`);
    let saved: string | null = null;
    const installs: string[] = [];
    const copies = new PrCopies(bus, previews, {
      root,
      localRepo: async (repo) => (repo === 'acme/app' && opts.local !== null ? (opts.local ?? local) : null),
      lookUp: async (_repo, number) => (opts.info ? opts.info(number) : { state: 'OPEN', title: 'Show the version', sha: git(origin, 'rev-parse', `refs/pull/${number}/head`) }),
      remoteUrl: () => opts.remoteUrl ?? origin,
      install: async (dir) => void installs.push(dir),
      saved: { get: () => saved, set: (json) => void (saved = json) },
    });
    return { bus, previews, copies, root, installs, dir: join(root, 'a1') };
  };
  const running = (run: PrRun): { state: PreviewState; local: boolean } => {
    assert.ok('state' in run, JSON.stringify(run));
    assert.equal(run.state.status, 'running', run.state.error ?? '');
    return run;
  };
  const page = async (state: PreviewState) => (await fetch(state.url!)).text();

  it('runs an open pull request from a worktree of the office’s checkout, with no branch, and moves it to a newer commit', async () => {
    const first = pushPr('pr one');
    const { previews, copies, installs, dir } = office();
    try {
      const run = running(await copies.run('a1', 'https://github.com/acme/app/pull/1', ''));
      assert.equal(run.local, true);
      assert.deepEqual(run.state.pr, { repo: 'acme/app', number: 1, sha: first });
      assert.equal(await page(run.state), 'pr one');
      assert.equal(git(dir, 'branch', '--show-current'), '', 'no branch');
      assert.match(git(local, 'worktree', 'list'), new RegExp(dir));
      assert.deepEqual(installs, [dir]);

      // Asked again on the same commit, it is left running as it is.
      assert.equal(running(await copies.run('a1', 'acme/app#1', '')).state.url, run.state.url);
      assert.equal(installs.length, 1);

      const second = pushPr('pr two');
      const moved = running(await copies.run('a1', 'acme/app#1', ''));
      assert.equal(moved.state.pr?.sha, second);
      assert.equal(await page(moved.state), 'pr two');
      assert.equal(installs.length, 2);
    } finally {
      previews.stopAll();
      await copies.removeAll();
    }
  });

  it('clones a repo that isn’t set up here', async () => {
    const sha = pushPr('pr cloned');
    const { previews, copies, dir } = office({ local: null });
    try {
      const run = running(await copies.run('a1', 'acme/app#1', ''));
      assert.equal(run.local, false);
      assert.equal(run.state.pr?.sha, sha);
      assert.equal(await page(run.state), 'pr cloned');
      assert.equal(git(dir, 'remote', 'get-url', 'origin'), origin);
      assert.ok(!git(local, 'worktree', 'list').includes(dir), 'not a worktree of anything');
    } finally {
      previews.stopAll();
      await copies.removeAll();
    }
  });

  it('deletes the copy and stops its app when the worker gets a folder of its own, and when it leaves', async () => {
    pushPr('pr cleanup');
    const { bus, previews, copies, dir } = office();
    const run = running(await copies.run('a1', 'acme/app#1', ''));
    bus.emit({ type: 'agent.updated', agent: { id: 'a1', branch: '' } as Agent });
    assert.ok(existsSync(dir), 'kept while the worker has no folder');
    bus.emit({ type: 'agent.updated', agent: { id: 'a1', branch: 'feat/a1' } as Agent });
    for (let i = 0; i < 100 && existsSync(dir); i++) await new Promise((r) => setTimeout(r, 20));
    assert.ok(!existsSync(dir), 'the copy is gone');
    assert.equal(previews.state('a1').status, 'stopped');
    assert.ok(!git(local, 'worktree', 'list').includes(dir), 'and git forgot it');
    await assert.rejects(fetch(run.state.url!));

    running(await copies.run('a1', 'acme/app#1', 'feat/a1'));
    bus.emit({ type: 'agent.updated', agent: { id: 'a1', branch: 'feat/a1' } as Agent });
    assert.ok(existsSync(dir), 'a copy made with its folder stays');
    bus.emit({ type: 'agent.removed', agentId: 'a1' });
    for (let i = 0; i < 100 && existsSync(dir); i++) await new Promise((r) => setTimeout(r, 20));
    assert.ok(!existsSync(dir));
  });

  it('deletes every copy as the office closes, and any left from before as it starts', async () => {
    pushPr('pr close');
    const { previews, copies, root, dir } = office({ local: null });
    running(await copies.run('a1', 'acme/app#1', ''));
    previews.stopAll();
    await copies.removeAll();
    assert.ok(!existsSync(dir));

    // One left by an office that didn't close cleanly.
    mkdirSync(join(root, 'old'), { recursive: true });
    const next = new PrCopies(new EventBus(), previews, { root, localRepo: async () => null });
    await next.run('a1', 'not a link', '');
    assert.ok(!existsSync(root));
  });

  it('removes a worktree an office left behind from its checkout as the next office starts', async () => {
    pushPr('pr left');
    const { previews, copies, root, dir } = office();
    running(await copies.run('a1', 'acme/app#1', ''));
    previews.stopAll();
    // Killed: nothing removed. The next office clears it before its first run.
    const next = new PrCopies(new EventBus(), new Previews(new EventBus()), { root, localRepo: async () => local });
    await next.run('a2', 'not a link', '');
    assert.ok(!existsSync(dir));
    assert.ok(!git(local, 'worktree', 'list').includes(dir), 'git forgot it');
    assert.equal(git(local, 'for-each-ref', 'refs/agent-office'), '', 'and its ref');
  });

  it('runs each worker’s own pull request from one checkout at once, leaving the user’s FETCH_HEAD alone', async () => {
    const one = pushPr('pr one', 1);
    git(seed, 'checkout', '--quiet', '-b', 'two', 'main');
    const two = pushPr('pr two', 2);
    git(seed, 'checkout', '--quiet', 'main');
    git(local, 'fetch', '--quiet', 'origin', 'main');
    const fetchHead = readFileSync(join(local, '.git', 'FETCH_HEAD'), 'utf8');
    const { previews, copies, root } = office();
    try {
      const [a, b] = await Promise.all([copies.run('a1', 'acme/app#1', ''), copies.run('b1', 'acme/app#2', '')]);
      assert.equal(running(a).state.pr?.sha, one);
      assert.equal(running(b).state.pr?.sha, two);
      assert.equal(await page(running(a).state), 'pr one');
      assert.equal(await page(running(b).state), 'pr two');
      assert.equal(git(join(root, 'a1'), 'rev-parse', 'HEAD'), one);
      assert.equal(readFileSync(join(local, '.git', 'FETCH_HEAD'), 'utf8'), fetchHead);
    } finally {
      previews.stopAll();
      await copies.removeAll();
    }
    assert.equal(git(local, 'for-each-ref', 'refs/agent-office'), '', 'their refs go with them');
  });

  it('starts over when asked again after a copy failed', async () => {
    pushPr('pr retry');
    const opts: { local: string } = { local: join(home, 'nowhere') };
    const { previews, copies, dir } = office(opts);
    try {
      const failed = await copies.run('a1', 'acme/app#1', '');
      assert.ok('state' in failed);
      assert.equal(failed.state.status, 'error');
      assert.ok(!existsSync(dir));
      opts.local = local;
      assert.equal(await page(running(await copies.run('a1', 'acme/app#1', '')).state), 'pr retry');
    } finally {
      previews.stopAll();
      await copies.removeAll();
    }
  });

  it('asks before copying and installing, and runs nothing when the answer is no', async () => {
    pushPr('pr ask');
    const { copies, installs, dir, previews } = office();
    const asked: PrAsk[] = [];
    const run = await copies.run('a1', 'acme/app#1', '', async (pr) => (asked.push(pr), false));
    assert.deepEqual(asked, [{ repo: 'acme/app', number: 1, title: 'Show the version' }]);
    assert.deepEqual(run, { error: 'The user said no, so acme/app#1 was not run.' });
    assert.deepEqual(installs, []);
    assert.ok(!existsSync(dir));
    assert.equal(previews.state('a1').status, 'stopped');
  });

  it('says a fetch failed without the address it used, token and all', async () => {
    const { copies } = office({ local: null, remoteUrl: 'https://x-access-token:ghp_secret123@127.0.0.1:9/acme/app.git' });
    const run = await copies.run('a1', 'acme/app#1', '');
    assert.ok('state' in run);
    assert.equal(run.state.error, 'acme/app#1 could not be got ready to run. Git couldn’t fetch acme/app#1. Check that this computer can read the repo on GitHub.');
  });

  it('runs nothing for a merged pull request, stops what ran before, and offers the environments kept for its repo', async () => {
    pushPr('pr before');
    const merged = (n: number): PrInfo => (n === 2 ? { state: 'MERGED', title: 'Done', sha: 'abc' } : { state: 'OPEN', title: 'Show the version', sha: git(origin, 'rev-parse', `refs/pull/${n}/head`) });
    const { copies, previews } = office({ info: merged });
    running(await copies.run('a1', 'acme/app#1', ''));
    assert.deepEqual(await copies.run('a1', 'acme/app#2', ''), { merged: { repo: 'acme/app', number: 2, title: 'Done', environments: {} } });
    assert.equal(previews.state('a1').status, 'stopped', 'the tab no longer shows #1');

    assert.deepEqual(await copies.keepEnvironment('https://github.com/Acme/App/pull/2', 'staging', 'https://staging.example.com/'), { repo: 'acme/app' });
    await copies.keepEnvironment('acme/app#2', 'prod', 'https://example.com/');
    assert.match((await copies.keepEnvironment('acme/app#1', 'evil', 'https://evil.example/') as { error: string }).error, /acme\/app#1 is not merged/);
    assert.match((await copies.keepEnvironment('nope', 'x', 'https://x.example/') as { error: string }).error, /not a pull request/);
    const run = await copies.run('a1', 'acme/app#2', '');
    assert.ok('merged' in run);
    assert.deepEqual(run.merged.environments, { staging: 'https://staging.example.com/', prod: 'https://example.com/' });
    await copies.removeAll();
  });

  it('says why for a closed pull request, one GitHub can’t find, and what isn’t one', async () => {
    const closed = office({ info: () => ({ state: 'CLOSED', title: 'No', sha: 'abc' }) });
    assert.match((await closed.copies.run('a1', 'acme/app#1', '') as { error: string }).error, /closed without being merged/);
    const missing = office({
      info: () => {
        throw new Error('Could not resolve to a PullRequest');
      },
    });
    assert.match((await missing.copies.run('a1', 'acme/app#99', '') as { error: string }).error, /Couldn’t read acme\/app#99 on GitHub: Could not resolve/);
    assert.match((await missing.copies.run('a1', 'not a link', '') as { error: string }).error, /not a pull request/);
  });

  it('says what went wrong getting a copy ready, in the tab', async () => {
    const { copies, previews } = office({ local: join(home, 'nowhere') });
    const run = await copies.run('a1', 'acme/app#1', '');
    assert.ok('state' in run);
    assert.equal(run.state.status, 'error');
    assert.match(run.state.error ?? '', /^acme\/app#1 could not be got ready to run\. Git couldn’t fetch acme\/app#1\./);
    assert.equal(previews.state('a1').pr?.number, 1);
  });
});
