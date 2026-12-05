/**
 * Text the office posts where other people read it (issue #546): a Slack
 * thread, which a whole channel sees. What may go out is the summary, a
 * ticket key and link, a worker's name, a status and a PR link; local paths,
 * branches, private repo names, emails and secrets come out first.
 */

import { stripSecrets } from './strip-secrets.js';

export interface PublicTextOptions {
  /** The office's repos, as owner/name or a checkout's folder name, which nobody outside should learn. */
  repos?: string[];
}

const EMAIL = /\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+\b/g;
/** Folders on someone's machine: home and system roots, ~/…, and Windows drives. */
const LOCAL_PATH = /(?:~\/|\b[A-Za-z]:\\|(?<![\w.:/-])\/(?:Users|home|private|var|tmp|opt|Volumes|etc|usr|root|mnt|srv|workspace)\b)[^\s'"`<>|)\]]*/g;
/** Any other path that starts at the root and goes two folders deep. */
const ROOTED_PATH = /(?<=^|[\s(["'`])\/[\w.-]+(?:\/[\w.@-]+)+/gm;
const BRANCH = /\b(?:feat|feature|fix|bugfix|hotfix|chore|release|refactor|docs|test|ci|build|perf|style|impl|wip)\/[\w./-]+/gi;
/** Links, kept whole: split on this, the odd parts are the links. */
const URL = /(https?:\/\/[^\s<>|]+)/;
/** A pull request, merge request or issue: the links a post may carry whole. */
const TICKET_OR_PR = /^https?:\/\/[^/\s]+(?:\/[^/\s]+){2}\/(?:pull|pulls|merge_requests|-\/merge_requests|issues|-\/issues)\/\d+\/?$/;
/** Slack's @channel, @here and @everyone, which a summary must never set off. */
const MASS_MENTION = /<!(?:channel|here|everyone)[^>]*>/g;

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function publicSlackText(text: string, opts: PublicTextOptions = {}): string {
  let out = stripSecrets(text).text;
  out = out.replace(EMAIL, '[email]');
  out = out.replace(LOCAL_PATH, '[path]');
  out = out.replace(ROOTED_PATH, '[path]');
  out = out.replace(BRANCH, '[branch]');
  // A ticket or PR link is allowed, repo name and all; everywhere else, other links too, the names come out.
  const names = repoNames(opts.repos ?? []).map((repo) => new RegExp(`(?<![\\w.-])${escapeRegExp(repo)}(?![\\w-])`, 'gi'));
  out = out
    .split(URL)
    .map((part, i) => (i % 2 === 1 && TICKET_OR_PR.test(part) ? part : names.reduce((text, name) => text.replace(name, '[repo]'), part)))
    .join('');
  return out.replace(MASS_MENTION, '');
}

/**
 * The names to take out, longest first so owner/name goes before name. A
 * bare folder name only counts when it can't be an everyday word: it has a
 * dash, an underscore or a dot in it.
 */
function repoNames(repos: string[]): string[] {
  const names = new Set<string>();
  for (const repo of repos) {
    const trimmed = repo.trim();
    if (!trimmed) continue;
    if (trimmed.includes('/')) names.add(trimmed);
    const name = trimmed.split('/').pop() ?? '';
    if (name.length >= 4 && /[-_.]/.test(name)) names.add(name);
  }
  return [...names].sort((a, b) => b.length - a.length);
}
