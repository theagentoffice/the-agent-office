/**
 * The values a repo's API checks fill in for `${env:NAME}` (issue #599).
 *
 * Only the desktop app can lock and unlock them, with the Mac's keychain
 * through Electron's safeStorage, over the IPC channel it opens when it
 * starts this server. So the file holds sealed values only, and no plain
 * value is ever written anywhere: not this file, the database, chat or logs.
 * The phone and a browser-only office can't save any.
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { STATE_DIR } from './config.js';

/** Locks and unlocks one value; the desktop app's safeStorage, or the sandbox's stand-in. */
export interface SecretCipher {
  encrypt(value: string): Promise<string>;
  decrypt(sealed: string): Promise<string>;
}

export const SECRET_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,99}$/;
const MAX_SECRET_CHARS = 10_000;
const IPC_TIMEOUT_MS = 10_000;

export const NO_SECRETS = 'Saving secrets needs The Agent Office desktop app.';

/** A request the store turns down, with words for the user. */
export class SecretError extends Error {}

type Sealed = Record<string, Record<string, string>>;
type SealedLogins = Record<string, Record<string, { username: string; password: string }>>;

export interface SavedLogin {
  origin: string;
  username: string;
}

export interface LoginChange {
  site?: string;
  username?: string;
  password?: string;
}

const MAX_USERNAME_CHARS = 500;
const MIN_PASSWORD_CHARS = 4;

export function loginOrigin(url: string): string | null {
  try {
    const { origin, protocol } = new URL(url);
    return protocol === 'http:' || protocol === 'https:' ? origin : null;
  } catch {
    return null;
  }
}

export class SecretStore {
  private repos: Sealed;
  private logins: SealedLogins;

  /** `file` null keeps everything in memory, as the sandbox's stand-in does. */
  constructor(
    private readonly cipher: SecretCipher | null,
    private readonly file: string | null,
  ) {
    ({ repos: this.repos, logins: this.logins } = file ? read(file) : { repos: {}, logins: {} });
  }

  get available(): boolean {
    return this.cipher !== null;
  }

  /** The names saved for a repo, sorted; never their values. */
  names(repo: string): string[] {
    return Object.keys(this.repos[repo] ?? {}).sort();
  }

  /** Saves or replaces one value. */
  async save(repo: string, name: string, value: string): Promise<void> {
    if (!this.cipher) throw new SecretError(NO_SECRETS);
    if (!SECRET_NAME.test(name)) throw new SecretError('A name is letters, digits and _, and starts with a letter or _.');
    const plain = value.trim();
    if (!plain) throw new SecretError('Type the value to save.');
    if (plain.length > MAX_SECRET_CHARS) throw new SecretError(`A value is at most ${MAX_SECRET_CHARS.toLocaleString('en-US')} characters.`);
    const sealed = await this.cipher.encrypt(plain);
    this.repos[repo] = { ...this.repos[repo], [name]: sealed };
    this.write();
  }

  /** True when there was one to remove. */
  remove(repo: string, name: string): boolean {
    const saved = this.repos[repo];
    if (!saved || !(name in saved)) return false;
    delete saved[name];
    if (!Object.keys(saved).length) delete this.repos[repo];
    this.write();
    return true;
  }

  /** The plain values of those of `names` saved for the repo, for the one request that sends them. */
  async values(repo: string, names: Iterable<string>): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    const saved = this.repos[repo];
    if (!saved || !this.cipher) return out;
    for (const name of new Set(names)) {
      const sealed = saved[name];
      if (sealed !== undefined) out.set(name, await this.cipher.decrypt(sealed));
    }
    return out;
  }

  allLogins(): Array<SavedLogin & { repo: string }> {
    return Object.keys(this.logins)
      .sort((a, b) => a.localeCompare(b))
      .flatMap((repo) => this.savedLogins(repo).map((login) => ({ repo, ...login })));
  }

  savedLogins(repo: string): SavedLogin[] {
    return Object.entries(this.logins[repo] ?? {})
      .map(([origin, { username }]) => ({ origin, username }))
      .sort((a, b) => a.origin.localeCompare(b.origin));
  }

  async saveLogin(repo: string, url: string, username: string, password: string): Promise<SavedLogin> {
    if (!this.cipher) throw new SecretError(NO_SECRETS);
    const origin = loginOrigin(url);
    if (!origin) throw new SecretError('A login is saved for an http or https site.');
    checkUsername(username);
    checkPassword(password);
    const sealed = await this.cipher.encrypt(password);
    const kept = username || this.logins[repo]?.[origin]?.username || '';
    this.logins[repo] = { ...this.logins[repo], [origin]: { username: kept, password: sealed } };
    this.write();
    return { origin, username: kept };
  }

  async updateLogin(repo: string, url: string, change: LoginChange): Promise<SavedLogin | null> {
    if (!this.cipher) throw new SecretError(NO_SECRETS);
    const origin = loginOrigin(url);
    const saved = origin ? this.logins[repo]?.[origin] : undefined;
    if (!origin || !saved) return null;
    const site = change.site === undefined ? origin : loginOrigin(change.site.trim());
    if (!site) throw new SecretError('A login is saved for an http or https site.');
    if (site !== origin && this.logins[repo]?.[site]) throw new SecretError(`A login is already saved for ${new URL(site).host} in this repo. Delete that one first.`);
    const username = change.username ?? saved.username;
    checkUsername(username);
    if (change.password) checkPassword(change.password);
    const password = change.password ? await this.cipher.encrypt(change.password) : saved.password;
    if (this.logins[repo]?.[origin] !== saved || (site !== origin && this.logins[repo]?.[site])) throw new SecretError('The saved logins changed while this was saving. Look at them again, then try once more.');
    const logins = { ...this.logins[repo] };
    delete logins[origin];
    this.logins[repo] = { ...logins, [site]: { username, password } };
    this.write();
    return { origin: site, username };
  }

  removeLogin(repo: string, url: string): boolean {
    const origin = loginOrigin(url);
    const saved = this.logins[repo];
    if (!origin || !saved || !(origin in saved)) return false;
    delete saved[origin];
    if (!Object.keys(saved).length) delete this.logins[repo];
    this.write();
    return true;
  }

  async login(repo: string, url: string): Promise<{ username: string; password: string } | null> {
    const origin = loginOrigin(url);
    const saved = origin ? this.logins[repo]?.[origin] : undefined;
    if (!saved || !this.cipher) return null;
    return { username: saved.username, password: await this.cipher.decrypt(saved.password) };
  }

  private write(): void {
    if (!this.file) return;
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
    const next = `${this.file}.tmp`;
    writeFileSync(next, JSON.stringify({ repos: this.repos, logins: this.logins }, null, 2), { encoding: 'utf8', mode: 0o600 });
    renameSync(next, this.file);
  }
}

