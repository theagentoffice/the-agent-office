/**
 * Importing skills from a GitHub repo.
 *
 * A link to a repo, or to a folder in one, is downloaded into a temporary
 * folder and searched for skill folders. The ones picked are copied into the
 * library, General or a repo's, as the user's own: nothing links them back to
 * GitHub. The download is kept a few minutes, so listing the skills and then
 * importing them downloads the repo once.
 */

import { copyFileSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, relative, sep } from 'node:path';
import { explainCloneFailure, hasGitHubCli, parseRepoRef, type RepoRef } from '../git/clone.js';
import { skillNameProblem, type SkillImportFound, type SkillImportResult, type SkillImportScan } from '../protocol.js';
import { run } from '../util.js';
import { ensureSkillsDir, getGlobalSkillsDir, getRepoSkillsDir, getRepoSkill, getSkill, parseFrontmatter, readSkill } from './library.js';
import { linkForAllTools, skillNameTaken, type RepoCheckout } from './sync.js';

/** A repo, and the branch and folder in it a link points at; no branch is the default one, no folder the whole repo. */
export interface SkillSource {
  ref: RepoRef;
  branch: string | null;
  folder: string;
}

/**
 * Reads what was pasted: anything `parseRepoRef` takes, or a GitHub link to a
 * folder or file in a repo (`.../tree/<branch>/<folder>`, `.../blob/<branch>/<file>`),
 * or null when it is neither. A branch with a slash in its name can't be told
 * from its folder, so the first part after `tree/` is taken as the branch.
 */
