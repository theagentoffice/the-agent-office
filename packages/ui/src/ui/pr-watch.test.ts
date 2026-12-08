import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Agent } from '@shared';
import { canWatchPr, prWatchFailing, prWatchLine } from './pr-watch.js';

const NOW = Date.UTC(2026, 10, 2, 12, 0, 0);
const ada = (patch: Partial<Agent> = {}): Agent =>
  ({ name: 'Ada', prUrl: 'https://github.com/acme/app/pull/123', branch: 'fix-x', prOwned: true, reviewingId: null, builtInPam: false, ...patch }) as Agent;
const watching = (patch: Partial<NonNullable<Agent['prWatch']>>): Agent =>
  ada({ prWatch: { on: true, checking: false, lastCheckedAt: null, lastResult: null, unsent: null, ...patch } });

describe('Watch PR', () => {
  it('is offered only on a worker with a PR of its own', () => {
    assert.equal(canWatchPr(ada()), true);
    assert.equal(canWatchPr(ada({ prUrl: null })), false);
    assert.equal(canWatchPr(ada({ branch: null })), false);
    assert.equal(canWatchPr(ada({ reviewingId: 'a-bo' })), false);
    assert.equal(canWatchPr(ada({ builtInPam: true })), false);
  });

  it("is offered only once the office has checked the PR is on the worker's branch, or while it is on", () => {
    assert.equal(canWatchPr(ada({ prOwned: false })), false);
    assert.equal(canWatchPr(ada({ prOwned: undefined })), false);
    assert.equal(canWatchPr({ ...watching({}), prOwned: false }), true);
    assert.equal(canWatchPr({ ...watching({}), prOwned: false, branch: null }), false);
  });

  it("is offered, in red, with GitHub's reason while the office couldn't check the PR is the worker's", () => {
    const blocked = ada({ prOwned: false, prCheckError: "ey-org hasn't approved The Agent Office for ari-corp." });
    assert.equal(canWatchPr(blocked), true);
    assert.equal(prWatchFailing(blocked), true);
    assert.equal(prWatchLine(blocked, NOW), "Couldn't check PR #123 on GitHub: ey-org hasn't approved The Agent Office for ari-corp");
    assert.equal(canWatchPr({ ...blocked, builtInPam: true }), false);
    assert.equal(prWatchFailing(ada({ prCheckError: null })), false);
  });

  it('says nothing while off', () => {
    assert.equal(prWatchLine(ada(), NOW), null);
    assert.equal(prWatchLine(ada({ prWatch: { on: false, checking: false, lastCheckedAt: null, lastResult: null, unsent: null } }), NOW), null);
  });

  it('says what it is checking while a check runs', () => {
    assert.equal(prWatchLine(watching({ checking: true }), NOW), 'Checking PR #123 for comments, conflicts and failed checks…');
  });

  it('says when it last checked and what it found between checks', () => {
    const ago = (ms: number) => new Date(NOW - ms).toISOString();
    assert.equal(prWatchLine(watching({}), NOW), 'Watching PR #123 · waiting for the first check');
    assert.equal(
      prWatchLine(watching({ lastCheckedAt: ago(20_000), lastResult: { kind: 'clear' } }), NOW),
      'Watching PR #123 · last checked just now · nothing new',
    );
    assert.equal(
      prWatchLine(watching({ lastCheckedAt: ago(90_000), lastResult: { kind: 'found', what: 'a new review comment' } }), NOW),
      'Watching PR #123 · last checked 1 min ago · found a new review comment',
    );
    assert.equal(
      prWatchLine(watching({ lastCheckedAt: ago(125_000), lastResult: { kind: 'error', message: 'GitHub did not answer GET /repos/acme/app/pulls/123.', failures: 1 } }), NOW),
      "Watching PR #123 · last checked 2 min ago · couldn't reach GitHub: GitHub did not answer GET /repos/acme/app/pulls/123",
    );
  });

  it('says it is unable to watch once checks keep failing, even while the next one runs', () => {
    const failed = (failures: number, checking = false) => watching({
      checking,
      lastCheckedAt: new Date(NOW - 20_000).toISOString(),
      lastResult: { kind: 'error', message: 'GitHub refused GET /repos/acme/app/pulls/123 (403) as ada.', failures },
    });
    assert.equal(prWatchFailing(failed(2)), false);
    assert.equal(prWatchFailing(failed(3)), true);
    for (const agent of [failed(3), failed(3, true)]) {
      assert.equal(
        prWatchLine(agent, NOW),
        'Unable to watch PR #123: GitHub refused GET /repos/acme/app/pulls/123 (403) as ada · failed 3 checks in a row, still retrying',
      );
    }
    assert.equal(prWatchFailing(watching({ on: false, lastResult: failed(4).prWatch!.lastResult })), false);
  });

  it('says what was found and not sent once the fix attempts are used up', () => {
    const at = new Date(NOW - 20_000).toISOString();
    assert.equal(
      prWatchLine(watching({ lastCheckedAt: at, lastResult: { kind: 'clear' }, unsent: '3 new review comments' }), NOW),
      'Watching PR #123 · last checked just now · not sent to Ada: 3 new review comments (fix attempts used up; turn Watch PR off and on to send)',
    );
  });
});
