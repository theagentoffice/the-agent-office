/**
 * The worker's issue report tools (issues #607 and #687): read_bug_report and
 * replay_steps, for a worker given a report link in its ticket or chat.
 */

import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { readFileSync } from 'node:fs';
import { dataImage, itemText, noteShots, PasswordError, REPORT_PARTS, type BugReports, type Report, type ReportLink, type ReportPart, readBugReport } from '../bug-report.js';
import { ITEM_NAMES } from '../bug-report-format.js';
import { fixPassed, formatReplay, replayPlan, reproduced, runReplay, type ReplayBrowser, type ReplayResult } from '../bug-report-replay.js';

export const BUG_REPORT_TOOLS: Array<{ name: string; description: string; inputSchema: { type: 'object'; properties: Record<string, object> } }> = [
  {
    name: 'read_bug_report',
    description:
      'Read the issue report linked in your ticket or chat, from The Agent Office\'s Chrome extension: the timeline of what the tester did and what it caused, each pin, box and page note with what\'s wrong or should change, console errors and warnings, and the fetch and XHR calls with their bodies. With note, one note with its close-up and full-page screenshots, for when a note isn\'t clear without them. Headers, cookies and passwords are never in it.',
    inputSchema: {
      type: 'object' as const,
      properties: {
        part: { type: 'string', enum: REPORT_PARTS, description: 'Only one part: timeline, items (pins, boxes and notes), console or network. All of it unless given.' },
        note: { type: 'number', description: 'One pin, box or page note by its number: its text, with its close-up and the full page as pictures.' },
        report: { type: 'string', description: 'Which report, by its link or id, when you were given more than one. The newest unless given.' },
      },
    },
  },
  {
    name: 'replay_steps',
    description:
      'Replay the issue report\'s recorded steps in a headless Chrome against your app in the Preview tab (start it with preview_start first), stopping at each pin, box and page note for a screenshot on the page it was left on. It does not judge the notes: you decide what each asks for and check it. Answers whether it got to each note, with screenshots you can share, whether the calls that failed for the tester fail again, and the steps as a Playwright test to finish with your checks. Run it before the change to see the issue, and after to show the change.',
    inputSchema: {
      type: 'object' as const,
      properties: {
        until_note: { type: 'number', description: 'Stop after this pin or note\'s number, replaying only the steps before it.' },
        target_url: { type: 'string', description: 'Replay against this address instead of your Preview. The user is asked first.' },
        report: { type: 'string', description: 'Which report, by its link or id, when you were given more than one.' },
      },
    },
  },
];

export interface BugReportToolDeps {
  /** The reports this worker was given, oldest first. */
  links: ReportLink[];
  reports: BugReports;
  /** The worker's app in the Preview tab, while it runs. */
  previewUrl: () => string | null;
  /** Asks the user before replaying against an address that isn't the worker's own Preview. */
  approveUrl: (url: string) => Promise<boolean>;
  /** The report is locked and the user hasn't entered its password yet. */
  waiting?: () => void;
  /** Where the replay's screenshots go. */
  outDir: string;
  launch?: () => Promise<ReplayBrowser>;
  /** After each replay, for tracking and the reproduce/verify step. */
  replayed: (result: ReplayResult, report: Report) => void;
}

const text = (t: string, isError = false): CallToolResult => ({ content: [{ type: 'text', text: t }], ...(isError ? { isError: true } : {}) });

function pick(links: ReportLink[], given: unknown): ReportLink | null {
  if (typeof given === 'string' && given.trim()) return links.find((l) => given.includes(l.id)) ?? null;
  return links.at(-1) ?? null;
}

