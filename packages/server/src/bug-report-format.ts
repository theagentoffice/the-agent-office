/**
 * An issue report from the Chrome extension (issues #607 and #687): the steps
 * that led to a bug or a wanted change, and the pins, boxes and page notes a
 * tester left, each with a note on what's wrong or what should change.
 *
 * The extension (packages/extension), the web viewer (theagentoffice.app/r/<id>)
 * and the office all read and write reports through this file, so it uses only
 * what a browser, Node and Deno share: Web Crypto, CompressionStream, URL.
 *
 * A report travels as `https://theagentoffice.app/r/<id>#<key>` and a password
 * the extension makes, given separately. The server stores the ciphertext under
 * <id>; the #fragment, which a browser never sends, is half of what makes the
 * AES-GCM key and the password the other half, so neither opens it alone.
 * Version 1 reports, from before passwords, open with the link alone.
 * Headers, cookies and password values are never recorded.
 */

import type { PreviewCall } from './preview-calls.js';

/** 2: one Note per item, and a password. 1: Expected and Actual, and the link alone. */
export const REPORT_VERSION = 2;
/** The most a report may be once sealed: the bug-report Edge Function's cap. */
export const REPORT_BYTES = 5 * 1024 * 1024;
export const REPORT_SITE = 'https://theagentoffice.app';

/** A fetch or XHR call, in the Preview tab's shape (preview-calls.ts) without its id. */
export type ReportCall = Omit<PreviewCall, 'id'>;

/** How a page was opened. */
export type OpenHow = 'start' | 'link' | 'typed' | 'reload' | 'redirect' | 'back_forward' | 'new_tab';

export type Step =
  | { kind: 'open'; at: number; url: string; title: string; how: OpenHow; shot?: string }
  | { kind: 'click'; at: number; url: string; selector: string; label: string }
  /** `value` is '' when masked: a password field, or anything that looked like one. */
  | { kind: 'type'; at: number; url: string; selector: string; label: string; value: string; masked: boolean }
  | { kind: 'key'; at: number; url: string; selector: string; key: string }
  | { kind: 'console'; at: number; url: string; level: 'error' | 'warning'; text: string; shot?: string }
  | { kind: 'call'; at: number; url: string; call: ReportCall }
  /** The tab went to another site, like a Google or Okta sign-in. Nothing from there is recorded. */
  | { kind: 'left'; at: number; host: string }
  | { kind: 'returned'; at: number; host: string };

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The page when an item was left: a JPEG data URL with the items' numbered markers drawn on it. */
export interface PageShot {
  shot: string | null;
  viewport: { width: number; height: number };
  scroll: { x: number; y: number };
}

/** What a pinned element is, as the Preview picker (desktop preview-preload.cjs) captures it. */
export interface PinnedElement {
  selector: string;
  tag: string;
  text: string;
  html: string;
  styles: Record<string, string>;
}

interface ItemBase {
  number: number;
  at: number;
  url: string;
  title: string;
  /** What's wrong, or what should change. Empty is allowed ("something's wrong here"). */
  note: string;
  /** A version 1 report's two fields, in place of the note. */
  expected?: string;
  actual?: string;
  /** A Figma link of what it should look like. */
  figma?: string;
  /** A pasted design image of what it should look like, as a data URL. */
  design?: string;
  page: PageShot;
}

export type Item =
  | (ItemBase & { kind: 'pin'; element: PinnedElement; rect: Rect; crop: string | null })
  | (ItemBase & { kind: 'box'; rect: Rect; crop: string | null })
  | (ItemBase & { kind: 'note' });

export interface Report {
  version: 1 | typeof REPORT_VERSION;
  createdAt: number;
  /** From the always-on buffer, or from pressing Record. */
  mode: 'buffer' | 'record';
  /** The tester was signed in to the site, so a replay needs a test account. */
  signedIn: boolean;
  userAgent: string;
  steps: Step[];
  items: Item[];
}

/* ---------- links ---------- */

