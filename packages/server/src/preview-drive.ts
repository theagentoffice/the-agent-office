/**
 * A worker driving its own app in Preview (issue #640): reading the page,
 * clicking, typing, going to a page and waiting, and scrolling and pressing
 * keys (issue #745). Only the desktop app can
 * reach the page, through the DevTools protocol it already has attached for
 * the Network list, so each step is asked of it over the IPC channel it opens
 * when it starts this server, as saved secrets are (secrets.ts). The phone
 * and a browser-only office can't drive anything.
 */

import { asConsoleLine, asPreviewCall, type PreviewCall, type PreviewConsoleLine } from './preview-calls.js';

export type DriveOp = 'snapshot' | 'click' | 'type' | 'goto' | 'wait' | 'shot' | 'tab' | 'scroll' | 'press';

export interface DriveAsk {
  agentId: string;
  /** The app's address, PreviewState.url, for a page the desktop has to open itself. */
  url: string;
  op: DriveOp;
  args: Record<string, unknown>;
  /** Every value filled in for the worker so far, for the desktop to mask in the calls it records. */
  secrets: string[];
  /** The origins off the app the user has let the worker click, type and go to (issue #693). */
  origins: string[];
}

export interface DriveResult {
  /** The page as the worker reads it: its address, title and numbered elements. */
  snapshot: string;
  /** Marks the snapshot the refs are from; a ref sent with another is refused. */
  version: string;
  /** Where the page is after the step, which may be off the app, as a sign-in page is. Missing from an older desktop app. */
  url?: string;
  /** What a click or a typed value acted on, such as `Sign in`. */
  target?: string;
  /** The fetch and XHR calls the step made. */
  calls: PreviewCall[];
  /** What the page wrote to its console during the step. */
  console: PreviewConsoleLine[];
  /** preview_wait: whether the text showed up in time. */
  found?: boolean;
  /** preview_snapshot with screenshot, or preview_screenshot: the page as a base64 PNG. */
  shot?: string;
  /** Each open tab and the one the step ended on, from 1 (issue #693). Missing from an older desktop app. */
  tabs?: Array<{ title: string; url: string }>;
  tab?: number;
  /** The tab the step's page opened, which the worker is on now. */
  opened?: number;
  /** The page's origin when it is off the app. */
  offApp?: string;
  /** preview_scroll: whether anything moved (issue #745). */
  scrolled?: boolean;
}

export type PreviewDriver = (ask: DriveAsk) => Promise<DriveResult>;

export const NO_DESKTOP = 'Driving Preview needs The Agent Office desktop app.';
export const DRIVE_TIMEOUT_MS = 20_000;

/** A step the desktop app turned down or couldn't do, with words for the worker. */
export class DriveError extends Error {}

/** A step the desktop app held: the page is on `origin`, off the app, which the user hasn't let the worker use yet (issue #693). */
export class OffAppError extends DriveError {
  constructor(readonly origin: string, message: string) {
    super(message);
  }
}

interface Reply {
  type: 'preview.drive.reply';
  id: number;
  result?: DriveResult;
  error?: string;
  offApp?: string;
}

/** The part of `process` the IPC channel is. */
export interface Channel {
  send?: (message: unknown) => boolean;
  on(event: 'message', listener: (message: unknown) => void): unknown;
  channel?: { unref(): void } | null;
}

/** Asks the desktop app that started this server to drive a worker's page, or null when no desktop app did. */
export function openPreviewDriver(proc: Channel = process, timeoutMs = DRIVE_TIMEOUT_MS): PreviewDriver | null {
  const send = proc.send?.bind(proc);
  if (!send) return null;
  const waiting = new Map<number, { resolve: (r: DriveResult) => void; reject: (e: Error) => void }>();
  let next = 0;
  proc.on('message', (raw) => {
    const reply = raw as Reply | null;
    if (reply?.type !== 'preview.drive.reply') return;
    const wait = waiting.get(reply.id);
    if (!wait) return;
    waiting.delete(reply.id);
    if (reply.result && typeof reply.result.snapshot === 'string') {
      const calls = Array.isArray(reply.result.calls) ? reply.result.calls.flatMap((c) => asPreviewCall(c) ?? []) : [];
      const lines = Array.isArray(reply.result.console) ? reply.result.console.flatMap((l) => asConsoleLine(l) ?? []) : [];
      wait.resolve({ ...reply.result, calls, console: lines });
    } else if (typeof reply.offApp === 'string') wait.reject(new OffAppError(reply.offApp, reply.error ?? `The page is on ${reply.offApp}, off your app.`));
    else wait.reject(new DriveError(reply.error ?? 'The desktop app could not do that on the page.'));
  });
  // The channel alone must not keep the server running once everything else has closed.
  proc.channel?.unref();
  return (ask) =>
    new Promise<DriveResult>((resolve, reject) => {
      const id = ++next;
      const timer = setTimeout(() => {
        waiting.delete(id);
        reject(new DriveError(`The page did not answer within ${timeoutMs / 1000} s.`));
      }, timeoutMs);
      waiting.set(id, {
        resolve: (r) => (clearTimeout(timer), resolve(r)),
        reject: (e) => (clearTimeout(timer), reject(e)),
      });
      send({ type: 'preview.drive', id, ...ask });
    });
}

/** Tells the desktop app that started this server a worker's app has stopped, so it closes every tab of it (issue #693). */
export function previewStopped(agentId: string, proc: Pick<Channel, 'send'> & { connected?: boolean } = process): void {
  if (proc.send && proc.connected !== false) proc.send({ type: 'preview.stopped', agentId });
}

export function previewSession(agentId: string, partition: string, proc: Pick<Channel, 'send'> & { connected?: boolean } = process): void {
  if (proc.send && proc.connected !== false) proc.send({ type: 'preview.session', agentId, partition });
}

export function previewEnded(agentId: string, proc: Pick<Channel, 'send'> & { connected?: boolean } = process): void {
  if (proc.send && proc.connected !== false) proc.send({ type: 'preview.ended', agentId });
}

let desktop: PreviewDriver | null | undefined;

/** The desktop app's driver: one listener however many offices ask, as an account switch builds a new one. */
export function desktopDriver(): PreviewDriver | null {
  if (desktop === undefined) desktop = openPreviewDriver();
  return desktop;
}

type RecordCall = (agentId: string, call: PreviewCall) => void;
type RecordLine = (agentId: string, line: PreviewConsoleLine) => void;

/**
 * Hears the calls and console lines a worker's page makes while the office
 * window is closed, which the desktop app sends straight here rather than
 * through the window.
 */
export function listenForCalls(proc: Channel, record: RecordCall, recordLine: RecordLine): void {
  if (!proc.send) return;
  proc.on('message', (raw) => {
    const message = raw as { type?: unknown; agentId?: unknown; call?: unknown; line?: unknown } | null;
    if (typeof message?.agentId !== 'string') return;
    if (message.type === 'preview.call') {
      const call = asPreviewCall(message.call);
      if (call) record(message.agentId, call);
    } else if (message.type === 'preview.console') {
      const line = asConsoleLine(message.line);
      if (line) recordLine(message.agentId, line);
    }
  });
}

let recorders: { call: RecordCall; line: RecordLine } | null = null;

/** Records those in the office open now: the latest to ask. */
export function onPreviewCalls(call: RecordCall, line: RecordLine): void {
  if (!recorders) listenForCalls(process, (agentId, c) => recorders?.call(agentId, c), (agentId, l) => recorders?.line(agentId, l));
  recorders = { call, line };
}
