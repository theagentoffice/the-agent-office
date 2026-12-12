import { existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, isAbsolute, resolve } from 'node:path';
import { expandPath, type Config } from '../config.js';
import { pathKey } from '../protocol.js';
import { fillTemplate, run, slugify, RunError } from '../util.js';

export interface WorktreePlan {
  repoPath: string;
  repoName: string;
  worktreePath: string;
  branch: string;
  baseBranch: string;
}

/**
 * Works out where a ticket's worktree and branch will go, without touching disk.
 * Separate from creation so the hire sheet can show the user the exact paths first.
 */
export function planWorktree(
  cfg: Config,
  args: { repoPath: string; key: string; summary: string; baseBranch: string },
): WorktreePlan {
  const repoPath = expandPath(args.repoPath);
  const repoName = basename(repoPath);
  const slug = slugify(args.summary);
  const tokens = {
    root: expandPath(cfg.worktrees.root),
    repoName,
    key: pathKey(args.key),
    slug,
  };
  return {
    repoPath,
    repoName,
    worktreePath: fillTemplate(cfg.worktrees.dirTemplate, tokens),
    branch: fillTemplate(cfg.worktrees.branchTemplate, tokens),
    baseBranch: args.baseBranch,
  };
}

export class WorktreeError extends Error {}

/**
 * Creates the ticket's worktree: fetch, then branch off the remote base, or
 * off the local branch `startFrom`, as a goal's next task in a repo builds on
 * the one before (issue #72), never an older pushed copy of it.
 *
 * Reuses an existing worktree at the same path rather than failing, because a
 * re-hire after a crash is the common case and the branch is already there.
 */
export async function createWorktree(plan: WorktreePlan, startFrom?: string | null): Promise<{ reused: boolean; fetched: boolean }> {
  if (!existsSync(join(plan.repoPath, '.git'))) {
    throw new WorktreeError(`${plan.repoPath} is not a git repository.`);
  }

  if (existsSync(plan.worktreePath)) {
    const known = await listWorktreePaths(plan.repoPath);
    if (known.includes(plan.worktreePath)) return { reused: true, fetched: false };
    throw new WorktreeError(
      `${plan.worktreePath} already exists but is not a worktree of ${plan.repoPath}. Move it aside and hire again.`,
    );
  }

  mkdirSync(dirname(plan.worktreePath), { recursive: true });

  // A stale remote ref would branch the agent off week-old code, so the fetch
  // matters. It is not fatal though: a repo whose origin has moved, gone
  // private, or been renamed is still a repo the user can work in. `resolveBase`
  // falls back to the local branch, and the caller says so out loud.
  let fetched = true;
  try {
    await run('git', ['fetch', '--prune', 'origin'], { cwd: plan.repoPath, timeoutMs: 180_000 });
  } catch {
    fetched = false;
  }

  const base = startFrom ? `refs/heads/${startFrom}` : await resolveBase(plan.repoPath, plan.baseBranch);

  try {
    await run('git', ['worktree', 'add', plan.worktreePath, '-b', plan.branch, base], {
      cwd: plan.repoPath,
      timeoutMs: 180_000,
    });
  } catch (err) {
    // Most likely the branch already exists from an earlier run; check it out
    // into the new worktree instead of inventing a second name.
    if (err instanceof RunError && /already exists/i.test(err.message)) {
      await run('git', ['worktree', 'add', plan.worktreePath, plan.branch], {
        cwd: plan.repoPath,
        timeoutMs: 180_000,
      });
    } else {
      throw err;
    }
  }
  return { reused: false, fetched };
}

/**
 * Puts a removed worktree back at its old path, on its old branch, so a
 * rehired worker picks up where it left off. Never makes a branch: if the
 * branch is gone, so is the work, and a fresh one off the base would hide that.
 */
