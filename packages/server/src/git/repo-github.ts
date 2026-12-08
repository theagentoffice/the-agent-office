import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { authDir, type Config } from '../config.js';
import type { GitHubApi } from '../agents/pr-watcher.js';
import type { OrgBlocked, RepoGitHubAccounts } from '../protocol.js';
import { run as runCommand, type RunResult } from '../util.js';

/** A `gh` token is asked for once in a while, not on every poll; a 401 drops it sooner. */
const GH_TTL_MS = 10 * 60_000;
const TIMEOUT_MS = 8_000;

/** A PR link's API path, `/repos/owner/repo/pulls/N`. */
function prPath(prUrl: string): string {
  const m = /github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)/.exec(prUrl);
  if (!m) throw new Error(`${prUrl} is not a GitHub PR link.`);
  return `/repos/${m[1]}/pulls/${m[2]}`;
}

type Run = (cmd: string, args: string[], opts?: { timeoutMs?: number }) => Promise<RunResult>;
type Watcher = NonNullable<RepoGitHubAccounts['watcher']>;

/** What the repo connections need from the office's GitHub sign-in: the same OAuth app as GitHub Issues, kept apart by state. */
export interface RepoSignIn {
  start(session: string | null | undefined, opts: { repo: string; login?: string }): Promise<string>;
  finishRepo(code: string, state: string | null): Promise<{ repo: string; accessToken: string }>;
  repoOf(state: string | null | undefined): string | null;
}

interface Token {
  token: string;
  login: string | null;
  via: Watcher['via'];
}

/** An account to try a repo as. `sure` when it is the repo's own account, so a 404 to it means the PR is gone, not that the account is wrong. */
type Candidate = Token & { sure: boolean };

/** The account a repo is read as, whether GitHub lets it, and a connected account the repo's organisation keeps out. */
type Picked = Candidate & { access: boolean | null; orgBlocked?: OrgBlocked };

/** GitHub's no, rather than no answer: 401, 404, or a 403 that is not a used-up rate limit. */
function refusal(res: { status: number; rateLimited: boolean }): boolean {
  return res.status === 401 || res.status === 404 || (res.status === 403 && !res.rateLimited);
}

/** The organisation behind GitHub's no to an OAuth app it has not approved, which is the repo's owner. */
function orgRestriction(repo: string, res: { status: number; body: unknown }): string | null {
  const message = (res.body as { message?: unknown } | null)?.message;
  return res.status === 403 && typeof message === 'string' && /OAuth App access restrictions/i.test(message) ? repo.split('/')[0]! : null;
}

/**
 * The GitHub accounts the PR watcher reads each repo's PRs as. They have
 * nothing to do with GitHub Issues, which is a ticket source: a repo is read
 * as the account it is worked as.
 *
 * For each repo, the first of these that GitHub lets read it, kept for a while:
 * 1. The account Connect to GitHub was last used with on that repo.
 * 2. A connected account with the workers' login.
 * 3. `gh`'s token for the workers' login, when `gh` is signed in as them.
 * 4. `gh`'s active account.
 * 5. Every other account `gh` is signed in as.
 * When none can, the first of them, so the repo is said to be refused only
 * once every account has said no.
 *
 * Connected tokens are kept in the user's auth folder, one file per login
 * with 0600 permissions, beside a map of repo to login.
 */
export class RepoGitHub {
  private readonly fetchFn: typeof fetch;
  private readonly run: Run;
  private readonly fixedDir: string | undefined;
  private readonly gh = new Map<string, { at: number; token: Token | null }>();
  /** Every login `gh` is signed in as, asked for as rarely as its tokens. */
  private ghAccounts: { at: number; logins: string[] } | null = null;
  /** Each repo's account that GitHub last let read it, with the workers' login and connections it was found with. */
  private readonly picked = new Map<string, { at: number; workers: string | null; changes: number; pick: Picked }>();
  /** Repos whose organisation refused the account Connect to GitHub came back with, which was not kept. */
  private readonly blocked = new Map<string, OrgBlocked>();
  /** Each repo's workers' login as last found, for when finding it fails, as when GitHub's SSH is down. */
  private readonly lastWorkers = new Map<string, string>();
  /** Bumped on every connect and disconnect, so answers worked out before one are not reused. */
  private changes = 0;

  constructor(
    private readonly cfg: Config,
    private readonly signIn: RepoSignIn,
    /** The login the workers in a repo push as, or null when there is no checkout of it here. */
    private readonly workersLogin: (repo: string) => Promise<string | null>,
    deps: { fetch?: typeof fetch; run?: Run; dir?: string } = {},
  ) {
    this.fetchFn = deps.fetch ?? fetch;
    this.run = deps.run ?? runCommand;
    this.fixedDir = deps.dir;
  }

