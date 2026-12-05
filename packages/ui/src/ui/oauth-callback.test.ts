import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { exchangeOAuthCallback, forgetPendingSignIn } from './oauth-callback.js';

const STORAGE_KEY = 'sb-test-auth-token';

function office() {
  const items = new Map<string, string>();
  const storage = {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    removeItem: (key: string) => void items.delete(key),
  };
  const challenges = new Map<string, string>();
  const exchanged: string[] = [];
  const fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const { auth_code, code_verifier } = JSON.parse(String(init?.body)) as { auth_code: string; code_verifier: string };
    exchanged.push(auth_code);
    const challenge = createHash('sha256').update(code_verifier).digest('base64url');
    if (!String(input).includes('grant_type=pkce') || challenges.get(auth_code) !== challenge) {
      return new Response(JSON.stringify({ code: 'bad_code_verifier', msg: 'code challenge does not match previously saved code verifier' }), { status: 400 });
    }
    return new Response(
      JSON.stringify({
        access_token: `access-${auth_code}`,
        refresh_token: `refresh-${auth_code}`,
        expires_in: 3600,
        token_type: 'bearer',
        user: { id: `user-${auth_code}`, aud: 'authenticated', app_metadata: {}, user_metadata: {}, created_at: '2026-11-22T00:00:00Z' },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  };
  const supabase = createClient('https://test.supabase.co', 'sb_publishable_test', {
    auth: { flowType: 'pkce', storage, storageKey: STORAGE_KEY, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch },
  });
  const start = async (provider: 'apple' | 'google', code: string): Promise<void> => {
    const { data } = await supabase.auth.signInWithOAuth({ provider, options: { redirectTo: 'agent-office://auth/callback', skipBrowserRedirect: true } });
    challenges.set(code, new URL(data.url!).searchParams.get('code_challenge')!);
  };
  const finish = (code: string) => exchangeOAuthCallback(supabase.auth, storage, STORAGE_KEY, `agent-office://auth/callback?code=${code}`);
  return { start, finish, exchanged, cancel: () => forgetPendingSignIn(storage, STORAGE_KEY) };
}

describe('exchangeOAuthCallback', () => {
  it('signs in with the callback of the only attempt', async () => {
    const { start, finish } = office();
    await start('apple', 'apple-code');
    const { session, error } = await finish('apple-code');
    assert.equal(error, null);
    assert.equal(session?.user.id, 'user-apple-code');
  });

  it('ignores the return of a cancelled attempt without exchanging its code', async () => {
    const { start, finish, cancel, exchanged } = office();
    await start('apple', 'apple-code');
    cancel();
    const { session, error, ignored } = await finish('apple-code');
    assert.equal(ignored, true);
    assert.equal(session, null);
    assert.equal(error, null);
    assert.deepEqual(exchanged, []);
  });

  it('keeps the next attempt working when a cancelled one comes back first', async () => {
    const { start, finish, cancel } = office();
    await start('apple', 'apple-code');
    cancel();
    await start('google', 'google-code');

    const stale = await finish('apple-code');
    assert.equal(stale.session, null);
    assert.ok(stale.error);

    const { session, error } = await finish('google-code');
    assert.equal(error, null);
    assert.equal(session?.user.id, 'user-google-code');
  });

  it('reports a callback with no code and no tokens', async () => {
    const supabase = createClient('https://test.supabase.co', 'sb_publishable_test', { auth: { persistSession: false } });
    const storage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
    const { session, error } = await exchangeOAuthCallback(supabase.auth, storage, STORAGE_KEY, 'agent-office://auth/callback?error=access_denied');
    assert.equal(session, null);
    assert.equal(error, null);
  });
});
