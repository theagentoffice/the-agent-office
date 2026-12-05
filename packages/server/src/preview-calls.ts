/**
 * The fetch and XHR calls a worker's app made in the Preview tab, as the
 * desktop app records them (packages/desktop/src/network.ts): picked into the
 * chat box by the user, or read by the worker with its preview_network tool.
 * Headers are never recorded, so no cookie or token is ever here.
 */

export interface PreviewCall {
  id: string;
  method: string;
  url: string;
  /** Null when the call failed before any answer. */
  status: number | null;
  error: string | null;
  mime: string;
  ms: number;
  requestBody: string | null;
  /** Null when there was none, or it was binary. */
  responseBody: string | null;
  /** The whole response body's length, before the desktop app cut it. */
  responseSize: number;
  binary: boolean;
  /** The worker's Preview tab that made it, from 1 (issue #693). */
  tab?: number;
}

/** The most of a body the desktop app keeps; a little over, for its "…". */
const MAX_RECORDED_BODY = 20_001;

/** The address without this Mac's part, which every call shares. */
export function callPath(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.pathname}${parsed.search}`;
  } catch {
    return url;
  }
}

/** The call's outcome: its status, or why it failed. */
export function callStatus(call: Pick<PreviewCall, 'status' | 'error'>): string {
  return call.status === null ? (call.error ?? 'failed') : String(call.status);
}

export const callFailed = (call: Pick<PreviewCall, 'status' | 'error'>): boolean => call.status === null || call.status >= 400;

/** JSON laid out to read, anything else as it came. */
function readable(text: string, json: boolean): { text: string; lang: string } {
  try {
    if (json || /^\s*[[{]/.test(text)) return { text: JSON.stringify(JSON.parse(text), null, 2), lang: 'json' };
  } catch {
    // Not JSON after all, or cut short.
  }
  return { text, lang: '' };
}

const fenced = (text: string, lang: string): string => {
  // A fence longer than any run of backticks inside, so the block cannot end early.
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = '`'.repeat(Math.max(3, longest + 1));
  return `${fence}${lang}\n${text}\n${fence}`;
};

/** One call as text: its address and outcome, then both bodies, each at most `maxBody` characters. */
export function formatCall(call: Omit<PreviewCall, 'id'>, maxBody = MAX_RECORDED_BODY): string {
  const about = [callStatus(call), call.mime, `${call.ms} ms`].filter(Boolean).join(', ');
  const lines = [`Network call${call.tab && call.tab > 1 ? ` in tab ${call.tab}` : ''}: \`${call.method} ${call.url}\` → ${about}`];
  if (call.requestBody) {
    const shown = call.requestBody.length > maxBody ? `${call.requestBody.slice(0, maxBody)}…` : call.requestBody;
    const body = readable(shown, false);
    lines.push(shown === call.requestBody ? 'Request body:' : 'Request body (cut short):', fenced(body.text, body.lang));
  }
  if (call.binary) lines.push(`Response: binary, ${Math.ceil(call.responseSize / 1024)} KB, not included.`);
  else if (call.responseBody) {
    const shown = call.responseBody.length > maxBody ? `${call.responseBody.slice(0, maxBody)}…` : call.responseBody;
    const body = readable(shown, /json/.test(call.mime));
    const cut = call.responseSize > shown.length;
    lines.push(cut ? `Response body (cut short; ${Math.ceil(call.responseSize / 1024)} KB in all):` : 'Response body:', fenced(body.text, body.lang));
  } else if (call.status !== null) lines.push('Response body: empty.');
  return lines.join('\n');
}

/**
 * A line the worker's app wrote to its console in Preview (issue #640), as
 * the desktop app records it: its level ('error', 'warning', 'info' or
 * 'debug'; an uncaught exception is an error), what it said, and where.
 */
export interface PreviewConsoleLine {
  level: string;
  message: string;
  /** The file and line, like "http://localhost:5173/src/App.tsx:12"; empty when the page didn't say. */
  source: string;
  at: number;
  /** The worker's Preview tab that wrote it, from 1 (issue #693). */
  tab?: number;
}

/** The most of a console line the desktop app keeps; a little over, for safety. */
const MAX_CONSOLE_CHARS = 4_001;

/** A console line as the worker reads it: its level, what it said, and where. */
export function formatConsoleLine(line: PreviewConsoleLine): string {
  return `${line.tab && line.tab > 1 ? `[tab ${line.tab}] ` : ''}[${line.level}] ${line.message}${line.source ? ` (${line.source})` : ''}`;
}

/** The console line the window or the desktop app sent, or null when it isn't one. */
export function asConsoleLine(raw: unknown): PreviewConsoleLine | null {
  const c = raw as Record<string, unknown> | null;
  if (!c || typeof c !== 'object') return null;
  if (!text(c.level, 20) || !text(c.message, MAX_CONSOLE_CHARS) || !text(c.source, 4_000) || typeof c.at !== 'number' || !Number.isFinite(c.at)) return null;
  return { level: c.level, message: c.message, source: c.source, at: c.at, ...(isTab(c.tab) ? { tab: c.tab } : {}) };
}

const text = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max;
const textOrNull = (v: unknown, max: number): boolean => v === null || text(v, max);

/** The call the desktop app sent, or null when it isn't one. */
export function asPreviewCall(raw: unknown): PreviewCall | null {
  const c = raw as Record<string, unknown> | null;
  if (!c || typeof c !== 'object') return null;
  const valid =
    text(c.id, 100) && text(c.method, 20) && text(c.url, 4_000) && /^https?:/.test(c.url) &&
    (c.status === null || (typeof c.status === 'number' && Number.isInteger(c.status))) &&
    textOrNull(c.error, 200) && text(c.mime, 200) && typeof c.ms === 'number' && Number.isFinite(c.ms) &&
    textOrNull(c.requestBody, MAX_RECORDED_BODY) && textOrNull(c.responseBody, MAX_RECORDED_BODY) &&
    typeof c.responseSize === 'number' && Number.isFinite(c.responseSize) && typeof c.binary === 'boolean';
  if (!valid) return null;
  const { id, method, url, status, error, mime, ms, requestBody, responseBody, responseSize, binary } = c as unknown as PreviewCall;
  return { id, method, url, status, error, mime, ms, requestBody, responseBody, responseSize, binary, ...(isTab(c.tab) ? { tab: c.tab } : {}) };
}

const isTab = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 8;
