/** Which sites the extension is on for, and how a page was reached. */

import type { OpenHow } from '../../../server/src/bug-report-format.js';

/**
 * A site as the tester turns it on: scheme and host name, any port. So
 * turning on localhost covers every dev server on it.
 */
export function siteOf(url: string): string | null {
  try {
    const u = new URL(url);
    return /^https?:$/.test(u.protocol) ? `${u.protocol}//${u.hostname}` : null;
  } catch {
    return null;
  }
}

/** The match pattern for a site, for permissions and content scripts. */
export const sitePattern = (site: string): string => `${site}/*`;

export const hostOf = (url: string): string => {
  try {
    return new URL(url).host;
  } catch {
    return '';
  }
};

/** How a top-frame navigation came about, from webNavigation.onCommitted's transition. */
export function openHow(transitionType: string, qualifiers: string[], first: { tab: boolean; fromOpener: boolean }): OpenHow {
  if (first.tab && first.fromOpener) return 'new_tab';
  if (qualifiers.includes('server_redirect') || qualifiers.includes('client_redirect')) return 'redirect';
  if (qualifiers.includes('forward_back')) return 'back_forward';
  if (transitionType === 'reload') return 'reload';
  if (['typed', 'auto_bookmark', 'generated', 'keyword', 'keyword_generated'].includes(transitionType) || qualifiers.includes('from_address_bar')) return 'typed';
  if (first.tab || transitionType === 'start_page') return 'start';
  return 'link';
}
