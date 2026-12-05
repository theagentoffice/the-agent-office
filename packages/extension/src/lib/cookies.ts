/**
 * The page's own cookie values, hidden in what the page hooks pass on, such as
 * a console.log of document.cookie. Only the page's world can read them;
 * HttpOnly ones never reach the page, so they can't be logged either.
 */

/**
 * A cookie value that could be a session or a token: 16 or more characters,
 * and not a number, a flag or words. "true" or "dark" would otherwise hide
 * every true and dark in the report.
 */
export function looksSecret(value: string): boolean {
  if (value.length < 16) return false;
  if (/^-?\d+(\.\d+)?$/.test(value) || /^(true|false|null|undefined)$/i.test(value)) return false;
  return !/^[a-z]+([ _-][a-z]+)*$/i.test(value);
}

const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** `text` with each secret-looking value in `cookie` (document.cookie) hidden where it stands whole, not inside a longer value. */
export function hideCookies(text: string, cookie: string): string {
  let out = text;
  for (const pair of cookie.split(';')) {
    const value = pair.slice(pair.indexOf('=') + 1).trim();
    if (!looksSecret(value)) continue;
    let decoded = value;
    try {
      decoded = decodeURIComponent(value);
    } catch {
      // Not percent-encoded: only the value as it is.
    }
    for (const v of new Set([value, decoded])) out = out.replace(new RegExp(`(?<![\\w%+/-])${escape(v)}(?![\\w%+/=-])`, 'g'), '•••');
  }
  return out;
}
