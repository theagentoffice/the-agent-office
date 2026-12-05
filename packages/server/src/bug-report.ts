/**
 * Issue report links in the office (issues #607 and #687): found in a
 * ticket's text or a message to a worker, fetched from the bug-report Edge
 * Function and opened with the key in the link and, for a locked report, the
 * password the user enters in the office. Then given to the worker as a brief
 * section and through read_bug_report.
 */

import {
  describeItem,
  describeStep,
  failedCalls,
  findReportLinks,
  isLocked,
  isOldItem,
  ITEM_NAMES,
  itemSaid,
  openReport,
  pagePath,
  pageOrigin,
  PasswordError,
  timelineText,
  type Item,
  type Report,
  type ReportLink,
} from './bug-report-format.js';
import { formatCall } from './preview-calls.js';
import { SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL, type BugReportView } from './protocol.js';
import { ReportPasswords } from './report-passwords.js';

export { findReportLinks, PasswordError, type Report, type ReportLink };

/** Where reports are fetched from; a local Supabase in tests. */
export const BUG_REPORT_API = process.env.AGENT_OFFICE_BUG_REPORT_API || `${SUPABASE_URL}/functions/v1/bug-report`;

/** How long the server keeps a report, from when it was made: a password is kept as long. */
const REPORT_MS = 30 * 86_400_000;

/** The sealed report, as the server keeps it. */
export async function fetchSealed(link: ReportLink, api = BUG_REPORT_API, fetchImpl: typeof fetch = fetch): Promise<Uint8Array> {
  let res: Response;
  try {
    res = await fetchImpl(`${api}?id=${link.id}`, { headers: { apikey: SUPABASE_PUBLISHABLE_KEY }, signal: AbortSignal.timeout(20_000) });
  } catch (err) {
    throw new Error(`The issue report could not be fetched: ${(err as Error).message}`);
  }
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error ?? `The issue report could not be fetched (${res.status}).`);
  }
  return new Uint8Array(await res.arrayBuffer());
}

export async function fetchReport(link: ReportLink, api = BUG_REPORT_API, fetchImpl: typeof fetch = fetch, password?: string): Promise<Report> {
  return openReport(await fetchSealed(link, api, fetchImpl), link.key, password);
}

/**
 * Reports by id: each fetched once (a failed fetch is tried again next time),
 * and opened with its saved password when it is locked. A locked report
 * without one throws a PasswordError until the user enters it.
 */
export class BugReports {
  private sealed = new Map<string, Promise<Uint8Array>>();
  /** Opened reports by id, with the key that opened them: an id is no secret, so another key must open it for itself. */
  private opened = new Map<string, { key: string; report: Report }>();

  constructor(
    private fetcher: (link: ReportLink) => Promise<Uint8Array> = (link) => fetchSealed(link),
    readonly passwords = new ReportPasswords(null, null),
  ) {}

  private bytes(link: ReportLink): Promise<Uint8Array> {
    let bytes = this.sealed.get(link.id);
    if (!bytes) {
      bytes = this.fetcher(link);
      this.sealed.set(link.id, bytes);
      bytes.catch(() => this.sealed.delete(link.id));
    }
    return bytes;
  }

  async get(link: ReportLink): Promise<Report> {
    const opened = this.opened.get(link.id);
    if (opened?.key === link.key) return opened.report;
    const bytes = await this.bytes(link);
    const report = await openReport(bytes, link.key, isLocked(bytes) ? await this.passwords.get(link.id) : null);
    this.opened.set(link.id, { key: link.key, report });
    return report;
  }

  /** Whether the report needs a password the user hasn't entered yet. */
  async locked(link: ReportLink): Promise<boolean> {
    if (this.opened.get(link.id)?.key === link.key) return false;
    return isLocked(await this.bytes(link)) && !(await this.passwords.get(link.id));
  }