export function parseSkillSource(raw: string): SkillSource | null {
  let input = raw.trim();
  if (/^(?:www\.)?github\.com\//i.test(input)) input = `https://${input}`;
  const deep = /^(https?:\/\/(?:www\.)?github\.com\/[^/]+\/[^/#?]+)\/(tree|blob)\/([^/#?]+)([^#?]*)/i.exec(input);
  const ref = parseRepoRef(deep ? deep[1]! : input);
  if (!ref) return null;
  if (!deep) return { ref, branch: null, folder: '' };
  try {
    const parts = deep[4]!.split('/').filter(Boolean).map(decodeURIComponent);
    if (deep[2]!.toLowerCase() === 'blob') parts.pop(); // A file: the folder it is in.
    if (parts.some((p) => p === '.' || p === '..')) return null;
    return { ref, branch: decodeURIComponent(deep[3]!), folder: parts.join('/') };
  } catch {
    return null; // A badly escaped link.
  }
}

/** How long a download is kept for an import to use. */
const KEPT_MS = 10 * 60_000;

/** Downloads kept or under way, by repo and branch. */
const downloads = new Map<string, { root: Promise<string>; folder: string; timer: NodeJS.Timeout }>();

const downloadKey = (source: SkillSource) => `${source.ref.url}#${source.branch ?? ''}`;

/** The repo's files in a temporary folder, downloaded once for a few minutes. */
function download(source: SkillSource): Promise<string> {
  const key = downloadKey(source);
  const kept = downloads.get(key);
  if (kept) return kept.root;
  const folder = mkdtempSync(join(tmpdir(), 'agent-office-skill-import-'));
  const root = join(folder, 'repo');
  const entry = { root: cloneShallow(source, root).then(() => root), folder, timer: setTimeout(() => forget(key), KEPT_MS) };
  entry.timer.unref();
  downloads.set(key, entry);
  entry.root.catch(() => forget(key));
  return entry.root;
}

/** Deletes a download. */
function forget(key: string): void {
  const entry = downloads.get(key);
  if (!entry) return;
  clearTimeout(entry.timer);
  downloads.delete(key);
  rmSync(entry.folder, { recursive: true, force: true });
}

/** Downloads the latest files only, as Add repo clones: the GitHub CLI's sign-in when it can, never a password prompt. */
async function cloneShallow(source: SkillSource, target: string): Promise<void> {
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0' };
  const branch = source.branch ? ['--branch', source.branch] : [];
  const timeoutMs = 5 * 60_000;
  try {
    if (source.ref.github && (await hasGitHubCli())) {
      try {
        await run('gh', ['repo', 'clone', source.ref.github, target, '--', '--depth', '1', ...branch], { env, timeoutMs });
        return;
      } catch {
        // Not signed in, gh will not download even a public repo, which git can.
        rmSync(target, { recursive: true, force: true });
      }
    }
    await run('git', ['clone', '--depth', '1', ...branch, '--', source.ref.url, target], { env, timeoutMs });
  } catch (err) {
    const message = (err as Error).message;
    if (source.branch && /remote branch .* not found/i.test(message)) {
      throw new Error(`${source.ref.github ?? source.ref.url} has no branch called ${source.branch}. Check the link.`);
    }
    throw new Error(explainCloneFailure(source.ref, message));
  }
}

/** Folders not searched for skills. */
const SKIPPED = new Set(['.git', 'node_modules']);
/** How many folders down from the link's folder skills are looked for. */
const MAX_DEPTH = 6;

const isFile = (path: string): boolean => {
  try {
    return lstatSync(path).isFile();
  } catch {
    return false;
  }
};

/** The folders holding a SKILL.md, from `start` down, never through a link or inside a skill. */
function skillFolders(start: string): string[] {
  const found: string[] = [];
  const walk = (dir: string, depth: number): void => {
    if (isFile(join(dir, 'SKILL.md'))) {
      found.push(dir);
      return;
    }
    if (depth >= MAX_DEPTH) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory() && !SKIPPED.has(entry.name)) walk(join(dir, entry.name), depth + 1);
    }
  };
  walk(start, 0);
  return found.sort();
}

/** The library's skill of this name in the scope `repo` picks: General without one. */
const librarySkill = (id: string, repo?: RepoCheckout) => (repo ? getRepoSkill(id, repo.name) : getSkill(id));

/**
 * The skills in a downloaded repo at `root`, under the link's folder, each
 * named by its folder (by the repo, when the repo is one skill), and whether
 * it can go into General skills or `repo`'s.
 */
export function findSkills(root: string, source: SkillSource, repo?: RepoCheckout): SkillImportFound[] {
  const realRoot = realpathSync(root);
  const missing = () => new Error(`${source.ref.github ?? source.ref.url} has no folder called ${source.folder}. Check the link.`);
  let start: string;
  try {
    start = realpathSync(join(realRoot, source.folder));
  } catch {
    throw missing();
  }
  if ((start !== realRoot && !start.startsWith(realRoot + sep)) || !statSync(start).isDirectory()) throw missing();

  const seen = new Set<string>();
  return skillFolders(start).map((dir) => {
    const id = dir === realRoot ? source.ref.name : basename(dir);
    const { frontmatter } = parseFrontmatter(readFileSync(join(dir, 'SKILL.md'), 'utf8'));
    const exists = !!librarySkill(id, repo);
    const nameProblem = skillNameProblem(id);
    const problem = nameProblem
      ? `Its folder name can't be a skill name. ${nameProblem}`
      : seen.has(id)
        ? `Another skill at this link is also called ${id}.`
        : exists
          ? null
          : skillNameTaken(id, repo);
    seen.add(id);
    return { id, description: frontmatter.description, path: relative(realRoot, dir) || '.', exists, problem };
  });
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
 * for every tool, as a new skill is. Nothing is copied unless every one can be.
 */
export function installSkills(root: string, source: SkillSource, ids: string[], repo: RepoCheckout | undefined, checkouts: RepoCheckout[]): SkillImportResult {
  const found = findSkills(root, source, repo);
  const chosen = [...new Set(ids)].map((id) => {
    const skill = found.find((s) => s.id === id);
    if (!skill) throw new Error(`There is no skill called ${id} at that link.`);
    if (skill.problem) throw new Error(`${id}: ${skill.problem}`);
    return skill;
  });

  ensureSkillsDir();
  const into = repo ? join(getRepoSkillsDir(), repo.name) : getGlobalSkillsDir();
  const result: SkillImportResult = { added: [], replaced: [] };
  for (const skill of chosen) {
    const target = join(into, skill.id);
    // Tools link to the folder, so its links still work once the new files are in.
    rmSync(target, { recursive: true, force: true });
    copyFolder(join(realpathSync(root), skill.path), target);
    linkForAllTools(readSkill(target, repo ? 'repo' : 'global', repo?.name ?? null)!, checkouts);
    (skill.exists ? result.replaced : result.added).push(skill.id);
  }
  return result;
}

function sourceOf(raw: string): SkillSource {
  const source = parseSkillSource(raw);
  if (!source) throw new Error(`"${raw.trim()}" is not a repo link. Paste a GitHub link, like https://github.com/owner/repo, or owner/repo.`);
  return source;
}

/** The skills at a link, for General skills or `repo`'s. */
export async function scanSkillLink(raw: string, repo?: RepoCheckout): Promise<SkillImportScan> {
  const source = sourceOf(raw);
  const root = await download(source);
  return { source: source.ref.github ?? source.ref.url, skills: findSkills(root, source, repo) };
}

/** Imports the skills `ids` at a link into General skills or `repo`'s, then lets the download go. */
export async function importSkillLink(raw: string, ids: string[], repo: RepoCheckout | undefined, checkouts: RepoCheckout[]): Promise<SkillImportResult> {
  const source = sourceOf(raw);
  const result = installSkills(await download(source), source, ids, repo, checkouts);
  forget(downloadKey(source));
  return result;
}
