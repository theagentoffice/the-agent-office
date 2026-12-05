/**
 * What a repo's reviewers said on its past merged PRs, for a study worker to
 * learn the rules they keep repeating (issue #602). Only people's words:
 * bots and the workers' own signed posts are left out, as the PR watcher
 * leaves them out of a worker's review lessons.
 */

import { fromPerson, type GitHubApi, type ReviewThread } from './pr-watcher.js';

/** How many merged PRs a study reads unless asked for another number. */
export const PAST_REVIEWS_DEFAULT = 30;
export const PAST_REVIEWS_MAX = 100;
/** PRs per call, so one call never floods the worker's context. */
export const PAST_REVIEWS_PAGE = 10;
/** How much of one comment the worker is shown; the link has the rest. */
const BODY_MAX = 1_500;
/** Pages of 100 closed PRs looked through for the merged ones, at most. */
const LIST_PAGES = 10;
/** Pages of 100 comments, and of 100 reviews, read on one PR, at most. */
const COMMENT_PAGES = 5;

interface GhUser {
  login: string;
  type?: string;
}

interface GhClosedPull {
  number: number;
  merged_at: string | null;
  updated_at: string;
}

interface GhPullComment {
  user: GhUser | null;
  body: string | null;
  html_url: string;
  path?: string;
}

interface GhPullReview {
  user: GhUser | null;
  body: string | null;
  html_url: string;
}

/** One person's comment on the code or review on a past PR, with its link. */
export interface PastReviewComment extends ReviewThread {
  pr: number;
  /** The file it is on; null for a review's own words. */
  path: string | null;
  body: string;
}

export interface PastReviewsPage {
  repo: string;
  /** The PRs this page covers, by position among the merged ones, newest first: 1 to 10, 11 to 20… */
  from: number;
  to: number;
  /** Merged PRs the study covers in all, at most its limit. */
  total: number;
  /** The cursor for the next page, or null after the last. */
  next: number | null;
  comments: PastReviewComment[];
}

/** A limit as a whole number between 1 and the cap, the default when none is given. */
export function pastReviewsLimit(raw: unknown): number {
  const n = Math.floor(Number(raw));
  return Number.isFinite(n) && n >= 1 ? Math.min(n, PAST_REVIEWS_MAX) : PAST_REVIEWS_DEFAULT;
}

/**
 * The newest merged PRs of a repo, at most `limit`. GitHub lists PRs by when
 * they were last updated, not merged, so an old PR commented on yesterday
 * comes before this week's merges. A PR is updated when it is merged, so
 * once the list is older than the `limit`-th newest merge found, no PR
 * further down can be newer: the walk stops there.
 */
async function mergedPulls(api: GitHubApi, repo: string, limit: number): Promise<number[]> {
  const merged: Array<{ number: number; at: string }> = [];
  for (let page = 1; page <= LIST_PAGES; page++) {
    const pulls = await api.fetch<GhClosedPull[]>(`/repos/${repo}/pulls?state=closed&sort=updated&direction=desc&per_page=100&page=${page}`);
    if (!pulls) throw new Error(`GitHub would not list the pull requests of ${repo}.`);
    for (const p of pulls) if (p.merged_at) merged.push({ number: p.number, at: p.merged_at });
    merged.sort((a, b) => b.at.localeCompare(a.at));
    const oldest = pulls.at(-1)?.updated_at;
    if (pulls.length < 100 || (merged.length >= limit && oldest !== undefined && oldest <= merged[limit - 1]!.at)) break;
  }
  return merged.slice(0, limit).map((p) => p.number);
}

/** Every page of a PR's list, as far as COMMENT_PAGES. */
async function allPages<T>(api: GitHubApi, path: string): Promise<T[]> {
  const all: T[] = [];
  for (let page = 1; page <= COMMENT_PAGES; page++) {
    const items = (await api.fetch<T[]>(`${path}?per_page=100&page=${page}`)) ?? [];
    all.push(...items);
    if (items.length < 100) break;
  }
  return all;
}

/** One page of people's comments on a repo's last `limit` merged PRs, from `cursor` (0 for the first page). */
export async function readPastReviews(api: GitHubApi, repo: string, opts: { limit?: unknown; cursor?: unknown } = {}): Promise<PastReviewsPage> {
  const limit = pastReviewsLimit(opts.limit);
  const pulls = await mergedPulls(api, repo, limit);
  const cursor = Math.max(0, Math.floor(Number(opts.cursor) || 0));
  const page = pulls.slice(cursor, cursor + PAST_REVIEWS_PAGE);
  const comments: PastReviewComment[] = [];
  for (const number of page) {
    const [onCode, reviews] = await Promise.all([
      allPages<GhPullComment>(api, `/repos/${repo}/pulls/${number}/comments`),
      allPages<GhPullReview>(api, `/repos/${repo}/pulls/${number}/reviews`),
    ]);
    const said = (c: { user: GhUser | null; body: string | null }) => fromPerson(c) && !!c.body?.trim();
    for (const c of onCode) {
      if (said(c)) comments.push({ reviewer: c.user!.login, url: c.html_url, pr: number, path: c.path ?? null, body: c.body!.trim() });
    }
    for (const r of reviews) {
      if (said(r)) comments.push({ reviewer: r.user!.login, url: r.html_url, pr: number, path: null, body: r.body!.trim() });
    }
  }
  const end = cursor + page.length;
  return { repo, from: cursor + 1, to: end, total: pulls.length, next: end < pulls.length ? end : null, comments };
}

/** A page as the worker reads it: comments grouped by file, each with its reviewer, PR and link. */
export function formatPastReviews(page: PastReviewsPage): string {
  if (!page.total) return `${page.repo} has no merged pull requests to read.`;
  const head = page.from > page.to
    ? `There are only ${page.total} merged PRs in ${page.repo}; this cursor is past the last of them.`
    : `Merged PRs ${page.from} to ${page.to} of ${page.total} in ${page.repo}, newest first: ${page.comments.length} comments from people.`;
  const groups = new Map<string, PastReviewComment[]>();
  for (const c of page.comments) {
    const key = c.path ?? '(review summaries)';
    groups.set(key, [...(groups.get(key) ?? []), c]);
  }
  const body = [...groups].map(([file, cs]) => [
    `## ${file}`,
    ...cs.map((c) => `- ${c.reviewer} on #${c.pr}: ${c.body.length > BODY_MAX ? `${c.body.slice(0, BODY_MAX)}…` : c.body}\n  thread_url: ${c.url}`),
  ].join('\n'));
  const tail = page.next === null
    ? 'That was the last page.'
    : `Call read_past_reviews again with cursor ${page.next} for the next page.`;
  return [head, ...body, tail].join('\n\n');
}
