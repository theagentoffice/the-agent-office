import { existsSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { expandPath, type Config, type RepoRule } from '../config.js';
import type { RepoChoice } from '../protocol.js';
import { run } from '../util.js';
import { findRepos, isCheckout, reposUnder } from './scan.js';

/** Discovery shells out to git per repo, so the answer is held briefly. */
const TTL_MS = 60_000;
let cache: { at: number; repos: RepoChoice[] } | null = null;

/**
 * Every repo the user could put a worker in: whatever is configured, plus whatever
 * is sitting under the configured roots.
 *
 * Scanning beats maintaining a list by hand. The office should not be able to
 * refuse a repo that is plainly there on disk, and a config file that has to
 * be edited before you can use a checkout you already have is just friction.
 */
export async function listRepos(cfg: Config, opts: { refresh?: boolean } = {}): Promise<RepoChoice[]> {
  if (!opts.refresh && cache && Date.now() - cache.at < TTL_MS) return cache.repos;

  const defaultPath = cfg.repos.default ? expandPath(cfg.repos.default.path) : null;
  const configured = new Map<string, RepoRule>();
  const remember = (rule: RepoRule) => configured.set(expandPath(rule.path), rule);
  if (cfg.repos.default) remember(cfg.repos.default);
  for (const rule of Object.values(cfg.repos.byProject)) remember(rule);
  for (const rule of cfg.repos.known) remember(rule);

  const paths = new Set([...configured.keys(), ...reposUnder(cfg.repos.roots.map(expandPath))]);

  const hidden = new Set(cfg.repos.hidden.map(expandPath));
  const repos = await Promise.all(
    [...paths]
      .filter((path) => !hidden.has(path) && isCheckout(path))
      .map(async (path) => ({
        name: basename(path),
        path,
        // A configured base branch is a deliberate choice and outranks the
        // remote's own default.
        baseBranch: configured.get(path)?.baseBranch ?? (await defaultBranch(path)),
        isDefault: path === defaultPath,
      })),
  );

  // Default first, then alphabetical: the common case stays at the top of the
  // picker without hiding everything else behind a scroll.
  repos.sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || a.name.localeCompare(b.name));
  cache = { at: Date.now(), repos };
  return repos;
}

/** Folders in the home folder that macOS guards: even looking inside makes it ask permission. */
const GUARDED = new Set(['Desktop', 'Documents', 'Downloads', 'Library', 'Applications', 'Movies', 'Music', 'Pictures', 'Public']);

/** How far under a folder the first-day checklist looks: `~/git/github.com/org/repo` is in reach. */
const FOUND_DEPTH = 2;

/**
 * The git repos the first-day guide offers to tick, one by one: those a few
 * levels under the home folder, or under `folder` when one was picked.
 * Hidden and guarded folders are not looked in, and repos in `added` are left out.
 */
export function foundRepos(added: string[], folder?: string): Array<{ name: string; path: string; label: string }> {
  const home = homedir();
  const root = folder ? expandPath(folder.trim()) : home;
  try {
    if (!statSync(root).isDirectory()) throw new Error();
  } catch {
    throw new Error(`${root} is not a folder on this Mac.`);
  }
  const paths: string[] = [];
  if (isCheckout(root)) paths.push(root);
  else if (root !== home) paths.push(...findRepos(root, FOUND_DEPTH));
  else {
    for (const name of readdirSync(home)) {
      if (name.startsWith('.') || GUARDED.has(name)) continue;
      const path = join(home, name);
      if (isCheckout(path)) paths.push(path);
      else paths.push(...findRepos(path, FOUND_DEPTH));
    }
  }
  const already = new Set(added.map(expandPath));
  return paths
    .filter((path) => !already.has(path))
    .map((path) => ({ name: basename(path), path, label: path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.path.localeCompare(b.path));
}

/** Drops the cache so a repo added from the hire panel shows up at once. */
export function forgetRepoCache(): void {
  cache = null;
}

/**
 * What this repo branches from.
 *
 * `origin/HEAD` is the remote's own answer and is what clone writes down, so
 * it is tried first; the fallbacks cover repos cloned before git started
 * setting it. Guessing `main` everywhere would put half of the user's repos on a
 * branch that does not exist.
 */
async function defaultBranch(repoPath: string): Promise<string> {
  try {
    const { stdout } = await run('git', ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'], {
      cwd: repoPath,
      timeoutMs: 10_000,
    });
    const name = stdout.trim().replace(/^origin\//, '');
    if (name) return name;
  } catch {
    // Not set on this clone.
  }

  for (const candidate of ['main', 'master', 'develop']) {
    try {
      await run('git', ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${candidate}`], {
        cwd: repoPath,
        timeoutMs: 10_000,
      });
      return candidate;
    } catch {
      // Try the next one.
    }
  }
  return 'main';
}

/**
 * Checks a path the user typed before it becomes a worker's home.
 *
 * Returns the repo, so the caller can record the base branch it worked out
 * rather than asking him for one he should not have to know.
 */
export async function describeRepo(rawPath: string): Promise<RepoChoice> {
  const path = expandPath(rawPath.trim());
  if (!existsSync(path)) {
    throw new Error(`${path} does not exist on this Mac. For a repo that is only on GitHub, type its name, like owner/repo, and it will be cloned.`);
  }
  if (!existsSync(join(path, '.git'))) throw new Error(`${path} is not a git repository.`);
  return { name: basename(path), path, baseBranch: await defaultBranch(path), isDefault: false };
}