export async function callBugReportTool(name: string, args: Record<string, unknown>, deps: BugReportToolDeps): Promise<CallToolResult> {
  const link = pick(deps.links, args.report);
  if (!link) {
    return text(deps.links.length ? `None of your reports match ${String(args.report)}.` : 'You have no issue report. A report is a https://theagentoffice.app/r/… link in your ticket or a chat message.', true);
  }
  let report: Report;
  try {
    report = await deps.reports.get(link);
  } catch (err) {
    if (err instanceof PasswordError) {
      deps.waiting?.();
      return text(
        `Waiting for the password: the issue report ${link.url} is locked, and the user hasn't entered its password in the office yet. They enter it on the report's card in your chat; you'll get a note when they do. Tell them you're waiting for it there, and never ask for the password in a ticket, a pull request or Slack.`,
        true,
      );
    }
    return text((err as Error).message, true);
  }

  if (name === 'read_bug_report') {
    if (args.note !== undefined) return readNote(report, args.note);
    const part = REPORT_PARTS.includes(args.part as ReportPart) ? (args.part as ReportPart) : 'all';
    return text(readBugReport(report, part));
  }

  // replay_steps
  const asked = typeof args.target_url === 'string' ? args.target_url.trim() : '';
  let base = deps.previewUrl();
  if (asked) {
    let url: URL;
    try {
      url = new URL(asked);
    } catch {
      return text(`${asked} is not an address.`, true);
    }
    if (!/^https?:$/.test(url.protocol)) return text('Only http and https addresses can be replayed against.', true);
    if (!(await deps.approveUrl(url.origin))) return text(`The user did not approve replaying against ${url.origin}. Replay against your Preview instead.`, true);
    base = url.origin;
  }
  if (!base) return text('Your app is not running in the Preview tab. Start it with preview_start, then replay again.', true);
  const until = typeof args.until_note === 'number' && Number.isInteger(args.until_note) ? args.until_note : undefined;
  if (until !== undefined && !report.items.some((i) => i.number === until)) return text(`The report has no pin or note ${until}.`, true);
  let result: ReplayResult;
  try {
    result = await runReplay(replayPlan(report, until), base, report, { outDir: deps.outDir, title: `Bug report ${link.id}`, ...(deps.launch ? { launch: deps.launch } : {}) });
  } catch (err) {
    return text(`The replay could not start a browser: ${(err as Error).message}`, true);
  }
  deps.replayed(result, report);
  const content: CallToolResult['content'] = [{ type: 'text', text: formatReplay(result) }];
  // The screenshots themselves, so the worker sees what the page showed.
  for (const n of result.notes.slice(0, 4)) {
    if (!n.screenshot) continue;
    try {
      content.push({ type: 'image', data: readFileSync(n.screenshot).toString('base64'), mimeType: 'image/png' });
    } catch {
      // Taken but gone: the text still names it.
    }
  }
  return { content };
}

/** A JPEG or PNG data URL as an image the worker sees, or null for anything else. */
function picture(src: string | null): CallToolResult['content'][number] | null {
  const image = dataImage(src);
  return image ? { type: 'image', ...image } : null;
}

/** read_bug_report with note: that note's text, its close-up (a pin's or box's) and the full page. */
function readNote(report: Report, asked: unknown): CallToolResult {
  const numbers = report.items.map((i) => i.number);
  const number = typeof asked === 'string' && /^\d+$/.test(asked.trim()) ? Number(asked) : asked;
  const item = report.items.find((i) => i.number === number);
  if (!item) {
    return text(numbers.length ? `The report has no note ${String(asked)}. Its notes are ${numbers.join(', ')}.` : 'The report has no pins, boxes or notes.', true);
  }
  const name = `${ITEM_NAMES[item.kind]} ${item.number}`;
  const shots = noteShots(item);
  const crop = picture(shots.crop);
  const page = picture(shots.page);
  const content: CallToolResult['content'] = [{ type: 'text', text: itemText(item) }];
  if (crop) content.push({ type: 'text', text: `${name}, close up:` }, crop);
  if (page) content.push({ type: 'text', text: `The page when ${name} was left, with its number on it:` }, page);
  if (!crop && !page) content.push({ type: 'text', text: `${name} has no screenshots: Chrome did not allow them when it was left. Work from its text and the page in your Preview.` });
  return { content };
}

export { fixPassed, reproduced };
