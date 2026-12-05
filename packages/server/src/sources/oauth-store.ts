import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { OAuthClientProvider, OAuthDiscoveryState } from '@modelcontextprotocol/sdk/client/auth.js';
import type {
  OAuthClientInformationMixed,
  OAuthClientMetadata,
  OAuthTokens,
} from '@modelcontextprotocol/sdk/shared/auth.js';
import { authDir } from '../config.js';

/**
 * File-backed OAuth storage for the 8090 MCP server.
 *
 * 8090's MCP endpoint authenticates with OAuth and dynamic client
 * registration, which means this app has to run its own flow rather than
 * borrow Cursor's. Tokens live in the signed-in user's auth folder with 0600
 * permissions, one directory per server URL, and never in SQLite, logs, or
 * the browser.
 *
 * `redirectToAuthorization` is deliberately inert here: the headless server
 * must never try to open a browser mid-poll. The interactive subclass in
 * auth-cli.ts is what actually completes a first-time login.
 */
export class FileOAuthProvider implements OAuthClientProvider {
  private readonly slug: string;

  constructor(
    serverUrl: string,
    private readonly redirectUri: string,
  ) {
    // One directory per server so switching endpoints can't mix credentials.
    this.slug = createHash('sha256').update(serverUrl).digest('hex').slice(0, 16);
  }

  /** Looked up each time, so a provider made before a user switch reads the new user's tokens. */
  protected get dir(): string {
    const dir = join(authDir(), this.slug);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    return dir;
  }

  get redirectUrl(): string {
    return this.redirectUri;
  }

  get clientMetadata(): OAuthClientMetadata {
    return {
      client_name: 'The Agent Office (local)',
      redirect_uris: [this.redirectUri],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    };
  }

  state(): string {
    const state = randomUUID();
    this.write('state.txt', state);
    return state;
  }

  clientInformation(): OAuthClientInformationMixed | undefined {
    return this.read<OAuthClientInformationMixed>('client.json');
  }

  saveClientInformation(info: OAuthClientInformationMixed): void {
    this.write('client.json', JSON.stringify(info));
  }

  tokens(): OAuthTokens | undefined {
    return this.read<OAuthTokens>('tokens.json');
  }

  saveTokens(tokens: OAuthTokens): void {
    this.write('tokens.json', JSON.stringify(tokens));
  }

  saveCodeVerifier(verifier: string): void {
    this.write('verifier.txt', verifier);
  }

  codeVerifier(): string {
    const v = this.readRaw('verifier.txt');
    if (!v) throw new Error('No PKCE code verifier saved. Click Connect in Settings to sign in again.');
    return v;
  }

  redirectToAuthorization(url: URL): void {
    // Subclassed by the interactive CLI. Here it only records where a human
    // would have to go, so the UI can tell the user to run the login command.
    this.write('pending-authorization-url.txt', url.toString());
  }

  invalidateCredentials(scope: 'all' | 'client' | 'tokens' | 'verifier' | 'discovery'): void {
    const files: Record<typeof scope, string[]> = {
      all: ['client.json', 'tokens.json', 'verifier.txt', 'discovery.json', 'state.txt'],
      client: ['client.json'],
      tokens: ['tokens.json'],
      verifier: ['verifier.txt'],
      discovery: ['discovery.json'],
    };
    for (const f of files[scope] ?? []) rmSync(join(this.dir, f), { force: true });
  }

  /** Cached discovery keeps the 90-second poll from re-walking OAuth metadata. */
  discoveryState(): OAuthDiscoveryState | undefined {
    return this.read<OAuthDiscoveryState>('discovery.json');
  }

  saveDiscoveryState(state: OAuthDiscoveryState): void {
    this.write('discovery.json', JSON.stringify(state));
  }

  /** True once a token has been stored, i.e. a login has happened at least once. */
  hasTokens(): boolean {
    return existsSync(join(this.dir, 'tokens.json'));
  }

  savedState(): string | null {
    return this.readRaw('state.txt');
  }

  pendingAuthorizationUrl(): string | null {
    return this.readRaw('pending-authorization-url.txt');
  }

  protected write(name: string, value: string): void {
    writeFileSync(join(this.dir, name), value, { encoding: 'utf8', mode: 0o600 });
  }

  protected readRaw(name: string): string | null {
    const p = join(this.dir, name);
    if (!existsSync(p)) return null;
    return readFileSync(p, 'utf8').trim() || null;
  }

  protected read<T>(name: string): T | undefined {
    const raw = this.readRaw(name);
    if (!raw) return undefined;
    try {
      return JSON.parse(raw) as T;
    } catch {
      // Corrupt credential file: treat as absent so re-auth can fix it.
      return undefined;
    }
  }
}