export async function restoreWorktree(plan: Pick<WorktreePlan, 'repoPath' | 'worktreePath' | 'branch'>): Promise<void> {
  if (!existsSync(join(plan.repoPath, '.git'))) {
    throw new WorktreeError(`${plan.repoPath} is not a git repository.`);
  }
  try {
    await run('git', ['rev-parse', '--verify', '--quiet', `refs/heads/${plan.branch}`], { cwd: plan.repoPath });
  } catch {
    throw new WorktreeError(`the branch ${plan.branch} no longer exists in ${plan.repoPath}.`);
  }
  // A folder deleted by hand is still registered, and git will not add it
  // again, or check its branch out anywhere else, until it is pruned.
  await run('git', ['worktree', 'prune'], { cwd: plan.repoPath });
  mkdirSync(dirname(plan.worktreePath), { recursive: true });
  await run('git', ['worktree', 'add', plan.worktreePath, plan.branch], {
    cwd: plan.repoPath,
    timeoutMs: 180_000,
  });
}

export async function resolveBase(repoPath: string, baseBranch: string): Promise<string> {
  for (const ref of [`origin/${baseBranch}`, baseBranch]) {
    try {
      await run('git', ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { cwd: repoPath });
      return ref;
    } catch {
      // Try the next candidate.
    }
  }
  throw new WorktreeError(`Neither origin/${baseBranch} nor ${baseBranch} exists in ${repoPath}.`);
}

export interface ExistingWorktree {
  path: string;
  /** Short branch name, or null when the worktree is detached. */
  branch: string | null;
  head: string | null;
  /**
   * True for the repo's primary checkout. `git worktree list` reports it
   * first and treats it like any other entry, but it is the user's own workspace
   * and must never be handed to an agent.
   */
  isMain: boolean;
  locked: boolean;
}

/**
 * Parses `git worktree list --porcelain` into entries.
 *
 * Record format is a blank-line-separated block per worktree:
 *   worktree <path>
 *   HEAD <sha>
 *   branch refs/heads/<name>     (absent when detached)
 *   bare | detached | locked ...
 */
