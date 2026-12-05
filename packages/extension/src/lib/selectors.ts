/**
 * How the recorder names what the tester touched: a selector a replay can find
 * again after a reload, a label a person can read, and whether a field's value
 * must never be recorded.
 *
 * Written against the few DOM members it reads, so tests can pass plain objects.
 */

export interface ElLike {
  tagName: string;
  id: string;
  classList: Iterable<string>;
  parentElement: ElLike | null;
  children: ArrayLike<ElLike>;
  getAttribute(name: string): string | null;
  textContent: string | null;
}

/** Attributes teams put on elements for tests: the steadiest thing to find one by. */
const TEST_ATTRS = ['data-testid', 'data-test-id', 'data-test', 'data-cy', 'data-qa'];
/** Ids and classes that a framework made up, which change on the next build or render. */
const GENERATED = /^(?:[a-z]+-)?[a-z0-9]*\d[a-z0-9]{4,}$|^:r[0-9a-z]+:$|^(css|sc|jsx|emotion|svelte)-[\w-]+$|__[\w-]{5,}$/i;

const esc = (value: string): string => value.replace(/["\\]/g, '\\$&');
const cssIdent = (value: string): string => (/^[A-Za-z_][\w-]*$/.test(value) ? value : value.replace(/[^\w-]/g, (ch) => `\\${ch}`).replace(/^(\d)/, '\\3$1 '));

function attrSelector(el: ElLike): string | null {
  const tag = el.tagName.toLowerCase();
  for (const attr of TEST_ATTRS) {
    const v = el.getAttribute(attr);
    if (v) return `[${attr}="${esc(v)}"]`;
  }
  if (el.id && !GENERATED.test(el.id)) return `#${cssIdent(el.id)}`;
  const name = el.getAttribute('name');
  if (name && /^(input|select|textarea|button|form)$/.test(tag)) return `${tag}[name="${esc(name)}"]`;
  const aria = el.getAttribute('aria-label');
  if (aria && aria.length <= 60) return `${tag}[aria-label="${esc(aria)}"]`;
  return null;
}

/** One step of a path: the tag, up to two steady classes, and its place among siblings of that tag. */
function step(el: ElLike): string {
  let name = el.tagName.toLowerCase();
  const classes = [...el.classList].filter((c) => !GENERATED.test(c)).slice(0, 2);
  name += classes.map((c) => `.${cssIdent(c)}`).join('');
  const parent = el.parentElement;
  if (parent) {
    const same = Array.from(parent.children).filter((c) => c.tagName === el.tagName);
    if (same.length > 1) name += `:nth-of-type(${same.indexOf(el) + 1})`;
  }
  return name;
}

/**
 * A selector that finds the element again: its test id, steady id, form name
 * or aria-label when it has one; otherwise a path of at most five steps up to
 * the nearest ancestor that has one.
 */
export function stableSelector(el: ElLike): string {
  const own = attrSelector(el);
  if (own) return own;
  const parts: string[] = [];
  for (let at: ElLike | null = el; at && at.tagName.toLowerCase() !== 'html' && parts.length < 5; at = at.parentElement) {
    const anchor = at === el ? null : attrSelector(at);
    if (anchor) {
      parts.unshift(anchor);
      break;
    }
    parts.unshift(step(at));
    if (at.tagName.toLowerCase() === 'body') break;
  }
  return parts.join(' > ');
}

const squash = (text: string | null | undefined): string => (text ?? '').replace(/\s+/g, ' ').trim();

/** What a person would call the element: its text, or its label, placeholder or alt. `labelText` is a field's <label>. */
export function labelOf(el: ElLike, max = 80, labelText: string | null = null): string {
  const candidates = [
    el.getAttribute('aria-label'),
    labelText,
    /^(input|textarea|select)$/i.test(el.tagName) ? null : el.textContent,
    el.getAttribute('title'),
    el.getAttribute('alt'),
    el.getAttribute('placeholder'),
    el.tagName.toLowerCase() === 'input' && /^(submit|button|reset)$/i.test(el.getAttribute('type') ?? '') ? el.getAttribute('value') : null,
    el.getAttribute('name'),
  ];
  const label = squash(candidates.find((c) => squash(c)));
  return label.length > max ? `${label.slice(0, max)}…` : label;
}

/** Names that say a field holds a secret, even when it isn't type=password. */
const SECRET_NAME = /pass|pwd|secret|token|otp|one.?time|cvv|cvc|card.?num|cc-num|ssn|pin\b/i;

/** Whether a field's value must never be recorded: password fields, and anything named like a secret. */
export function isSecretField(el: Pick<ElLike, 'tagName' | 'getAttribute'>): boolean {
  if (el.getAttribute('type')?.toLowerCase() === 'password') return true;
  const autocomplete = el.getAttribute('autocomplete') ?? '';
  if (/password|one-time-code|cc-number|cc-csc/i.test(autocomplete)) return true;
  return [el.getAttribute('name'), el.getAttribute('id'), el.getAttribute('aria-label'), el.getAttribute('placeholder')].some((v) => !!v && SECRET_NAME.test(v));
}
