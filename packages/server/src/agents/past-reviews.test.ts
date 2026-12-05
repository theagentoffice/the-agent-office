import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { WORKER_MARK } from '../config.js';
import { formatPastReviews, PAST_REVIEWS_MAX, pastReviewsLimit, readPastReviews } from './past-reviews.js';
import type { GitHubApi } from './pr-watcher.js';

const hour = (n: number) => new Date(Date.UTC(2026, 0, 1) - n * 3_600_000).toISOString();

/**
 * A repo whose closed PRs alternate merged and not, newest first, each with
 * one review comment from maria. `pulls` replaces them, listed as given.
 */
function repoApi(closed: number, extra: Record<string, unknown> = {}, given?: Array<{ number: number; merged_at: string | null; updated_at: string }>) {
  const asked: string[] = [];
  const pulls = given ?? Array.from({ length: closed }, (_, i) => ({
    number: closed - i,
    merged_at: i % 2 === 0 ? hour(i) : null,
    updated_at: hour(i),
  }));
  const api: GitHubApi = {
    async fetch<T>(path: string): Promise<T | null> {
      asked.push(path);
      if (path in extra) return extra[path] as T;
      const list = /\/pulls\?state=closed.*&page=(\d+)/.exec(path);
      if (list) return pulls.slice((Number(list[1]) - 1) * 100, Number(list[1]) * 100) as T;
      const comments = /\/pulls\/(\d+)\/comments\?per_page=100&page=1$/.exec(path);
      if (comments) {
        return [{ user: { login: 'maria' }, body: 'Use the shared fetch helper.', html_url: `https://github.com/acme/app/pull/${comments[1]}#discussion_r${comments[1]}`, path: 'src/api.ts' }] as T;
      }
      return [] as T;
    },
    async patch<T>(): Promise<T> {
      throw new Error('read only');
    },
  };
  return { api, asked };
}

describe('readPastReviews', () => {
  it('lists the newest merged PRs only, ten per page, with a cursor to the next', async () => {
    const { api } = repoApi(80);
    const first = await readPastReviews(api, 'acme/app');
    assert.equal(first.total, 30);
    assert.deepEqual([first.from, first.to, first.next], [1, 10, 10]);
    // Every other closed PR is merged: #80, #78, … are; #79 is not.
    assert.deepEqual(first.comments.map((c) => c.pr), [80, 78, 76, 74, 72, 70, 68, 66, 64, 62]);
    const last = await readPastReviews(api, 'acme/app', { cursor: 20 });
    assert.deepEqual([last.from, last.to, last.next], [21, 30, null]);
  });

  it('looks past the first page of closed PRs, and caps a study at 100', async () => {
    const { api, asked } = repoApi(450);
    asked.length = 0;
    assert.equal(pastReviewsLimit(500), PAST_REVIEWS_MAX);
    assert.equal(pastReviewsLimit(undefined), 30);
    assert.equal(pastReviewsLimit(0), 30);
    const page = await readPastReviews(api, 'acme/app', { limit: 500, cursor: 90 });
    assert.equal(page.total, 100);
    assert.equal(page.next, null);
    // 100 merged take 200 closed; the second page already ends older than the 100th merge, so a third is never asked for.
    assert.equal(asked.filter((p) => p.includes('state=closed')).length, 2);
  });

  it("reads this week's merges, not old PRs that were only commented on lately", async () => {
    // 30 old PRs touched yesterday come first in GitHub's list; this week's 30 merges follow.
    const old = Array.from({ length: 30 }, (_, i) => ({ number: 100 + i, merged_at: hour(2000 + i), updated_at: hour(i) }));
    const recent = Array.from({ length: 30 }, (_, i) => ({ number: 200 + i, merged_at: hour(40 + i), updated_at: hour(40 + i) }));
    const { api } = repoApi(0, {}, [...old, ...recent]);
    const page = await readPastReviews(api, 'acme/app', { limit: 30, cursor: 20 });
    assert.equal(page.total, 30);
    const first = await readPastReviews(api, 'acme/app', { limit: 30 });
    assert.deepEqual(first.comments.map((c) => c.pr), [200, 201, 202, 203, 204, 205, 206, 207, 208, 209]);
  });

  it('reads every page of comments on a PR with more than 100', async () => {
    const many = (page: number, n: number) => Array.from({ length: n }, (_, i) => ({ user: { login: 'maria' }, body: `Comment ${page}-${i}`, html_url: `u${page}-${i}`, path: 'src/a.ts' }));
    const { api } = repoApi(1, {
      '/repos/acme/app/pulls/1/comments?per_page=100&page=1': many(1, 100),
      '/repos/acme/app/pulls/1/comments?per_page=100&page=2': many(2, 20),
    });
    const page = await readPastReviews(api, 'acme/app');
    assert.equal(page.comments.length, 120);
    assert.equal(page.comments.at(-1)?.body, 'Comment 2-19');
  });

  it("keeps people's words only, the PR author's too: no bots, no office posts, no empty reviews", async () => {
    const comments = [
      { user: { login: 'maria' }, body: 'Name tests after behaviour.', html_url: 'https://github.com/acme/app/pull/1#discussion_r1', path: 'src/a.test.ts' },
      { user: { login: 'ci', type: 'Bot' }, body: 'Coverage dropped.', html_url: 'u2', path: 'src/a.ts' },
      { user: { login: 'copilot[bot]' }, body: 'Consider a guard.', html_url: 'u3', path: 'src/a.ts' },
      { user: { login: 'ari' }, body: `Fixed it.\n${WORKER_MARK}`, html_url: 'u4', path: 'src/a.ts' },
      { user: { login: 'author' }, body: 'We always guard nulls here.', html_url: 'u5', path: 'src/a.ts' },
      { user: null, body: 'ghost', html_url: 'u6', path: 'src/a.ts' },
    ];
    const reviews = [
      { user: { login: 'sam' }, body: 'Keep migrations append-only.', html_url: 'https://github.com/acme/app/pull/1#pullrequestreview-9' },
      { user: { login: 'sam' }, body: '', html_url: 'u7' },
    ];
    const { api } = repoApi(1, { '/repos/acme/app/pulls/1/comments?per_page=100&page=1': comments, '/repos/acme/app/pulls/1/reviews?per_page=100&page=1': reviews });
    const page = await readPastReviews(api, 'acme/app');
    assert.deepEqual(page.comments.map((c) => [c.reviewer, c.url, c.path]), [
      ['maria', 'https://github.com/acme/app/pull/1#discussion_r1', 'src/a.test.ts'],
      ['author', 'u5', 'src/a.ts'],
      ['sam', 'https://github.com/acme/app/pull/1#pullrequestreview-9', null],
    ]);
    const text = formatPastReviews(page);
    assert.match(text, /## src\/a\.test\.ts\n- maria on #1: Name tests after behaviour\.\n {2}thread_url: https:\/\/github\.com\/acme\/app\/pull\/1#discussion_r1/);
    assert.match(text, /## \(review summaries\)\n- sam on #1: Keep migrations append-only\./);
    assert.match(text, /That was the last page\./);
  });

  it('says so when GitHub will not list the PRs', async () => {
    const api: GitHubApi = { fetch: async () => null, patch: async () => { throw new Error('no'); } };
    await assert.rejects(readPastReviews(api, 'acme/app'), /would not list/);
  });
});
