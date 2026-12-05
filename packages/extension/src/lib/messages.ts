/** What the extension's parts say to each other. */

import type { Item, ReportCall, Step } from '../../../server/src/bug-report-format.js';

/** From the content script, or the popup, to the service worker. */
export type ToWorker =
  | { type: 'step'; step: Step }
  | { type: 'capture' }
  /** The number is the content script's guess, drawn on its screenshot; a taken one is replaced. */
  | { type: 'item'; item: Item }
  | { type: 'remove-item'; number: number }
  | { type: 'state'; tabId?: number; url?: string }
  | { type: 'record'; on: boolean; tabId?: number }
  | { type: 'create'; signedIn: boolean }
  | { type: 'discard' }
  /** Who reports are filed as: the office's signed-in user, or null with no office or no sign-in. */
  | { type: 'office' }
  | { type: 'site'; origin: string; on: boolean }
  | { type: 'open-panel'; tabId: number }
  /** Report ready shows a link and password: no automatic screenshots of the tab meanwhile. */
  | { type: 'quiet'; on: boolean };

export interface WorkerState {
  /** The extension is on for this tab's site. */
  enabled: boolean;
  recording: { steps: number } | null;
  /** Steps a report made now would hold. */
  steps: number;
  items: Item[];
  /** Whether it looks like the tester signed in during these steps. */
  signedInHint: boolean;
}

export type CreateResult = { ok: true; link: string; password: string; expiresAt: string; sentToPam: boolean } | { ok: false; error: string; signedOut?: boolean };

/** The office's signed-in user, as the popup and panel show it; null when there is none to borrow (issue #699). */
export type OfficeState = { email: string | null } | null;

export const SIGN_IN_FIRST = 'Open The Agent Office and sign in to create reports.';

/** From the service worker to a tab's content script. */
export type ToContent =
  | { type: 'panel'; open: boolean }
  | { type: 'recording'; steps: number | null; stopped?: string };

/** From the page hooks (the page's own world) to the content script, over window.postMessage. */
export const HOOK_SOURCE = 'agent-office-bug-report';

export type HookMessage = { kind: 'call'; call: ReportCall } | { kind: 'console'; level: 'error' | 'warning'; text: string };
export type FromHooks = HookMessage & { source: typeof HOOK_SOURCE };
