/**
 * The office on this computer (issue #699). The extension has no sign-in of
 * its own: it borrows the desktop app's for each upload, asked for just
 * before and never stored. After an upload the office gets the link and the
 * password, for Pam to offer a ticket. Only the service worker calls these:
 * the office answers only the extension's own origin.
 */

export interface OfficeSignIn {
  accessToken: string;
  email: string | null;
}

/** The office waits a few seconds for its window to refresh a token, so this waits a little longer. */
const TIMEOUT_MS = 6_000;
/** The office opens the report with its password before Pam asks: a download and a slow key stretch. */
const HANDOVER_MS = 30_000;

/** The signed-in session to upload with, or null when the office isn't running or nobody is signed in. */
export async function officeSignIn(office: string, fetcher: typeof fetch = fetch): Promise<OfficeSignIn | null> {
  try {
    // A POST: Chrome sends the extension's Origin, which the office checks, only then.
    const res = await fetcher(`${office}/reporter/session`, { method: 'POST', signal: AbortSignal.timeout(TIMEOUT_MS), cache: 'no-store' });
    if (!res.ok) return null;
    const body = (await res.json()) as { accessToken?: unknown; email?: unknown };
    if (typeof body.accessToken !== 'string' || !body.accessToken) return null;
    return { accessToken: body.accessToken, email: typeof body.email === 'string' ? body.email : null };
  } catch {
    return null;
  }
}

/** Hands the office a new report's link and password; a report is made whether or not it takes them. */
export async function tellOffice(office: string, report: { link: string; password: string }, fetcher: typeof fetch = fetch): Promise<boolean> {
  try {
    const res = await fetcher(`${office}/reporter/reports`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(report),
      signal: AbortSignal.timeout(HANDOVER_MS),
    });
    return res.ok;
  } catch {
    return false;
  }
}
