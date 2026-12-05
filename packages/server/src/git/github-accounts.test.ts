import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DEFAULT_CONFIG } from '../config.js';
import type { RepoChoice } from '../protocol.js';
import { RunError, type RunResult } from '../util.js';
import { GitHubAccounts, parseRemote, sshGreetingLogin, type WatcherGitHub } from './github-accounts.js';

describe('parseRemote', () => {
  it('reads HTTPS remotes, with or without .git and a user', () => {
    assert.deepEqual(parseRemote('https://github.com/acme/app.git\n'), { kind: 'https', host: 'github.com', user: null, repo: 'acme/app' });
    assert.deepEqual(parseRemote('https://ari@GitHub.com/acme/app'), { kind: 'https', host: 'github.com', user: null, repo: 'acme/app' });
  });

  it('reads SSH remotes in both spellings', () => {
    assert.deepEqual(parseRemote('git@github.com:acme/app.git'), { kind: 'ssh', host: 'github.com', user: 'git', repo: 'acme/app' });
    assert.deepEqual(parseRemote('ssh://git@github.com:22/acme/app.git'), { kind: 'ssh', host: 'github.com', user: 'git', repo: 'acme/app' });
  });

  it('keeps an SSH host alias as written', () => {
    assert.deepEqual(parseRemote('git@github-work:acme/my.app.git'), { kind: 'ssh', host: 'github-work', user: 'git', repo: 'acme/my.app' });
  });

  it('reads non-GitHub remotes too, and nothing from a local path', () => {
    assert.equal(parseRemote('https://gitlab.com/acme/app.git')?.host, 'gitlab.com');
    assert.equal(parseRemote('/Users/me/bare/app.git'), null);
    assert.equal(parseRemote(''), null);
  });
});

describe('sshGreetingLogin', () => {
  it("reads the login from GitHub's greeting", () => {
    assert.equal(sshGreetingLogin("Hi ari-home! You've successfully authenticated, but GitHub does not provide shell access."), 'ari-home');
    assert.equal(sshGreetingLogin('Permission denied (publickey).'), null);
  });
});

const result = (stdout: string): RunResult => ({ stdout, stderr: '', code: 0 });
const failed = (stderr: string, code = 1) => new RunError('failed', { stdout: '', stderr, code });

/** A pretend Mac: each repo's origin, an SSH config with one alias, and who gh and the SSH key are. */
function fakeRun(
  origins: Record<string, string>,
  opts: { denied?: string[]; sshCommands?: Record<string, string>; ghTokens?: Record<string, string>; ghSignedIn?: string } = {},
) {
  const calls: string[] = [];
  const run = async (cmd: string, args: string[], o: { cwd?: string } = {}): Promise<RunResult> => {
    const line = `${cmd} ${args.join(' ')}`;
    calls.push(line);
    if (line === 'git remote get-url origin') {
      const url = origins[o.cwd ?? ''];
      if (!url) throw failed("error: No such remote 'origin'", 2);
      return result(`${url}\n`);
    }
    if (line === 'git config core.sshCommand') {
      const custom = opts.sshCommands?.[o.cwd ?? ''];
      if (!custom) throw failed('', 1);
      return result(`${custom}\n`);
    }
    // A repo's own sshCommand, run through sh: the key file says whose it is.
    if (cmd === 'sh' && args[0] === '-c') {
      const key = /-i "([^"]+)"/.exec(args[1]!)?.[1] ?? '';
      throw failed(`Hi ${key.endsWith('work key') ? 'ari-work' : 'ari-home'}! You've successfully authenticated, but GitHub does not provide shell access.`);
    }
    if (line === 'ssh -G github-work') return result('user git\nhostname github.com\nport 22\n');
    if (line.startsWith('ssh -G ')) return result(`hostname ${args[1]}\n`);
    if (line.endsWith('git@github-work')) throw failed("Hi ari-work! You've successfully authenticated, but GitHub does not provide shell access.");
    if (line.startsWith('git ls-remote')) {
      if (opts.denied?.includes(o.cwd ?? '')) throw failed('ERROR: Repository not found.', 128);
      return result('abc\tHEAD\n');
    }
    if (line === 'gh api user --hostname github.com --jq .login') return result('ari-home\n');
    // gh's sign-ins on this Mac, by login, and the one it is signed in as.
    if (line.startsWith('gh auth token --hostname ')) {
      const login = args[5] ?? opts.ghSignedIn ?? '';
      const token = opts.ghTokens?.[login];
      if (!token) throw failed(`no oauth token found for ${args[2]}${args[5] ? ` account ${login}` : ''}`);
      return result(`${token}\n`);
    }
    if (line.startsWith('gh api repos/')) {
      if (opts.denied?.some((d) => line.includes(d))) throw failed('HTTP 404: Not Found', 1);
      return result(`${args[1]!.slice('repos/'.length)}\n`);
    }
    throw new Error(`unexpected: ${line}`);
  };
  return { run, calls };
}

