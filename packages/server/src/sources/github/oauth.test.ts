import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { DEFAULT_CONFIG } from '../../config.js';
import { SUPABASE_URL } from '../../protocol.js';
import { GitHubAuth } from './oauth.js';

describe('GitHubAuth', () => {
  let dir: string;
  let calls: Array<{ url: string; auth: string; body: Record<string, unknown> }>;
  let answer: (body: Record<string, unknown>) => Response;

  const fakeFetch = (async (input: string | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    calls.push({ url: String(input), auth: String((init?.headers as Record<string, string>)['authorization']), body });
    return answer(body);
  }) as typeof fetch;

  const ok = (body: Record<string, unknown>) =>
    new Response(JSON.stringify(body['action'] === 'client' ? { clientId: 'Iv1.abc' } : { accessToken: 'gho_x', scope: 'repo' }));

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'gh-auth-'));
    calls = [];
    answer = ok;
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('opens GitHub with the app, a state and a PKCE challenge, then keeps the token the exchange returns', async () => {
    const auth = new GitHubAuth(DEFAULT_CONFIG, { fetch: fakeFetch, dir });
    const url = new URL(await auth.start('jwt'));
    assert.equal(`${url.origin}${url.pathname}`, 'https://github.com/login/oauth/authorize');
    assert.equal(url.searchParams.get('client_id'), 'Iv1.abc');
    assert.equal(url.searchParams.get('redirect_uri'), `http://127.0.0.1:${DEFAULT_CONFIG.port}/auth/github/callback`);
    assert.equal(url.searchParams.get('scope'), 'repo');
    assert.equal(url.searchParams.get('code_challenge_method'), 'S256');

    await auth.finish('the-code', url.searchParams.get('state'));
    const exchange = calls[1]!;
    assert.equal(exchange.url, `${SUPABASE_URL}/functions/v1/github-oauth`);
    assert.equal(exchange.auth, 'Bearer jwt');
    assert.equal(exchange.body['code'], 'the-code');
    assert.equal(createHash('sha256').update(String(exchange.body['codeVerifier'])).digest('base64url'), url.searchParams.get('code_challenge'));
    assert.equal(auth.token(), 'gho_x');
    assert.equal(statSync(join(dir, 'token.json')).mode & 0o777, 0o600);

    auth.forget();
    assert.equal(auth.hasToken(), false);
  });

  it('refuses a callback it did not start, and one used twice', async () => {
    const auth = new GitHubAuth(DEFAULT_CONFIG, { fetch: fakeFetch, dir });
    await assert.rejects(auth.finish('c', 'whatever'), /stale or was not started here/);
    const state = new URL(await auth.start('jwt')).searchParams.get('state');
    await assert.rejects(auth.finish('c', 'other'), /stale or was not started here/);
    await auth.finish('c', state);
    await assert.rejects(auth.finish('c', state), /stale or was not started here/);
  });

  it('finishes a sign-in even after another was started, as from a second tab or a second click', async () => {
    const auth = new GitHubAuth(DEFAULT_CONFIG, { fetch: fakeFetch, dir });
    const first = new URL(await auth.start('jwt')).searchParams.get('state');
    const second = new URL(await auth.start('jwt')).searchParams.get('state');
    await auth.finish('c', first);
    assert.equal(auth.token(), 'gho_x');
    await assert.rejects(auth.finish('c', first), /stale or was not started here/, 'each sign-in finishes once');
    await auth.finish('c', second);
  });

  it('needs the office sign-in, and says what the exchange refused', async () => {
    const auth = new GitHubAuth(DEFAULT_CONFIG, { fetch: fakeFetch, dir });
    await assert.rejects(auth.start(null), /Sign in to The Agent Office/);
    const state = new URL(await auth.start('jwt')).searchParams.get('state');
    answer = () => new Response(JSON.stringify({ error: 'The code passed is incorrect or expired.' }), { status: 400 });
    await assert.rejects(auth.finish('c', state), /incorrect or expired/);
    assert.equal(auth.hasToken(), false);
  });

  it("connects a repo with the same app but leaves GitHub Issues' token alone, both ways", async () => {
    const auth = new GitHubAuth(DEFAULT_CONFIG, { fetch: fakeFetch, dir });
    const issues = new URL(await auth.start('jwt')).searchParams.get('state');
    const url = new URL(await auth.start('jwt', { repo: 'acme/app', login: 'ari-work' }));
    const state = url.searchParams.get('state');
    assert.equal(url.searchParams.get('login'), 'ari-work');
    assert.equal(url.searchParams.get('redirect_uri'), `http://127.0.0.1:${DEFAULT_CONFIG.port}/auth/github/callback`);
    assert.equal(auth.repoOf(state), 'acme/app');
    assert.equal(auth.repoOf(issues), null);

    // Each flow refuses the other's callback, so neither can be finished as the other.
    await assert.rejects(auth.finish('c', state), /for a repo, not GitHub Issues/);
    await assert.rejects(auth.finishRepo('c', issues), /Click Connect to GitHub again/);

    assert.deepEqual(await auth.finishRepo('c', state), { repo: 'acme/app', accessToken: 'gho_x', scope: 'repo' });
    assert.equal(auth.hasToken(), false);
    assert.equal(auth.repoOf(state), null);
    await auth.finish('c', issues);
    assert.equal(auth.token(), 'gho_x');
  });
});

