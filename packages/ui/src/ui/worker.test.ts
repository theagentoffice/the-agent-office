import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Agent } from '@shared';
import { adjacentAgentId, CommandWarmer, FireRequests, helperFireNote, isClosing, isRunning, offersMarkDone, reviewActions, startWorkNote, STATUS_LABELS, stepTitle, suggestionsFor } from './worker.js';

const worker = (over: Partial<Agent> = {}): Agent =>
  ({ id: 'a-ada', name: 'Ada', builtInPam: false, status: 'idle', branch: 'feat/ASK-1', reviewerId: null, reviewingId: null, ...over }) as Agent;

describe("the plan card's note on Start work", () => {
  const plan = { repoPath: '/git/web', extraRepos: ['/git/api'], baseBranch: 'main', workSetup: null };

  it('names the repo the plan picked, and the one it is picked over', () => {
    assert.equal(
      startWorkNote({ ...plan, workSetup: { model: null, effort: null, repo: '/git/api' } }),
      'Start work creates a worktree in api, the repo the plan picked, rather than web, on a new branch off its base branch.',
    );
  });

  it('names its own repo when it reads others, and no repo when it reads only its own', () => {
    assert.equal(startWorkNote(plan), 'Start work creates a worktree in web on a new branch off main.');
    assert.equal(startWorkNote({ ...plan, extraRepos: [] }), 'Start work creates a worktree on a new branch off main.');
  });

  it('offers no suggestions while a move to another repo waits for an answer', () => {
    assert.deepEqual(suggestionsFor(worker({ pendingPermission: null, pendingQuestion: null, workPlan: null, suggestions: ['Go on'], repoSwitch: { repo: '/git/api', reason: null } })), []);
  });
});

