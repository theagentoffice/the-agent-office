/**
 * Importing skills from a GitHub repo.
 *
 * A link to a repo, or to a folder in one, is downloaded into a temporary
 * folder and searched for skill folders. The ones picked are copied into the
 * library, General or a repo's, as the user's own: nothing links them back to
 * GitHub. The download is kept a few minutes, so listing the skills and then
 * importing them downloads the repo once.
 */

import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync } from 'node:fs';
import { lstat, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, relative, sep } from 'node:path';
import { activeStateDir } from '../config.js';
import { explainCloneFailure, hasGitHubCli, parseRepoRef, type RepoRef } from '../git/clone.js';
import { skillNameProblem, type SkillImportFound, type SkillImportResult, type SkillImportScan } from '../protocol.js';
import { ensureSkillsDir, getGlobalSkillsDir, getRepoSkillsDir, getRepoSkill, getSkill, parseFrontmatter, readSkill } from './library.js';
import { linkForAllTools, skillNameTaken, type RepoCheckout } from './sync.js';

/**
 * A GitHub repo, and for a link to a folder in it (`.../tree/<branch>/<folder>`)
 * the parts after `tree/`: the branch, then the folder. A branch name can hold
 * slashes, so which parts are the branch is only known once GitHub is asked.
 */
export interface SkillSource {
  ref: RepoRef;
  tree: string[];
}