  /** Looked up each time, so a user switch reads the new user's connections. */
  private get dir(): string {
    return this.fixedDir ?? join(authDir(), 'github-repos');
  }

  /** Changes when a connection does or the office user does, for caches of what the watcher can read. */
  version(): string {
    return `${this.dir}#${this.changes}`;
  }

  /** Forgets the `gh` tokens held in memory, for a user switch. */
  reset(): void {
    this.gh.clear();
    this.ghAccounts = null;
    this.picked.clear();
    this.blocked.clear();
    this.changes++;
  }

  /** GitHub's consent page for connecting a repo, suggesting the account its workers push as. */
  async connect(repo: string, session: string | null | undefined, login?: string | null): Promise<string> {
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error(`"${repo}" is not a GitHub repo. Give it as owner/repo.`);
    return this.signIn.start(session, { repo, ...(login ? { login } : {}) });
  }

  /** Whether a callback from GitHub belongs to a repo connection rather than GitHub Issues. */
  owns(state: string | null | undefined): boolean {
    return this.signIn.repoOf(state) !== null;
  }

  /**
   * Keeps the token GitHub sent back, as its account's, and reads the repo as
   * that account from now on. Unless the repo's organisation has not approved
   * The Agent Office: then it is not kept, so it does not stand in front of a
   * `gh` account that can read the repo, and `blocked` says which one does.
   */
  async finish(code: string, state: string | null): Promise<{ repo: string; login: string; blocked?: { org: string; readAs: string | null } }> {
    const { repo, accessToken } = await this.signIn.finishRepo(code, state);
    const user = await this.call<{ login?: string }>(accessToken, '/user');
    const login = user.ok ? user.body?.login : undefined;
    if (!login || !/^[\w-]+$/.test(login)) throw new Error('GitHub did not say which account signed in. Try Connect to GitHub again.');
    const key = repo.toLowerCase();
    this.changes++;
    const org = orgRestriction(repo, await this.call(accessToken, `/repos/${repo}`));
    if (org) {
      this.blocked.set(key, { org, login });
      const instead = await this.tokenFor(repo, await this.workersLogin(repo).catch(() => null), true);
      return { repo, login, blocked: { org, readAs: instead?.access ? instead.login : null } };
    }
    this.blocked.delete(key);
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    writeFileSync(join(this.dir, `${login}.json`), JSON.stringify({ login, accessToken }), { encoding: 'utf8', mode: 0o600 });
    this.saveRepos({ ...this.repos(), [key]: login });
    return { repo, login };
  }

  /** Forgets a connected account on this Mac, for every repo that used it. The grant stays in GitHub's settings until revoked there. */
  disconnect(login: string): void {
    if (!/^[\w-]+$/.test(login)) throw new Error(`"${login}" is not a GitHub login.`);
    rmSync(join(this.dir, `${login}.json`), { force: true });
    this.saveRepos(Object.fromEntries(Object.entries(this.repos()).filter(([, l]) => l !== login)));
    this.changes++;
  }

  /** The account the watcher reads a repo as, and whether it can: false when GitHub says no, null when it gave no answer. Asks GitHub afresh. */
  async check(repo: string, workersLogin: string | null): Promise<Watcher | null> {
    const picked = await this.tokenFor(repo, workersLogin, true);
    if (!picked) return null;
    return { login: picked.login, via: picked.via, access: picked.access, ...(picked.orgBlocked ? { orgBlocked: picked.orgBlocked } : {}) };
  }