describe('firing a helper', () => {
  it('says where a split helper’s work goes and that it cannot be rehired, never that Rehire brings it back', () => {
    const split = helperFireNote({ helperMode: 'split', branch: 'feat/ask-1-ben' }, 'Ava');
    assert.match(split, /Its worktree is removed unless it has uncommitted work, and its branch feat\/ask-1-ben stays for Ava to merge/);
    assert.match(split, /can't be rehired: ask Ava to hire another/);
    assert.match(helperFireNote({ helperMode: 'verify', branch: 'feat/ask-1' }, null), /It reads its lead's worktree, which stays as it is/);
  });

  it('offers no review of a helper’s own work', () => {
    assert.equal(reviewActions(worker({ helpingId: 'a-ava' }), [], true).canRequest, false);
  });
});

describe('review buttons', () => {
  it('offer a review of finished work on a branch, with or without a PR', () => {
    assert.equal(reviewActions(worker(), [], true).canRequest, true);
    assert.equal(reviewActions(worker({ status: 'review' }), [], true).canRequest, true);
  });

  it('offer none for work still going, with no branch, for Pam, or with review off', () => {
    assert.equal(reviewActions(worker({ status: 'working' }), [], true).canRequest, false);
    assert.equal(reviewActions(worker({ branch: null }), [], true).canRequest, false);
    assert.equal(reviewActions(worker({ builtInPam: true }), [], true).canRequest, false);
    assert.equal(reviewActions(worker(), [], false).canRequest, false);
  });

  it('offer Request review and Open the PR at Needs you once a review stopped before the PR (ASK-284)', () => {
    const stopped = worker({ status: 'needs_you', reviewStopped: true, prUrl: null });
    assert.deepEqual(reviewActions(stopped, [], true), { endReviewerId: null, reviewerName: null, canRequest: true, canOpenPr: true, canPublish: false });
    assert.equal(reviewActions(stopped, [], false).canOpenPr, true);
  });

  it('offer Publish the PR, in place of Open the PR, at Needs you on automated work whose job waits on the user (ASK-300)', () => {
    const held = worker({ status: 'needs_you', jobHold: 'Finished with a commit but never handed the work over.', prUrl: null });
    assert.equal(reviewActions(held, [], true).canPublish, true);
    assert.equal(reviewActions(held, [], false).canPublish, true, 'whether or not review before the PR is on');
    const alsoStopped = reviewActions({ ...held, reviewStopped: true }, [], true);
    assert.deepEqual([alsoStopped.canPublish, alsoStopped.canOpenPr], [true, false]);
  });

  it('offer no Publish the PR without a held job, away from Needs you, with a PR, without a branch, or in review', () => {
    const held = { status: 'needs_you' as const, jobHold: 'Held.', prUrl: null };
    const reviewer = worker({ id: 'r-lu', name: 'Reviewer - Lu', reviewingId: 'a-ada', branch: null });
    assert.equal(reviewActions(worker({ ...held, jobHold: null }), [], true).canPublish, false);
    assert.equal(reviewActions(worker({ ...held, status: 'idle' }), [], true).canPublish, false);
    assert.equal(reviewActions(worker({ ...held, prUrl: 'https://github.com/acme/app/pull/7' }), [], true).canPublish, false);
    assert.equal(reviewActions(worker({ ...held, branch: null }), [], true).canPublish, false);
    assert.equal(reviewActions(worker({ ...held, reviewerId: 'r-lu' }), [reviewer], true).canPublish, false);
  });

  it('offer neither at an ordinary Needs you, with a PR, mid-turn or without a branch', () => {
    const none = { canRequest: false, canOpenPr: false };
    const pick = (a: Agent) => {
      const { canRequest, canOpenPr } = reviewActions(a, [], true);
      return { canRequest, canOpenPr };
    };
    assert.deepEqual(pick(worker({ status: 'needs_you', prUrl: null })), none);
    assert.deepEqual(pick(worker({ status: 'needs_you', reviewStopped: true, prUrl: 'https://github.com/acme/app/pull/7' })), none);
    assert.deepEqual(pick(worker({ status: 'working', reviewStopped: true, prUrl: null })), none);
    assert.deepEqual(pick(worker({ status: 'needs_you', reviewStopped: true, prUrl: null, branch: null })), none);
  });

  it('end a review from the worker, naming the reviewer', () => {
    const reviewer = worker({ id: 'r-lu', name: 'Reviewer - Lu', reviewingId: 'a-ada', branch: null });
    const actions = reviewActions(worker({ status: 'in_review', reviewerId: 'r-lu' }), [reviewer], true);
    assert.deepEqual(actions, { endReviewerId: 'r-lu', reviewerName: 'Reviewer - Lu', canRequest: false, canOpenPr: false, canPublish: false });
  });

  it('offer no End review once the reviewer has left the office', () => {
    const actions = reviewActions(worker({ status: 'review', reviewerId: 'r-lu' }), [], true);
    assert.equal(actions.endReviewerId, null);
    assert.equal(actions.reviewerName, null);
  });

  it('end a review from the reviewer, which cannot be reviewed itself', () => {
    const actions = reviewActions(worker({ id: 'r-lu', reviewingId: 'a-ada' }), [], true);
    assert.deepEqual(actions, { endReviewerId: 'r-lu', reviewerName: null, canRequest: false, canOpenPr: false, canPublish: false });
  });
});

describe('a turn to stop', () => {
  const running = (over: Partial<Agent>) => isRunning(worker({ pendingPermission: null, pendingQuestion: null, ...over }));

  it('is running for a reviewer reviewing and a worker fixing findings, as for one working', () => {
    for (const status of ['starting', 'working', 'reviewing', 'fixing_findings'] as const) assert.equal(running({ status }), true, status);
  });

  it('is not running for one resting or waiting on a review', () => {
    for (const status of ['idle', 'in_review', 'awaiting_review', 'review'] as const) assert.equal(running({ status }), false, status);
  });
});

describe('a worker being marked done', () => {
  it('locks the chat from the click, before the server says so', () => {
    assert.equal(isClosing(worker(), new Set(['a-ada'])), true);
  });

  it('locks the chat in every window once the server says it is closing', () => {
    assert.equal(isClosing(worker({ closing: true }), new Set()), true);
  });

  it('leaves the chat open otherwise', () => {
    assert.equal(isClosing(worker(), new Set(['a-bea'])), false);
    assert.equal(isClosing(worker({ closing: false }), new Set()), false);
  });

  it('is offered for a PR that is ready or merged', () => {
    assert.equal(offersMarkDone(worker({ status: 'review' })), true);
    assert.equal(offersMarkDone(worker({ status: 'pr_merged' })), true);
  });

  it('is not offered while a review is pending, before a PR, or for Pam', () => {
    assert.equal(offersMarkDone(worker({ status: 'awaiting_review' })), false);
    assert.equal(offersMarkDone(worker({ status: 'in_review' })), false);
    assert.equal(offersMarkDone(worker({ status: 'idle' })), false);
    assert.equal(offersMarkDone(worker({ status: 'pr_merged', builtInPam: true })), false);
  });
});

describe('the merged PR pill', () => {
  it('reads PR merged in purple', () => {
    assert.deepEqual(STATUS_LABELS.pr_merged, { label: 'PR merged', color: '#8250df' });
  });
});

describe('fire request progress', () => {
  it('survives redraw lookups and allows only one request until it finishes', async () => {
    const requests = new FireRequests();
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    let calls = 0;
    const request = () => {
      calls++;
      return held;
    };

    const first = requests.run('agent-1', true, request);
    const duplicate = requests.run('agent-1', true, request);

    assert.ok(first);
    assert.equal(duplicate, null);
    assert.deepEqual(requests.progress('agent-1'), { removeWorktree: true });
    await Promise.resolve();
    assert.equal(calls, 1);

    release();
    await first;
    assert.equal(requests.progress('agent-1'), undefined);
  });

  it('restores availability after a failed request', async () => {
    const requests = new FireRequests();
    const failed = requests.run('agent-1', true, async () => {
      throw new Error('cleanup failed');
    });

    assert.ok(failed);
    await assert.rejects(failed, /cleanup failed/);
    assert.equal(requests.progress('agent-1'), undefined);
    const retry = requests.run('agent-1', true, async () => {});
    assert.ok(retry);
    await retry;
  });
});

describe('stepping between workers', () => {
  const agents = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];

  it('steps to the next and previous worker, wrapping at either end', () => {
    assert.equal(adjacentAgentId(agents, 'a', 1), 'b');
    assert.equal(adjacentAgentId(agents, 'b', -1), 'a');
    assert.equal(adjacentAgentId(agents, 'c', 1), 'a');
    assert.equal(adjacentAgentId(agents, 'a', -1), 'c');
  });

  it('stays put with a single worker, and has nowhere to go with none', () => {
    assert.equal(adjacentAgentId([{ id: 'a' }], 'a', 1), 'a');
    assert.equal(adjacentAgentId([{ id: 'a' }], 'a', -1), 'a');
    assert.equal(adjacentAgentId([], 'a', 1), null);
  });

  it('steps from just outside the list when the current worker is not in it', () => {
    assert.equal(adjacentAgentId(agents, 'gone', 1), 'a');
    assert.equal(adjacentAgentId(agents, null, -1), 'c');
  });
});

describe('step arrow tooltips', () => {
  const agents = [{ id: 'a', name: 'Pam' }, { id: 'b', name: 'Sam' }, { id: 'c', name: 'Rita' }];

  it('names the worker each arrow goes to, wrapping at either end', () => {
    assert.equal(stepTitle(agents, 'a', 1), 'See Sam');
    assert.equal(stepTitle(agents, 'a', -1), 'See Rita');
    assert.equal(stepTitle(agents, 'c', 1), 'See Pam');
  });

  it('falls back to a plain label with nobody else to see', () => {
    assert.equal(stepTitle([{ id: 'a', name: 'Pam' }], 'a', 1), 'Next worker');
    assert.equal(stepTitle([{ id: 'a', name: 'Pam' }], 'a', -1), 'Previous worker');
    assert.equal(stepTitle([], 'a', 1), 'Next worker');
  });
});

describe('warming a worker for its slash commands', () => {
  const idle = (over: Partial<Agent> = {}) => worker({ chatId: 'chat-1', sessionLive: false, commands: [], ...over });

  it('asks once when an idle worker with no commands is opened', () => {
    const warmer = new CommandWarmer();
    const asked: string[] = [];
    const request = async (id: string) => { asked.push(id); };
    warmer.warm(idle(), false, request);
    warmer.warm(idle(), false, request);
    assert.deepEqual(asked, ['a-ada']);
  });

  it('leaves alone a worker that has commands, a live session, no chat, or is previous', () => {
    const warmer = new CommandWarmer();
    const asked: string[] = [];
    const request = async (id: string) => { asked.push(id); };
    warmer.warm(idle({ commands: [{ name: 'review', description: '', hint: null }] }), false, request);
    warmer.warm(idle({ id: 'b', sessionLive: true }), false, request);
    warmer.warm(idle({ id: 'c', chatId: null }), false, request);
    warmer.warm(idle({ id: 'd', status: 'error' }), false, request);
    warmer.warm(idle({ id: 'e' }), true, request);
    assert.deepEqual(asked, []);
  });
});

describe('suggested next messages', () => {
  const offered = (over: Partial<Agent> = {}) =>
    suggestionsFor(worker({ pendingPermission: null, pendingQuestion: null, workPlan: null, suggestions: ['Hire a worker', 'Add to backlog'], ...over }));

  it('are offered under the reply of a worker at rest', () => {
    assert.deepEqual(offered(), ['Hire a worker', 'Add to backlog']);
    assert.deepEqual(offered({ status: 'review' }), ['Hire a worker', 'Add to backlog']);
  });

  it('give way to a turn running, a request, a question or a plan', () => {
    assert.deepEqual(offered({ status: 'working' }), []);
    assert.deepEqual(offered({ pendingPermission: {} as Agent['pendingPermission'] }), []);
    assert.deepEqual(offered({ pendingQuestion: { id: 'q-1' } as Agent['pendingQuestion'] }), []);
    assert.deepEqual(offered({ workPlan: 'Do it' }), []);
  });

  it('stay under a choices card read out of the reply, which nothing waits on', () => {
    assert.deepEqual(offered({ pendingQuestion: { id: 'text-question-1-abc' } as Agent['pendingQuestion'] }), ['Hire a worker', 'Add to backlog']);
  });

  it('are not offered in an earlier chat, or when the reply offered none', () => {
    assert.deepEqual(suggestionsFor(worker({ pendingPermission: null, pendingQuestion: null, suggestions: ['Hire a worker'] }), true), []);
    assert.deepEqual(suggestionsFor(worker({ pendingPermission: null, pendingQuestion: null })), []);
  });
});
