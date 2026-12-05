/**
 * The steps the service worker keeps per tab, in chrome.storage.session so
 * they outlive the page: a reload or a new page starts a new content script,
 * not a new log.
 *
 * With no recording, a tab keeps the last five minutes. While recording, the
 * recorded tabs keep everything since Record was pressed, up to 30 minutes or
 * 5 MB, whichever comes first.
 */

import type { Step } from '../../../server/src/bug-report-format.js';

export const BUFFER_MS = 5 * 60_000;
export const RECORD_MS = 30 * 60_000;
export const RECORD_BYTES = 5 * 1024 * 1024;
/** Screenshots kept in a log; older steps keep their text and lose the picture. */
export const MAX_SHOTS = 24;

export interface TabLog {
  steps: Step[];
}

export interface Recording {
  startedAt: number;
  /** The tab Record was pressed in, then every tab opened from one of them. */
  tabs: number[];
  /** Roughly how big the recorded steps are, for the cap. */
  bytes: number;
  steps: number;
  /** Set when Stop was pressed; the recording is kept until it is reported or thrown away. */
  stoppedAt?: number;
}

export const sizeOf = (step: Step): number => JSON.stringify(step).length;

/** The log with `step` added and anything too old for the buffer dropped. */
export function appendStep(log: TabLog | undefined, step: Step, now: number, recordingSince: number | null): TabLog {
  const keepFrom = recordingSince ?? now - BUFFER_MS;
  const steps = [...(log?.steps ?? []), step].filter((s) => s.at >= Math.min(keepFrom, now - BUFFER_MS));
  let shots = 0;
  for (let i = steps.length - 1; i >= 0; i--) {
    const s = steps[i]!;
    if (!('shot' in s) || !s.shot) continue;
    if (++shots > MAX_SHOTS) steps[i] = { ...s, shot: undefined } as Step;
  }
  return { steps };
}

/** Why a recording must stop now, or null while it may go on. */
export function recordingFull(rec: Recording, now: number): string | null {
  if (now - rec.startedAt >= RECORD_MS) return 'Recording stopped after 30 minutes.';
  if (rec.bytes >= RECORD_BYTES) return 'Recording stopped at 5 MB.';
  return null;
}

export function countStep(rec: Recording, step: Step): Recording {
  return { ...rec, bytes: rec.bytes + sizeOf(step), steps: rec.steps + 1 };
}

/** A tab opened from a recorded tab is recorded too. */
export function followTab(rec: Recording, tabId: number, openerTabId: number | undefined): Recording {
  if (openerTabId === undefined || !rec.tabs.includes(openerTabId) || rec.tabs.includes(tabId)) return rec;
  return { ...rec, tabs: [...rec.tabs, tabId] };
}

/**
 * The steps a report holds: the recorded tabs' steps since Record was pressed,
 * or the last five minutes of the tab the report was made in.
 */
export function reportSteps(logs: Map<number, TabLog>, tabId: number, rec: Recording | null, now: number): Step[] {
  if (rec) {
    const end = rec.stoppedAt ?? Infinity;
    const steps = rec.tabs.flatMap((t) => logs.get(t)?.steps ?? []).filter((s) => s.at >= rec.startedAt && s.at <= end);
    return steps.sort((a, b) => a.at - b.at);
  }
  return (logs.get(tabId)?.steps ?? []).filter((s) => s.at >= now - BUFFER_MS);
}