const LINK = /https:\/\/(?:www\.)?theagentoffice\.app\/r\/([a-z0-9]{16})#([A-Za-z0-9_-]{43})/g;

export interface ReportLink {
  id: string;
  key: string;
  url: string;
}

export const reportLink = (id: string, key: string): string => `${REPORT_SITE}/r/${id}#${key}`;

/** Every report link in some text, once each, in order. */
export function findReportLinks(text: string): ReportLink[] {
  const seen = new Set<string>();
  const links: ReportLink[] = [];
  for (const m of text.matchAll(LINK)) {
    const [url, id, key] = m as unknown as [string, string, string];
    if (seen.has(id)) continue;
    seen.add(id);
    links.push({ id, key, url: reportLink(id, key) });
  }
  return links;
}

/* ---------- sealing ---------- */

/** Version 1: the AES key is the link's key. "AOR1", then the IV and the ciphertext. */
const MAGIC = [0x41, 0x4f, 0x52, 0x31];
/** Version 2: the AES key comes from the link's key and the password. "AOR2", the salt, the IV and the ciphertext. */
const MAGIC_LOCKED = [0x41, 0x4f, 0x52, 0x32];
const SALT_BYTES = 16;
const IV_BYTES = 12;
/** OWASP's 2023 figure for PBKDF2-HMAC-SHA256. Changing it is a new format version. */
export const PASSWORD_ROUNDS = 600_000;
const HKDF_INFO = new TextEncoder().encode('agent-office report v2');

/** Crockford's base32: no i, l, o or u, so nothing reads as something else. 32 letters, so 5 bits each. */
const PASSWORD_LETTERS = '0123456789abcdefghjkmnpqrstvwxyz';
const PASSWORD_CHARS = 16;

/** A new report password: 16 random letters and digits (80 bits), in groups of 4 for reading out. */
export function newPassword(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(PASSWORD_CHARS));
  const chars = [...bytes].map((b) => PASSWORD_LETTERS[b & 31]);
  return [0, 4, 8, 12].map((i) => chars.slice(i, i + 4).join('')).join('-');
}

/** A password as typed, the way it was made: lowercase, without spaces or dashes, with i and l read as 1 and o as 0. */
export const normalizePassword = (typed: string): string =>
  typed.toLowerCase().replace(/[\s-]+/g, '').replace(/[il]/g, '1').replace(/o/g, '0');

/** Web Crypto's key, named without the DOM's types, which Node's build doesn't have. */
type AesKey = Awaited<ReturnType<typeof crypto.subtle.importKey>>;

/** A report sealed with a password (version 2), which can't be opened with the link alone. */
export const isLocked = (bytes: Uint8Array): boolean => MAGIC_LOCKED.every((b, i) => bytes[i] === b);

/** Opening a locked report without its password, or with the wrong one. */
export class PasswordError extends Error {
  constructor(readonly given: boolean) {
    super(given ? 'That password doesn\'t open this report.' : 'This report needs its password.');
  }
}

/** The AES key for a locked report: HKDF(link key ‖ PBKDF2-SHA256(password, salt)), so each half is needed. */
async function lockedKey(linkKey: Uint8Array, password: string, salt: Uint8Array, use: 'encrypt' | 'decrypt'): Promise<AesKey> {
  const typed = await crypto.subtle.importKey('raw', new TextEncoder().encode(normalizePassword(password)), 'PBKDF2', false, ['deriveBits']);
  const stretched = new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: new Uint8Array(salt), iterations: PASSWORD_ROUNDS }, typed, 256));
  const both = new Uint8Array(linkKey.length + stretched.length);
  both.set(linkKey, 0);
  both.set(stretched, linkKey.length);
  const ikm = await crypto.subtle.importKey('raw', both, 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(salt), info: HKDF_INFO }, ikm, { name: 'AES-GCM', length: 256 }, false, [use]);
}