function checkUsername(username: string): void {
  if (username.length > MAX_USERNAME_CHARS) throw new SecretError(`A username is at most ${MAX_USERNAME_CHARS} characters.`);
}

function checkPassword(password: string): void {
  if (!password) throw new SecretError('There is no password to save.');
  if (password.length < MIN_PASSWORD_CHARS) throw new SecretError(`A password shorter than ${MIN_PASSWORD_CHARS} characters can't be hidden from workers, so it isn't saved.`);
  if (password.length > MAX_SECRET_CHARS) throw new SecretError(`A password is at most ${MAX_SECRET_CHARS.toLocaleString('en-US')} characters.`);
}

function read(file: string): { repos: Sealed; logins: SealedLogins } {
  if (!existsSync(file)) return { repos: {}, logins: {} };
  try {
    const { repos, logins } = JSON.parse(readFileSync(file, 'utf8')) as { repos?: unknown; logins?: unknown };
    return {
      repos: repos && typeof repos === 'object' ? (repos as Sealed) : {},
      logins: logins && typeof logins === 'object' ? (logins as SealedLogins) : {},
    };
  } catch {
    return { repos: {}, logins: {} };
  }
}

interface Reply {
  type: 'secrets.reply';
  id: number;
  value?: string;
  error?: string;
}

let desktop: SecretCipher | null | undefined;

/** safeStorage in the desktop app that started this server, or null when none did. One listener however many offices ask. */
function desktopCipher(): SecretCipher | null {
  if (desktop === undefined) desktop = openDesktopCipher();
  return desktop;
}

function openDesktopCipher(): SecretCipher | null {
  const send = process.send?.bind(process);
  if (!send) return null;
  const waiting = new Map<number, { resolve: (v: string) => void; reject: (e: Error) => void }>();
  let next = 0;
  process.on('message', (raw: unknown) => {
    const reply = raw as Reply | null;
    if (reply?.type !== 'secrets.reply') return;
    const wait = waiting.get(reply.id);
    if (!wait) return;
    waiting.delete(reply.id);
    if (typeof reply.value === 'string') wait.resolve(reply.value);
    else wait.reject(new SecretError(reply.error ?? 'The desktop app could not lock or unlock the value.'));
  });
  // The channel alone must not keep the server running once everything else has closed.
  process.channel?.unref();
  const ask = (op: 'encrypt' | 'decrypt', value: string) =>
    new Promise<string>((resolve, reject) => {
      const id = ++next;
      const timer = setTimeout(() => {
        waiting.delete(id);
        reject(new SecretError('The desktop app did not answer.'));
      }, IPC_TIMEOUT_MS);
      waiting.set(id, {
        resolve: (v) => (clearTimeout(timer), resolve(v)),
        reject: (e) => (clearTimeout(timer), reject(e)),
      });
      send({ type: 'secrets', id, op, value });
    });
  return { encrypt: (v) => ask('encrypt', v), decrypt: (v) => ask('decrypt', v) };
}

/**
 * Not a lock at all: the sandbox's stand-in, so a test office can save and
 * fill in values without the desktop app. Kept in memory, never in a file.
 */
const sandboxCipher: SecretCipher = {
  encrypt: async (v) => Buffer.from(v, 'utf8').toString('base64'),
  decrypt: async (v) => Buffer.from(v, 'base64').toString('utf8'),
};

/** The office's store: the desktop app's, the sandbox's when `AGENT_OFFICE_SANDBOX_SECRETS=1`, or one that saves nothing. */
export function officeSecrets(env: NodeJS.ProcessEnv = process.env): SecretStore {
  if (env.AGENT_OFFICE_SANDBOX_SECRETS === '1') return new SecretStore(sandboxCipher, null);
  return new SecretStore(desktopCipher(), join(STATE_DIR, 'secrets.json'));
}

/** The same lock for other values: the desktop app's, and whether its sealed values may go in a file (never the sandbox's stand-in). */
export function officeCipher(env: NodeJS.ProcessEnv = process.env): { cipher: SecretCipher | null; persist: boolean } {
  if (env.AGENT_OFFICE_SANDBOX_SECRETS === '1') return { cipher: sandboxCipher, persist: false };
  return { cipher: desktopCipher(), persist: true };
}