/** The PR watcher's GitHub: reads each repo as its workers' login, and sees `readable`; `unknown` ones get no answer. */
function fakeWatcher(readable: string[], opts: { unknown?: string[] } = {}): WatcherGitHub & { asked: string[]; bump: () => void } {
  const asked: string[] = [];
  let version = 0;
  return {
    asked,
    bump: () => void version++,
    version: () => String(version),
    check: async (repo, workersLogin) => {
      asked.push(`${repo} as ${workersLogin}`);
      return { login: workersLogin, via: 'gh', access: opts.unknown?.includes(repo) ? null : readable.includes(repo) };
    },
  };
}

const repo = (name: string): RepoChoice => ({ name, path: `/code/${name}`, baseBranch: 'main', isDefault: false });
const cfg = () => structuredClone(DEFAULT_CONFIG);

describe('GitHubAccounts', () => {
  it("names the workers' and the PR watcher's accounts per repo, the watcher's asked for the workers' login", async () => {
    const { run } = fakeRun({
      '/code/app': 'https://github.com/acme/app.git',
      '/code/secret': 'git@github-work:acme/secret.git',
      '/code/lab': 'https://gitlab.com/acme/lab.git',
    });
    const watcher = fakeWatcher(['acme/app']);
    const repos = await new GitHubAccounts(cfg(), watcher, { run }).check([repo('app'), repo('secret'), repo('lab'), repo('bare')]);
    assert.deepEqual(repos, [
      {
        name: 'app', path: '/code/app', github: 'acme/app',
        workers: { login: 'ari-home', access: true, via: 'gh', alias: null },
        watcher: { login: 'ari-home', access: true, via: 'gh' },
      },
      {
        name: 'secret', path: '/code/secret', github: 'acme/secret',
        workers: { login: 'ari-work', access: true, via: 'ssh', alias: 'github-work' },
        watcher: { login: 'ari-work', access: false, via: 'gh' },
      },
      { name: 'lab', path: '/code/lab', github: null, workers: null, watcher: null },
      { name: 'bare', path: '/code/bare', github: null, workers: null, watcher: null },
    ]);
    assert.deepEqual(watcher.asked.sort(), ['acme/app as ari-home', 'acme/secret as ari-work']);
  });

  it('says when the workers account cannot reach the repo either', async () => {
    const { run } = fakeRun({ '/code/app': 'https://github.com/acme/app.git' }, { denied: ['acme/app'] });
    const [app] = await new GitHubAccounts(cfg(), fakeWatcher([]), { run }).check([repo('app')]);
    assert.equal(app!.workers?.access, false);
    assert.equal(app!.watcher?.access, false);
  });

  it('asks who gh is once per host, and holds the answer until Check again', async () => {
    const { run, calls } = fakeRun({ '/code/a': 'https://github.com/acme/a.git', '/code/b': 'https://github.com/acme/b.git' });
    const accounts = new GitHubAccounts(cfg(), fakeWatcher(['acme/a', 'acme/b']), { run });
    await accounts.check([repo('a'), repo('b')]);
    assert.equal(calls.filter((c) => c.startsWith('gh api user')).length, 1);
    const before = calls.length;
    await accounts.check([repo('a'), repo('b')]);
    assert.equal(calls.length, before);
    await accounts.check([repo('a'), repo('b')], { refresh: true });
    assert.ok(calls.length > before);
  });

  it('asks the watcher again once a repo connection changes', async () => {
    const { run } = fakeRun({ '/code/app': 'https://github.com/acme/app.git' });
    const watcher = fakeWatcher(['acme/app']);
    const accounts = new GitHubAccounts(cfg(), watcher, { run });
    await accounts.check([repo('app')]);
    await accounts.check([repo('app')]);
    assert.equal(watcher.asked.length, 1);
    watcher.bump();
    await accounts.check([repo('app')]);
    assert.equal(watcher.asked.length, 2);
  });

  it("gives the PR watcher a repo's workers' login, sharing one look between polls at once", async () => {
    const { run, calls } = fakeRun({ '/code/app': 'https://github.com/acme/app.git', '/code/secret': 'git@github-work:acme/secret.git' });
    const accounts = new GitHubAccounts(cfg(), fakeWatcher([]), { run });
    const all = [repo('app'), repo('secret')];
    const logins = await Promise.all([accounts.workersLogin('acme/app', all), accounts.workersLogin('ACME/Secret', all), accounts.workersLogin('acme/none', all)]);
    assert.deepEqual(logins, ['ari-home', 'ari-work', null]);
    assert.equal(calls.filter((c) => c === 'git remote get-url origin').length, 2);
  });

  it("tells repos on one SSH alias apart by their own core.sshCommand, quoted key paths and all", async () => {
    const { run, calls } = fakeRun(
      { '/code/work': 'git@github-work:acme/work.git', '/code/home': 'git@github-work:ari/home.git' },
      { sshCommands: { '/code/work': 'ssh -i "/Users/me/My Keys/work key"', '/code/home': 'ssh -i "/Users/me/My Keys/home key"' } },
    );
    const [work, home] = await new GitHubAccounts(cfg(), fakeWatcher([]), { run }).check([repo('work'), repo('home')]);
    assert.equal(work!.workers?.login, 'ari-work');
    assert.equal(home!.workers?.login, 'ari-home');
    // Our arguments go after the repo's command as "$@", never pasted into the shell line.
    assert.ok(calls.includes('sh -c ssh -i "/Users/me/My Keys/work key" "$@" sh -T -o BatchMode=yes -o ConnectTimeout=5 git@github-work'));
  });
});

