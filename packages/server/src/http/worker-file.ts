import { execFile } from 'node:child_process';
import { closeSync, openSync, readdirSync, readFileSync, readSync, realpathSync, statSync, type Dirent } from 'node:fs';
import { dirname, isAbsolute, join, relative } from 'node:path';
import { expandPath } from '../config.js';
import type { WorkerFile, WorkerFiles } from '../protocol.js';
import { run } from '../util.js';

export const FILE_READ_CAP = 1_000_000;
export const FILE_LIST_CAP = 20_000;
const SNIFF_BYTES = 8000;
const SKIPPED_DIRS = new Set(['.git', 'node_modules']);

export function resolveWorkerPath(folder: string, given: string): { path: string; rel: string | null } {
  const path = given === '~' || given.startsWith('~/') || isAbsolute(given) ? expandPath(given) : join(folder, given);
  const rel = relative(folder, path);
  return { path, rel: rel && !rel.startsWith('..') && !isAbsolute(rel) ? rel : null };
}

export function readWorkerFile(folder: string, given: string): WorkerFile {
  const { path, rel } = resolveWorkerPath(folder, given);
  const file = { path, rel, contents: '', bytes: 0 };
  let bytes: number;
  try {
    const stat = statSync(path);
    if (!stat.isFile()) return { ...file, status: 'missing' };
    bytes = stat.size;
  } catch {
    return { ...file, status: 'missing' };
  }
  const head = Buffer.alloc(Math.min(bytes, SNIFF_BYTES));
  const fd = openSync(path, 'r');
  try {
    readSync(fd, head, 0, head.length, 0);
  } finally {
    closeSync(fd);
  }
  if (head.includes(0)) return { ...file, bytes, status: 'binary' };
  if (bytes > FILE_READ_CAP) return { ...file, bytes, status: 'too large' };
  return { ...file, bytes, status: 'text', contents: readFileSync(path, 'utf8') };
}

export async function listWorkerFiles(folder: string, cap = FILE_LIST_CAP): Promise<WorkerFiles> {
  let paths: string[];
  try {
    const { stdout } = await run('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], { cwd: folder });
    paths = [...new Set(stdout.split('\0').filter(Boolean))];
  } catch {
    paths = walk(folder, cap + 1);
  }
  paths.sort();
  return { paths: paths.slice(0, cap), truncated: paths.length > cap };
}

function walk(folder: string, limit: number): string[] {
  const paths: string[] = [];
  const visit = (dir: string, prefix: string): void => {
    let entries: Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (paths.length >= limit) return;
      if (SKIPPED_DIRS.has(entry.name)) continue;
      if (entry.isDirectory()) visit(join(dir, entry.name), `${prefix}${entry.name}/`);
      else if (entry.isFile()) paths.push(prefix + entry.name);
    }
  };
  visit(folder, '');
  return paths;
}

/** Opens the file in the app the system picks for it: `open` on a Mac, `xdg-open` on Linux. */
export function openWithDefaultApp(path: string): Promise<void> {
  const opener = process.platform === 'darwin' ? '/usr/bin/open' : 'xdg-open';
  return new Promise((resolve, reject) => execFile(opener, [path], (err) => (err ? reject(err) : resolve())));
}

/**
 * A file in the worker's folder to download or show in its folder; a path out
 * of the folder, or to nothing, is turned down. Links are followed first, so
 * one in the folder pointing out of it is turned down too, and the path given
 * back is the real one, which a link changed afterwards cannot redirect.
 */
export function fileInFolder(folder: string, given: string): { path: string } | { status: 400 | 404; error: string } {
  const { path, rel } = resolveWorkerPath(folder, given);
  const outside = { status: 400 as const, error: 'Only files in the worker’s folder.' };
  if (rel === null) return outside;
  let real: string;
  try {
    real = realpathSync(path);
    if (!statSync(real).isFile()) throw new Error('not a file');
  } catch {
    return { status: 404, error: `${path} is not there.` };
  }
  return resolveWorkerPath(realpathSync(folder), real).rel === null ? outside : { path: real };
}

/** Shows the file picked out in its folder: Finder on a Mac, Explorer on Windows, the folder itself on Linux. */
export function revealInFolder(path: string): Promise<void> {
  if (process.platform === 'win32') {
    // Explorer exits with 1 even when it shows the file.
    return new Promise((resolve) => execFile('explorer.exe', [`/select,${path}`], () => resolve()));
  }
  const [command, args]: [string, string[]] = process.platform === 'darwin' ? ['/usr/bin/open', ['-R', path]] : ['xdg-open', [dirname(path)]];
  return new Promise((resolve, reject) => execFile(command, args, (err) => (err ? reject(err) : resolve())));
}
