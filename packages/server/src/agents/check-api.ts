/**
 * The check_api tool's work (issue #599): the office, not the worker, calls
 * the worker's API on this Mac and writes what came back into a receipt, so
 * the receipt is evidence. Headers are sent but never recorded, and every
 * value filled in for `${env:NAME}`, and every header's value but
 * Content-Type's and Accept's, is masked wherever it shows, response bodies
 * included, before anything lays them out or cuts them.
 */

import { readFileSync } from 'node:fs';
import { MASK } from '../skills/mcp.js';
import { callPath, formatCall, type PreviewCall } from '../preview-calls.js';
import type { ApiReceipt } from '../protocol.js';

export const MAX_CHECKS = 20;
const TIMEOUT_MS = 30_000;
/** How much of each body the receipt shows. */
const RECEIPT_BODY = 2_000;
/** The most of a response read, searched for expect_contains and shown cut; the rest is left unread, so a huge body can't fill the office's memory. */
const MAX_READ = 1_000_000;
const METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']);
const ENV_REF = /\$\{env:([A-Za-z_][A-Za-z0-9_]*)\}/g;
/** Headers whose values describe the body. They are hidden in bodies only, so the response's own type still shows on its line. Every other header's value is hidden everywhere. */
const PLAIN_HEADER = /^(content-type|accept)$/i;

export interface ApiCheck {
  name: string;
  method: string;
  path: string;
  body: string | null;
  headers: Record<string, string>;
  expectStatus: number | null;
  expectContains: string | null;
}

export interface ApiCheckRun {
  baseUrl: string;
  checks: ApiCheck[];
  note: string | null;
}

export interface CheckResult {
  check: ApiCheck;
  /** Null when nothing was sent. */
  call: Omit<PreviewCall, 'id'> | null;
  passed: boolean;
  /** Why it failed; null when it passed. */
  reason: string | null;
  /** The `${env:}` names it needed that nothing fills in. */
  missing: string[];
}

/** The values for `${env:NAME}`, by name; a name nothing fills in is left out. */
export type SecretLookup = (names: string[]) => Promise<Map<string, string>>;

function loopbackNames(): string[] {
  try {
    return readFileSync('/etc/hosts', 'utf8').split('\n').flatMap((line) => {
      const [ip, ...names] = line.replace(/#.*/, '').trim().split(/\s+/);
      return ip && (ip.startsWith('127.') || ip === '::1') ? names.map((n) => n.toLowerCase()) : [];
    });
  } catch {
    return [];
  }
}

/** An address on this Mac: the desktop app's `isLocalPage` rule (packages/desktop/src/local-page.ts). */
export function isLocalUrl(url: string, names: readonly string[] = loopbackNames()): boolean {
  try {
    const { protocol, hostname } = new URL(url);
    return /^https?:$/.test(protocol) && (['localhost', '127.0.0.1', '[::1]'].includes(hostname) || names.includes(hostname));
  } catch {
    return false;
  }
}

const textOf = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v : null);

/** The tool's arguments as a run, or why they can't be one. Nothing is sent for a refused run. */
export function parseCheckRun(args: Record<string, unknown>): ApiCheckRun | string {
  const baseUrl = textOf(args.base_url)?.trim();
  if (!baseUrl) return 'Give the address your server listens on (base_url), such as http://localhost:3000.';
  if (!isLocalUrl(baseUrl)) return `${baseUrl} is not on this computer. check_api only calls localhost, 127.0.0.1 or [::1]. Nothing was sent.`;
  if (!Array.isArray(args.checks) || !args.checks.length) return 'Give at least one check (checks).';
  if (args.checks.length > MAX_CHECKS) return `That is ${args.checks.length} checks; check_api runs at most ${MAX_CHECKS}. Nothing was sent.`;
  const checks: ApiCheck[] = [];
  for (const [i, raw] of (args.checks as unknown[]).entries()) {
    const c = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const name = textOf(c.name)?.trim() ?? `Check ${i + 1}`;
    const method = (textOf(c.method) ?? 'GET').trim().toUpperCase();
    if (!METHODS.has(method)) return `${name}: ${method} is not a method check_api sends. Nothing was sent.`;
    const path = textOf(c.path)?.trim() ?? '/';
    if (!path.startsWith('/') || path.startsWith('//')) return `${name}: the path starts with one /, such as /orders. Nothing was sent.`;
    const headers: Record<string, string> = {};
    if (c.headers && typeof c.headers === 'object') {
      for (const [k, v] of Object.entries(c.headers as Record<string, unknown>)) if (typeof v === 'string' || typeof v === 'number') headers[k] = String(v);
    }
    const body = typeof c.body === 'string' ? c.body : c.body === undefined || c.body === null ? null : JSON.stringify(c.body);
    const status = Number(c.expect_status);
    checks.push({
      name,
      method,
      path,
      body,
      headers,
      expectStatus: c.expect_status === undefined || c.expect_status === null || !Number.isInteger(status) ? null : status,
      expectContains: textOf(c.expect_contains),
    });
  }
  return { baseUrl: baseUrl.replace(/\/+$/, ''), checks, note: textOf(args.note)?.trim() ?? null };
}

