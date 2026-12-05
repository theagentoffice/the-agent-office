import { spawn } from 'node:child_process';
import { accessSync, chmodSync, constants, copyFileSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';

/**
 * The file electron-builder writes beside the Linux downloads, with each
 * one's size and SHA-512 (electron-builder.yml's linux.publish). The release
 * job uploads it with them.
 */
export const LINUX_UPDATE_INFO = 'latest-linux.yml';

/**
 * Where electron-updater finds latest-linux.yml and the downloads: the
 * folder of that asset's URL, so it is the same release the check found
 * (or the local feed's folder, with AO_UPDATE_FEED). Null when the release
 * has no Linux build.
 */
export function linuxFeed(assets: Map<string, { url: string }>): string | null {
  const info = assets.get(LINUX_UPDATE_INFO)?.url;
  return info ? new URL('.', info).href : null;
}

export type LinuxInstall = 'appimage' | 'deb';

/**
 * How this copy was installed, when it can update itself. An AppImage
 * (AppImage's runtime sets APPIMAGE) is swapped for the new one in place,
 * so its folder must be one this account can write to, and asks for no
 * password. The .deb (electron-builder leaves `package-type` in its
 * resources) goes through dpkg, which asks for the admin password once.
 * Anything else updates by hand from the release page.
 */
export function linuxInstall(env: NodeJS.ProcessEnv, resources: string): LinuxInstall | null {
  if (env.APPIMAGE) {
    try {
      accessSync(dirname(env.APPIMAGE), constants.W_OK);
      return 'appimage';
    } catch {
      return null;
    }
  }
  try {
    return readFileSync(join(resources, 'package-type'), 'utf8').trim() === 'deb' ? 'deb' : null;
  } catch {
    return null;
  }
}

/**
 * Puts the downloaded AppImage in place of `appImage`: copied beside it, then
 * renamed over it in one step, so a failure anywhere (a full disk, a folder
 * gone read-only) leaves the old file where it was and the office running.
 * electron-updater's own install deletes the old file before moving the new
 * one in.
 */
export function replaceAppImage(download: string, appImage: string): void {
  const next = `${appImage}.update`;
  try {
    copyFileSync(download, next);
    chmodSync(next, 0o755);
    renameSync(next, appImage);
  } catch (err) {
    rmSync(next, { force: true });
    throw err;
  }
}

/**
 * Starts `command` once process `pid` has exited, from /bin/sh, which lives
 * outside the AppImage's mount (gone with this process) and holds no
 * single-instance lock. The new AppImage started any sooner would find this
 * process still holding the lock, hand it its arguments and exit, and then
 * this one quits too, leaving nothing running. The old AppImage's variables
 * stay behind, so its runtime sets its own.
 */
export function startAfterExit(command: string, args: string[], pid: number = process.pid): void {
  const env = { ...process.env };
  for (const key of ['APPIMAGE', 'APPDIR', 'ARGV0', 'OWD']) delete env[key];
  spawn('/bin/sh', ['-c', 'while kill -0 "$0" 2>/dev/null; do sleep 0.2; done; exec "$@"', String(pid), command, ...args], {
    detached: true,
    stdio: 'ignore',
    env,
  }).unref();
}