/** What seals one report: a fresh link key, and with a password the salt and the key both make. Made once, used for each try at fitting the cap. */
export interface Lock {
  linkKey: Uint8Array;
  salt: Uint8Array | null;
  aes: AesKey;
}

/** A new lock, with a fresh link key unless a test gives one. Without a password it is version 1's, for tests of older reports. */
export async function newLock(password: string | null, linkKey = crypto.getRandomValues(new Uint8Array(32))): Promise<Lock> {
  if (password === null) return { linkKey, salt: null, aes: await crypto.subtle.importKey('raw', linkKey, 'AES-GCM', false, ['encrypt']) };
  const salt = crypto.getRandomValues(new Uint8Array(SALT_BYTES));
  return { linkKey, salt, aes: await lockedKey(linkKey, password, salt, 'encrypt') };
}

const b64url = (bytes: Uint8Array): string => {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

const fromB64url = (text: string): Uint8Array => {
  const s = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(s, (ch) => ch.charCodeAt(0));
};

async function pipe(bytes: Uint8Array, stream: CompressionStream | DecompressionStream): Promise<Uint8Array> {
  const out = new Blob([new Uint8Array(bytes)]).stream().pipeThrough(stream);
  return new Uint8Array(await new Response(out).arrayBuffer());
}

/**
 * The report gzipped and encrypted: the bytes to upload and the key for the
 * link. With a password's lock (version 2) the header, salt included, is
 * bound to the ciphertext too.
 */
export async function sealReport(report: Report, lock?: Lock): Promise<{ bytes: Uint8Array; key: string }> {
  const { linkKey, salt, aes } = lock ?? (await newLock(null));
  const header = salt ? new Uint8Array([...MAGIC_LOCKED, ...salt]) : new Uint8Array(MAGIC);
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const plain = await pipe(new TextEncoder().encode(JSON.stringify(report)), new CompressionStream('gzip'));
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, ...(salt ? { additionalData: header } : {}) }, aes, new Uint8Array(plain)));
  const bytes = new Uint8Array(header.length + iv.length + sealed.length);
  bytes.set(header, 0);
  bytes.set(iv, header.length);
  bytes.set(sealed, header.length + iv.length);
  return { bytes, key: b64url(linkKey) };
}

/**
 * Decrypts and checks a sealed report. A locked one needs its password as
 * well as the link's key, and throws a PasswordError without the right one;
 * a version 1 report ignores any password. Throws when it isn't a report.
 */
export async function openReport(bytes: Uint8Array, key: string, password?: string | null): Promise<Report> {
  const locked = isLocked(bytes);
  const header = locked ? MAGIC_LOCKED.length + SALT_BYTES : MAGIC.length;
  if (bytes.length < header + IV_BYTES + 16 || (!locked && !MAGIC.every((b, i) => bytes[i] === b))) throw new Error('That is not an issue report.');
  const raw = fromB64url(key);
  if (raw.length !== 32) throw new Error('The link\'s key is incomplete.');
  if (locked && !password?.trim()) throw new PasswordError(false);
  const aes = locked
    ? await lockedKey(raw, password!, bytes.slice(MAGIC_LOCKED.length, header), 'decrypt')
    : await crypto.subtle.importKey('raw', new Uint8Array(raw), 'AES-GCM', false, ['decrypt']);
  let plain: Uint8Array;
  try {
    const iv = bytes.slice(header, header + IV_BYTES);
    plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv, ...(locked ? { additionalData: bytes.slice(0, header) } : {}) }, aes, bytes.slice(header + IV_BYTES)));
  } catch {
    // Locked, the link's key and the password can't be told apart; a link's key that is there whole is almost always right.
    if (locked) throw new PasswordError(true);
    throw new Error('The link\'s key does not open this report.');
  }
  const json = new TextDecoder().decode(await pipe(plain, new DecompressionStream('gzip')));
  const report = asReport(JSON.parse(json));
  if (!report) throw new Error('The report is from a newer extension, or damaged.');
  return report;
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '');

