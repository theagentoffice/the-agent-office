/**
 * The Figma accounts the user added, each from a personal access token, which one
 * workers use by default, and which repos use another or none.
 *
 * Kept in the signed-in user's auth folder with 0600 permissions, like the
 * GitHub token, and read afresh each time, so a change in Settings reaches a
 * worker's next call. Tokens never leave this file except to call Figma.
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { authDir } from '../config.js';
import { FIGMA_PERMISSIONS, NO_FIGMA, type FigmaSettings } from '../protocol.js';
import { FigmaApi, FigmaError } from './api.js';

export interface FigmaAccount {
  /** Figma's own id for the user, so adding the same account again replaces its token. */
  id: string;
  email: string;
  handle: string;
  token: string;
  /** Figma turned the token down; it stays until a new one replaces it. */
  expired: boolean;
}

interface FigmaState {
  accounts: FigmaAccount[];
  defaultId: string | null;
  /** By repo path: an account id, or NO_FIGMA. */
  repos: Record<string, string>;
}

export class FigmaAccounts {
  private readonly fetchFn: typeof fetch | undefined;
  private readonly fixedDir: string | undefined;

  constructor(deps: { fetch?: typeof fetch; dir?: string } = {}) {
    this.fetchFn = deps.fetch;
    this.fixedDir = deps.dir;
  }

  /** Looked up each time, so a user switch reads the new user's accounts. */
  private get dir(): string {
    return this.fixedDir ?? join(authDir(), 'figma');
  }

  private load(): FigmaState {
    try {
      const raw = JSON.parse(readFileSync(join(this.dir, 'accounts.json'), 'utf8')) as Partial<FigmaState>;
      return { accounts: raw.accounts ?? [], defaultId: raw.defaultId ?? null, repos: raw.repos ?? {} };
    } catch {
      return { accounts: [], defaultId: null, repos: {} };
    }
  }

  private save(state: FigmaState): void {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    writeFileSync(join(this.dir, 'accounts.json'), JSON.stringify(state, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
  }

  /** A client for the account's token. */
  api(account: FigmaAccount): FigmaApi {
    return new FigmaApi(account.token, this.fetchFn ? { fetch: this.fetchFn } : {});
  }

  /**
   * Checks a token with Figma and keeps it. A token for an account already
   * here replaces the old one, which is how an expired token is renewed. The
   * first account becomes the default.
   */
  async add(token: string): Promise<FigmaAccount> {
    const trimmed = token.trim();
    if (!trimmed) throw new Error('Paste the token Figma showed you.');
    let user;
    try {
      user = await new FigmaApi(trimmed, this.fetchFn ? { fetch: this.fetchFn } : {}).me();
    } catch (err) {
      if (err instanceof FigmaError && err.kind === 'token') {
        throw new Error('Figma turned that token down. Copy the whole token Figma showed you, or make a new one.');
      }
      if (err instanceof FigmaError && err.kind === 'scope') {
        const p = FIGMA_PERMISSIONS.currentUser;
        throw new Error(`That token cannot tell which account it belongs to. Make a new one with ${p.label} set to ${p.level}.`);
      }
      throw err;
    }
    const account: FigmaAccount = { id: String(user.id), email: user.email, handle: user.handle, token: trimmed, expired: false };
    const state = this.load();
    const at = state.accounts.findIndex((a) => a.id === account.id);
    if (at >= 0) state.accounts[at] = account;
    else state.accounts.push(account);
    state.defaultId ??= account.id;
    this.save(state);
    return account;
  }

  /** Forgets an account. Repos that used it go back to the default. */
  remove(id: string): void {
    const state = this.load();
    if (!state.accounts.some((a) => a.id === id)) throw new Error('That Figma account is not here any more.');
    state.accounts = state.accounts.filter((a) => a.id !== id);
    if (state.defaultId === id) state.defaultId = state.accounts[0]?.id ?? null;
    for (const [repo, choice] of Object.entries(state.repos)) if (choice === id) delete state.repos[repo];
    this.save(state);
  }

  setDefault(id: string): void {
    const state = this.load();
    if (!state.accounts.some((a) => a.id === id)) throw new Error('Add that Figma account first.');
    state.defaultId = id;
    this.save(state);
  }

  /** A repo's own account, NO_FIGMA for none, or null to use the default. */
  setRepo(repoPath: string, choice: string | null): void {
    if (!repoPath.trim()) throw new Error('Pick a repo.');
    const state = this.load();
    if (choice !== null && choice !== NO_FIGMA && !state.accounts.some((a) => a.id === choice)) {
      throw new Error('Add that Figma account first.');
    }
    if (choice === null) delete state.repos[repoPath];
    else state.repos[repoPath] = choice;
    this.save(state);
  }

  markExpired(id: string): void {
    const state = this.load();
    const account = state.accounts.find((a) => a.id === id);
    if (!account || account.expired) return;
    account.expired = true;
    this.save(state);
  }

  /** The account a worker in `repoPath` uses: the repo's own, else the default. Null for none. */
  accountFor(repoPath: string | null): FigmaAccount | null {
    const state = this.load();
    const choice = repoPath ? state.repos[repoPath] : undefined;
    if (choice === NO_FIGMA) return null;
    const own = choice ? state.accounts.find((a) => a.id === choice) : undefined;
    return own ?? state.accounts.find((a) => a.id === state.defaultId) ?? null;
  }

  /** Whether `repoPath` has an account of its own, rather than the default. */
  hasOwn(repoPath: string | null): boolean {
    const choice = repoPath ? this.load().repos[repoPath] : undefined;
    return !!choice && choice !== NO_FIGMA;
  }

  /** What Settings shows: everything but the tokens. */
  view(): FigmaSettings {
    const state = this.load();
    return {
      accounts: state.accounts.map(({ id, email, handle, expired }) => ({ id, email, handle, expired })),
      defaultId: state.defaultId,
      repos: Object.entries(state.repos)
        .map(([repoPath, accountId]) => ({ repoPath, accountId }))
        .sort((a, b) => a.repoPath.localeCompare(b.repoPath)),
    };
  }
}
