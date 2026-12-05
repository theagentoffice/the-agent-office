/**
 * The Chrome reporter's link to the office on the same computer (issue #699).
 * The extension has no sign-in of its own: before each upload it asks the
 * office for the signed-in user's access token, and after it, hands over the
 * new report's link and password so Pam can offer a ticket.
 *
 * Only the reporter's own origin is answered, so a web page can't read the
 * token. The office never refreshes the token itself, as that would sign the
 * window out (Supabase rotates refresh tokens): it asks the window, as the
 * phone remote does.
 */

import type { EventBus } from './bus.js';
import { tokenExpiry } from './remote/mobile/mobile-adapter.js';

/** The reporter's id, pinned by the `key` in its manifest so dev, test and store builds share it. */
export const REPORTER_EXTENSION_ID = 'ieebgpliajbjgdkccpefdakeggepklpp';
export const REPORTER_ORIGIN = `chrome-extension://${REPORTER_EXTENSION_ID}`;

/** What the panel says when there is no sign-in to borrow. */
export const SIGN_IN_FIRST = 'Open The Agent Office and sign in to create reports.';

/** A token this close to expiry is refreshed by the window first, as the window itself does. */
const MARGIN_MS = 60_000;
/** How long to wait for the window to send a fresh token; with no window open, none comes. */
const WAIT_MS = 3_000;

interface Held {
  userId: string;
  token: string;
  email: string | null;
  expiresAt: number;
}

export class ReporterSession {
  private held: Held | null = null;
  private waiting: Array<() => void> = [];

  constructor(
    private readonly bus: EventBus,
    private readonly now: () => number = Date.now,
    private readonly waitMs = WAIT_MS,
  ) {}

  /** The window's session token, each time it signs in or refreshes. */
  set(userId: string, token: string): void {
    const expiresAt = tokenExpiry(token, userId);
    if (expiresAt === null) return;
    this.held = { userId, token, email: tokenEmail(token), expiresAt };
    for (const done of this.waiting.splice(0)) done();
  }

  /** Another account signed in, or the window signed out: the last token is not lent out. */
  forget(): void {
    this.held = null;
  }

  /**
   * A token for an upload, with the email it belongs to. One close to expiry
   * is swapped for a fresh one from the window; with no window open, the last
   * one does while it is still valid. Null when nobody is signed in.
   */
  async current(): Promise<{ accessToken: string; email: string | null } | null> {
    if (!this.fresh(MARGIN_MS)) await this.askWindow();
    const held = this.held;
    return held && this.fresh(0) ? { accessToken: held.token, email: held.email } : null;
  }

  private fresh(margin: number): boolean {
    return !!this.held && this.held.expiresAt - margin > this.now();
  }

  private askWindow(): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.waiting = this.waiting.filter((w) => w !== done);
        resolve();
      }, this.waitMs);
      const done = () => {
        clearTimeout(timer);
        resolve();
      };
      this.waiting.push(done);
      this.bus.emit({ type: 'remote.token' });
    });
  }
}

/** The email in a Supabase access token's claims, for the panel's "Reporting as". */
function tokenEmail(token: string): string | null {
  try {
    const claims = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8')) as { email?: unknown };
    return typeof claims.email === 'string' && claims.email ? claims.email : null;
  } catch {
    return null;
  }
}

/** Whether a request comes from the reporter extension: its Origin header, which a web page can't set. */
export const fromReporter = (origin: string | undefined): boolean => origin === REPORTER_ORIGIN;