  /**
   * Opens a locked report with a password the user entered, and keeps it on
   * this computer until the report expires: 30 days from when it was made,
   * and never later than 30 days from now, whatever the report says. A report
   * from before passwords needs none, so nothing is kept for it. Throws a
   * PasswordError when it's wrong.
   */
  async unlock(link: ReportLink, password: string): Promise<Report> {
    const bytes = await this.bytes(link);
    const report = await openReport(bytes, link.key, password);
    if (isLocked(bytes)) await this.passwords.save(link.id, password, Math.min(report.createdAt || Date.now(), Date.now()) + REPORT_MS);
    this.opened.set(link.id, { key: link.key, report });
    return report;
  }
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function itemsLine(report: Report): string {
  const counts = (['pin', 'box', 'note'] as const)
    .map((k) => [k, report.items.filter((i) => i.kind === k).length] as const)
    .filter(([, n]) => n)
    .map(([k, n]) => plural(n, ITEM_NAMES[k].toLowerCase(), k === 'box' ? 'boxes' : undefined));
  return counts.join(', ') || 'no pins or notes';
}

/** The loop a worker with a report follows; the same in a brief and in a chat note. */
export const REPORT_LOOP = [
  'Work it this way, and post each result in your chat:',
  '1. Read each note: it says what\'s wrong or what should change, a bug, copy or a design change. If one isn\'t clear, read_bug_report with note: <its number> shows its close-up and the page it was left on.',
  '2. Run your app with preview_start, then replay_steps. It replays the recorded steps against your Preview, stops at each note for a screenshot, and says whether the calls that failed for the tester fail again. It doesn\'t judge the notes: you decide what each one asks for and check it. Share its screenshots with share_screenshot.',
  '3. If you can\'t see what a note describes, say so with the screenshots and ask the user what is different. Do not guess at a change.',
  '4. Make the change.',
  '5. Run replay_steps again and check each note once more. Post the before and after screenshots in your chat, and add your checks to the Playwright test it gives you.',
  'read_bug_report shows the whole report: the timeline, every pin and note, console messages, and the network calls with their bodies.',
].join('\n');

const SIGNED_IN =
  'The tester was signed in. A replay cannot sign in by itself: ask the user for a test account or to sign in once in the Preview, and never guess credentials or write them into a file or the report.';

/** What a worker is told about a report it was given: what it shows, then the loop. */
export function reportBrief(report: Report, link: ReportLink, where: 'ticket' | 'chat'): string {
  const failing = failedCalls(report);
  const lines = [
    `${where === 'ticket' ? 'The ticket links' : 'The user sent'} an issue report from The Agent Office's Chrome extension: ${link.url}`,
    `It was recorded on ${pageOrigin(report) ?? 'a web page'}, ${report.mode === 'record' ? 'with Record' : 'from the last 5 minutes before the tester reported it'}: ${plural(report.steps.length, 'step')}, ${itemsLine(report)}.`,
    ...report.items.map((i) => `- ${describeItem(i)} (on ${pagePath(i.url)})`),
  ];
  if (failing.length) lines.push(`Failing calls: ${failing.slice(0, 5).map((s) => describeStep(s).text).join('; ')}.`);
  if (report.signedIn) lines.push(SIGNED_IN);
  lines.push('', REPORT_LOOP);
  return lines.join('\n');
}

/** What a worker is told about a report that is locked with a password nobody has entered yet. */
export function lockedBrief(link: ReportLink, where: 'ticket' | 'chat'): string {
  return [
    `${where === 'ticket' ? 'The ticket links' : 'The user sent'} an issue report from The Agent Office's Chrome extension: ${link.url}`,
    'It is locked with a password, which comes separately from the link. The office asks the user for it in the app, on the report\'s card in this chat. Never ask for it in a ticket, a pull request, Slack or anywhere else, and never write it down. read_bug_report and replay_steps wait for it, and you will get a note once it is entered.',
  ].join('\n');
}

export type ReportPart = 'all' | 'timeline' | 'items' | 'console' | 'network';
export const REPORT_PARTS: ReportPart[] = ['all', 'timeline', 'items', 'console', 'network'];

/** A note's pictures: a pin or box has its close-up and the full page, a page note only the full page. */
export function noteShots(item: Item): { crop: string | null; page: string | null } {
  return { crop: item.kind === 'note' ? null : item.crop, page: item.page.shot };
}

/** A JPEG, PNG or WebP data URL's type and base64, or null for anything else. */
export function dataImage(src: string | null): { mimeType: string; data: string } | null {
  const m = src ? /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(src) : null;
  return m ? { mimeType: m[1]!, data: m[2]! } : null;
}

function shotsLine(item: Item): string {
  const { crop, page } = noteShots(item);
  if (crop && page) return 'Screenshots: close-up and full page';
  if (crop) return 'Screenshots: close-up';
  if (page) return 'Screenshots: full page';
  return 'Screenshots: none (Chrome did not allow them)';
}

/** One pin, box or note in full, as read_bug_report gives it. */
export function itemText(item: Item): string {
  const lines = [`### ${ITEM_NAMES[item.kind]} ${item.number} on ${item.url}`, `Page title: ${item.title || '(none)'}`];
  for (const { label, text } of itemSaid(item)) lines.push(`${label}: ${text || '(the tester did not say)'}`);
  if (item.figma) lines.push(`Design (Figma): ${item.figma}`);
  if (item.design) lines.push('A design image of how it should look is attached in the web viewer.');
  lines.push(`${shotsLine(item)}${noteShots(item).crop || noteShots(item).page ? `. read_bug_report with note: ${item.number} shows them.` : ''}`);
  if (item.kind === 'pin') {
    lines.push(`Element: \`${item.element.selector}\` (${item.element.tag}), ${Math.round(item.rect.width)}×${Math.round(item.rect.height)} at ${Math.round(item.rect.x)},${Math.round(item.rect.y)}`);
    if (item.element.text) lines.push(`Text: ${item.element.text}`);
    lines.push(`Styles: ${Object.entries(item.element.styles).map(([k, v]) => `${k}: ${v}`).join('; ')}`, '```html', item.element.html, '```');
  } else if (item.kind === 'box') {
    lines.push(`Area: ${Math.round(item.rect.width)}×${Math.round(item.rect.height)} at ${Math.round(item.rect.x)},${Math.round(item.rect.y)} of a ${item.page.viewport.width}×${item.page.viewport.height} viewport, scrolled to ${item.page.scroll.y}`);
  } else lines.push(`Viewport: ${item.page.viewport.width}×${item.page.viewport.height}, scrolled to ${item.page.scroll.y}`);
  return lines.join('\n');
}

/** read_bug_report's answer: one part of the report, or all of it. */
export function readBugReport(report: Report, part: ReportPart = 'all'): string {
  const sections: string[] = [];
  if (part === 'all') {
    sections.push(`Recorded ${report.mode === 'record' ? 'with Record' : 'from the always-on 5-minute buffer'} on ${pageOrigin(report) ?? 'a web page'}, ${new Date(report.createdAt).toISOString()}, in ${report.userAgent || 'Chrome'}.${report.signedIn ? ` ${SIGNED_IN}` : ''}`);
  }
  if (part === 'all' || part === 'timeline') sections.push(`## Timeline\n${timelineText(report) || '(no steps)'}`);
  if (part === 'all' || part === 'items') sections.push(`## Pins, boxes and notes\n${report.items.map(itemText).join('\n\n') || '(none: the tester left no notes)'}`);
  if (part === 'all' || part === 'console') {
    const messages = report.steps.filter((s) => s.kind === 'console');
    sections.push(`## Console\n${messages.map((s) => `- ${s.level}: ${s.text}`).join('\n') || '(no errors or warnings)'}`);
  }
  if (part === 'all' || part === 'network') {
    const calls = report.steps.filter((s) => s.kind === 'call');
    // Failing calls in full; the rest with short bodies, so a long session still fits.
    const shown = calls.map((s) => formatCall(s.call, failedCalls(report).includes(s) ? undefined : 2_000));
    sections.push(`## Network (fetch and XHR, no headers)\n${shown.join('\n\n') || '(no calls)'}`);
  }
  return sections.join('\n\n');
}

/** What the chat shows for a report, without its screenshots. */
export function reportView(report: Report, link: ReportLink): BugReportView {
  return {
    locked: false,
    id: link.id,
    url: link.url,
    origin: pageOrigin(report),
    mode: report.mode,
    signedIn: report.signedIn,
    steps: report.steps.length,
    items: report.items.map((i) => ({ number: i.number, kind: i.kind, path: pagePath(i.url), note: i.note, ...(isOldItem(i) ? { expected: i.expected ?? '', actual: i.actual ?? '' } : {}) })),
    failing: failedCalls(report).map((s) => ({ method: s.call.method, path: pagePath(s.call.url), status: s.call.status, error: s.call.error })),
    timeline: timelineText(report).split('\n').filter(Boolean),
  };
}