/** The report, when it has a report's shape; anything a page could have put in it is still only text. */
export function asReport(raw: unknown): Report | null {
  const r = raw as Partial<Report> | null;
  if (!r || typeof r !== 'object' || (r.version !== 1 && r.version !== REPORT_VERSION)) return null;
  if (!Array.isArray(r.steps) || !Array.isArray(r.items) || (r.mode !== 'buffer' && r.mode !== 'record')) return null;
  const steps = r.steps.filter((s): s is Step => !!s && typeof s === 'object' && typeof s.kind === 'string' && typeof s.at === 'number');
  const items = r.items
    .filter((i): i is Item => !!i && typeof i === 'object' && ['pin', 'box', 'note'].includes(i.kind) && typeof i.number === 'number')
    .map((i): Item => {
      const { expected, actual, ...rest } = i;
      return r.version === 1 ? { ...rest, note: '', expected: text(expected), actual: text(actual) } : { ...rest, note: text(i.note) };
    });
  return {
    version: r.version,
    createdAt: typeof r.createdAt === 'number' ? r.createdAt : 0,
    mode: r.mode,
    signedIn: r.signedIn === true,
    userAgent: typeof r.userAgent === 'string' ? r.userAgent : '',
    steps,
    items,
  };
}

/* ---------- scrubbing ---------- */

const HIDDEN = '•••';

/** Names whose values are secrets wherever they are in the name: passwords, tokens, keys, signed links' signatures. */
const SECRET_FIELD = /passw(or)?d|passcode|passphrase|pwd|secret|token|api_?key|private_?key|access_?key|credential|signature|cvv|cvc|card_?number|authorization|cookie|session|jwt|bearer|nonce/i;
/** Short names that are secrets only as a whole word of a name, so api_key and authKey are, and keyword and monkey aren't. */
const SECRET_WORDS = new Set(['key', 'auth', 'sig', 'refresh', 'pass', 'otp', 'totp']);

const nameWords = (name: string): string[] => name.replace(/([a-z\d])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z\d]+/);

/** Whether a field or query parameter of this name holds a secret. */
export const isSecretName = (name: string): boolean => SECRET_FIELD.test(name) || nameWords(name).some((w) => SECRET_WORDS.has(w));

/**
 * Secrets known by their shape, whatever they are called: JWTs and other
 * base64 JSON (it starts "eyJ", which is `{"`), and API keys by their prefix:
 * AWS, OpenAI and Anthropic, GitHub, Slack, Google.
 */
// Each starts only where a run of word characters does, never inside one, so a page's long run can't make it slow.
const SECRET_SHAPE = /\beyJ[\w+/=-]{8,}(?:\.[\w+/=-]*)*|(?<![\w-])(?:AKIA[0-9A-Z]{16}|sk-(?=[\w-]*\d)[\w-]{20,}|gh[po]_[A-Za-z\d]{20,}|xox[bp]-[\w-]{10,}|AIza[\w-]{30,})/g;

/** Text with every secret-shaped value in it hidden. */
export const scrubShapes = (text: string): string => text.replace(SECRET_SHAPE, HIDDEN);

/**
 * A long value that looks generated rather than written: hex, or a run of 16
 * or more letters and digits between separators, as a token has and a slug's
 * words don't. A UUID is a record's id, which a replay needs, so it stays.
 */
function looksRandom(value: string, min: number): boolean {
  if (value.length < min || !/^[\w.~+/=-]+$/.test(value)) return false;
  if (/^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(value)) return false;
  return /^[\da-f]+$/i.test(value) || value.split(/[-_.~]/).some((part) => part.length >= 16 && /\d/.test(part) && /[a-z]/i.test(part));
}

/** Query parameters that carry a sign-in, kept by name with the value hidden, besides any secret-named one. */
const SIGN_IN_PARAM = /^(code|state|sid)$/i;

/**
 * The address with its secrets hidden: secret-named and secret-shaped query
 * values, long generated ones (over about 200 characters), and long random
 * path parts, which become "•••" so the path keeps its shape.
 */
