/**
 * Runs in the page's own world, before its scripts, on sites the tester turned
 * the extension on for. Wraps fetch and XMLHttpRequest to see each call's
 * method, address, status and bodies, and console errors and warnings, and
 * hands them to the content script. Headers are never read: they carry the
 * page's cookies and tokens. No debugger, so no "debugging this tab" banner.
 */

import { hideCookies as hideIn } from './lib/cookies.js';
import { HOOK_SOURCE, type HookMessage } from './lib/messages.js';
import type { ReportCall } from '../../server/src/bug-report-format.js';

/** As the desktop app's Preview keeps them (packages/desktop/src/network.ts). */
const MAX_BODY = 20_000;
const cut = (text: string): string => (text.length > MAX_BODY ? `${text.slice(0, MAX_BODY)}…` : text);
const TEXTUAL = /json|text|xml|javascript|x-www-form-urlencoded|graphql/i;

const hideCookies = (text: string): string => hideIn(text, document.cookie);

const post = (message: HookMessage) => {
  const clean: HookMessage =
    message.kind === 'console'
      ? { ...message, text: hideCookies(message.text) }
      : { ...message, call: { ...message.call, requestBody: message.call.requestBody && hideCookies(message.call.requestBody), responseBody: message.call.responseBody && hideCookies(message.call.responseBody) } };
  window.postMessage({ source: HOOK_SOURCE, ...clean }, location.origin);
};

function bodyText(body: unknown): string | null {
  if (body === null || body === undefined) return null;
  if (typeof body === 'string') return cut(body);
  if (body instanceof URLSearchParams) return cut(body.toString());
  if (body instanceof FormData) {
    const fields: string[] = [];
    body.forEach((v, k) => fields.push(`${k}=${typeof v === 'string' ? v : `[file ${v.name}]`}`));
    return cut(fields.join('&'));
  }
  if (body instanceof Blob) return `[${body.type || 'binary'}, ${body.size} bytes]`;
  return '[binary body]';
}

const realFetch = window.fetch;
window.fetch = async function (input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const started = performance.now();
  const request = input instanceof Request ? input : null;
  const method = (init?.method ?? request?.method ?? 'GET').toUpperCase();
  const url = new URL(request ? request.url : String(input), location.href).href;
  const requestBody = bodyText(init?.body);
  const call = (rest: Partial<ReportCall>): ReportCall => ({
    method, url, status: null, error: null, mime: '', ms: Math.round(performance.now() - started),
    requestBody, responseBody: null, responseSize: 0, binary: false, ...rest,
  });
  let response: Response;
  try {
    response = await realFetch.call(this, input, init);
  } catch (err) {
    post({ kind: 'call', call: call({ error: (err as Error)?.name === 'AbortError' ? 'canceled' : String((err as Error)?.message ?? err) }) });
    throw err;
  }
  const mime = (response.headers.get('content-type') ?? '').split(';')[0]!.trim();
  // A copy, read in the background, so the page gets its response untouched and on time.
  void response
    .clone()
    .arrayBuffer()
    .then((buf) => {
      const binary = !TEXTUAL.test(mime) && buf.byteLength > 0;
      const text = binary ? null : new TextDecoder().decode(buf);
      post({ kind: 'call', call: call({ status: response.status, mime, responseBody: text ? cut(text) : null, responseSize: buf.byteLength, binary }) });
    })
    .catch(() => post({ kind: 'call', call: call({ status: response.status, mime }) }));
  return response;
};

const RealXhr = window.XMLHttpRequest;
const opened = new WeakMap<XMLHttpRequest, { method: string; url: string }>();
const realOpen = RealXhr.prototype.open;
const realSend = RealXhr.prototype.send;
RealXhr.prototype.open = function (this: XMLHttpRequest, method: string, url: string | URL, ...rest: unknown[]) {
  opened.set(this, { method: method.toUpperCase(), url: new URL(String(url), location.href).href });
  return (realOpen as (...a: unknown[]) => void).call(this, method, url, ...rest);
} as typeof RealXhr.prototype.open;
RealXhr.prototype.send = function (this: XMLHttpRequest, body?: Document | XMLHttpRequestBodyInit | null) {
  const about = opened.get(this);
  const started = performance.now();
  if (about) {
    this.addEventListener('loadend', () => {
      const mime = (this.getResponseHeader('content-type') ?? '').split(';')[0]!.trim();
      const textual = this.responseType === '' || this.responseType === 'text' || this.responseType === 'json';
      let text: string | null = null;
      if (textual) text = this.responseType === 'json' ? JSON.stringify(this.response) : this.responseText;
      post({
        kind: 'call',
        call: {
          ...about,
          status: this.status || null,
          error: this.status ? null : 'failed',
          mime,
          ms: Math.round(performance.now() - started),
          requestBody: bodyText(body),
          responseBody: text ? cut(text) : null,
          responseSize: text?.length ?? 0,
          binary: !textual,
        },
      });
    });
  }
  return realSend.call(this, body);
};

function said(args: unknown[]): string {
  return args
    .map((a) => {
      if (a instanceof Error) return a.stack ?? `${a.name}: ${a.message}`;
      if (typeof a === 'string') return a;
      try {
        return JSON.stringify(a);
      } catch {
        return String(a);
      }
    })
    .join(' ')
    .slice(0, 2_000);
}

for (const [name, level] of [['error', 'error'], ['warn', 'warning']] as const) {
  const real = console[name];
  console[name] = function (...args: unknown[]) {
    post({ kind: 'console', level, text: said(args) });
    return real.apply(this, args);
  };
}
addEventListener('error', (event) => post({ kind: 'console', level: 'error', text: said([event.error ?? event.message]) }));
addEventListener('unhandledrejection', (event) => post({ kind: 'console', level: 'error', text: `Unhandled rejection: ${said([event.reason])}` }));
