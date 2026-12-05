import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import type { EventBus } from './bus.js';
import { nvmBin, packageManager, type Previews } from './preview.js';
import type { PreviewPr, PreviewState } from './protocol.js';
import { run, RunError } from './util.js';

/** How long installing a pull request's packages may take. */
export const PR_INSTALL_MS = 10 * 60_000;

/** A pull request as people pass it around: its GitHub link, or owner/repo#12. The repo is lower-cased. */
export function parsePr(text: string): { repo: string; number: number } | null {
  const input = text.trim();
  const m = /^(?:https?:\/\/)?(?:www\.)?github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)(?:[/?#].*)?$/i.exec(input) ?? /^([\w.-]+)\/([\w.-]+)#(\d+)$/.exec(input);
  const number = Number(m?.[3]);
  return m && number > 0 ? { repo: `${m[1]}/${m[2]}`.toLowerCase(), number } : null;
}

/** What GitHub says about a pull request. */
export interface PrInfo {
  state: 'OPEN' | 'CLOSED' | 'MERGED';
  title: string;
  /** Its head commit. */
  sha: string;
}

/** The pull request, from the GitHub CLI with the sign-in it already has. */
export async function ghPr(repo: string, number: number): Promise<PrInfo> {
  const { stdout } = await run('gh', ['pr', 'view', String(number), '--repo', repo, '--json', 'state,title,headRefOid'], { timeoutMs: 30_000 });
  const pr = JSON.parse(stdout) as { state: PrInfo['state']; title: string; headRefOid: string };
  return { state: pr.state, title: pr.title, sha: pr.headRefOid };
}

export interface PrDeps {
  /** One folder per worker's copy goes in here. Emptied when the office starts, as a copy never outlives it. */
  root: string;
  /** The checkout of owner/repo set up in the office on this computer, or null. */
  localRepo: (repo: string) => Promise<string | null>;
  lookUp?: (repo: string, number: number) => Promise<PrInfo>;
  /** Where a repo that isn't set up here is fetched from. */
  remoteUrl?: (repo: string) => string;
  /** Installs a copy's packages; the lockfile's manager unless a test passes its own. */
  install?: (dir: string) => Promise<void>;
  /** Where the environments are kept between runs of the office: JSON, repo to name to address. */
  saved?: { get: () => string | null; set: (json: string) => void };
}

/** The pull request about to be run, for the user to say yes to. */
export interface PrAsk {
  repo: string;
  number: number;
  title: string;
}

/** Text from git or a package manager with any user name, password or token in an address taken out. */
export function withoutSecrets(text: string): string {
  return text.replace(/(\w+:\/\/)[^\s/@]+@/g, '$1');
}

/** A failed step as the worker and the tab read it: a short reason, and for an install the end of what it printed. */
class StepError extends Error {}

const step = async <T>(reason: string, work: () => Promise<T>): Promise<T> => {
  try {
    return await work();
  } catch {
    throw new StepError(reason);
  }
};

/** What preview_start with a pull request comes to. */
export type PrRun =
  | { state: PreviewState; title: string; local: boolean }
  | { merged: { repo: string; number: number; title: string; environments: Record<string, string> } }
  | { error: string };

interface Copy {
  repo: string;
  number: number;
  dir: string;
  /** The office's checkout it is a worktree of, or null for a fresh clone. */
  local: string | null;
  /** The worker's own branch when it was made; it goes once the worker has another. */
  branch: string;
  /** The ref its pull request is fetched to (refFor). */
  ref: string;
}

async function installPackages(dir: string): Promise<void> {
  if (!existsSync(join(dir, 'package.json'))) return;
  const bin = nvmBin(dir);
  const PATH = bin ? [bin, process.env.PATH].filter(Boolean).join(delimiter) : process.env.PATH;
  const manager = packageManager(dir);
  try {
    await run(manager, ['install'], { cwd: dir, timeoutMs: PR_INSTALL_MS, env: { ...process.env, PATH } });
  } catch (e) {
    const said = e instanceof RunError ? `${e.result.stderr}\n${e.result.stdout}` : '';
    const tail = withoutSecrets(said).trim().split('\n').slice(-8).join('\n');
    throw new StepError(`${manager} install failed.${tail ? `\n\n${tail}` : ''}`);
  }
}

const git = (cwd: string, ...args: string[]) => run('git', args, { cwd, timeoutMs: 5 * 60_000 });

/** Where a worker's pull request is fetched to, in the repo its copy uses: its own ref, so two copies of one checkout, and the user's own FETCH_HEAD, never mix. */
const refFor = (agentId: string) => `refs/agent-office/pr-previews/${agentId}`;

/**
 * Each worker's temporary copy of a pull request's head commit, with no
 * branch, which its Preview runs. A worktree of the repo when the office has
 * it on this computer, else a fresh clone. It goes when the worker leaves,
 * gets a folder of its own, or the office stops. A merged pull request is
 * not run: the worker asks where to test it, from the environments kept for
 * its repo.
 */
export class PrCopies {
  private copies = new Map<string, Copy>();
  /** Each worker's run still under way, so a second waits for it. */
  private queue = new Map<string, Promise<unknown>>();
  /** Clearing the copies an office left that didn't close cleanly, which every run waits for. */
  private readonly cleared: Promise<void>;

  constructor(
    private readonly bus: EventBus,
    private readonly previews: Previews,
    private readonly deps: PrDeps,
  ) {
    this.cleared = this.clearLeftovers();
    this.bus.subscribe((event) => {
      if (event.type === 'agent.removed') void this.remove(event.agentId);
      else if (event.type === 'agent.ended') void this.remove(event.agent.id);
      else if (event.type === 'agent.updated') {
        const copy = this.copies.get(event.agent.id);
        if (copy && event.agent.branch && event.agent.branch !== copy.branch) void this.drop(event.agent.id);
      }
    });
  }

  /**
   * Copies left by an office that didn't close cleanly: each worktree is
   * removed from the checkout it belongs to, which its .git file names, then
   * the folder goes.
   */
  private async clearLeftovers(): Promise<void> {
    let names: string[] = [];
    try {
      names = readdirSync(this.deps.root);
    } catch {
      // None.
    }
    const repos = new Set<string>();
    for (const name of names) {
      try {
        // A worktree's .git file says gitdir: <checkout>/.git/worktrees/<name>.
        const gitdir = /^gitdir: (.+)$/m.exec(readFileSync(join(this.deps.root, name, '.git'), 'utf8'))?.[1]?.trim();
        if (gitdir && dirname(gitdir).endsWith(join('.git', 'worktrees'))) repos.add(dirname(dirname(gitdir)));
      } catch {
        // A clone, or half made: only its folder to delete.
      }
    }
    rmSync(this.deps.root, { recursive: true, force: true });
    for (const repo of repos) {
      await run('git', [`--git-dir=${repo}`, 'worktree', 'prune'], { timeoutMs: 30_000 }).catch(() => {});
      for (const name of names) await run('git', [`--git-dir=${repo}`, 'update-ref', '-d', refFor(name)], { timeoutMs: 30_000 }).catch(() => {});
    }
  }

  /**
   * Runs the pull request in the worker's Preview, moving its copy to the
   * head commit; `branch` is the worker's own, or ''. An open one is only
   * copied and installed once `approve` says yes, as installing runs its
   * scripts on this computer.
   */
  run(agentId: string, ref: string, branch: string, approve: (pr: PrAsk) => Promise<boolean> = async () => true): Promise<PrRun> {
    const before = this.queue.get(agentId) ?? Promise.resolve();
    const next = before.catch(() => {}).then(() => this.runNow(agentId, ref, branch, approve));
    this.queue.set(agentId, next);
    void next.finally(() => {
      if (this.queue.get(agentId) === next) this.queue.delete(agentId);
    });
    return next;
  }

  private async runNow(agentId: string, ref: string, branch: string, approve: (pr: PrAsk) => Promise<boolean>): Promise<PrRun> {
    await this.cleared;
    const found = await this.lookUp(ref);
    if ('error' in found) return found;
    const { repo, number, info } = found;
    if (info.state !== 'OPEN') {
      // What the tab shows should be the pull request just asked about, or nothing.
      this.previews.stop(agentId);
      if (info.state === 'MERGED') return { merged: { repo, number, title: info.title, environments: this.environments(repo) } };
      return { error: `${repo}#${number} was closed without being merged, so there is nothing to run.` };
    }

    const copy = this.copies.get(agentId);
    const now = this.previews.state(agentId);
    const same = copy?.repo === repo && copy.number === number;
    // Already running this commit: left as it is.
    if (same && now.pr?.sha === info.sha && (now.status === 'running' || now.status === 'starting')) {
      return { state: await this.previews.settled(agentId), title: info.title, local: !!copy.local };
    }
    if (!(await approve({ repo, number, title: info.title }))) return { error: `The user said no, so ${repo}#${number} was not run.` };
    const pr: PreviewPr = { repo, number, sha: info.sha };
    this.previews.preparing(agentId, pr);
    this.bus.emit({ type: 'preview.open', agentId });
    let ready: Copy;
    try {
      ready = same ? await this.update(copy) : await this.make(agentId, repo, number, branch);
      pr.sha = (await git(ready.dir, 'rev-parse', 'HEAD')).stdout.trim();
      await (this.deps.install ?? installPackages)(ready.dir);
    } catch (e) {
      const why = e instanceof StepError ? e.message : 'Something went wrong making its copy.';
      return { state: this.previews.prepareFailed(agentId, pr, `${repo}#${number} could not be got ready to run. ${why}`), title: info.title, local: !!this.copies.get(agentId)?.local };
    }
    // Stopped, or another page opened, while it was got ready.
    const after = this.previews.state(agentId);
    if (after.status !== 'starting' || after.pr?.number !== number || after.pr.repo !== repo) return { state: after, title: info.title, local: !!ready.local };
    await this.previews.start(agentId, ready.dir, { pr });
    return { state: await this.previews.settled(agentId), title: info.title, local: !!ready.local };
  }

  /** The pull request named, and what GitHub says of it, or why not. */
  private async lookUp(ref: string): Promise<{ repo: string; number: number; info: PrInfo } | { error: string }> {
    const named = parsePr(ref);
    if (!named) return { error: `${ref} is not a pull request. Give its GitHub link, such as https://github.com/owner/repo/pull/12, or owner/repo#12.` };
    try {
      return { ...named, info: await (this.deps.lookUp ?? ghPr)(named.repo, named.number) };
    } catch (e) {
      const said = e instanceof RunError ? e.result.stderr.trim().split('\n').at(-1) : (e as Error).message;
      return { error: `Couldn’t read ${named.repo}#${named.number} on GitHub: ${withoutSecrets(said || 'no answer')}` };
    }
  }

  /**
   * A new copy of the pull request's head, in place of any other the worker
   * had. One that fails is deleted at once, so asking again starts over.
   */
  private async make(agentId: string, repo: string, number: number, branch: string): Promise<Copy> {
    await this.remove(agentId);
    const dir = join(this.deps.root, agentId);
    rmSync(dir, { recursive: true, force: true });
    const local = await this.deps.localRepo(repo);
    const copy: Copy = { repo, number, dir, local, branch, ref: refFor(agentId) };
    this.copies.set(agentId, copy);
    try {
      if (local) {
        await this.fetch(local, copy);
        await step('Git couldn’t make a copy of it from the office’s checkout.', () => git(local, 'worktree', 'add', '--detach', dir, copy.ref));
      } else {
        await step('Git couldn’t make a folder for its copy.', async () => {
          await run('git', ['init', '--quiet', dir], { timeoutMs: 30_000 });
          await git(dir, 'remote', 'add', 'origin', (this.deps.remoteUrl ?? ((r) => `https://github.com/${r}.git`))(repo));
        });
        await this.update(copy);
      }
    } catch (e) {
      await this.remove(agentId);
      throw e;
    }
    return copy;
  }

  /** Fetches the pull request's head into the copy's own ref, in `cwd`, leaving FETCH_HEAD as it was. A clone needs only the one commit. */
  private fetch(cwd: string, copy: Copy): Promise<unknown> {
    const args = ['fetch', '--quiet', '--no-write-fetch-head', ...(copy.local ? [] : ['--depth', '1']), 'origin', `+pull/${copy.number}/head:${copy.ref}`];
    return step(`Git couldn’t fetch ${copy.repo}#${copy.number}. Check that this computer can read the repo on GitHub.`, () => git(cwd, ...args));
  }

  /** Moves the copy to the pull request's latest head commit. */
  private async update(copy: Copy): Promise<Copy> {
    // A worktree's ref is its checkout's, so fetching there or here is the same.
    await this.fetch(copy.dir, copy);
    await step('Git couldn’t move the copy to its latest commit.', () => git(copy.dir, 'checkout', '--quiet', '--detach', '--force', copy.ref));
    return copy;
  }

  /** Stops the worker's Preview of its copy, then deletes the copy. */
  private async drop(agentId: string): Promise<void> {
    if (this.previews.state(agentId).pr) this.previews.stop(agentId);
    await this.remove(agentId);
  }

  private async remove(agentId: string): Promise<void> {
    const copy = this.copies.get(agentId);
    if (!copy) return;
    this.copies.delete(agentId);
    if (copy.local) await git(copy.local, 'worktree', 'remove', '--force', copy.dir).catch(() => {});
    rmSync(copy.dir, { recursive: true, force: true });
    if (!copy.local) return;
    await git(copy.local, 'worktree', 'prune').catch(() => {});
    await git(copy.local, 'update-ref', '-d', copy.ref).catch(() => {});
  }

  /** Deletes every copy, as the office closes; Previews stops their apps. */
  async removeAll(): Promise<void> {
    await Promise.all([...this.copies.keys()].map((id) => this.remove(id)));
  }

  /** The places kept for testing the repo's merged pull requests, by name. */
  environments(repo: string): Record<string, string> {
    return this.savedEnvironments()[repo.toLowerCase()] ?? {};
  }

  /**
   * Keeps `url` as the environment called `name` of the pull request's repo,
   * for its next merged one. Only for a pull request GitHub says is merged,
   * the one the worker was told to ask about.
   */
  async keepEnvironment(ref: string, name: string, url: string): Promise<{ repo: string } | { error: string }> {
    const found = await this.lookUp(ref);
    if ('error' in found) return found;
    if (found.info.state !== 'MERGED') return { error: `${found.repo}#${found.number} is not merged, so no environment is kept for it. Run an open pull request with pr alone.` };
    this.saveEnvironment(found.repo, name, url);
    return { repo: found.repo };
  }

  private saveEnvironment(repo: string, name: string, url: string): void {
    const all = this.savedEnvironments();
    const key = repo.toLowerCase();
    all[key] = { ...all[key], [name]: url };
    this.deps.saved?.set(JSON.stringify(all));
  }

  private savedEnvironments(): Record<string, Record<string, string>> {
    try {
      const all = JSON.parse(this.deps.saved?.get() ?? '{}') as unknown;
      return all && typeof all === 'object' ? (all as Record<string, Record<string, string>>) : {};
    } catch {
      return {};
    }
  }
}