export function scrubUrl(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return scrubShapes(url);
  }
  let changed = false;
  const params = [...parsed.searchParams].map(([name, value]): [string, string] => [name, isSecretName(name) || SIGN_IN_PARAM.test(name) || looksRandom(value, 200) ? HIDDEN : scrubShapes(value)]);
  if (params.some(([, value], i) => value !== [...parsed.searchParams][i]![1])) {
    parsed.search = new URLSearchParams(params).toString();
    changed = true;
  }
  const path = parsed.pathname
    .split('/')
    .map((part) => {
      let text = part;
      try {
        text = decodeURIComponent(part);
      } catch {
        // Not valid percent-encoding: checked as it is.
      }
      if (looksRandom(text, 32)) return HIDDEN;
      const clean = scrubShapes(text);
      return clean === text ? part : clean;
    })
    .join('/');
  if (path !== parsed.pathname) {
    parsed.pathname = path;
    changed = true;
  }
  // A sign-in's tokens often come back in the fragment instead.
  if (/(access_token|id_token|code)=/.test(parsed.hash)) {
    parsed.hash = '';
    changed = true;
  } else if (scrubShapes(parsed.hash) !== parsed.hash) {
    parsed.hash = scrubShapes(parsed.hash);
    changed = true;
  }
  return changed ? parsed.toString() : url;
}

/** A body's values: secret-named ones hidden, unless a flag, which no secret is, and secret shapes in the rest. */
function scrubJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(scrubJson);
  if (typeof value === 'string') return scrubShapes(value);
  if (!value || typeof value !== 'object') return value;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) out[k] = isSecretName(k) && (typeof v === 'string' || typeof v === 'number') ? HIDDEN : scrubJson(v);
  return out;
}

/**
 * A request or response body with the values of secret-named fields hidden,
 * in JSON, a form-encoded body, or failing those, anything that looks like
 * `"password": "..."` or `password=...`.
 */
