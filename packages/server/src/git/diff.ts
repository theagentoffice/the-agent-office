import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentDiff, AgentDiffCount, DiffFile, DiffFileStatus } from '../protocol.js';
import { run } from '../util.js';
import { resolveBase } from './worktree.js';

/** Over this the patch is left out, and the panel asks for one file at a time. */
export const DIFF_PATCH_CAP = 1_000_000;

export const EMPTY_DIFF: AgentDiff = { patch: '', files: [], tooLarge: false, fingerprint: '' };

const STATUS: Record<string, DiffFileStatus> = { A: 'added', D: 'deleted' };

/**
 * A worker's changes since its branch left `baseBranch`: commits, uncommitted
 * edits and untracked files. With `file`, just that file's patch.
 *
 * Untracked files are marked intent-to-add in a copy of the index, so they
 * show up as new files while the worktree's own index is never touched.
 */
export async function worktreeDiff(
  worktreePath: string,
  baseBranch: string,
  opts: { file?: string; cap?: number } = {},
): Promise<AgentDiff> {
  const cap = opts.cap ?? DIFF_PATCH_CAP;
  return withScratchIndex(worktreePath, async (git) => {
    const base = await mergeBase(worktreePath, baseBranch);
    const all = await changedFiles(git, base);
    const files = opts.file === undefined ? all : all.filter((f) => f.path === opts.file);
    const fingerprint = fingerprintOf(worktreePath, all);
    if (!files.length) return { ...EMPTY_DIFF, fingerprint };

    let patch: string;
    try {
      patch = await git(['diff', base, '--', ...(opts.file === undefined ? [] : [opts.file])]);
    } catch {
      // Past what `run` will buffer, which is far past the cap anyway.
      return { patch: '', files, tooLarge: true, fingerprint };
    }
    const sizes = patchSizes(patch);
    const measured = files.map((f) => ({ ...f, bytes: sizes.get(f.path) ?? 0 }));
    const tooLarge = Buffer.byteLength(patch) > cap;
    return { patch: tooLarge ? '' : patch, files: measured, tooLarge, fingerprint };
  });
}

/** Just the counts, for the View diff button. */
export async function worktreeDiffCount(worktreePath: string, baseBranch: string): Promise<AgentDiffCount> {
  return withScratchIndex(worktreePath, async (git) => {
    const files = await changedFiles(git, await mergeBase(worktreePath, baseBranch));
    return {
      files: files.length,
      added: files.reduce((n, f) => n + (f.added ?? 0), 0),
      removed: files.reduce((n, f) => n + (f.removed ?? 0), 0),
      fingerprint: fingerprintOf(worktreePath, files),
    };
  });
}

type Git = (args: string[]) => Promise<string>;

async function withScratchIndex<T>(worktreePath: string, body: (git: Git) => Promise<T>): Promise<T> {
  const { stdout } = await run('git', ['rev-parse', '--path-format=absolute', '--git-path', 'index'], {
    cwd: worktreePath,
    timeoutMs: 30_000,
  });
  const dir = mkdtempSync(join(tmpdir(), 'ao-diff-'));
  const index = join(dir, 'index');
  try {
    const real = stdout.trim();
    // With its own timestamps: git trusts an entry whose file is older than
    // the index, so a fresh mtime on the copy would hide a same-second edit.
    if (existsSync(real)) cpSync(real, index, { preserveTimestamps: true });
    const env = { ...process.env, GIT_INDEX_FILE: index };
    const git: Git = async (args) =>
      (await run('git', ['--literal-pathspecs', '-c', 'core.quotePath=false', ...args], { cwd: worktreePath, env, timeoutMs: 60_000 })).stdout;
    await git(['add', '--intent-to-add', '--all', '--', '.']);
    return await body(git);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Where the branch left its base; HEAD when there is no base to find, so only uncommitted work shows. */
async function mergeBase(worktreePath: string, baseBranch: string): Promise<string> {
  let ref: string;
  try {
    ref = await resolveBase(worktreePath, baseBranch);
  } catch {
    return 'HEAD';
  }
  try {
    const { stdout } = await run('git', ['merge-base', ref, 'HEAD'], { cwd: worktreePath, timeoutMs: 30_000 });
    return stdout.trim() || ref;
  } catch {
    return ref;
  }
}

async function changedFiles(git: Git, base: string): Promise<DiffFile[]> {
  // Renames are left as a delete and an add, so both lists key on one path.
  const numstat = (await git(['diff', '--no-renames', '--numstat', '-z', base])).split('\0');
  const counts = new Map<string, { added: number | null; removed: number | null }>();
  for (const record of numstat) {
    const m = /^(-|\d+)\t(-|\d+)\t(.*)$/s.exec(record);
    if (!m) continue;
    counts.set(m[3]!, { added: m[1] === '-' ? null : Number(m[1]), removed: m[2] === '-' ? null : Number(m[2]) });
  }
  const names = (await git(['diff', '--no-renames', '--name-status', '-z', base])).split('\0');
  const files: DiffFile[] = [];
  for (let i = 0; i + 1 < names.length; i += 2) {
    const path = names[i + 1]!;
    files.push({ path, status: STATUS[names[i]![0]!] ?? 'modified', ...(counts.get(path) ?? { added: 0, removed: 0 }), bytes: 0 });
  }
  return files;
}

/** Each file's share of the patch, keyed by its path. */
function patchSizes(patch: string): Map<string, number> {
  const sizes = new Map<string, number>();
  for (const chunk of patch.split(/^(?=diff --git )/m)) {
    // The +++ line names the file, or the --- line when it was deleted. Git
    // ends either with a tab when the path has a space in it.
    const m = /^\+\+\+ b\/(.*)$/m.exec(chunk) ?? /^--- a\/(.*)$/m.exec(chunk) ?? /^diff --git a\/.* b\/(.*)$/m.exec(chunk);
    if (m) sizes.set(m[1]!.replace(/\t$/, ''), Buffer.byteLength(chunk));
  }
  return sizes;
}

/** The changed files, with their counts, sizes and change times; cheap, and moves with any edit. */
function fingerprintOf(worktreePath: string, files: DiffFile[]): string {
  const hash = createHash('sha1');
  for (const f of files) {
    hash.update(`${f.path}\0${f.status}\0${f.added}\0${f.removed}\0`);
    try {
      const s = statSync(join(worktreePath, f.path));
      hash.update(`${s.size}\0${s.mtimeMs}\0`);
    } catch {
      hash.update('gone\0');
    }
  }
  return files.length ? hash.digest('hex').slice(0, 16) : '';
}