/** Reads what was pasted, a GitHub repo as `parseRepoRef` takes it or a link to a folder in one, or null when it is neither. */
export function parseSkillSource(raw: string): SkillSource | null {
  let input = raw.trim();
  if (/^(?:www\.)?github\.com\//i.test(input)) input = `https://${input}`;
  const deep = /^(https?:\/\/(?:www\.)?github\.com\/[^/]+\/[^/#?]+)\/tree\/([^#?]+)/i.exec(input);
  const ref = parseRepoRef(deep ? deep[1]! : input);
  // Only GitHub: anything else would have the office connect to any host it is given.
  if (!ref?.github) return null;
  if (!deep) return { ref, tree: [] };
  try {
    const tree = deep[2]!.split('/').filter(Boolean).map(decodeURIComponent);
    if (!tree.length || tree.some((p) => p === '.' || p === '..')) return null;
    return { ref, tree };
  } catch {
    return null; // A badly escaped link.
  }
}

/** How long a download is kept for an import to use. */
const KEPT_MS = 10 * 60_000;

/** A downloaded repo, and the folder in it the link points at. */
interface Download {
  root: string;
  folder: string;
}

/** Downloads kept or under way, by link. */
const downloads = new Map<string, { download: Promise<Download>; dir: string; timer: NodeJS.Timeout }>();

const downloadKey = (source: SkillSource) => `${source.ref.github}#${source.tree.join('/')}`;

/** The repo's files in a temporary folder, downloaded once for a few minutes. */
function download(source: SkillSource): Promise<Download> {
  const key = downloadKey(source);
  const kept = downloads.get(key);
  if (kept) return kept.download;
  const dir = mkdtempSync(join(tmpdir(), 'agent-office-skill-import-'));
  const root = join(dir, 'repo');
  const entry = {
    download: cloneLink(source, root).then((folder) => ({ root, folder })),
    dir,
    timer: setTimeout(() => forget(key), KEPT_MS),
  };
  entry.timer.unref();
  downloads.set(key, entry);
  entry.download.catch(() => forget(key));
  return entry.download;
}

/** Deletes a download. */
function forget(key: string): void {
  const entry = downloads.get(key);
  if (!entry) return;
  clearTimeout(entry.timer);
  downloads.delete(key);
  rmSync(entry.dir, { recursive: true, force: true });
}

class NoSuchBranch extends Error {}
class TooBig extends Error {}

/** Whether a folder holds more than `cap` bytes, counted without holding up the office, and stopping once past it. */
async function bytesOver(dir: string, cap: number): Promise<boolean> {
  let total = 0;
  const walk = async (folder: string): Promise<boolean> => {
    let entries;
    try {
      entries = await readdir(folder, { withFileTypes: true });
    } catch {
      return false; // Not made yet, or moved by git as it works.
    }
    for (const entry of entries) {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) {
        if (await walk(path)) return true;
      } else {
        total += await lstat(path).then((s) => s.size, () => 0);
        if (total > cap) return true;
      }
    }
    return false;
  };
  return walk(dir);
}

/**
 * Runs a download into `target`, stopping it, and the programs it started,
 * once `target` holds more than `IMPORT_LIMITS.downloadBytes` (rejecting with
 * TooBig) or after `timeoutMs`. A repo could hold a file of any size, and
 * nothing else stops git writing it all to disk.
 */
export function runCapped(cmd: string, args: string[], target: string, opts: { env: NodeJS.ProcessEnv; timeoutMs: number; everyMs?: number }): Promise<void> {
  return new Promise((resolve, reject) => {
    // Its own process group, so stopping it stops the git that gh starts too.
    const child = spawn(cmd, args, { env: opts.env, detached: true, stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (chunk: Buffer) => {
      if (stderr.length < 64_000) stderr += chunk.toString();
    });
    let stopped: 'big' | 'slow' | null = null;
    const stop = (why: 'big' | 'slow') => {
      stopped = why;
      try {
        process.kill(-child.pid!, 'SIGKILL');
      } catch {
        // Already gone.
      }
    };
    const timer = setTimeout(() => stop('slow'), opts.timeoutMs);
    let checking = false;
    const watch = setInterval(() => {
      if (checking || stopped) return;
      checking = true;
      void bytesOver(target, IMPORT_LIMITS.downloadBytes)
        .then((over) => { if (over) stop('big'); })
        .finally(() => { checking = false; });
    }, opts.everyMs ?? 500);
    let settled = false;
    const settle = (err: Error | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearInterval(watch);
      if (err) reject(err);
      else resolve();
    };
    child.on('error', settle);
    child.on('close', (code) => {
      if (stopped === 'big') return settle(new TooBig());
      if (stopped === 'slow') return settle(new Error(`${cmd} timed out`));
      // Not "Cloning into …", which git always says first, but why it failed.
      const why = stderr.split('\n').filter((line) => line.trim() && !line.startsWith('Cloning into')).join('\n');
      if (code !== 0) return settle(new Error(`${cmd} ${args.join(' ')} failed: ${why || `exit code ${code}`}`));
      // It can finish between two looks, so one last one.
      void bytesOver(target, IMPORT_LIMITS.downloadBytes).then((over) => settle(over ? new TooBig() : null));
    });
  });
}

/**
 * Downloads the branch a link names, and answers the folder in it. The parts
 * after `tree/` are tried as the branch from the shortest: git keeps no branch
 * `a` beside a branch `a/b`, so the first one found is the one meant.
 */
async function cloneLink(source: SkillSource, target: string): Promise<string> {
  if (!source.tree.length) {
    await cloneShallow(source.ref, null, target);
    return '';
  }
  for (let i = 1; i <= source.tree.length; i++) {
    try {
      await cloneShallow(source.ref, source.tree.slice(0, i).join('/'), target);
      return source.tree.slice(i).join('/');
    } catch (err) {
      if (!(err instanceof NoSuchBranch)) throw err;
    }
  }
  throw new Error(`${source.ref.github} has no branch called ${source.tree[0]}. Check the link.`);
}

/** Downloads the latest files only, as Add repo clones: the GitHub CLI's sign-in when it can, never a password prompt. */
async function cloneShallow(ref: RepoRef, branch: string | null, target: string): Promise<void> {
  // The repo is not trusted: its .lfsconfig could send Git LFS to any address,
  // one on this Mac's own network too. Skills need no LFS files, so none are fetched.
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_LFS_SKIP_SMUDGE: '1' };
  const onBranch = branch ? ['--branch', branch] : [];
  const timeoutMs = 5 * 60_000;
  const noBranch = (message: string) => !!branch && /remote branch .* not found/i.test(message);
  const tooBig = () => new Error(`${ref.github} holds more than ${Math.round(IMPORT_LIMITS.downloadBytes / 1024 / 1024)} MB, too much to download for its skills.`);
  if (await hasGitHubCli()) {
    try {
      await runCapped('gh', ['repo', 'clone', ref.github!, target, '--', '--depth', '1', ...onBranch], target, { env, timeoutMs });
      return;
    } catch (err) {
      rmSync(target, { recursive: true, force: true });
      if (err instanceof TooBig) throw tooBig();
      if (noBranch((err as Error).message)) throw new NoSuchBranch();
      // Otherwise maybe not signed in, when gh will not download even a public repo, which git can.
    }
  }
  try {
    await runCapped('git', ['clone', '--depth', '1', ...onBranch, '--', ref.url, target], target, { env, timeoutMs });
  } catch (err) {
    rmSync(target, { recursive: true, force: true });
    if (err instanceof TooBig) throw tooBig();
    const message = (err as Error).message;
    if (noBranch(message)) throw new NoSuchBranch();
    throw new Error(explainCloneFailure(ref, message));
  }
}

/** Folders not searched for skills. */
const SKIPPED = new Set(['.git', 'node_modules']);

/**
 * What an import takes in, so a huge repo can't fill the disk or hold up the
 * office: the bytes a download may write, the files and folders a search
 * looks through, a SKILL.md's size, and the files and bytes one import copies.
 */
export const IMPORT_LIMITS = {
  downloadBytes: 500 * 1024 * 1024,
  searched: 50_000,
  skillMdBytes: 1024 * 1024,
  files: 2_000,
  bytes: 50 * 1024 * 1024,
};

const isFile = (path: string): boolean => {
  try {
    return lstatSync(path).isFile();
  } catch {
    return false;
  }
};

/** The folders holding a SKILL.md, from `start` down, never through a link or inside a skill; `tooMany` when there is too much to look through. */
function skillFolders(start: string, tooMany: () => Error): string[] {
  const found: string[] = [];
  let searched = 0;
  const walk = (dir: string): void => {
    if (isFile(join(dir, 'SKILL.md'))) {
      found.push(dir);
      return;
    }
    const entries = readdirSync(dir, { withFileTypes: true });
    searched += entries.length;
    if (searched > IMPORT_LIMITS.searched) throw tooMany();
    for (const entry of entries) {
      if (entry.isDirectory() && !SKIPPED.has(entry.name)) walk(join(dir, entry.name));
    }
  };
  walk(start);
  return found.sort();
}

/** Why a SKILL.md lacks what the tools need, a name and a description in its frontmatter, or null. */
function frontmatterProblem(content: string): string | null {
  const head = /^---\s*\n([\s\S]*?)\n---/.exec(content)?.[1];
  // Typed loosely: `name: true` comes back as a boolean.
  const { name, description } = parseFrontmatter(content).frontmatter as { name: unknown; description: unknown };
  // parseFrontmatter makes up a name when there is none, so look for the line.
  if (head === undefined || !/^name:/m.test(head) || typeof name !== 'string' || !name.trim()) return 'Its SKILL.md gives no name.';
  if (typeof description !== 'string' || !description.trim()) return 'Its SKILL.md gives no description, which agents read to decide when to use it.';
  return null;
}

/** The library's skill of this name in the scope `repo` picks: General without one. */
const librarySkill = (id: string, repo?: RepoCheckout) => (repo ? getRepoSkill(id, repo.name) : getSkill(id));

/**
 * The skills in a downloaded repo at `root`, under `folder`, each named by
 * its folder (by the repo, when the repo is one skill), and whether it can go
 * into General skills or `repo`'s.
 */
export function findSkills(root: string, folder: string, ref: RepoRef, repo?: RepoCheckout): SkillImportFound[] {
  const realRoot = realpathSync(root);
  const missing = () => new Error(`${ref.github ?? ref.url} has no folder called ${folder}. Check the link.`);
  let start: string;
  try {
    start = realpathSync(join(realRoot, folder));
  } catch {
    throw missing();
  }
  if ((start !== realRoot && !start.startsWith(realRoot + sep)) || !statSync(start).isDirectory()) throw missing();

  const tooMany = () => new Error(`${ref.github ?? ref.url} has too many files to look through. Link to the folder that holds its skills instead.`);
  const folders = skillFolders(start, tooMany).map((dir) => ({ dir, id: dir === realRoot ? ref.name : basename(dir) }));
  return folders.map(({ dir, id }) => {
    const path = relative(realRoot, dir) || '.';
    if (statSync(join(dir, 'SKILL.md')).size > IMPORT_LIMITS.skillMdBytes) {
      return { id, description: '', path, exists: !!librarySkill(id, repo), problem: 'Its SKILL.md is too big to be a skill.' };
    }
    const content = readFileSync(join(dir, 'SKILL.md'), 'utf8');
    const exists = !!librarySkill(id, repo);
    const nameProblem = skillNameProblem(id);
    const problem = nameProblem
      ? `Its folder name can't be a skill name. ${nameProblem}`
      : folders.filter((f) => f.id === id).length > 1
        ? `Another skill at this link is also called ${id}, so neither can be told apart.`
        : (frontmatterProblem(content) ?? (exists ? null : skillNameTaken(id, repo)));
    const { description } = parseFrontmatter(content).frontmatter as { description: unknown };
    return { id, description: typeof description === 'string' ? description : '', path, exists, problem };
  });
}

/** Adds up the files and bytes `copyFolder` would copy into `size`, stopping once past the limits. */
function measure(dir: string, size: { files: number; bytes: number }): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (size.files > IMPORT_LIMITS.files || size.bytes > IMPORT_LIMITS.bytes) return;
    if (entry.name === '.git') continue;
    if (entry.isDirectory()) measure(join(dir, entry.name), size);
    else if (entry.isFile()) {
      size.files++;
      size.bytes += lstatSync(join(dir, entry.name)).size;
    }
  }
}

