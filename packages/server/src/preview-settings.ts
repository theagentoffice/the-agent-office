import { readFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';

/** Where a worktree says how to run its app, when `<pm> run dev` is not it. */
export const PREVIEW_SETTINGS_FILE = join('.agent-office', 'preview.json');

export interface PreviewSettings {
  /** Run through the shell, `$PORT` filled in. Null runs the package.json's script as before. */
  command: string | null;
  /** The command's folder, inside the worktree. */
  cwd: string;
  /** The variable the assigned port goes in, and the port tried first, as the app's own when it ignores the variable. A port set in the Preview tab comes before it. */
  port: { env: string; default: number | null };
  /** A path that answers once the app is up, checked instead of waiting for it to print an address. */
  ready: { path: string | null };
  /** Variables that get the paired backend's address, when the app runs against another worker's. */
  apiUrlEnv: string[];
}

export const DEFAULT_PREVIEW_SETTINGS: PreviewSettings = {
  command: null,
  cwd: '',
  port: { env: 'PORT', default: null },
  ready: { path: null },
  apiUrlEnv: ['API_URL', 'VITE_API_URL', 'NEXT_PUBLIC_API_URL', 'REACT_APP_API_URL'],
};

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const isEnvName = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z_][A-Za-z0-9_]*$/.test(value);

/**
 * The worktree's preview.json over the defaults. A file that isn't JSON, and
 * any field it doesn't know or can't use, leaves the defaults with a warning;
 * a `cwd` outside the worktree throws, since running there is never right.
 */
export function loadPreviewSettings(worktree: string, warn: (message: string) => void = console.warn): PreviewSettings {
  let text: string;
  try {
    text = readFileSync(join(worktree, PREVIEW_SETTINGS_FILE), 'utf8');
  } catch {
    return DEFAULT_PREVIEW_SETTINGS;
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    warn(`${PREVIEW_SETTINGS_FILE} is not JSON, so Preview uses its defaults: ${(err as Error).message}`);
    return DEFAULT_PREVIEW_SETTINGS;
  }
  if (!isRecord(raw)) {
    warn(`${PREVIEW_SETTINGS_FILE} is not an object, so Preview uses its defaults.`);
    return DEFAULT_PREVIEW_SETTINGS;
  }
  const settings: PreviewSettings = { ...DEFAULT_PREVIEW_SETTINGS, port: { ...DEFAULT_PREVIEW_SETTINGS.port }, ready: { ...DEFAULT_PREVIEW_SETTINGS.ready } };
  const ignore = (field: string) => warn(`${PREVIEW_SETTINGS_FILE}: ignoring ${field}.`);
  for (const [key, value] of Object.entries(raw)) {
    if (key === 'command') {
      if (typeof value === 'string' && value.trim()) settings.command = value.trim();
      else ignore('"command", which should be a command line');
    } else if (key === 'cwd') {
      if (typeof value !== 'string') {
        ignore('"cwd", which should be a folder');
        continue;
      }
      const cwd = relative(worktree, resolve(worktree, value));
      if (cwd.startsWith('..') || isAbsolute(cwd)) throw new Error(`The "cwd" in ${PREVIEW_SETTINGS_FILE}, ${value}, is not inside this worker’s folder.`);
      settings.cwd = cwd;
    } else if (key === 'port' && isRecord(value)) {
      for (const [field, given] of Object.entries(value)) {
        if (field === 'env' && isEnvName(given)) settings.port.env = given;
        else if (field === 'default' && Number.isInteger(given) && (given as number) > 0 && (given as number) < 65536) settings.port.default = given as number;
        else ignore(`"port.${field}"`);
      }
    } else if (key === 'ready' && isRecord(value)) {
      for (const [field, given] of Object.entries(value)) {
        if (field === 'path' && typeof given === 'string' && given.startsWith('/')) settings.ready.path = given;
        else ignore(`"ready.${field}"`);
      }
    } else if (key === 'apiUrlEnv' && Array.isArray(value) && value.every(isEnvName)) {
      settings.apiUrlEnv = value;
    } else {
      ignore(`"${key}"`);
    }
  }
  return settings;
}