  /**
   * The PR watcher's GitHub: each request goes out as the account its repo
   * is read as. The watcher stops watching a PR its fetch gets null for, so
   * null is kept for GitHub saying no to an account that could read the
   * repo, or to the repo's own account. Anything less certain throws, which
   * skips one poll: no answer (offline, 5xx, a used-up rate limit), no
   * account on hand, a no to a stand-in account because the workers' own
   * could not be found, or an organisation's block on The Agent Office.
   */
  api(): GitHubApi & { post<T>(path: string, body: unknown): Promise<T>; put<T>(path: string, body: unknown): Promise<T> } {
    const send = async <T>(path: string, init?: { method: string; body: unknown }): Promise<{ ok: boolean; body: T | null; refused: boolean; message: string }> => {
      const repo = /^\/repos\/([^/]+\/[^/?]+)/.exec(path)?.[1];
      if (!repo) return { ok: false, body: null, refused: true, message: `${path} is not a repo's API path.` };
      const key = repo.toLowerCase();
      const found = await this.workersLogin(repo).catch(() => null);
      if (found) this.lastWorkers.set(key, found);
      const workers = found ?? this.lastWorkers.get(key) ?? null;
      for (const retry of [false, true]) {
        const token = await this.tokenFor(repo, workers);
        if (!token) return { ok: false, body: null, refused: false, message: `No GitHub account here can read ${repo}. Connect it in Settings → Repos.` };
        const res = await this.call<T>(token.token, path, init);
        if (res.status === 401 && !retry) {
          this.dropGh(token);
          this.picked.delete(key);
          continue;
        }
        const no = refusal(res);
        // The account may have lost the repo: the next request tries them all again.
        if (no) this.picked.delete(key);
        const what = `${init?.method ?? 'GET'} ${path.split('?')[0]}`;
        const org = orgRestriction(repo, res);
        const refusedAs = org
          ? `${org} hasn't approved The Agent Office for ${token.login ?? 'this account'}. Ask an owner of ${org} to approve it, or sign in to gh as an account that can read ${repo}.`
          : `GitHub refused ${what} (${res.status}) as ${token.login ?? 'gh'}.`;
        return {
          ok: res.ok,
          body: res.body,
          refused: no && token.sure && !org,
          message: res.ok ? '' : res.status ? refusedAs : `GitHub did not answer ${what}.`,
        };
      }
      return { ok: false, body: null, refused: false, message: `GitHub would not take the token for ${repo}.` };
    };
    return {
      fetch: async <T>(path: string) => {
        const res = await send<T>(path);
        if (res.ok) return res.body;
        if (res.refused) return null;
        throw new Error(res.message);
      },
      patch: async <T>(path: string, body: unknown) => {
        const res = await send<T>(path, { method: 'PATCH', body });
        if (!res.ok) throw new Error(res.message);
        return res.body as T;
      },
      post: async <T>(path: string, body: unknown) => {
        const res = await send<T>(path, { method: 'POST', body });
        if (!res.ok) throw new Error(res.message);
        return res.body as T;
      },
      put: async <T>(path: string, body: unknown) => {
        const res = await send<T>(path, { method: 'PUT', body });
        if (!res.ok) throw new Error(res.message);
        return res.body as T;
      },
    };
  }

  /**
   * Automation's PRs (issue #418), opened and merged as the account the repo
   * is worked as here, never through the GitHub Issues app's token.
   */
  pulls(): {
    createPullRequest(repo: string, pr: { head: string; base: string; title: string; body: string }): Promise<string>;
    isOpen(prUrl: string): Promise<boolean>;
    /** Squash-merges a PR (issue #574). Throws when GitHub refuses. */
    merge(prUrl: string): Promise<void>;
  } {
    const api = this.api();
    return {
      createPullRequest: async (repo, pr) => (await api.post<{ html_url: string }>(`/repos/${repo}/pulls`, pr)).html_url,
      isOpen: async (prUrl) => {
        const pr = await api.fetch<{ state?: string }>(prPath(prUrl));
        if (!pr) throw new Error(`GitHub would not show ${prUrl}.`);
        return pr.state === 'open';
      },
      merge: async (prUrl) => {
        await api.put(`${prPath(prUrl)}/merge`, { merge_method: 'squash' });
      },
    };
  }

  /**
   * The account to read a repo as: the first candidate GitHub lets read it,
   * held for a while unless `fresh`. GitHub giving no answer stops the search
   * there, as no one can tell; refused by them all, the first tried.
   */
  private async tokenFor(repo: string, workersLogin: string | null, fresh = false): Promise<Picked | null> {
    const key = repo.toLowerCase();
    const held = this.picked.get(key);
    if (!fresh && held && held.workers === workersLogin && held.changes === this.changes && Date.now() - held.at < GH_TTL_MS) return held.pick;
    this.picked.delete(key);
    let orgBlocked = this.blocked.get(key);
    let first: Picked | null = null;
    for await (const candidate of this.candidates(repo, workersLogin)) {
      const res = await this.call(candidate.token, `/repos/${repo}`);
      const org = candidate.via === 'connected' ? orgRestriction(repo, res) : null;
      if (org && candidate.login) orgBlocked ??= { org, login: candidate.login };
      const blocked = orgBlocked ? { orgBlocked } : {};
      if (res.ok) {
        // It can read the repo, so its no to a PR there means the PR is gone.
        const pick: Picked = { ...candidate, sure: true, access: true, ...blocked };
        this.picked.set(key, { at: Date.now(), workers: workersLogin, changes: this.changes, pick });
        return pick;
      }
      if (res.status === 401) this.dropGh(candidate);
      if (!refusal(res)) return { ...candidate, access: null, ...blocked };
      first ??= { ...candidate, sure: candidate.sure && !org, access: false };
      if (orgBlocked) first.orgBlocked = orgBlocked;
    }
    return first;
  }

