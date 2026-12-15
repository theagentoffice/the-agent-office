import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expandPath, rememberRepo, type Config } from '../config.js';
import type { RepoChoice, RepoLookup } from '../protocol.js';
import { run } from '../util.js';
import { describeRepo, forgetRepoCache } from './repos.js';

/**
 * A repo named the way people pass them around: `owner/name`, a GitHub link
 * (https or ssh), or any other git URL. `github` is `owner/name` when it is on
 * GitHub, so the GitHub CLI can clone it with the sign-in it already has.
 */
export interface RepoRef {
  url: string;
  name: string;
  github: string | null;
}

const SEGMENT = /^[A-Za-z0-9._-]+$/;

/**
 * Reads a repo reference out of what was typed into the hire panel, or null
 * when it is not one — a local path, or nothing recognisable. Anything that
 * looks like a path on disk (starting with /, ~ or .) is left to be a path.
 */
export function parseRepoRef(raw: string): RepoRef | null {
  const input = raw.trim();
  if (!input || /^[/~.]/.test(input) || /\s/.test(input)) return null;

  const named = (owner: string, repo: string, url: string): RepoRef | null => {
    const name = repo.replace(/\.git$/, '');
    if (!SEGMENT.test(owner) || !SEGMENT.test(name) || name === '.' || name === '..') return null;
    return { url, name, github: `${owner}/${name}` };
  };

  // owner/name
  let m = /^([^/:@]+)\/([^/:@]+)$/.exec(input);
  if (m) return named(m[1]!, m[2]!, `https://github.com/${m[1]}/${m[2]!.replace(/\.git$/, '')}.git`);

  // https://github.com/owner/name, with or without .git or a trailing /tree/... path
  m = /^https?:\/\/(?:www\.)?github\.com\/([^/]+)\/([^/#?]+)/i.exec(input);
  if (m) return named(m[1]!, m[2]!, `https://github.com/${m[1]}/${m[2]!.replace(/\.git$/, '')}.git`);

  // git@github.com:owner/name.git
  m = /^git@github\.com:([^/]+)\/([^/]+?)(?:\.git)?$/i.exec(input);
  if (m) return named(m[1]!, m[2]!, input);

  // Any other git URL: https://host/.../name(.git) or user@host:.../name(.git)
  m = /^(?:https?:\/\/[^/]+\/|[\w.-]+@[\w.-]+:)(?:[^\s]*\/)?([^/\s]+?)(?:\.git)?\/?$/.exec(input);
  if (m && SEGMENT.test(m[1]!)) return { url: input, name: m[1]!, github: null };

  return null;
}

/**
 * Where new clones go: the folder set in Settings, else the first repo folder
 * that exists, else the folder the repos already in use live in, else the
 * first repo folder listed (created on the first clone).
 */
export function cloneRoot(cfg: Config): string {
  if (cfg.repos.cloneInto?.trim()) return expandPath(cfg.repos.cloneInto);
  const roots = cfg.repos.roots.map(expandPath);
  const existing = roots.find((r) => existsSync(r));
  if (existing) return existing;
  const besideKnown = cfg.repos.known.map((r) => dirname(expandPath(r.path))).find((d) => existsSync(d));
  return besideKnown ?? roots[0] ?? expandPath('~/Develop');
}

/** What the hire panel needs to know before it offers to clone. */
export function lookUpRepo(cfg: Config, raw: string): RepoLookup {
  const ref = parseRepoRef(raw);
  if (!ref) return { kind: 'path' };
  const target = join(cloneRoot(cfg), ref.name);
  return {
    kind: 'remote',
    name: ref.github ?? ref.url,
    target,
    alreadyCloned: existsSync(join(target, '.git')),
  };
}

/**
 * The repo among these whose `origin` is the one named, or null. A checkout
 * of owner/repo under another folder name still counts, so naming a repo by
 * its GitHub name never clones a second copy of one the user already has.
 */
export async function findCloned(repos: RepoChoice[], ref: RepoRef): Promise<RepoChoice | null> {
  const same = (url: string): boolean => {
    const theirs = parseRepoRef(url);
    if (ref.github) return theirs?.github?.toLowerCase() === ref.github.toLowerCase();
    return url.replace(/\.git$/, '') === ref.url.replace(/\.git$/, '');
  };
  const origins = await Promise.all(repos.map(async (repo) => {
    try {
      const { stdout } = await run('git', ['remote', 'get-url', 'origin'], { cwd: repo.path, timeoutMs: 10_000 });
      return same(stdout.trim()) ? repo : null;
    } catch {
      return null; // No origin.
    }
  }));
  return origins.find((r) => r !== null) ?? null;
}

/** Clones already under way, by target folder, so two clicks share one clone. */
const inFlight = new Map<string, Promise<RepoChoice>>();

/**
 * Clones a repo into the clone folder and remembers it, so it stays in the
 * picker. A repo already cloned there is used as it is. Never waits on a
 * password prompt: without access it fails, and says how to get access.
 */
export function cloneRepo(cfg: Config, raw: string): Promise<RepoChoice> {
  const ref = parseRepoRef(raw);
  if (!ref) throw new Error(`"${raw.trim()}" is not a repo name or link. Use owner/name, a GitHub link, or a folder on this Mac.`);
  const root = cloneRoot(cfg);
  const target = join(root, ref.name);

  const running = inFlight.get(target);
  if (running) return running;
  const job = (async (): Promise<RepoChoice> => {
    if (existsSync(target)) {
      if (!existsSync(join(target, '.git'))) {
        throw new Error(`${target} already exists and is not a git repository. Move it, or pick a different clone folder in Settings.`);
      }
    } else {
      mkdirSync(root, { recursive: true });
      const env = { ...process.env, GIT_TERMINAL_PROMPT: '0' };
      const timeoutMs = 15 * 60_000;
      try {
        if (ref.github && (await hasGitHubCli())) {
          await run('gh', ['repo', 'clone', ref.github, target], { env, timeoutMs });
        } else {
          await run('git', ['clone', ref.url, target], { env, timeoutMs });
        }
      } catch (err) {
        throw new Error(explainCloneFailure(ref, (err as Error).message));
      }
    }
    const repo = await describeRepo(target);
    rememberRepo({ path: repo.path, baseBranch: repo.baseBranch });
    forgetRepoCache();
    return repo;
  })();
  inFlight.set(target, job);
  void job.finally(() => inFlight.delete(target)).catch(() => undefined);
  return job;
}

export async function hasGitHubCli(): Promise<boolean> {
  try {
    await run('gh', ['--version'], { timeoutMs: 5_000 });
    return true;
  } catch {
    return false;
  }
}

/**
 * GitHub as a goal's new repos need it (issue #72), through the GitHub CLI's
 * own sign-in: the account the office already pushes and clones as.
 */
export interface RepoMaker {
  /** Who gh is signed in as, or null when it isn't, or isn't installed. */
  login(): Promise<string | null>;
  /** Whether owner/name is on GitHub already, or null when GitHub can't say. */
  exists(github: string): Promise<boolean | null>;
  /**
   * Makes owner/name, private, with a README so it has a branch to start
   * from. One already there is left as it is, as when an approval that made
   * it stopped before cloning it. Throws what went wrong, in words.
   */
  create(github: string): Promise<void>;
}

export const ghRepoMaker: RepoMaker = {
  async login() {
    try {
      const { stdout } = await run('gh', ['api', 'user', '--jq', '.login'], { timeoutMs: 15_000 });
      return stdout.trim() || null;
    } catch {
      return null;
    }
  },
  async exists(github) {
    try {
      await run('gh', ['repo', 'view', github, '--json', 'name'], { timeoutMs: 15_000 });
      return true;
    } catch (err) {
      return /could not resolve to a repository|not found/i.test((err as Error).message) ? false : null;
    }
  },
  async create(github) {
    if (!(await hasGitHubCli())) throw new Error('Making a repo needs the GitHub CLI: install gh, then sign in with `gh auth login` in a terminal.');
    try {
      await run('gh', ['repo', 'create', github, '--private', '--add-readme'], { env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }, timeoutMs: 60_000 });
    } catch (err) {
      const message = (err as Error).message;
      if (/already exists/i.test(message)) return;
      if (/not logged in|gh auth login|authentication/i.test(message)) throw new Error('gh is not signed in to GitHub. Sign in with `gh auth login` in a terminal.');
      if (/permission|forbidden|403/i.test(message)) throw new Error(`GitHub refused: the account gh is signed in as can't make repos in ${github.split('/')[0]}.`);
      throw new Error(message.split('\n')[0]!);
    }
  },
};

/** Turns git's and gh's wording into what to do about it. */
export function explainCloneFailure(ref: RepoRef, message: string): string {
  const what = ref.github ?? ref.url;
  if (/not found|could not read username|authentication failed|terminal prompts disabled|permission denied|could not resolve to a repository/i.test(message)) {
    return ref.github
      ? `Could not clone ${what}: GitHub says it does not exist or you do not have access. Check the name, or sign in with \`gh auth login\` in a terminal.`
      : `Could not clone ${what}: the server refused, or the repo does not exist. Check the link and that you can clone it in a terminal.`;
  }
  if (/could not resolve host|network|timed out|unable to access/i.test(message)) {
    return `Could not reach the server to clone ${what}. Check your connection and try again.`;
  }
  return `Could not clone ${what}: ${message.split('\n')[0]}`;
}
