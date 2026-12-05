/** The words on an issue report's card in the chat (bug-report-chips.ts), apart from the DOM so they can be tested. */

import type { BugReportView } from '@shared';

export const KIND = { pin: 'Pin', box: 'Box', note: 'Page note' } as const;

/** What a pin's chip says: its number, then its Note, or an older report's Expected and Actual. */
export function itemLabel(item: BugReportView['items'][number]): string {
  const old = item.expected !== undefined || item.actual !== undefined;
  const said = old ? [item.expected && `Expected: ${item.expected}`, item.actual && `Actual: ${item.actual}`].filter(Boolean).join(' · ') : item.note && `Note: ${item.note}`;
  return `${item.number} · ${KIND[item.kind]} · ${said || 'something is wrong here'}`;
}

export function failingLabel(call: BugReportView['failing'][number]): string {
  return `${call.method} ${call.path} · ${call.status ?? call.error ?? 'failed'}`;
}

/** The report's one-line summary. */
export function summary(v: BugReportView): string {
  const how = v.mode === 'record' ? 'recorded' : 'last 5 minutes';
  return [v.origin ?? 'a web page', `${v.steps} ${v.steps === 1 ? 'step' : 'steps'}, ${how}`, v.signedIn ? 'tester was signed in' : null].filter(Boolean).join(' · ');
}
