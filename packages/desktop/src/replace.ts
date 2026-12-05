/**
 * Putting a verified new version in place of the installed app. Swapping the
 * bundles' Contents needs only the bundle to be writable, which it is for the
 * account that dragged it into /Applications, even a standard (non-admin)
 * account that can't rename anything there. Renaming the whole bundle is the
 * fallback: for a bundle the account can't write in a folder it can, or one
 * on another volume than the temp folder the update is put together in.
 */

import { execFile } from 'node:child_process';
import { accessSync, constants, existsSync, renameSync, rmSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

function writable(path: string): boolean {
  try {
    accessSync(path, constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

/** Whether this account can put a new version, put together under `temp`, in place of `bundle`. */
export function canReplace(bundle: string, temp: string): boolean {
  const swappable = writable(bundle) && writable(join(bundle, 'Contents')) && statSync(bundle).dev === statSync(temp).dev;
  return swappable || writable(dirname(bundle));
}

/**
 * Puts the app at `fresh` in place of `bundle`. The old Contents go into
 * `work`, as anything left beside the new ones breaks the bundle's signature.
 */
export async function replaceApp(fresh: string, bundle: string, work: string): Promise<void> {
  const contents = join(bundle, 'Contents');
  const old = join(work, 'Contents.old');
  try {
    renameSync(contents, old);
  } catch {
    return replaceBundle(fresh, bundle);
  }
  try {
    renameSync(join(fresh, 'Contents'), contents);
  } catch (err) {
    renameSync(old, contents);
    throw err;
  }
}

async function replaceBundle(fresh: string, bundle: string): Promise<void> {
  const old = `${bundle}.old`;
  try {
    rmSync(old, { recursive: true, force: true });
    renameSync(bundle, old);
    try {
      renameSync(fresh, bundle);
    } catch (err) {
      if (existsSync(bundle)) throw err;
      await run('ditto', [fresh, bundle]);
    }
  } catch (err) {
    if (!existsSync(bundle) && existsSync(old)) renameSync(old, bundle);
    throw err;
  }
}