/** Copies a skill folder, leaving out links, which could point anywhere on this Mac, and any `.git`. */
function copyFolder(src: string, dest: string): void {
  mkdirSync(dest, { recursive: true });
  for (const entry of readdirSync(src, { withFileTypes: true })) {
    if (entry.name === '.git') continue;
    if (entry.isDirectory()) copyFolder(join(src, entry.name), join(dest, entry.name));
    else if (entry.isFile()) copyFileSync(join(src, entry.name), join(dest, entry.name));
  }
}

/**
 * Copies the skills named `ids` from a downloaded repo into General skills or
 * `repo`'s, replacing a library skill of the same name there, and links each
 * for every tool, as a new skill is. All of them are copied aside first, then
 * moved in, so a failure leaves the library as it was.
 */
export function installSkills(root: string, folder: string, ref: RepoRef, ids: string[], repo: RepoCheckout | undefined, checkouts: RepoCheckout[]): SkillImportResult {
  const found = findSkills(root, folder, ref, repo);
  const chosen = [...new Set(ids)].map((id) => {
    const skill = found.find((s) => s.id === id);
    if (!skill) throw new Error(`There is no skill called ${id} at that link.`);
    if (skill.problem) throw new Error(`${id}: ${skill.problem}`);
    return skill;
  });

  const size = { files: 0, bytes: 0 };
  for (const skill of chosen) measure(join(realpathSync(root), skill.path), size);
  if (size.files > IMPORT_LIMITS.files || size.bytes > IMPORT_LIMITS.bytes) {
    const mb = Math.round(IMPORT_LIMITS.bytes / 1024 / 1024);
    throw new Error(`Those skills hold more than ${IMPORT_LIMITS.files.toLocaleString('en')} files or ${mb} MB, too much to import at once. Pick fewer.`);
  }

  ensureSkillsDir();
  const into = repo ? join(getRepoSkillsDir(), repo.name) : getGlobalSkillsDir();
  mkdirSync(into, { recursive: true });
  // Beside the library, so moving in is a rename on the same disk.
  const staging = mkdtempSync(join(activeStateDir(), 'skill-import-'));
  try {
    for (const skill of chosen) copyFolder(join(realpathSync(root), skill.path), join(staging, 'new', skill.id));
    mkdirSync(join(staging, 'old'));
    const moved: Array<{ target: string; old: string | null }> = [];
    try {
      for (const skill of chosen) {
        const target = join(into, skill.id);
        const old = existsSync(target) ? join(staging, 'old', skill.id) : null;
        if (old) renameSync(target, old);
        moved.push({ target, old });
        renameSync(join(staging, 'new', skill.id), target);
      }
    } catch (err) {
      for (const { target, old } of moved.reverse()) {
        rmSync(target, { recursive: true, force: true });
        if (old) renameSync(old, target);
      }
      throw err;
    }
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }

  const result: SkillImportResult = { added: [], replaced: [] };
  for (const skill of chosen) {
    // Tools link to the folder, so a replaced skill's links still work; this adds the missing ones.
    linkForAllTools(readSkill(join(into, skill.id), repo ? 'repo' : 'global', repo?.name ?? null)!, checkouts);
    (skill.exists ? result.replaced : result.added).push(skill.id);
  }
  return result;
}

function sourceOf(raw: string): SkillSource {
  const source = parseSkillSource(raw);
  if (!source) throw new Error(`"${raw.trim()}" is not a GitHub repo link. Paste a link like https://github.com/owner/repo, or owner/repo.`);
  return source;
}

/** The skills at a link, for General skills or `repo`'s. */
export async function scanSkillLink(raw: string, repo?: RepoCheckout): Promise<SkillImportScan> {
  const source = sourceOf(raw);
  const { root, folder } = await download(source);
  return { source: source.ref.github!, skills: findSkills(root, folder, source.ref, repo) };
}

/** Imports the skills `ids` at a link into General skills or `repo`'s, then lets the download go. */
export async function importSkillLink(raw: string, ids: string[], repo: RepoCheckout | undefined, checkouts: RepoCheckout[]): Promise<SkillImportResult> {
  const source = sourceOf(raw);
  const { root, folder } = await download(source);
  const result = installSkills(root, folder, source.ref, ids, repo, checkouts);
  forget(downloadKey(source));
  return result;
}