describe("a worker's GitHub token", () => {
  const origins = { '/code/app': 'https://github.com/acme/app.git', '/code/secret': 'git@github-work:acme/secret.git' };
  const tokens = { 'ari-home': 'gho_home', 'ari-work': 'gho_work' };
  const envFor = (path: string, opts: Parameters<typeof fakeRun>[1] = {}, config = cfg()) => {
    const { run } = fakeRun(origins, { ghTokens: tokens, ghSignedIn: 'ari-home', ...opts });
    return new GitHubAccounts(config, fakeWatcher([]), { run }).workerEnv(path, [repo('app'), repo('secret')]);
  };

  it("is the account the repo is pushed as, when gh is signed in as another", async () => {
    assert.deepEqual(await envFor('/code/secret'), { GH_TOKEN: 'gho_work' });
    assert.deepEqual(await envFor('/code/secret/'), { GH_TOKEN: 'gho_work' });
  });

  it('is nothing when gh already is that account, or the repo is pushed with gh', async () => {
    assert.deepEqual(await envFor('/code/secret', { ghSignedIn: 'ari-work' }), {});
    assert.deepEqual(await envFor('/code/app'), {});
  });

  it('is nothing when gh has no sign-in for that account, or the repo is not one the office knows', async () => {
    assert.deepEqual(await envFor('/code/secret', { ghTokens: { 'ari-home': 'gho_home' } }), {});
    assert.deepEqual(await envFor('/code/elsewhere'), {});
  });

  it('is the enterprise token on a GitHub Enterprise server', async () => {
    const config = cfg();
    config.github.host = 'github.acme.test';
    const { run } = fakeRun({ '/code/secret': 'git@github-work:acme/secret.git' }, { ghTokens: tokens, ghSignedIn: 'ari-home' });
    const accounts = new GitHubAccounts(config, fakeWatcher([]), {
      // The same Mac, with the alias pointing at the company's server.
      run: async (cmd, args, o) =>
        cmd === 'ssh' && args[0] === '-G' ? result('hostname github.acme.test\n') : run(cmd, args.map((a) => (a === 'github.acme.test' ? 'github.com' : a)), o),
    });
    assert.deepEqual(await accounts.workerEnv('/code/secret', [repo('secret')]), { GH_ENTERPRISE_TOKEN: 'gho_work' });
  });
});
