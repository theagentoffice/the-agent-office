import { join } from 'node:path';

/** Brackets PATH in the shell's output, so whatever its rc files print around it is ignored. */
export const PATH_MARK = '__AO_PATH__';

/**
 * A login shell with nvm, pyenv, gcloud and oh-my-zsh can take several
 * seconds to start; 5 was not enough on the user's Mac, which left the server with
 * launchd's bare PATH and no `cursor`, `code` or Homebrew.
 */
export const SHELL_PATH_TIMEOUT_MS = 15_000;

/** The PATH the shell printed between the marks, or null when it did not. */
export function parseShellPath(out: string): string | null {
  const path = out.split(PATH_MARK)[1]?.trim();
  return path || null;
}

/**
 * The certificate and proxy settings a corporate Mac puts in the shell's rc
 * files. Opened from Finder the app gets launchd's environment without them,
 * so the server's fetches to GitHub, 8090 and Claude fail on the proxy's
 * certificate while `npm run desktop` from a terminal works.
 */
export const SHELL_ENV_KEYS = [
  'NODE_EXTRA_CA_CERTS',
  'NODE_USE_SYSTEM_CA',
  'SSL_CERT_FILE',
  'HTTPS_PROXY',
  'HTTP_PROXY',
  'NO_PROXY',
  'https_proxy',
  'http_proxy',
  'no_proxy',
] as const;

/** Brackets one setting in the shell's output, the way PATH_MARK brackets PATH. */
export function envMark(key: string): string {
  return `__AO_ENV_${key}__`;
}

/** The `echo` that prints PATH and each setting between their marks. */
export function shellEnvCommand(): string {
  const parts = [`${PATH_MARK}\${PATH}${PATH_MARK}`, ...SHELL_ENV_KEYS.map((key) => `${envMark(key)}\${${key}}${envMark(key)}`)];
  return `echo "${parts.join('')}"`;
}

/** The settings the shell printed between their marks, leaving out the ones it has no value for. */
export function parseShellEnv(out: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of SHELL_ENV_KEYS) {
    const value = out.split(envMark(key))[1]?.trim();
    if (value) env[key] = value;
  }
  return env;
}

/**
 * The shell to read PATH from: the one the session says, else the account's
 * own (a Linux desktop launcher may start the app without SHELL), else the
 * system's default.
 */
export function loginShell(envShell: string | undefined, accountShell: string | null | undefined, platform: NodeJS.Platform = process.platform): string {
  return envShell || accountShell || (platform === 'darwin' ? '/bin/zsh' : '/bin/sh');
}

/** Where Homebrew, Snap, JetBrains Toolbox and the editors' and agents' installers put their commands. */
export function commonDirs(home: string, platform: NodeJS.Platform = process.platform): string[] {
  if (platform === 'linux') {
    return ['/usr/local/bin', '/usr/bin', '/bin', '/snap/bin', join(home, '.local/bin'), join(home, 'bin'), join(home, '.local/share/JetBrains/Toolbox/scripts')];
  }
  return ['/opt/homebrew/bin', '/opt/homebrew/sbin', '/usr/local/bin', join(home, '.local/bin')];
}

/**
 * The PATH to fall back on when the login shell can't be read: the bare one
 * launchd or the desktop launcher gave the app, with the usual install
 * folders added after it.
 */
export function fallbackPath(path: string | undefined, home: string, platform: NodeJS.Platform = process.platform): string {
  const dirs = (path ?? '').split(':').filter(Boolean);
  for (const dir of commonDirs(home, platform)) if (!dirs.includes(dir)) dirs.push(dir);
  return dirs.join(':');
}