  /**
   * The accounts to try a repo as, in order, each token once: its connected
   * account, the workers' connected one, `gh`'s for the workers' login, `gh`'s
   * active account, then every other account `gh` is signed in as.
   */
  private async *candidates(repo: string, workersLogin: string | null): AsyncGenerator<Candidate> {
    const tried = new Set<string>();
    const untried = (t: Token | null): t is Token => !!t && !tried.has(t.token) && !!tried.add(t.token);
    for (const login of [this.repos()[repo.toLowerCase()], workersLogin]) {
      const token = login ? this.connected(login) : null;
      const connected: Token | null = token ? { token, login: login!, via: 'connected' } : null;
      if (untried(connected)) yield { ...connected, sure: true };
    }
    const theirs = workersLogin ? await this.ghToken(workersLogin) : null;
    if (untried(theirs)) yield { ...theirs, sure: true };
    const active = await this.ghToken(null);
    if (untried(active)) yield { ...active, sure: !!workersLogin && active.login === workersLogin };
    for (const login of await this.ghLogins()) {
      const other = await this.ghToken(login);
      if (untried(other)) yield { ...other, sure: login === workersLogin };
    }
  }

  /** Every login `gh` is signed in as on the GitHub host; none when `gh` is missing, or too old to list them. */
  private async ghLogins(): Promise<string[]> {
    const held = this.ghAccounts;
    if (held && Date.now() - held.at < GH_TTL_MS) return held.logins;
    let logins: string[] = [];
    try {
      const jq = '.hosts[][] | select(.state == "success") | .login';
      const { stdout } = await this.run('gh', ['auth', 'status', '--hostname', this.cfg.github.host, '--json', 'hosts', '--jq', jq], { timeoutMs: TIMEOUT_MS });
      logins = stdout.split('\n').map((l) => l.trim()).filter((l) => /^[\w-]+$/.test(l));
    } catch {
      // gh is missing, or older than auth status --json.
    }
    this.ghAccounts = { at: Date.now(), logins };
    return logins;
  }

  private connected(login: string): string | null {
    try {
      const saved = JSON.parse(readFileSync(join(this.dir, `${login}.json`), 'utf8')) as { accessToken?: unknown };
      return typeof saved.accessToken === 'string' && saved.accessToken ? saved.accessToken : null;
    } catch {
      return null;
    }
  }

  /** `gh`'s token for a login it is signed in as, or for its active account when `login` is null. */
  private async ghToken(login: string | null): Promise<Token | null> {
    const key = login ?? '';
    const held = this.gh.get(key);
    if (held && Date.now() - held.at < GH_TTL_MS) return held.token;
    const host = this.cfg.github.host;
    let token: Token | null = null;
    try {
      const { stdout } = await this.run('gh', ['auth', 'token', '--hostname', host, ...(login ? ['--user', login] : [])], { timeoutMs: TIMEOUT_MS });
      const value = stdout.trim();
      if (value) {
        let who = login;
        if (!who) {
          const user = await this.call<{ login?: string }>(value, '/user');
          who = user.body?.login ?? null;
        }
        token = { token: value, login: who, via: 'gh' };
      }
    } catch {
      // gh is missing, or not signed in as that login.
    }
    this.gh.set(key, { at: Date.now(), token });
    return token;
  }

  private dropGh(token: Token): void {
    if (token.via !== 'gh') return;
    for (const [key, held] of this.gh) if (held.token?.token === token.token) this.gh.delete(key);
  }

  private repos(): Record<string, string> {
    const path = join(this.dir, 'repos.json');
    if (!existsSync(path)) return {};
    try {
      const saved = JSON.parse(readFileSync(path, 'utf8')) as unknown;
      return saved && typeof saved === 'object' ? (saved as Record<string, string>) : {};
    } catch {
      return {};
    }
  }

  private saveRepos(map: Record<string, string>): void {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    writeFileSync(join(this.dir, 'repos.json'), JSON.stringify(map, null, 2), { encoding: 'utf8', mode: 0o600 });
  }

  private async call<T = unknown>(
    token: string,
    path: string,
    init?: { method: string; body: unknown },
  ): Promise<{ ok: boolean; status: number; rateLimited: boolean; body: T | null }> {
    try {
      const res = await this.fetchFn(`${this.cfg.github.apiUrl.replace(/\/+$/, '')}${path}`, {
        method: init?.method ?? 'GET',
        headers: {
          accept: 'application/vnd.github+json',
          authorization: `Bearer ${token}`,
          'x-github-api-version': '2022-11-28',
          ...(init ? { 'content-type': 'application/json' } : {}),
        },
        ...(init ? { body: JSON.stringify(init.body) } : {}),
      });
      const body = res.status === 204 ? null : ((await res.json().catch(() => null)) as T | null);
      const rateLimited = res.headers.get('x-ratelimit-remaining') === '0' || /rate limit/i.test((body as { message?: string } | null)?.message ?? '');
      return { ok: res.ok, status: res.status, rateLimited, body };
    } catch {
      // Offline, or GitHub is down: no answer, which is not a no.
      return { ok: false, status: 0, rateLimited: false, body: null };
    }
  }
}
