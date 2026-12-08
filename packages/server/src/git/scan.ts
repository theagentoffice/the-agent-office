/**
 * Finding checkouts on disk, with nothing from the config, so the config can
 * use it to bring an older file up to date without importing itself back.
 */
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

/** The checkouts found under the repo folders, already expanded, two levels deep. */
export function reposUnder(roots: string[]): string[] {
  const paths: string[] = [];
  for (const folder of roots) {
    // A folder that is a repo itself counts too: picking the repo is the natural thing to do.
    if (isCheckout(folder)) paths.push(folder);
    else paths.push(...findRepos(folder, 1));
  }
  return paths;
}

/**
 * Directories containing a `.git`, at most two levels under `root`.
 *
 * Deliberately shallow. It reaches both `~/Development/foo` and
 * `~/Development/org/foo` without descending into node_modules, vendored
 * checkouts, or every worktree on the machine.
 */
export function isCheckout(path: string): boolean {
  try {
    return statSync(join(path, '.git')).isDirectory();
  } catch {
    return false;
  }
}

export function findRepos(root: string, depth: number): string[] {
  if (depth < 0 || !existsSync(root)) return [];
  let entries: string[];
  try {
    entries = readdirSync(root);
  } catch {
    return [];
  }

  const out: string[] = [];
  for (const name of entries) {
    if (name.startsWith('.')) continue;
    const path = join(root, name);
    try {
      if (!statSync(path).isDirectory()) continue;
    } catch {
      continue;
    }
    if (isCheckout(path)) out.push(path);
    else out.push(...findRepos(path, depth - 1));
  }
  return out;
}
