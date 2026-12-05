/**
 * The tester's recent reports, for the popup's Recent reports (issue #687):
 * each link and its password, kept in chrome.storage.local in this Chrome
 * profile only, until the report expires.
 */

export interface RecentReport {
  link: string;
  password: string;
  /** The site it was made on, such as https://shop.example. */
  site: string;
  at: number;
  /** The first note's opening words, or '' when it had none. */
  words: string;
  /** When the server deletes it (ISO), so the list only holds links that still open. */
  expiresAt: string;
}

export const RECENT_KEY = 'recent';
/** Shown before "Show all". */
export const RECENT_SHOWN = 5;
const DAY_MS = 86_400_000;

/** The reports that still open, newest first. One without a readable expiry is kept for 30 days. */
export function liveRecent(list: RecentReport[] | undefined, now: number): RecentReport[] {
  return (list ?? [])
    .filter((r) => (Date.parse(r.expiresAt) || r.at + 30 * DAY_MS) > now)
    .sort((a, b) => b.at - a.at);
}

/** The list with a new report first and expired ones gone. */
export const addRecent = (list: RecentReport[] | undefined, report: RecentReport, now: number): RecentReport[] =>
  liveRecent([report, ...(list ?? []).filter((r) => r.link !== report.link)], now);

export { openingWords } from '../../../server/src/bug-report-format.js';