export async function listWorktrees(repoPath: string): Promise<ExistingWorktree[]> {
  const { stdout } = await run('git', ['worktree', 'list', '--porcelain'], { cwd: repoPath });
  const out: ExistingWorktree[] = [];
  let current: ExistingWorktree | null = null;

  const flush = () => {
    if (current) out.push(current);
    current = null;
  };

  for (const raw of stdout.split('\n')) {
    const line = raw.trimEnd();
    if (!line) {
      flush();
      continue;
    }
    if (line.startsWith('worktree ')) {
      flush();
      current = {
        path: line.slice('worktree '.length).trim(),
        branch: null,
        head: null,
        isMain: out.length === 0,
        locked: false,
      };
    } else if (current && line.startsWith('HEAD ')) {
      current.head = line.slice('HEAD '.length).trim();
    } else if (current && line.startsWith('branch ')) {
      current.branch = line.slice('branch '.length).trim().replace(/^refs\/heads\//, '');
    } else if (current && (line === 'locked' || line.startsWith('locked '))) {
      // `locked <reason>` when one was given, as Claude's own sessions do.
      current.locked = true;
    }
  }
  flush();
  return out;
}

/**
 * The worktree of `repoPath` at one of `paths` or on one of `branches`, or
 * null. Lets a job carry on in a worktree that already exists, wherever it
 * was made, instead of the office making a second one beside it.
 *
 * Never returns the primary checkout: that is the user's own, even when it is on
 * the branch asked for.
 */
export async function findExistingWorktree(
  repoPath: string,
  want: { paths?: string[]; branches?: string[] },
): Promise<ExistingWorktree | null> {
  let all: ExistingWorktree[];
  try {
    all = (await listWorktrees(repoPath)).filter((w) => !w.isMain);
  } catch {
    return null;
  }
  // Real paths, because macOS reports /var as /private/var and the user types ~.
  const paths = new Set((want.paths ?? []).map(realPath));
  const branches = new Set(want.branches ?? []);
  return (
    all.find((w) => paths.has(realPath(w.path))) ??
    all.find((w) => w.branch !== null && branches.has(w.branch)) ??
    null
  );
}

/** A path as the filesystem resolves it, so two spellings of one folder compare equal. */
export function realPath(path: string): string {
  const full = expandPath(path);
  try {
    return realpathSync(full);
  } catch {
    return resolve(full);
  }
}

/**
 * `owner/repo` for a repo whose origin is on GitHub, lower-cased, or null when
 * it has no origin or the origin is somewhere else.
 */
export async function githubRepoOf(repoPath: string): Promise<string | null> {
  try {
    const { stdout } = await run('git', ['remote', 'get-url', 'origin'], { cwd: repoPath });
    return githubRepoIn(stdout.trim());
  } catch {
    return null;
  }
}

/** The branch checked out in a worktree, or null when git cannot say or HEAD is detached. */
export async function currentBranch(worktreePath: string): Promise<string | null> {
  try {
    const { stdout } = await run('git', ['branch', '--show-current'], { cwd: worktreePath, timeoutMs: 30_000 });
    return stdout.trim() || null;
  } catch {
    return null;
  }
}

/** `owner/repo` from a GitHub https, ssh or PR URL, lower-cased. */
export function githubRepoIn(url: string): string | null {
  const m = /github\.com[/:]([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:[/#?]|$)/i.exec(url);
  return m ? `${m[1]}/${m[2]}`.toLowerCase() : null;
}

/** The head branch of a GitHub pull request, or null when `gh` cannot say. */
export async function prHeadBranch(url: string): Promise<string | null> {
  try {
    const { stdout } = await run('gh', ['pr', 'view', url, '--json', 'headRefName', '-q', '.headRefName'], {
      timeoutMs: 30_000,
    });
    return stdout.trim() || null;
  } catch {
    return null;
  }
}

async function listWorktreePaths(repoPath: string): Promise<string[]> {
  return (await listWorktrees(repoPath)).map((w) => w.path);
}

/** Where else a branch's work may already be safe: its base, and the PR it went up in. */
export interface PushedHints {
  baseBranch?: string | null;
  prUrl?: string | null;
}

/**
 * True once nothing on the branch exists only here. That is the case when
 * its remote counterpart has every commit, when it never left its base, when
 * some remote ref has every commit (a merged branch whose own ref was pruned),
 * or when its PR is merged, which also covers a squash merge.
 */
export async function isBranchPushed(worktreePath: string, branch: string, hints: PushedHints = {}): Promise<boolean> {
  const none = async (range: string[]): Promise<boolean> => {
    try {
      const { stdout } = await run('git', ['rev-list', '--count', ...range], { cwd: worktreePath });
      return Number(stdout.trim()) === 0;
    } catch {
      // A missing ref proves nothing either way.
      return false;
    }
  };
  if (await none([`origin/${branch}..${branch}`])) return true;
  if (hints.baseBranch && (await none([`origin/${hints.baseBranch}..${branch}`]))) return true;
  if (await none([branch, '--not', '--remotes'])) return true;
  return hints.prUrl ? isPrMerged(hints.prUrl) : false;
}

/** Whether `gh` says the pull request is merged; false when it cannot say. */
async function isPrMerged(url: string): Promise<boolean> {
  try {
    const { stdout } = await run('gh', ['pr', 'view', url, '--json', 'state', '-q', '.state'], { timeoutMs: 30_000 });
    return stdout.trim() === 'MERGED';
  } catch {
    return false;
  }
}

/** `npm install` and friends rewrite these on their own; a change to one alone is not work. */
const LOCKFILES = new Set(['package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lock', 'bun.lockb']);

/** The worktree's uncommitted changes that are someone's work, lockfiles left out. */
export async function uncommittedWork(worktreePath: string): Promise<string[]> {
  const { stdout } = await run('git', ['status', '--porcelain', '-z', '--untracked-files=all'], {
    cwd: worktreePath,
    timeoutMs: 30_000,
  });
  const files: string[] = [];
  const entries = stdout.split('\0');
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]!;
    if (!entry) continue;
    // A rename is followed by its old path, which is not a second change.
    if (entry[0] === 'R' || entry[0] === 'C') i++;
    const file = entry.slice(3);
    if (!LOCKFILES.has(basename(file))) files.push(file);
  }
  return files;
}

/**
 * Removes the worktree. Refuses while the branch has unpushed commits or the
 * tree has uncommitted work, so Mark done can never throw away work that
 * exists nowhere else. The branch itself stays, so Rehire can put it back.
 */
export async function removeWorktree(
  plan: Pick<WorktreePlan, 'repoPath' | 'worktreePath' | 'branch'> & PushedHints,
  opts: { force?: boolean } = {},
): Promise<void> {
  if (!existsSync(plan.worktreePath)) return;

  if (!opts.force) {
    if (!(await isBranchPushed(plan.worktreePath, plan.branch, plan))) {
      throw new WorktreeError(
        `${plan.branch} has commits that are not on origin yet. Push them before cleaning up ${plan.worktreePath}.`,
      );
    }
    const dirty = await uncommittedWork(plan.worktreePath);
    if (dirty.length) {
      const shown = dirty.slice(0, 5).join(', ') + (dirty.length > 5 ? ` and ${dirty.length - 5} more` : '');
      throw new WorktreeError(`uncommitted changes to ${shown}.`);
    }
  }
  // Forced either way: what is left is a lockfile, or the user asked for it.
  await run('git', ['worktree', 'remove', '--force', plan.worktreePath], {
    cwd: plan.repoPath,
    timeoutMs: 60_000,
  });
  await run('git', ['worktree', 'prune'], { cwd: plan.repoPath }).catch(() => {});
}

/** How many commits the worktree's HEAD has that its base branch does not. */
export async function commitsAhead(worktreePath: string, baseBranch: string): Promise<number> {
  const base = await resolveBase(worktreePath, baseBranch);
  const { stdout } = await run('git', ['rev-list', '--count', `${base}..HEAD`], { cwd: worktreePath, timeoutMs: 30_000 });
  return Number(stdout.trim()) || 0;
}

/**
 * Short `git diff --stat`-style summary of a worktree against its base,
 * including uncommitted work. Used to tell an adopted agent what it is
 * walking into without pasting a whole diff into the prompt.
 */
export async function diffStatAgainstBase(worktreePath: string, baseBranch: string): Promise<string> {
  const base = await resolveBase(worktreePath, baseBranch);
  const { stdout: committed } = await run('git', ['diff', '--stat', `${base}...HEAD`], {
    cwd: worktreePath,
    timeoutMs: 30_000,
  });
  const { stdout: dirty } = await run('git', ['status', '--short'], {
    cwd: worktreePath,
    timeoutMs: 30_000,
  });

  const parts: string[] = [];
  if (committed.trim()) parts.push(`Committed on this branch:\n${committed.trim()}`);
  if (dirty.trim()) parts.push(`Uncommitted right now:\n${dirty.trim()}`);
  return parts.length ? parts.join('\n\n') : 'Nothing yet: the worktree matches ' + baseBranch + '.';
}

/**
 * Guards every path an agent is allowed to touch.
 * Used before launching an editor or running cleanup on a configured path.
 */
export function isInside(parent: string, child: string): boolean {
  const rel = relative(expandPath(parent), expandPath(child));
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
}

/** Drops a .cursor/mcp.json into the worktree so the agent can reach 8090. */
export function writeWorktreeMcpConfig(worktreePath: string, contents: string): void {
  const dir = join(worktreePath, '.cursor');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'mcp.json'), contents, 'utf8');
}

/**
 * Builds the .cursor/mcp.json content for a worktree, including:
 * - The office MCP server (for remember/recall tools)
 * - The factory MCP server (if enabled)
 */
export function buildWorktreeMcpConfig(opts: {
  officeUrl: string;
  sessionHeader: { name: string; value: string };
  factoryUrl?: string;
  factoryHeaders?: Record<string, string>;
}): string {
  const servers: Record<string, unknown> = {
    office: {
      type: 'http',
      url: opts.officeUrl,
      headers: { [opts.sessionHeader.name]: opts.sessionHeader.value },
    },
  };

  if (opts.factoryUrl) {
    servers['software-factory'] = {
      type: 'http',
      url: opts.factoryUrl,
      headers: opts.factoryHeaders ?? {},
    };
  }

  return JSON.stringify({ mcpServers: servers }, null, 2) + '\n';
}