/** The `${env:NAME}` names in `text`, in order. */
export const namesIn = (text: string): string[] => [...text.matchAll(ENV_REF)].map((m) => m[1]!);
/** `text` with each `${env:NAME}` replaced by its value, or nothing when it has none. */
export const fill = (text: string, values: Map<string, string>): string => text.replace(ENV_REF, (_, name: string) => values.get(name) ?? '');

function failure(err: unknown): string {
  const e = err as { name?: string; message?: string; cause?: { code?: string; message?: string } };
  if (e.name === 'TimeoutError' || e.name === 'AbortError') return `timed out after ${TIMEOUT_MS / 1000} s`;
  const code = e.cause?.code;
  if (code === 'ECONNREFUSED') return 'connection refused';
  if (code === 'ECONNRESET') return 'connection reset';
  return e.cause?.message ?? e.message ?? 'failed';
}

const isText = (mime: string): boolean => !mime || /^text\/|json|xml|javascript|x-www-form-urlencoded/.test(mime);

/** At most MAX_READ bytes of the body, and how many there were, or at least, when it stopped reading. */
async function readCapped(res: Response): Promise<{ bytes: Buffer; size: number }> {
  const chunks: Buffer[] = [];
  let size = 0;
  const reader = res.body?.getReader();
  if (!reader) return { bytes: Buffer.alloc(0), size };
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(Buffer.from(value.subarray(0, Math.max(0, MAX_READ - size))));
    size += value.length;
    if (size >= MAX_READ) {
      await reader.cancel().catch(() => undefined);
      break;
    }
  }
  return { bytes: Buffer.concat(chunks), size };
}

async function send(run: ApiCheckRun, check: ApiCheck, values: Map<string, string>): Promise<{ call: Omit<PreviewCall, 'id'>; body: string }> {
  const url = `${run.baseUrl}${check.path}`;
  const headers = Object.fromEntries(Object.entries(check.headers).map(([k, v]) => [k, fill(v, values)]));
  const body = check.body === null ? null : fill(check.body, values);
  const started = Date.now();
  const base = { method: check.method, url, mime: '', requestBody: body, responseBody: null, responseSize: 0, binary: false };
  try {
    // A redirect is answered, not followed, so the headers never leave this computer.
    const res = await fetch(url, { method: check.method, headers, body, redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS) });
    const mime = res.headers.get('content-type')?.split(';')[0]?.trim() ?? '';
    const { bytes, size } = await readCapped(res);
    const ms = Date.now() - started;
    const binary = bytes.length > 0 && !isText(mime);
    const text = binary ? '' : bytes.toString('utf8');
    // The whole of what was read: receipt() masks it before anything cuts it.
    const call = { ...base, status: res.status, error: null, mime, ms, responseBody: binary || !text ? null : text, responseSize: size, binary };
    return { call, body: text };
  } catch (err) {
    return { call: { ...base, status: null, error: failure(err), ms: Date.now() - started }, body: '' };
  }
}

/** Sends the checks in order, each once, and marks each pass or fail. */
export async function runChecks(run: ApiCheckRun, lookup: SecretLookup): Promise<{ results: CheckResult[]; filled: string[]; echoed: string[] }> {
  const results: CheckResult[] = [];
  const filled = new Set<string>();
  const echoed = new Set<string>();
  for (const check of run.checks) {
    const names = [...new Set([...Object.values(check.headers), check.body ?? ''].flatMap(namesIn))];
    let values = new Map<string, string>();
    try {
      if (names.length) values = await lookup(names);
    } catch (err) {
      results.push({ check, call: null, passed: false, reason: `not sent: ${(err as Error).message}`, missing: [] });
      continue;
    }
    const missing = names.filter((n) => !values.has(n));
    if (missing.length) {
      const list = missing.join(', ');
      results.push({ check, call: null, passed: false, reason: `not sent: ${list} ${missing.length > 1 ? "aren't" : "isn't"} saved. Add ${list} on your computer.`, missing });
      continue;
    }
    for (const v of values.values()) filled.add(v);
    for (const [k, v] of Object.entries(check.headers)) {
      const value = fill(v, values);
      if (PLAIN_HEADER.test(k)) {
        echoed.add(value);
        continue;
      }
      filled.add(value);
      // "Bearer abc" shows nothing of abc either, even on its own.
      for (const part of value.split(/\s+/).slice(1)) filled.add(part);
    }
    const { call, body } = await send(run, check, values);
    const reasons: string[] = [];
    if (call.status === null) reasons.push(call.error ?? 'failed');
    else {
      if (check.expectStatus !== null ? call.status !== check.expectStatus : call.status < 200 || call.status > 299) {
        reasons.push(`expected ${check.expectStatus ?? '2xx'}`);
      }
      if (check.expectContains !== null && !body.includes(check.expectContains)) reasons.push(`the body has no ${JSON.stringify(check.expectContains)}`);
    }
    results.push({ check, call, passed: !reasons.length, reason: reasons.join('; ') || null, missing: [] });
  }
  return { results, filled: [...filled], echoed: [...echoed] };
}

