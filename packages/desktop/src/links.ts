/**
 * The app's own links, agent-office://, and what each one asks for: a
 * sign-in coming back (handed to the office as is), a showcase office to
 * install, by its listing id, or a bug report from the web viewer, by its id
 * and key. Anything else under office or report is no link at all.
 */

export const LINK_PROTOCOL = 'agent-office';

export type Link = { kind: 'auth'; url: string } | { kind: 'office'; listingId: string } | { kind: 'report'; url: string };

const LISTING_ID = /^[a-z0-9][a-z0-9-]{2,63}$/;
const OFFICE_HOST = new RegExp(`^${LINK_PROTOCOL}://office(?:[/?#]|$)`);
const OFFICE_LINK = new RegExp(`^${LINK_PROTOCOL}://office/([^/?#]+)/?(?:[?#].*)?$`);
const REPORT_HOST = new RegExp(`^${LINK_PROTOCOL}://report(?:[/?#]|$)`);
/** agent-office://report/<id>#<key>, as /r/<id>#<key> opens it. */
const REPORT_LINK = new RegExp(`^${LINK_PROTOCOL}://report/([a-z0-9]{16})/?#([A-Za-z0-9_-]{43})$`);

/** What an agent-office:// link asks for, or null when it isn't one the app answers. */
export function classifyLink(url: unknown): Link | null {
  if (typeof url !== 'string' || !url.startsWith(`${LINK_PROTOCOL}://`)) return null;
  if (REPORT_HOST.test(url)) {
    const m = REPORT_LINK.exec(url);
    // The office takes the report as the web link it was shared as.
    return m ? { kind: 'report', url: `https://theagentoffice.app/r/${m[1]}#${m[2]}` } : null;
  }
  if (!OFFICE_HOST.test(url)) return { kind: 'auth', url };
  const id = OFFICE_LINK.exec(url)?.[1];
  return id && LISTING_ID.test(id) ? { kind: 'office', listingId: id } : null;
}

/** The first of a command line's arguments that is one of the app's links. */
export function linkInArgs(args: readonly string[]): Link | null {
  for (const arg of args) {
    const link = classifyLink(arg);
    if (link) return link;
  }
  return null;
}
