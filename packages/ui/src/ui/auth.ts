import { createClient, type Session, type SupabaseClient } from '@supabase/supabase-js';
import { DEFAULT_LOOK, earnedCompetitiveRank, SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL, type CompetitiveRankId, type WorkerLook } from '@shared';
import { ensureCrew, mountCrew, type Crew } from '../scene/crew.js';
import { $, el } from './dom.js';
import { api } from '../net/client.js';
import { bindUsernameAvailability, normalizeUsername, usernameSaveError, validateUsername } from './username.js';
import { validateReferral, type ReferralAnswer, type ReferralSource } from './referral.js';
import { expiresSoon, isEndedSession } from './session-logic.js';
import { exchangeOAuthCallback, forgetPendingSignIn } from './oauth-callback.js';

interface DesktopAuthBridge {
  openExternal(url: string): Promise<void>;
  authRedirect(): Promise<string>;
  onAuthCallback(listener: (url: string) => void): void;
}

const SUPABASE_KEY = SUPABASE_PUBLISHABLE_KEY;

const AUTH_STORAGE_KEY = `sb-${new URL(SUPABASE_URL).hostname.split('.')[0]}-auth-token`;
const supabase = createClient(SUPABASE_URL, SUPABASE_KEY, { auth: { flowType: 'pkce', storageKey: AUTH_STORAGE_KEY } });
let session: Session | null = null;

/** The one Supabase client, for modules that make their own calls (the office showcase). */
export function supabaseClient(): SupabaseClient {
  return supabase;
}

// Capture invite code from URL before any navigation
const INVITE_CODE_KEY = 'agent-office.invite-code';
const PUBLIC_APP_ORIGIN = 'https://theagentoffice.app';
const SHARE_PREVIEW_VERSION = '2';
function captureInviteCode(): void {
  try {
    const params = new URLSearchParams(window.location.search);
    const ref = params.get('ref');
    if (ref && /^[A-Za-z0-9+/]{6,12}$/.test(ref)) {
      sessionStorage.setItem(INVITE_CODE_KEY, ref);
    }
  } catch { /* storage blocked */ }
}
function getStoredInviteCode(): string | null {
  try {
    return sessionStorage.getItem(INVITE_CODE_KEY);
  } catch {
    return null;
  }
}
function clearStoredInviteCode(): void {
  try {
    sessionStorage.removeItem(INVITE_CODE_KEY);
  } catch { /* storage blocked */ }
}
// Capture immediately on module load
captureInviteCode();
export interface UserProfile {
  user_id: string;
  username: string;
  username_set_at: string | null;
  /** An uploaded profile picture, or null for the default blocky bot. */
  avatar_url: string | null;
}

const PROFILE_COLUMNS = 'user_id, username, username_set_at, avatar_url';

export type LeaderboardPeriod = 'all_time' | 'this_week';
export interface LeaderboardRow {
  user_id: string;
  username: string;
  avatar_url: string | null;
  position: number;
  xp: number;
  level: number;
  competitive_rank: CompetitiveRankId | null;
  population: number;
  captured_at: string;
  is_me: boolean;
}
let profile: UserProfile | null = null;

/** Tells whatever shows the signed-in profile, such as the HUD's avatar, to draw it again. */
function profileChanged(): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('profile-changed'));
}
interface StoredReferral {
  user_id: string;
  source: ReferralSource;
  other_text: string | null;
  answered_at: string;
}
let referral: StoredReferral | null = null;

export const TRACKING_DISCLOSURE = 'The Agent Office records product usage on your account: event names, setup choices, error categories, which trackers are connected, how many phones are paired, counts, and timestamps, and, unless Share error details is off, a short error description with paths, names and secrets removed. It does not record message text, ticket titles, or repository paths. Usage is sent about once an hour.';

const JUST_SIGNED_IN = 'agent-office.just-signed-in';

export function markJustSignedIn(): void {
  try { sessionStorage.setItem(JUST_SIGNED_IN, '1'); } catch { /* the sign-in event is skipped when storage is blocked */ }
}

const SIGN_IN_FAILURES = 'agent-office.sign-in-failures';