/** Each secret as it can appear in a body: as sent, escaped inside a JSON string, and URL-encoded. */
const forms = (secrets: readonly string[]): string[] =>
  [...new Set(secrets.filter((s) => s.length >= 4).flatMap((s) => [s, JSON.stringify(s).slice(1, -1), encodeURIComponent(s)]))];

/** Text with every one of `secrets` masked, longest first so none is left half shown. */
export function maskSecrets(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const secret of forms(secrets).sort((a, b) => b.length - a.length)) out = out.split(secret).join(MASK);
  return out;
}

/** A whole body masked, laid out first when it is JSON, so neither the layout nor a cut can bring a secret back. */
function maskBody(text: string | null, secrets: readonly string[]): string | null {
  if (text === null) return null;
  let laid = text;
  try {
    if (/^\s*[[{]/.test(text)) laid = JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    // Not JSON after all.
  }
  return maskSecrets(laid, secrets);
}

/** A call with its address and both bodies masked whole: preview_network's, and those a step in Preview made (issue #640). */
export function maskCall<T extends Omit<PreviewCall, 'id'>>(call: T, secrets: readonly string[]): T {
  if (!secrets.length) return call;
  return { ...call, url: maskSecrets(call.url, secrets), requestBody: maskBody(call.requestBody, secrets), responseBody: maskBody(call.responseBody, secrets) };
}

function outcome(r: CheckResult): string {
  if (!r.call) return r.reason ?? 'not sent';
  const about = r.call.status === null ? r.call.error : String(r.call.status);
  return `${about}, ${r.call.ms} ms${r.reason && r.call.status !== null ? ` (${r.reason})` : ''}`;
}

const cut = (text: string | null): string | null => (text !== null && text.length > RECEIPT_BODY ? `${text.slice(0, RECEIPT_BODY)}…` : text);

/** A call with both bodies masked whole, then cut to what a receipt shows. */
function shown(call: Omit<PreviewCall, 'id'>, filled: readonly string[], echoed: readonly string[]): Omit<PreviewCall, 'id'> {
  const inBodies = [...filled, ...echoed];
  const response = maskBody(call.responseBody, inBodies);
  // Read whole, its size is the masked text's, so "cut short" means the receipt cut it, not that masking or layout changed its length.
  const size = response !== null && call.responseSize < MAX_READ ? response.length : call.responseSize;
  return { ...call, requestBody: cut(maskBody(call.requestBody, inBodies)), responseBody: cut(response), responseSize: size };
}

/** The receipt as the Mac's chat draws it: the same checks and masked bodies as the text. */
export function receiptCard(run: ApiCheckRun, results: CheckResult[], filled: readonly string[], echoed: readonly string[], number: number): ApiReceipt {
  return {
    number,
    baseUrl: run.baseUrl,
    note: run.note,
    checks: results.map((r) => ({
      name: r.check.name,
      method: r.check.method,
      path: r.check.path,
      expectStatus: r.check.expectStatus,
      passed: r.passed,
      reason: r.reason,
      call: r.call && shown(r.call, filled, echoed),
      missing: r.missing,
    })),
  };
}

/** The receipt posted in the worker's chat and returned to it: a line a check, then the calls, failed ones first. */
export function receipt(run: ApiCheckRun, results: CheckResult[], filled: readonly string[], echoed: readonly string[] = [], number = 1): string {
  const passed = results.filter((r) => r.passed).length;
  const head = `API receipt #${number} — ${passed} of ${results.length} passed${run.note ? ` · ${run.note}` : ''}`;
  const lines = results.map((r) => `${r.passed ? 'Passed' : 'Failed'}: ${r.check.name} — ${r.check.method} ${callPath(`${run.baseUrl}${r.check.path}`)} → ${outcome(r)}`);
  const sent = results.filter((r): r is CheckResult & { call: Omit<PreviewCall, 'id'> } => r.call !== null);
  const details = [...sent.filter((r) => !r.passed), ...sent.filter((r) => r.passed)]
    .map((r) => `**${r.check.name}**\n${formatCall(shown(r.call, filled, echoed), RECEIPT_BODY)}`);
  return maskSecrets([head, ...lines, ...(details.length ? ['', ...details] : [])].join('\n'), filled);
}
