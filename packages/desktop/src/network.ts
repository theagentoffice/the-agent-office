import type { Debugger } from 'electron';

/** The most of a body kept, in characters; the rest is cut, saying how much there was. */
export const MAX_BODY = 20_000;

/** One fetch or XHR call a previewed page made, for the Preview tab's Network list. */
export interface NetworkCall {
  id: string;
  method: string;
  url: string;
  /** Null when the call failed before any answer. */
  status: number | null;
  /** Why it failed, like "net::ERR_CONNECTION_REFUSED". */
  error: string | null;
  mime: string;
  ms: number;
  requestBody: string | null;
  /** Null when there was none, or it was binary. */
  responseBody: string | null;
  /** The whole response body's length, before any cut. */
  responseSize: number;
  binary: boolean;
  /** The worker's tab that made it, from 1 (issue #693). */
  tab?: number;
}

interface Pending {
  method: string;
  url: string;
  postData: string | null;
  hasPostData: boolean;
  started: number;
  status: number | null;
  mime: string;
  /** When its answer came, or it was sent until then. */
  answered: number;
  quiet: ReturnType<typeof setTimeout> | null;
}

/**
 * How long a call that has its answer may go without news before it is
 * handed over as it is: a page that moves on right after a call, as a login
 * does, never says the call finished, and its response body is gone.
 */
const QUIET_MS = 2_000;

const cut =(text: string): string => (text.length > MAX_BODY ? `${text.slice(0, MAX_BODY)}…` : text);

/** What a masked value shows as, as the office server's MASK. */
export const MASK = '••••••';

/** Text with every one of `secrets` masked: as typed, escaped inside a JSON string, and URL-encoded, longest first so none is left half shown. */
export function maskText(text: string, secrets: readonly string[]): string {
  const forms = [...new Set(secrets.filter((s) => s.length >= 4).flatMap((s) => [s, JSON.stringify(s).slice(1, -1), encodeURIComponent(s), encodeURIComponent(s).replace(/%20/g, '+')]))];
  let out = text;
  for (const form of forms.sort((a, b) => b.length - a.length)) out = out.split(form).join(MASK);
  return out;
}

/** A call with the values a worker typed into its page masked (issue #640), before the Network list or the office sees it. */
export function maskCall(call: NetworkCall, secrets: readonly string[]): NetworkCall {
  if (!secrets.length) return call;
  const mask = (text: string | null) => (text === null ? null : maskText(text, secrets));
  return { ...call, url: maskText(call.url, secrets), requestBody: mask(call.requestBody), responseBody: mask(call.responseBody) };
}

/**
 * Records the page's fetch and XHR calls through the DevTools protocol, with
 * both bodies, and hands each one over once it has finished or failed.
 * Headers are never kept: they carry the page's cookies and tokens. Answers
 * how many calls are still on their way at any moment, or null without the
 * debugger.
 */
export function watchNetwork(
  dbg: Pick<Debugger, 'attach' | 'sendCommand' | 'on'>,
  idPrefix: string,
  onCall: (call: NetworkCall) => void,
  recordFrom: (documentUrl: string) => boolean = () => true,
): (() => number) | null {
  try {
    dbg.attach('1.3');
  } catch {
    // Something else holds the debugger; the page works, without a Network list.
    return null;
  }
  const pending = new Map<string, Pending>();
  let finishing = 0;
  let seq = 0;

  const finish = async (requestId: string, end: number, error: string | null) => {
    const call = pending.get(requestId);
    if (!call) return;
    pending.delete(requestId);
    if (call.quiet) clearTimeout(call.quiet);
    finishing++;
    try {
      await hand(call, requestId, end, error);
    } finally {
      finishing--;
    }
  };

  const hand = async (call: Pending, requestId: string, end: number, error: string | null) => {
    let requestBody = call.postData;
    if (!requestBody && call.hasPostData) {
      requestBody = await dbg.sendCommand('Network.getRequestPostData', { requestId }).then((r: { postData: string }) => r.postData, () => null);
    }
    let body: { body: string; base64Encoded: boolean } | null = null;
    if (!error) body = await dbg.sendCommand('Network.getResponseBody', { requestId }).catch(() => null);
    const size = body ? (body.base64Encoded ? Math.floor((body.body.length * 3) / 4) : body.body.length) : 0;
    onCall({
      id: `${idPrefix}-${++seq}`,
      method: call.method,
      url: call.url,
      status: call.status,
      error,
      mime: call.mime,
      ms: Math.max(0, Math.round((end - call.started) * 1000)),
      requestBody: requestBody === null ? null : cut(requestBody),
      responseBody: body && !body.base64Encoded ? cut(body.body) : null,
      responseSize: size,
      binary: !!body?.base64Encoded,
    });
  };

  /** Hands over a call that has its answer and then hears nothing more for QUIET_MS, as it is. */
  const quiet = (requestId: string) => {
    const call = pending.get(requestId);
    if (!call || call.status === null) return;
    if (call.quiet) clearTimeout(call.quiet);
    call.quiet = setTimeout(() => void finish(requestId, call.answered, null), QUIET_MS);
  };

  dbg.on('message', (_event, method, params) => {
    if (method === 'Network.requestWillBeSent') {
      if (params.type !== 'Fetch' && params.type !== 'XHR') return;
      if (!recordFrom(params.documentURL ?? '')) return;
      const { request } = params;
      pending.set(params.requestId, {
        method: request.method,
        url: request.url,
        postData: request.postData ?? null,
        hasPostData: !!request.hasPostData,
        started: params.timestamp,
        status: null,
        mime: '',
        answered: params.timestamp,
        quiet: null,
      });
    } else if (method === 'Network.responseReceived') {
      const call = pending.get(params.requestId);
      if (!call) return;
      call.status = params.response.status;
      call.mime = params.response.mimeType ?? '';
      call.answered = params.timestamp;
      quiet(params.requestId);
    } else if (method === 'Network.dataReceived') {
      quiet(params.requestId);
    } else if (method === 'Network.loadingFinished') {
      void finish(params.requestId, params.timestamp, null);
    } else if (method === 'Network.loadingFailed') {
      void finish(params.requestId, params.timestamp, params.canceled ? 'canceled' : params.errorText || 'failed');
    }
  });
  void dbg.sendCommand('Network.enable').catch(() => {});
  return () => pending.size + finishing;
}