/** Kept until sign-in succeeds, as usage is only sent on a signed-in account. */
function noteSignInFailure(): void {
  try {
    sessionStorage.setItem(SIGN_IN_FAILURES, String(Number(sessionStorage.getItem(SIGN_IN_FAILURES) ?? 0) + 1));
  } catch { /* the failure is not counted when storage is blocked */ }
}

/** How many sign-in attempts failed before this one worked. */
export function takeSignInFailures(): number {
  try {
    const failures = Number(sessionStorage.getItem(SIGN_IN_FAILURES) ?? 0);
    sessionStorage.removeItem(SIGN_IN_FAILURES);
    return Number.isInteger(failures) && failures > 0 ? Math.min(failures, 1000) : 0;
  } catch {
    return 0;
  }
}

export function takeJustSignedIn(): boolean {
  try {
    const signedIn = sessionStorage.getItem(JUST_SIGNED_IN) === '1';
    if (signedIn) sessionStorage.removeItem(JUST_SIGNED_IN);
    return signedIn;
  } catch {
    return false;
  }
}

export async function sendTrackingBatch(body: unknown, keepalive = false): Promise<boolean> {
  const current = session ?? (await supabase.auth.getSession()).data.session;
  if (!current) return false;
  const response = await fetch(`${SUPABASE_URL}/functions/v1/ingest-tracking`, {
    method: 'POST',
    keepalive,
    headers: {
      authorization: `Bearer ${current.access_token}`,
      apikey: SUPABASE_KEY,
      'content-type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  return response.ok;
}

type PlayerProgress = { xp: number; level: number; streak: number; workers_hired: number; completed_work: number; completed_prs: number };

export async function loadTrackingProgress(installationId: string): Promise<{
  progress: PlayerProgress | null;
  days: Array<{ day: string; name: string; event_count: number }>;
}> {
  const userId = signedInUserId();
  const since = new Date(Date.now() - 6 * 86_400_000).toISOString().slice(0, 10);
  const [progress, days] = await Promise.all([
    // Get max XP/level/streak across all installations for this user (handles multi-computer sync)
    userId
      ? supabase.rpc('get_max_player_progress', { p_user_id: userId }).maybeSingle<PlayerProgress>()
      : supabase.from('player_progress').select('xp, level, streak, workers_hired, completed_work, completed_prs').eq('installation_id', installationId).maybeSingle<PlayerProgress>(),
    supabase.from('tracking_daily').select('day, name, event_count').eq('installation_id', installationId).gte('day', since),
  ]);
  return {
    progress: progress.data,
    days: days.data ?? [],
  };
}

/** How many leaders every leaderboard shows; anyone below is pinned after them. */
export const LEADERBOARD_TOP = 10;

/** The database function returns the visible leaders and always includes this account. */
export async function loadLeaderboard(period: LeaderboardPeriod): Promise<LeaderboardRow[]> {
  const { data, error } = await supabase.rpc('get_leaderboard', { p_period: period, p_limit: LEADERBOARD_TOP });
  if (error) throw new Error(`Could not load the leaderboard: ${error.message}`);
  return ((data ?? []) as LeaderboardRow[]).map((row) => ({ ...row, competitive_rank: earnedCompetitiveRank(row.level, row.competitive_rank, period) }));
}

/**
 * The signed-in session's access token, for calls the server checks (Edge
 * Functions, a sign-in the local server finishes). The session kept here can go
 * stale while auto-refresh is paused, such as when the window sat in the
 * background past the hour a token lasts, so one that has expired or is about
 * to is refreshed first. `force` refreshes it regardless, after a server said no.
 */
export async function accessToken(force = false): Promise<string | null> {
  const current = (await supabase.auth.getSession()).data.session ?? session;
  if (current && !force && !expiresSoon(current.expires_at, Date.now())) {
    session = current;
    return current.access_token;
  }
  const { data, error } = await supabase.auth.refreshSession();
  if (error || !data.session) return force ? null : (current?.access_token ?? null);
  session = data.session;
  return data.session.access_token;
}

/** Sends the office a live session token for the remote control's relay link, when it asks for one. */
export async function sendRemoteSession(): Promise<void> {
  const token = await accessToken();
  if (token && session) await api.remoteSession(session.user.id, token);
}

export function signedInEmail(): string | null {
  return session?.user.email ?? null;
}

export function signedInUserId(): string | null {
  return session?.user.id ?? null;
}

export async function sendFeedback(message: string, diagnostics: string): Promise<void> {
  const current = session ?? (await supabase.auth.getSession()).data.session;
  if (!current) throw new Error('Sign in before sending feedback.');
  const response = await fetch(`${SUPABASE_URL}/functions/v1/send-feedback`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${current.access_token}`,
      apikey: SUPABASE_KEY,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ message, diagnostics }),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { error?: string } | null;
    throw new Error(body?.error || `Feedback delivery failed (${response.status}).`);
  }
}

export function signedInUsername(): string {
  return profile?.username ?? '';
}

/** Shared profile data used by Profile now and the leaderboard in issue #46. */
export async function loadProfile(userId = session?.user.id): Promise<UserProfile | null> {
  if (!userId) return null;
  const { data, error } = await supabase
    .from('profiles')
    .select(PROFILE_COLUMNS)
    .eq('user_id', userId)
    .maybeSingle<UserProfile>();
  if (error) throw new Error(`Could not load your profile: ${error.message}`);
  profile = data;
  profileChanged();
  return profile;
}

export async function usernameAvailable(username: string): Promise<boolean> {
  const validation = validateUsername(username);
  if (!validation.valid) return false;
  if (profile && profile.username.toLowerCase() === username.toLowerCase()) return true;
  const { data, error } = await supabase.rpc('username_available', { candidate: username });
  if (error) throw new Error(error.message);
  return data === true;
}

export async function saveUsername(username: string): Promise<string | null> {
  if (!session) return 'Sign in before changing your username.';
  const value = normalizeUsername(username);
  const validation = validateUsername(value);
  if (!validation.valid) return validation.message;
  const { data, error } = await supabase
    .from('profiles')
    .update({ username: value })
    .eq('user_id', session.user.id)
    .select(PROFILE_COLUMNS)
    .single<UserProfile>();
  if (error) return usernameSaveError(error.message);
  profile = data;
  profileChanged();
  return null;
}

export function signedInAvatarUrl(): string | null {
  return profile?.avatar_url ?? null;
}

/** The avatar Edge Function's reply: the new picture's URL, or null after a reset. */
async function callAvatar(method: 'POST' | 'DELETE', body?: unknown): Promise<string | null> {
  const token = await accessToken();
  if (!token) throw new Error('Sign in before changing your picture.');
  let response: Response;
  try {
    response = await fetch(`${SUPABASE_URL}/functions/v1/avatar`, {
      method,
      headers: { authorization: `Bearer ${token}`, apikey: SUPABASE_KEY, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new Error('Could not reach the server. Check your connection and try again.');
  }
  const reply = await response.json().catch(() => null) as { avatarUrl?: string | null; error?: string } | null;
  if (!response.ok) throw new Error(reply?.error || `The picture could not be saved (${response.status}).`);
  const url = typeof reply?.avatarUrl === 'string' ? reply.avatarUrl : null;
  if (profile) {
    profile = { ...profile, avatar_url: url };
    profileChanged();
  }
  return url;
}

/** Replaces this account's picture with an image the caller has already squared and re-encoded. */
export async function uploadAvatar(image: Blob): Promise<string | null> {
  const bytes = new Uint8Array(await image.arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return callAvatar('POST', { image: btoa(binary) });
}

/** Puts this account back on the default blocky bot. */
export async function resetAvatar(): Promise<void> {
  await callAvatar('DELETE');
}

export async function loadReferral(userId = session?.user.id): Promise<StoredReferral | null> {
  if (!userId) return null;
  const { data, error } = await supabase
    .from('onboarding_referrals')
    .select('user_id, source, other_text, answered_at')
    .eq('user_id', userId)
    .maybeSingle<StoredReferral>();
  if (error) throw new Error(`Could not load onboarding: ${error.message}`);
  referral = data;
  return referral;
}

export async function saveReferral(answer: ReferralAnswer): Promise<string | null> {
  if (!session) return 'Sign in before finishing setup.';
  const { data, error } = await supabase
    .from('onboarding_referrals')
    .insert({ user_id: session.user.id, source: answer.source, other_text: answer.otherText })
    .select('user_id, source, other_text, answered_at')
    .single<StoredReferral>();
  if (error) {
    // A second tab may have saved first. Treat that immutable answer as done.
    if (error.code === '23505' && await loadReferral(session.user.id)) return null;
    return `Could not save your answer: ${error.message}`;
  }
  referral = data;
  return null;
}

/**
 * Signs out here only. Supabase's default ends the account's sessions on every
 * device, which signed out every other copy of the office (and left them sending
 * a token Supabase no longer knows).
 */
/**
 * Whether Supabase has forgotten the stored session (signed out on another
 * device). Offline, or any other failure, counts as not ended, so a flaky
 * network never signs anyone out.
 */
async function sessionEnded(): Promise<boolean> {
  try {
    const { error } = await supabase.auth.getUser();
    return isEndedSession(error);
  } catch {
    return false;
  }
}

export async function signOut(): Promise<void> {
  await supabase.auth.signOut({ scope: 'local' });
  await api.signedOut().catch(() => {});
  location.reload();
}

export function openTermsOfService(section: 'terms' | 'privacy' = 'terms'): void {
  const dialog = $<HTMLDialogElement>('termsDialog');
  if (!dialog.open) dialog.showModal();
  document.getElementById(section === 'privacy' ? 'termsPrivacyHeading' : 'termsUseHeading')?.scrollIntoView({ block: 'start' });
}

function bindTermsOfService(): void {
  const dialog = $<HTMLDialogElement>('termsDialog');
  $('signInTerms').addEventListener('click', () => openTermsOfService('terms'));
  $('signInPrivacy').addEventListener('click', () => openTermsOfService('privacy'));
  $('closeTerms').addEventListener('click', () => dialog.close());
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) dialog.close();
  });
}

export async function requireSignIn(): Promise<void> {
  bindTermsOfService();
  session = (await supabase.auth.getSession()).data.session;
  if (session && (await sessionEnded())) {
    // Signed out elsewhere: the token still looks fine here but Supabase has
    // forgotten it. Drop it and ask for a sign-in now, not at the first call that fails.
    await supabase.auth.signOut({ scope: 'local' });
    session = null;
  }
  if (!session) {
    // Signed out, here or elsewhere: the Chrome reporter can't borrow the last session to upload with.
    await api.signedOut().catch(() => {});
    session = await showGate();
  }
  // Redeem any invite code for newly signed-in users
  const inviteCode = getStoredInviteCode();
  if (inviteCode && takeJustSignedIn()) {
    // Best-effort: don't block sign-in on invite redemption
    redeemInvite(inviteCode).catch(() => {});
    clearStoredInviteCode();
    // Re-mark as just signed in so tracking can pick it up
    markJustSignedIn();
  }
  await loadProfile(session.user.id);
  if (!profile?.username_set_at) await askUsername();
  await api.selectAccount(session.user.id, session.access_token, signedInUsername());
  await loadReferral(session.user.id);
  if (!referral) await askReferral();
  else await api.completeReferral();
  supabase.auth.onAuthStateChange((event, next) => {
    if (event === 'SIGNED_OUT') location.reload();
    else if (next) {
      session = next;
      // The office's link to the phone remote control signs in with the same session.
      if (event === 'TOKEN_REFRESHED') void api.remoteSession(next.user.id, next.access_token).catch(() => {});
    }
  });
}

function askReferral(): Promise<void> {
  const gate = $<HTMLElement>('signIn');
  const form = $<HTMLFormElement>('signInReferral');
  const source = $<HTMLSelectElement>('signInReferralSource');
  const other = $<HTMLInputElement>('signInReferralOther');
  const otherLabel = $<HTMLLabelElement>('signInReferralOtherLabel');
  const status = $<HTMLElement>('signInStatus');
  const button = form.querySelector<HTMLButtonElement>('button[type="submit"]')!;

  $('signInTitle').textContent = 'One last thing';
  $<HTMLFormElement>('signInEmail').hidden = true;
  $<HTMLFormElement>('signInCode').hidden = true;
  $<HTMLFormElement>('signInUsername').hidden = true;
  $('signInGoogleRow').hidden = true;
  status.textContent = '';
  gate.hidden = false;
  showCrew();
  form.hidden = false;
  source.value = '';
  other.value = '';

  const showOther = (): void => {
    const visible = source.value === 'other';
    other.hidden = !visible;
    otherLabel.hidden = !visible;
    other.required = visible;
    if (visible) other.focus();
  };
  source.addEventListener('change', showOther);
  source.focus();

  return new Promise((resolve) => {
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const validation = validateReferral(source.value, other.value);
      if (!validation.valid) {
        status.className = 'msg-line why';
        status.textContent = validation.message;
        return;
      }
      status.textContent = '';
      button.disabled = true;
      button.classList.add('loading');
      const error = await saveReferral(validation.answer);
      if (!error) {
        try {
          await api.completeReferral();
          form.hidden = true;
          gate.hidden = true;
          resolve();
          return;
        } catch (awardError) {
          status.className = 'msg-line why';
          status.textContent = `Your answer was saved, but the office could not award XP: ${(awardError as Error).message}`;
        }
      } else {
        status.className = 'msg-line why';
        status.textContent = error;
      }
      button.classList.remove('loading');
      button.disabled = false;
    });
  });
}

const CREW: ReadonlyArray<{ look: WorkerLook; seed: string }> = [
  { look: { ...DEFAULT_LOOK, hair: 'bun', hat: 'headphones', outfit: 'hoodie' }, seed: 'greeter-ada' },
  { look: { ...DEFAULT_LOOK, hat: 'cap', face: 'beard', outfit: 'tie' }, seed: 'greeter-bo' },
];

let crew: Crew | null = null;

function showCrew(): void {
  crew = ensureCrew(crew, $<HTMLCanvasElement>('signInCrew'), (canvas) => mountCrew(canvas, CREW));
}

function sendOff(): void {
  showCrew();
  if (!crew || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  crew.throwPlane();
  const plane = $('signInPlane');
  plane.classList.remove('go');
  void plane.getBoundingClientRect();
  plane.classList.add('go');
}

function askUsername(): Promise<void> {
  const gate = $<HTMLElement>('signIn');
  const form = $<HTMLFormElement>('signInUsername');
  const input = $<HTMLInputElement>('signInUsernameInput');
  const status = $<HTMLElement>('signInStatus');
  const button = form.querySelector<HTMLButtonElement>('button[type="submit"]')!;

  $('signInTitle').textContent = 'Welcome to The Agent Office';
  $<HTMLFormElement>('signInEmail').hidden = true;
  $<HTMLFormElement>('signInCode').hidden = true;
  $('signInGoogleRow').hidden = true;
  status.textContent = '';
  gate.hidden = false;
  showCrew();
  form.hidden = false;
  input.value = profile?.username ?? '';
  bindUsernameAvailability(input, status, button, {
    current: profile?.username ?? '',
    allowUnchanged: true,
    check: usernameAvailable,
  });
  input.focus();

  return new Promise((resolve) => {
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const username = normalizeUsername(input.value);
      if (!validateUsername(username).valid) return;
      status.textContent = '';
      button.disabled = true;
      button.classList.add('loading');
      const error = await saveUsername(username);
      button.classList.remove('loading');
      if (error) {
        status.className = 'msg-line why';
        status.textContent = error;
        button.disabled = false;
        return;
      }
      form.hidden = true;
      resolve();
    });
  });
}

function showGate(): Promise<Session> {
  const gate = $<HTMLElement>('signIn');
  const emailForm = $<HTMLFormElement>('signInEmail');
  const codeForm = $<HTMLFormElement>('signInCode');
  const emailInput = $<HTMLInputElement>('signInEmailInput');
  const codeInput = $<HTMLInputElement>('signInCodeInput');
  const googleRow = $('signInGoogleRow');
  const googleButton = $<HTMLButtonElement>('signInGoogle');
  const appleButton = $<HTMLButtonElement>('signInApple');
  const oauthCancel = $<HTMLButtonElement>('signInOAuthCancel');
  const sentTo = $<HTMLElement>('signInSentTo');
  const status = $<HTMLElement>('signInStatus');
  let email = '';

  const say = (text: string, error = false): void => {
    if (error) noteSignInFailure();
    status.className = error ? 'msg-line why' : 'msg-line m';
    status.textContent = text;
  };
  const busy = (form: HTMLFormElement, on: boolean): void => {
    const button = form.querySelector<HTMLButtonElement>('button[type="submit"]');
    if (!button) return;
    button.disabled = on;
    button.classList.toggle('loading', on);
  };
  const showStep = (step: 'email' | 'code'): void => {
    emailForm.hidden = step !== 'email';
    codeForm.hidden = step !== 'code';
    googleRow.hidden = step !== 'email';
    (step === 'email' ? emailInput : codeInput).focus();
  };
  const sendCode = async (): Promise<boolean> => {
    const { error } = await supabase.auth.signInWithOtp({ email });
    if (error) say(error.message, true);
    return !error;
  };

  gate.hidden = false;
  showCrew();
  showStep('email');

  return new Promise((resolve) => {
    const desktop = (window as unknown as { desktop?: DesktopAuthBridge }).desktop;
    let oauthButton: HTMLButtonElement | null = null;
    const setOAuthPending = (button: HTMLButtonElement | null): void => {
      oauthButton = button;
      for (const each of [appleButton, googleButton]) {
        each.disabled = button !== null;
        each.classList.toggle('loading', each === button);
      }
      oauthCancel.hidden = button === null;
      oauthCancel.disabled = true;
    };
    const completeOAuthSignIn = async (callbackUrl: string): Promise<void> => {
      const cancelWasDisabled = oauthCancel.disabled;
      oauthCancel.disabled = true;
      const { session: signedIn, error, ignored } = await exchangeOAuthCallback(supabase.auth, localStorage, AUTH_STORAGE_KEY, callbackUrl);
      oauthCancel.disabled = cancelWasDisabled;
      if (ignored) return;
      if (!signedIn) {
        say(oauthButton ? `${error ?? 'Sign-in did not finish.'} Still waiting on your browser; press Cancel to start over.` : (error ?? 'Sign-in did not finish. Try again.'), true);
        return;
      }
      gate.hidden = true;
      markJustSignedIn();
      resolve(signedIn);
    };
    desktop?.onAuthCallback((url) => { void completeOAuthSignIn(url); });

    const signInWith = async (provider: 'apple' | 'google', button: HTMLButtonElement, name: string): Promise<void> => {
      if (oauthButton) return;
      setOAuthPending(button);
      say(desktop ? `${name} sign-in opened in your browser.` : '');
      const { data, error } = await supabase.auth.signInWithOAuth({
        provider,
        options: {
          redirectTo: desktop ? await desktop.authRedirect() : window.location.origin,
          ...(desktop ? { skipBrowserRedirect: true } : {}),
        },
      });
      if (error) {
        say(error.message, true);
        setOAuthPending(null);
      } else if (desktop && data.url) {
        await desktop.openExternal(data.url);
        oauthCancel.disabled = false;
      }
    };
    appleButton.addEventListener('click', () => { void signInWith('apple', appleButton, 'Apple'); });
    googleButton.addEventListener('click', () => { void signInWith('google', googleButton, 'Google'); });
    oauthCancel.addEventListener('click', () => {
      forgetPendingSignIn(localStorage, AUTH_STORAGE_KEY);
      setOAuthPending(null);
      say('');
    });

    emailForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      email = emailInput.value.trim();
      if (!email) return;
      say('');
      busy(emailForm, true);
      const sent = await sendCode();
      busy(emailForm, false);
      if (!sent) return;
      sendOff();
      sentTo.textContent = '';
      sentTo.append('We sent a code to ', el('b', null, email), '.');
      codeInput.value = '';
      showStep('code');
    });

    codeForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const token = codeInput.value.replace(/\s/g, '');
      if (!token) return;
      say('');
      busy(codeForm, true);
      const { data, error } = await supabase.auth.verifyOtp({ email, token, type: 'email' });
      busy(codeForm, false);
      if (error || !data.session) {
        say(error?.message ?? 'That code did not work. Try again or send a new one.', true);
        codeInput.select();
        return;
      }
      gate.hidden = true;
      markJustSignedIn();
      resolve(data.session);
    });

    $('signInResend').addEventListener('click', async () => {
      say('');
      if (!(await sendCode())) return;
      say('A new code is on its way.');
      sendOff();
    });

    $('signInBack').addEventListener('click', () => {
      say('');
      showStep('email');
    });
  });
}

/* ---------- user messages (inbox) ---------- */

interface UserMessageRow {
  id: string;
  title: string;
  body: string;
  body_format: 'text' | 'html' | null;
  is_read: boolean;
  sender_type: 'system' | 'admin' | 'user';
  sender_id: string | null;
  sender_username: string | null;
  share_id: string | null;
  created_at: string;
}

export interface InboxMessage {
  id: string;
  title: string;
  body: string;
  /** 'html' bodies are shown through sanitizeHtml(). */
  bodyFormat: 'text' | 'html';
  isRead: boolean;
  senderType: 'system' | 'admin' | 'user';
  senderId: string | null;
  senderUsername: string | null;
  shareId: string | null;
  createdAt: string;
}

export async function getInboxMessages(): Promise<InboxMessage[]> {
  const { data, error } = await supabase.rpc('user_messages', { p_limit: 50, p_offset: 0 });
  if (error) throw new Error(`Could not load messages: ${error.message}`);
  return ((data ?? []) as UserMessageRow[]).map((row) => ({
    id: row.id,
    title: row.title,
    body: row.body,
    bodyFormat: row.body_format === 'html' ? 'html' : 'text',
    isRead: row.is_read,
    senderType: row.sender_type,
    senderId: row.sender_id,
    senderUsername: row.sender_username,
    shareId: row.share_id,
    createdAt: row.created_at,
  }));
}

export async function getInboxUnreadCount(): Promise<number> {
  const { data, error } = await supabase.rpc('user_unread_count');
  if (error) return 0;
  return typeof data === 'number' ? data : 0;
}

export async function markMessageRead(messageId: string): Promise<boolean> {
  const { data, error } = await supabase.rpc('mark_message_read', { p_message_id: messageId });
  if (error) throw new Error(`Could not mark message as read: ${error.message}`);
  return data === true;
}

export async function deleteInboxMessage(messageId: string): Promise<boolean> {
  const { data, error } = await supabase.rpc('delete_message', { p_message_id: messageId });
  if (error) throw new Error(`Could not delete message: ${error.message}`);
  return data === true;
}

/** Whether the signed-in user opted out of product-update emails. In-app messages arrive either way. */
export async function getEmailOptOut(): Promise<boolean> {
  const { data, error } = await supabase.rpc('get_email_opt_out');
  if (error) throw new Error(`Could not load your email setting: ${error.message}`);
  return data === true;
}

export async function setEmailOptOut(optOut: boolean): Promise<void> {
  const { error } = await supabase.rpc('set_email_opt_out', { p_opt_out: optOut });
  if (error) throw new Error(`Could not save your email setting: ${error.message}`);
}

/* ---------- sharing agents and skills ---------- */

export interface UserLookupResult {
  userId: string;
  username: string;
}

export interface SharePreview {
  shareId: string;
  packageType: 'agent' | 'skill';
  packageData: unknown;
  strippedSecrets: string[];
  senderUsername: string;
  expiresAt: string;
  downloadedAt: string | null;
}

export interface BlockedSender {
  userId: string;
  username: string;
  blockedAt: string;
}

/** Look up a user by username before sharing. */
export async function lookupUserByUsername(username: string): Promise<UserLookupResult | null> {
  const { data, error } = await supabase.rpc('lookup_user_by_username', { p_username: username });
  if (error) throw new Error(`Could not look up user: ${error.message}`);
  if (!data || !data.length) return null;
  const row = data[0] as { user_id: string; username: string };
  return { userId: row.user_id, username: row.username };
}

/** Share a package (agent or skill) with another user. */
export async function sharePackage(
  recipientUsername: string,
  packageType: 'agent' | 'skill',
  packageData: unknown,
  strippedSecrets: string[] = []
): Promise<{ shareId: string; messageId: string }> {
  const { data, error } = await supabase.rpc('share_package', {
    p_recipient_username: recipientUsername,
    p_package_type: packageType,
    p_package_data: packageData,
    p_stripped_secrets: strippedSecrets,
  });
  if (error) throw new Error(error.message);
  if (!data || !data.length) throw new Error('Share failed');
  const row = data[0] as { share_id: string; message_id: string };
  return { shareId: row.share_id, messageId: row.message_id };
}

/** Get share preview for a share message. */
export async function getSharePreview(messageId: string): Promise<SharePreview | null> {
  const { data, error } = await supabase.rpc('get_share_preview', { p_message_id: messageId });
  if (error) throw new Error(`Could not load share: ${error.message}`);
  if (!data || !data.length) return null;
  const row = data[0] as {
    share_id: string;
    package_type: 'agent' | 'skill';
    package_data: unknown;
    stripped_secrets: string[];
    sender_username: string;
    expires_at: string;
    downloaded_at: string | null;
  };
  return {
    shareId: row.share_id,
    packageType: row.package_type,
    packageData: row.package_data,
    strippedSecrets: row.stripped_secrets ?? [],
    senderUsername: row.sender_username,
    expiresAt: row.expires_at,
    downloadedAt: row.downloaded_at,
  };
}

/** Download a shared package. Returns the package data. */
export async function downloadShare(shareId: string): Promise<unknown> {
  const { data, error } = await supabase.rpc('download_share', { p_share_id: shareId });
  if (error) throw new Error(`Could not download: ${error.message}`);
  return data;
}

/** Block a user from sharing with you. */
export async function blockSender(userId: string): Promise<void> {
  const { error } = await supabase.rpc('block_sender', { p_user_id: userId });
  if (error) throw new Error(`Could not block user: ${error.message}`);
}

/** Unblock a user. */
export async function unblockSender(userId: string): Promise<void> {
  const { error } = await supabase.rpc('unblock_sender', { p_user_id: userId });
  if (error) throw new Error(`Could not unblock user: ${error.message}`);
}

/** Get list of blocked senders. */
export async function listBlockedSenders(): Promise<BlockedSender[]> {
  const { data, error } = await supabase.rpc('list_blocked_senders');
  if (error) throw new Error(`Could not load blocked list: ${error.message}`);
  return ((data ?? []) as Array<{ blocked_user_id: string; username: string; blocked_at: string }>).map((row) => ({
    userId: row.blocked_user_id,
    username: row.username,
    blockedAt: row.blocked_at,
  }));
}

/* ---------- invite / share-to-earn ---------- */

async function redeemInvite(code: string): Promise<boolean> {
  const { data, error } = await supabase.rpc('redeem_invite', { p_code: code });
  if (error) return false;
  return data === true;
}

export interface InviteStats {
  inviteCode: string;
  signupCount: number;
  totalXpEarned: number;
}

export async function getInviteStats(): Promise<InviteStats | null> {
  const { data, error } = await supabase.rpc('get_invite_stats');
  if (error || !data || !data.length) {
    // If no invite exists yet, create one
    const { data: code, error: createErr } = await supabase.rpc('get_or_create_invite_code');
    if (createErr || !code) return null;
    return { inviteCode: code, signupCount: 0, totalXpEarned: 0 };
  }
  const row = data[0] as { invite_code: string; signup_count: number; total_xp_earned: number };
  return {
    inviteCode: row.invite_code,
    signupCount: row.signup_count,
    totalXpEarned: row.total_xp_earned,
  };
}

export function getInviteLink(code: string): string {
  return `${PUBLIC_APP_ORIGIN}/signup?ref=${encodeURIComponent(code)}&v=${SHARE_PREVIEW_VERSION}`;
}

/** Perk override from admin panel stored in Supabase. */
interface PerkOverride {
  id: string;
  unlock_level: number;
}

/**
 * Fetches perk overrides from Supabase (admin-configured unlock levels).
 * Returns a map of perk id to unlock level.
 */
export async function fetchPerkOverrides(): Promise<Map<string, number>> {
  try {
    const { data, error } = await supabase.from('perks').select('id, unlock_level');
    if (error || !data) return new Map();
    return new Map((data as PerkOverride[]).map((p) => [p.id, p.unlock_level]));
  } catch {
    return new Map();
  }
}