export function scrubBody(text: string | null): string | null {
  if (!text) return text;
  const trimmed = text.trim();
  if (/^[[{]/.test(trimmed)) {
    try {
      return JSON.stringify(scrubJson(JSON.parse(trimmed)));
    } catch {
      // Cut short or not JSON: the patterns below still catch the usual shapes.
    }
  }
  if (/^[\w.%[\]-]+=[^&]*(&[\w.%[\]-]+=[^&]*)*$/.test(trimmed)) {
    return trimmed
      .split('&')
      .map((pair) => {
        const [k = '', ...rest] = pair.split('=');
        let name = k;
        try {
          name = decodeURIComponent(k);
        } catch {
          // Not valid percent-encoding: checked as it is.
        }
        return isSecretName(name) ? `${k}=${encodeURIComponent(HIDDEN)}` : `${k}=${scrubShapes(rest.join('='))}`;
      })
      .join('&');
  }
  return scrubText(text);
}

/**
 * Free text, such as a console message, with anything that looks like a
 * secret's value hidden: `"password": "..."`, `password=...`, `token: ...`,
 * a session cookie, a bearer token, or a secret's shape.
 */
export function scrubText(text: string): string {
  return scrubShapes(text)
    .replace(/("([\w.-]*)"\s*:\s*)"(?:[^"\\]|\\.)*"/g, (all, head: string, name: string) => (isSecretName(name) ? `${head}"${HIDDEN}"` : all))
    .replace(/(?<![\w.-])([\w.-]+)=[^&\s;]+/g, (all, name: string) => (isSecretName(name) || /^sid$/i.test(name) ? `${name}=${HIDDEN}` : all))
    .replace(/\b((?:password|passwd|pwd|secret|token)\s*:\s*)(?!["{[])\S+/gi, `$1${HIDDEN}`)
    .replace(/\b(Bearer|Basic)\s+[\w.~+/=-]{8,}/g, `$1 ${HIDDEN}`);
}

/**
 * A pinned element's HTML with what a field holds hidden: every value of a
 * password or secret-named field, since a page can set value="..." on one,
 * and anything secret-looking in the rest.
 */
export function scrubHtml(html: string): string {
  const secret = (tag: string) =>
    /\btype\s*=\s*["']?password\b/i.test(tag) || /\b(?:name|id|autocomplete|aria-label|placeholder)\s*=\s*["']?[^"'>]*(?:pass|pwd|secret|token|otp|one-time-code|cc-number|cc-csc|cvv|cvc)/i.test(tag);
  const fields = html
    .replace(/<(input|select)\b[^>]*>/gi, (tag) => (secret(tag) ? tag.replace(/\bvalue\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, `value="${HIDDEN}"`) : tag))
    // A textarea holds its text between its tags, and a cut-off one up to the end.
    .replace(/(<textarea\b[^>]*>)([\s\S]*?)(<\/textarea>|$)/gi, (all, open: string, _text: string, close: string) => (secret(open) ? `${open}${HIDDEN}${close}` : all));
  return scrubText(fields);
}

/** A call with its address and both bodies scrubbed. */
export const scrubCall = (call: ReportCall): ReportCall => ({
  ...call,
  url: scrubUrl(call.url),
  requestBody: scrubBody(call.requestBody),
  responseBody: scrubBody(call.responseBody),
});

/* ---------- reading ---------- */

/** A note's opening words, for telling reports apart: at most 8 words or 60 characters. */
export function openingWords(note: string): string {
  const flat = note.replace(/\s+/g, ' ').trim();
  const words = flat.split(' ').slice(0, 8).join(' ');
  if (words.length > 60) return `${words.slice(0, 60).trimEnd()}…`;
  return words.length < flat.length ? `${words}…` : words;
}

/** The address without the site's part, which every step on it shares, with hidden values shown as dots. */
export function pagePath(url: string): string {
  try {
    const u = new URL(url);
    return `${u.pathname}${u.search}`.replace(/%E2%80%A2/g, '•');
  } catch {
    return url;
  }
}

export function pageOrigin(report: Report): string | null {
  const first = report.steps.find((s) => s.kind === 'open') ?? report.items[0];
  if (!first || !('url' in first)) return null;
  try {
    return new URL(first.url).origin;
  } catch {
    return null;
  }
}

const quote = (text: string, max = 60): string => `"${text.length > max ? `${text.slice(0, max)}…` : text}"`;

const OPENED: Record<OpenHow, string> = {
  start: 'Opened',
  link: 'Opened',
  typed: 'Went to',
  reload: 'Reloaded',
  redirect: 'Redirected to',
  back_forward: 'Went back to',
  new_tab: 'Opened in a new tab',
};

/** One step as a line of the timeline, and what it points at. */
export function describeStep(step: Step): { text: string; detail: string } {
  switch (step.kind) {
    case 'open':
      return { text: `${OPENED[step.how]} ${pagePath(step.url)}`, detail: '' };
    case 'click':
      return { text: `Clicked ${step.label ? quote(step.label) : 'an element'}`, detail: step.selector };
    case 'type':
      return { text: step.masked ? `Typed a password into ${step.label || 'a field'}` : `Typed ${quote(step.value)} into ${step.label || 'a field'}`, detail: step.selector };
    case 'key':
      return { text: `Pressed ${step.key}`, detail: step.selector };
    case 'console':
      return { text: `Console ${step.level}: ${step.text.split('\n')[0]!.slice(0, 160)}`, detail: '' };
    case 'call':
      return { text: `${step.call.method} ${pagePath(step.call.url)} → ${step.call.status ?? step.call.error ?? 'failed'}`, detail: step.call.responseBody || step.call.requestBody ? 'body attached' : '' };
    case 'left':
      return { text: `Left for ${step.host}`, detail: '' };
    case 'returned':
      return { text: `Came back from ${step.host}`, detail: '' };
  }
}

export const ITEM_NAMES: Record<Item['kind'], string> = { pin: 'Pin', box: 'Box', note: 'Page note' };

/** Whether an item is from a version 1 report, with Expected and Actual instead of a note. */
export const isOldItem = (item: Item): boolean => item.expected !== undefined || item.actual !== undefined;

/** What the tester wrote on an item, labelled: its Note, or an older report's Expected and Actual. Empty ones are kept. */
export const itemSaid = (item: Item): Array<{ label: 'Note' | 'Expected' | 'Actual'; text: string }> =>
  isOldItem(item)
    ? [
        { label: 'Expected', text: item.expected ?? '' },
        { label: 'Actual', text: item.actual ?? '' },
      ]
    : [{ label: 'Note', text: item.note }];

/** An item in one line, with what the tester wrote labelled as the report page labels it: `Pin 1 · Note: "…"`. */
export function describeItem(item: Item): string {
  const said = itemSaid(item)
    .filter((s) => s.text)
    .map((s) => `${s.label}: ${quote(s.text, 120)}`);
  return [`${ITEM_NAMES[item.kind]} ${item.number}`, ...(said.length ? said : ['something is wrong here'])].join(' · ');
}

/** A step that starts a group: something the tester did, rather than what it caused. */
const isAction = (step: Step): boolean =>
  step.kind === 'click' || step.kind === 'type' || step.kind === 'key' || (step.kind === 'open' && (step.how === 'typed' || step.how === 'start' || step.how === 'back_forward'));

/** How long after an action a call, page load or error still counts as caused by it. */
const CAUSED_MS = 5_000;

export type TimelineEntry =
  | { kind: 'step'; at: number; step: Step; /** Caused by the action before it. */ caused: boolean }
  | { kind: 'item'; at: number; item: Item };

/**
 * Steps and items in time order. Each action is followed by what it caused,
 * e.g. Clicked "Checkout" → POST /api/orders 500 → reloaded /cart?error=1.
 */
export function timeline(report: Report): TimelineEntry[] {
  const entries: TimelineEntry[] = [];
  let lastAction = -Infinity;
  for (const step of [...report.steps].sort((a, b) => a.at - b.at)) {
    if (isAction(step)) lastAction = step.at;
    entries.push({ kind: 'step', at: step.at, step, caused: !isAction(step) && step.at - lastAction <= CAUSED_MS });
  }
  for (const item of report.items) entries.push({ kind: 'item', at: item.at, item });
  // Stable, so an item left at the same moment as a step comes after it.
  return entries.sort((a, b) => a.at - b.at);
}

export const clock = (at: number): string => {
  const d = new Date(at);
  return [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, '0')).join(':');
};

/** The timeline as plain lines, for a worker or a ticket. */
export function timelineText(report: Report, until?: number): string {
  const lines: string[] = [];
  for (const entry of timeline(report)) {
    if (entry.kind === 'item') {
      lines.push(`${clock(entry.at)}  ${describeItem(entry.item)}`);
      if (until !== undefined && entry.item.number === until) break;
      continue;
    }
    const { text, detail } = describeStep(entry.step);
    lines.push(`${clock(entry.at)}  ${entry.caused ? '  → ' : ''}${text}${detail ? `   ← ${detail}` : ''}`);
  }
  return lines.join('\n');
}

export const failedCalls = (report: Report): Extract<Step, { kind: 'call' }>[] =>
  report.steps.filter((s): s is Extract<Step, { kind: 'call' }> => s.kind === 'call' && (s.call.status === null || s.call.status >= 400));

/** The title a report goes by: its first note's opening words, or an older report's Actual or Expected. */
export function reportTitle(report: Report, max = 90): string {
  const first = report.items[0];
  const said = first ? (isOldItem(first) ? first.actual || first.expected : first.note) : '';
  const title = said?.split('\n')[0]?.trim() || 'Issue report';
  return title.length > max ? `${title.slice(0, max)}…` : title;
}
