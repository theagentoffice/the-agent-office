import type { Session, SupabaseClient } from '@supabase/supabase-js';

interface VerifierStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const verifierKeyFor = (storageKey: string): string => `${storageKey}-code-verifier`;

export function forgetPendingSignIn(storage: VerifierStorage, storageKey: string): void {
  storage.removeItem(verifierKeyFor(storageKey));
}

export async function exchangeOAuthCallback(
  auth: SupabaseClient['auth'],
  storage: VerifierStorage,
  storageKey: string,
  callbackUrl: string,
): Promise<{ session: Session | null; error: string | null; ignored: boolean }> {
  const parsed = new URL(callbackUrl);
  const code = parsed.searchParams.get('code');
  const hash = new URLSearchParams(parsed.hash.replace(/^#/, ''));
  const verifierKey = verifierKeyFor(storageKey);
  const pendingVerifier = storage.getItem(verifierKey);
  if (code && pendingVerifier === null) return { session: null, error: null, ignored: true };
  const { data, error } = code
    ? await auth.exchangeCodeForSession(code)
    : hash.get('access_token') && hash.get('refresh_token')
      ? await auth.setSession({ access_token: hash.get('access_token')!, refresh_token: hash.get('refresh_token')! })
      : { data: { session: null }, error: null };
  if (data.session) return { session: data.session, error: null, ignored: false };
  if (code && pendingVerifier !== null && storage.getItem(verifierKey) === null) storage.setItem(verifierKey, pendingVerifier);
  return { session: null, error: error?.message ?? null, ignored: false };
}
