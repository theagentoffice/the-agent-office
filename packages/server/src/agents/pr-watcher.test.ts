import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
import { PR_FOOTER } from '../config.js';
import {
  DEFAULT_PR_WATCH_CONFIG,
  PrWatcher,
  hasPrFooter,
  parsePrUrl,
  describeProblem,
  isBot,
  reviewLessonNote,
  type GitHubApi,
  type PrEvent,
  type PrClosedEvent,
  type PrPollReport,
  type PrWatchConfig,
} from './pr-watcher.js';

const testConfig: PrWatchConfig = {
  enabled: true,
  pollSeconds: 1,
  triggers: {
    failedChecks: true,
    conflicts: true,
    reviewComments: true,
  },
};

describe('parsePrUrl', () => {
  it('parses a GitHub PR URL', () => {
    const result = parsePrUrl('https://github.com/acme/app/pull/123');
    assert.deepEqual(result, { repo: 'acme/app', number: 123 });
  });

  it('parses a PR URL with subdirectories in org name', () => {
    const result = parsePrUrl('https://github.com/my-org/my-repo/pull/42');
    assert.deepEqual(result, { repo: 'my-org/my-repo', number: 42 });
  });

  it('returns null for non-PR URLs', () => {
    assert.equal(parsePrUrl('https://github.com/acme/app/issues/123'), null);
    assert.equal(parsePrUrl('https://gitlab.com/acme/app/pull/123'), null);
    assert.equal(parsePrUrl('not a url'), null);
  });
});

describe('describeProblem', () => {
  it('describes a failed check', () => {
    const desc = describeProblem({
      kind: 'failed_check',
      checkName: 'CI / test',
      checkUrl: 'https://github.com/acme/app/runs/123',
      conclusion: 'failure',
    });
    assert.match(desc, /CI \/ test/);
    assert.match(desc, /failed/);
    assert.match(desc, /https:\/\/github\.com\/acme\/app\/runs\/123/);
  });

  it('describes merge conflicts', () => {
    const desc = describeProblem({
      kind: 'conflict',
      conflictingFiles: ['src/index.ts', 'package.json'],
    });
    assert.match(desc, /merge conflicts/);
    assert.match(desc, /src\/index\.ts/);
  });

  it('says there are new comments and asks for a review, without their bodies', () => {
    const desc = describeProblem({
      kind: 'review',
      authors: ['ari-home'],
      comments: 3,
      changesRequested: true,
      url: 'https://github.com/acme/app/pull/1/files',
      threads: [],
    });
    assert.equal(desc, 'ari-home left 3 review comments and requested changes. Please review them: https://github.com/acme/app/pull/1/files');
  });

  it('describes one comment, and changes requested alone', () => {
    const base = { kind: 'review' as const, url: 'https://github.com/acme/app/pull/1/files', threads: [] };
    assert.match(
      describeProblem({ ...base, authors: ['reviewer'], comments: 1, changesRequested: false }),
      /^reviewer left a review comment\. Please review it:/,
    );
    assert.match(
      describeProblem({ ...base, authors: ['lead', 'ada', 'bo'], comments: 0, changesRequested: true }),
      /^lead, ada and bo requested changes\. Please review it:/,
    );
  });
});

describe('review lessons', () => {
  it('tells bots from people', () => {
    assert.equal(isBot({ login: 'dependabot[bot]' }), true);
    assert.equal(isBot({ login: 'copilot', type: 'Bot' }), true);
    assert.equal(isBot({ login: 'lead', type: 'User' }), false);
    assert.equal(isBot({ login: 'worker-bot' }), false);
  });

  it('lists each thread once under how to save it, and says nothing without one', () => {
    assert.equal(reviewLessonNote([]), '');
    const note = reviewLessonNote([
      { reviewer: 'lead', url: 'https://github.com/acme/app/pull/1#discussion_r1' },
      { reviewer: 'lead', url: 'https://github.com/acme/app/pull/1#discussion_r1' },
      { reviewer: 'ada', url: 'https://github.com/acme/app/pull/1#pullrequestreview-2' },
    ]);
    assert.match(note, /`remember`.*`thread_url`/s);
    assert.equal(note.match(/discussion_r1/g)?.length, 1);
    assert.match(note, /- ada: https:\/\/github\.com\/acme\/app\/pull\/1#pullrequestreview-2$/);
  });
});

describe('PrWatcher', () => {
  function makeMockApi(responses: Record<string, unknown>): GitHubApi {
    return {
      fetch: async <T>(path: string): Promise<T | null> => {
        const response = responses[path];
        if (response === undefined) return null;
        return response as T;
      },
      patch: async () => {
        throw new Error('unexpected patch');
      },
    };
  }

  it('reads only the PR itself in merge-only mode: nothing while it is open, then its merge (issue #72)', async () => {
    const asked: string[] = [];
    let merged = false;
    const api: GitHubApi = {
      fetch: async <T>(path: string): Promise<T | null> => {
        asked.push(path);
        if (path !== '/repos/acme/app/pulls/1') return { check_runs: [] } as T;
        return { number: 1, state: merged ? 'closed' : 'open', merged, mergeable: false, head: { sha: 'abc123', ref: 'fix-bug' } } as T;
      },
      patch: async () => {
        throw new Error('unexpected patch');
      },
    };
    const watcher = new PrWatcher({ ...testConfig, mergeOnly: true }, api);
    const events: (PrEvent | PrClosedEvent)[] = [];
    watcher.onEvent((e) => events.push(e));
    watcher.watch('agent-1', 'Ada', 'https://github.com/acme/app/pull/1', 'fix-bug');
    const state = watcher['watching'].get('https://github.com/acme/app/pull/1')!;

    // Open, and conflicting: nothing is reported, and no checks, comments or reviews are read.
    assert.equal(await watcher.pollOne(state), null);
    assert.deepEqual(events, []);
    merged = true;
    assert.deepEqual(await watcher.pollOne(state), { kind: 'dropped', reason: 'closed' });
    assert.deepEqual(events, [{ agentId: 'agent-1', prUrl: 'https://github.com/acme/app/pull/1', merged: true }]);
    assert.deepEqual(asked, ['/repos/acme/app/pulls/1', '/repos/acme/app/pulls/1']);
  });

  it('emits an event for failed checks', async () => {
    const api = makeMockApi({
      '/repos/acme/app/pulls/1': {
        number: 1,
        state: 'open',
        merged: false,
        mergeable: true,
        head: { sha: 'abc123', ref: 'fix-bug' },
        user: { login: 'worker-bot' },
      },
      '/repos/acme/app/commits/abc123/check-runs?per_page=100': {
        check_runs: [
          {
            id: 100,
            name: 'CI / test',
            status: 'completed',
            conclusion: 'failure',
            html_url: 'https://github.com/acme/app/runs/100',
          },
        ],
      },
      '/repos/acme/app/pulls/1/comments?per_page=100&sort=created&direction=desc': [],
      '/repos/acme/app/pulls/1/reviews?per_page=100': [],
    });

    const watcher = new PrWatcher(testConfig, api);
    const events: (PrEvent | PrClosedEvent)[] = [];
    watcher.onEvent((e) => events.push(e));

    watcher.watch('agent-1', 'Ada', 'https://github.com/acme/app/pull/1', 'fix-bug');

    // Manually poll (don't start the timer)
    const state = watcher['watching'].get('https://github.com/acme/app/pull/1')!;
    await watcher.pollOne(state);

    assert.equal(events.length, 1);
    const event = events[0] as PrEvent;
    assert.equal(event.agentId, 'agent-1');
    assert.equal(event.problems[0]!.kind, 'failed_check');
    assert.equal((event.problems[0] as { checkName: string }).checkName, 'CI / test');
  });

  it("keeps watching a PR when GitHub can't be reached, and drops it only when it is gone", async () => {
    let down = true;
    const api: GitHubApi = {
      fetch: async () => {
        if (down) throw new Error('GitHub did not answer GET /repos/acme/app/pulls/1.');
        return null;
      },
      patch: async () => {
        throw new Error('unexpected patch');
      },
    };
    const watcher = new PrWatcher(testConfig, api);
    watcher.watch('agent-1', 'Ada', 'https://github.com/acme/app/pull/1', 'fix-bug');
    // The poll loop, as the timer runs it: an error is logged and the PR stays.
    watcher['running'] = true;
    const warn = console.warn;
    console.warn = () => undefined;
    try {
      await watcher['pollAll']();
    } finally {
      console.warn = warn;
      watcher.stop();
    }
    assert.deepEqual(watcher.watchedPrs, ['https://github.com/acme/app/pull/1']);

    down = false;
    await watcher.pollOne(watcher['watching'].get('https://github.com/acme/app/pull/1')!);
    assert.deepEqual(watcher.watchedPrs, []);
  });

  it('emits an event for merge conflicts', async () => {
    const api = makeMockApi({
      '/repos/acme/app/pulls/1': {
        number: 1,
        state: 'open',
        merged: false,
        mergeable: false, // Has conflicts
        head: { sha: 'abc123', ref: 'fix-bug' },
        user: { login: 'worker-bot' },
      },
      '/repos/acme/app/commits/abc123/check-runs?per_page=100': { check_runs: [] },
      '/repos/acme/app/pulls/1/comments?per_page=100&sort=created&direction=desc': [],
      '/repos/acme/app/pulls/1/reviews?per_page=100': [],
    });

    const watcher = new PrWatcher(testConfig, api);
    const events: (PrEvent | PrClosedEvent)[] = [];
    watcher.onEvent((e) => events.push(e));

    watcher.watch('agent-1', 'Ada', 'https://github.com/acme/app/pull/1', 'fix-bug');

    const state = watcher['watching'].get('https://github.com/acme/app/pull/1')!;
    await watcher.pollOne(state);

    assert.equal(events.length, 1);
    const event = events[0] as PrEvent;
    assert.equal(event.problems[0]!.kind, 'conflict');
  });

  it('reports a conflict again once a fixed one comes back', async () => {
    const pull = {
      number: 1,
      state: 'open',
      merged: false,
      mergeable: false as boolean | null,
      head: { sha: 'abc123', ref: 'fix-bug' },
      user: { login: 'worker-bot' },
    };
    const api = makeMockApi({
      '/repos/acme/app/pulls/1': pull,
      '/repos/acme/app/commits/abc123/check-runs?per_page=100': { check_runs: [] },
      '/repos/acme/app/pulls/1/comments?per_page=100&sort=created&direction=desc': [],
      '/repos/acme/app/pulls/1/reviews?per_page=100': [],
    });

    const watcher = new PrWatcher(testConfig, api);
    const events: (PrEvent | PrClosedEvent)[] = [];
    watcher.onEvent((e) => events.push(e));

    watcher.watch('agent-1', 'Ada', 'https://github.com/acme/app/pull/1', 'fix-bug');

    const state = watcher['watching'].get('https://github.com/acme/app/pull/1')!;
    await watcher.pollOne(state);
    pull.mergeable = null;
    await watcher.pollOne(state);
    pull.mergeable = false;
    await watcher.pollOne(state);
    assert.equal(events.length, 1);

    pull.mergeable = true;
    await watcher.pollOne(state);
    pull.mergeable = false;
    await watcher.pollOne(state);

    assert.equal(events.length, 2);
    assert.equal((events[1] as PrEvent).problems[0]!.kind, 'conflict');
  });

  it('emits an event for new review comments', async () => {
    const api = makeMockApi({
      '/repos/acme/app/pulls/1': {
        number: 1,
        state: 'open',
        merged: false,
        mergeable: true,
        head: { sha: 'abc123', ref: 'fix-bug' },
        user: { login: 'worker-bot' },
      },
      '/repos/acme/app/commits/abc123/check-runs?per_page=100': { check_runs: [] },
      '/repos/acme/app/pulls/1/comments?per_page=100&sort=created&direction=desc': [
        {
          id: 200,
          user: { login: 'reviewer' },
          body: 'Please add tests',
          html_url: 'https://github.com/acme/app/pull/1#comment-200',
        },
      ],
      '/repos/acme/app/pulls/1/reviews?per_page=100': [],
    });

    const watcher = new PrWatcher(testConfig, api);
    const events: (PrEvent | PrClosedEvent)[] = [];
    watcher.onEvent((e) => events.push(e));

    watcher.watch('agent-1', 'Ada', 'https://github.com/acme/app/pull/1', 'fix-bug');

    const state = watcher['watching'].get('https://github.com/acme/app/pull/1')!;
    await watcher.pollOne(state);

    assert.equal(events.length, 1);
    const event = events[0] as PrEvent;
    assert.deepEqual(event.problems, [{
      kind: 'review',
      authors: ['reviewer'],
      comments: 1,
      changesRequested: false,
      url: 'https://github.com/acme/app/pull/1/files',
      threads: [{ reviewer: 'reviewer', url: 'https://github.com/acme/app/pull/1#comment-200' }],
    }]);
  });

  it('emits an event for changes_requested reviews', async () => {
    const api = makeMockApi({
      '/repos/acme/app/pulls/1': {
        number: 1,
        state: 'open',
        merged: false,
        mergeable: true,
        head: { sha: 'abc123', ref: 'fix-bug' },
        user: { login: 'worker-bot' },
      },
      '/repos/acme/app/commits/abc123/check-runs?per_page=100': { check_runs: [] },
      '/repos/acme/app/pulls/1/comments?per_page=100&sort=created&direction=desc': [],
      '/repos/acme/app/pulls/1/reviews?per_page=100': [
        {
          id: 300,
          user: { login: 'lead' },
          body: 'More tests needed',
          state: 'CHANGES_REQUESTED',
          html_url: 'https://github.com/acme/app/pull/1#review-300',
        },
      ],
    });

    const watcher = new PrWatcher(testConfig, api);
    const events: (PrEvent | PrClosedEvent)[] = [];
    watcher.onEvent((e) => events.push(e));

    watcher.watch('agent-1', 'Ada', 'https://github.com/acme/app/pull/1', 'fix-bug');

    const state = watcher['watching'].get('https://github.com/acme/app/pull/1')!;
    await watcher.pollOne(state);

    assert.equal(events.length, 1);
    const event = events[0] as PrEvent;
    assert.deepEqual(event.problems, [{
      kind: 'review',
      authors: ['lead'],
      comments: 0,
      changesRequested: true,
      // A review's summary is on the PR's page, not its files.
      url: 'https://github.com/acme/app/pull/1',
      threads: [{ reviewer: 'lead', url: 'https://github.com/acme/app/pull/1#review-300' }],
    }]);
  });

  it("reports a person's review that says something, but not an empty one, a bot's or an approval", async () => {
    const watcher = new PrWatcher(testConfig, makeMockApi({
      '/repos/acme/app/pulls/1': {
        number: 1, state: 'open', merged: false, mergeable: true, head: { sha: 'abc123', ref: 'fix-bug' }, user: { login: 'worker-bot' },
      },
      '/repos/acme/app/commits/abc123/check-runs?per_page=100': { check_runs: [] },
      '/repos/acme/app/pulls/1/comments?per_page=100&sort=created&direction=desc': [],
      '/repos/acme/app/pulls/1/reviews?per_page=100': [
        { id: 400, user: { login: 'lead', type: 'User' }, body: 'Prefer early returns here', state: 'COMMENTED', html_url: 'https://github.com/acme/app/pull/1#pullrequestreview-400' },
        // What GitHub makes for a lone reply on the code.
        { id: 401, user: { login: 'lead', type: 'User' }, body: '', state: 'COMMENTED', html_url: 'https://github.com/acme/app/pull/1#pullrequestreview-401' },
        { id: 402, user: { login: 'Copilot', type: 'Bot' }, body: 'Copilot reviewed 2 out of 2 changed files', state: 'COMMENTED', html_url: 'https://github.com/acme/app/pull/1#pullrequestreview-402' },
        { id: 403, user: { login: 'ada', type: 'User' }, body: 'Looks good', state: 'APPROVED', html_url: 'https://github.com/acme/app/pull/1#pullrequestreview-403' },
      ],
    }));
    const events: (PrEvent | PrClosedEvent)[] = [];
    watcher.onEvent((e) => events.push(e));
    watcher.watch('agent-1', 'Ada', 'https://github.com/acme/app/pull/1', 'fix-bug');

    await watcher.pollOne(watcher['watching'].get('https://github.com/acme/app/pull/1')!);

    assert.deepEqual((events[0] as PrEvent).problems, [{
      kind: 'review',
      authors: ['lead'],
      comments: 1,
      changesRequested: false,
      url: 'https://github.com/acme/app/pull/1',
      threads: [{ reviewer: 'lead', url: 'https://github.com/acme/app/pull/1#pullrequestreview-400' }],
    }]);
  });

  it("reports people's comments on the conversation, the PR author's included, but not a bot's or a worker's", async () => {
    const responses: Record<string, unknown> = {
      '/repos/acme/app/pulls/1': {
        number: 1, state: 'open', merged: false, mergeable: true, head: { sha: 'abc123', ref: 'fix-bug' }, user: { login: 'worker-bot' },
      },
      '/repos/acme/app/commits/abc123/check-runs?per_page=100': { check_runs: [] },
      '/repos/acme/app/pulls/1/comments?per_page=100&sort=created&direction=desc': [],
      '/repos/acme/app/pulls/1/reviews?per_page=100': [],
      '/repos/acme/app/issues/1/comments?per_page=100': [
        { id: 500, user: { login: 'vercel[bot]', type: 'Bot' }, body: 'Preview deployed', html_url: 'https://github.com/acme/app/pull/1#issuecomment-500' },
        { id: 501, user: { login: 'ada', type: 'User' }, body: 'Please update the README too', html_url: 'https://github.com/acme/app/pull/1#issuecomment-501' },
        { id: 502, user: { login: 'worker-bot', type: 'User' }, body: 'Pushed the README change\n\n<!-- agent-office -->', html_url: 'https://github.com/acme/app/pull/1#issuecomment-502' },
      ],
    };
    const watcher = new PrWatcher(testConfig, makeMockApi(responses));
    const events: (PrEvent | PrClosedEvent)[] = [];
    watcher.onEvent((e) => events.push(e));
    watcher.watch('agent-1', 'Ada', 'https://github.com/acme/app/pull/1', 'fix-bug');
    const state = watcher['watching'].get('https://github.com/acme/app/pull/1')!;

    await watcher.pollOne(state);
    assert.deepEqual((events[0] as PrEvent).problems, [{
      kind: 'review',
      authors: ['ada'],
      comments: 1,
      changesRequested: false,
      url: 'https://github.com/acme/app/pull/1',
      threads: [{ reviewer: 'ada', url: 'https://github.com/acme/app/pull/1#issuecomment-501' }],
    }]);

    // The worker answering on the conversation, signed, is not feedback for it.
    const talk = responses['/repos/acme/app/issues/1/comments?per_page=100'] as unknown[];
    talk.push({ id: 503, user: { login: 'worker-bot', type: 'User' }, body: 'Done\n\n<!-- agent-office -->', html_url: 'https://github.com/acme/app/pull/1#issuecomment-503' });
    await watcher.pollOne(state);
    assert.equal(events.length, 1);

    // The same account without the mark is the user, whose workers post as them.
    talk.push({ id: 504, user: { login: 'worker-bot', type: 'User' }, body: 'We always use pnpm here', html_url: 'https://github.com/acme/app/pull/1#issuecomment-504' });
    await watcher.pollOne(state);
    assert.equal(events.length, 2);
    assert.deepEqual((events[1] as PrEvent).problems[0], {
      kind: 'review',
      authors: ['worker-bot'],
      comments: 1,
      changesRequested: false,
      url: 'https://github.com/acme/app/pull/1',
      threads: [{ reviewer: 'worker-bot', url: 'https://github.com/acme/app/pull/1#issuecomment-504' }],
    });
  });

  it('emits one event for many new comments and reviews, and one more only when something new arrives', async () => {
    const comment = (id: number, login: string) => ({
      id,
      user: { login },
      body: `Comment ${id}`,
      html_url: `https://github.com/acme/app/pull/1#comment-${id}`,
    });
    const responses: Record<string, unknown> = {
      '/repos/acme/app/pulls/1': {
        number: 1,
        state: 'open',
        merged: false,
        mergeable: true,
        head: { sha: 'abc123', ref: 'fix-bug' },
        user: { login: 'worker-bot' },
      },
      '/repos/acme/app/commits/abc123/check-runs?per_page=100': { check_runs: [] },
      '/repos/acme/app/pulls/1/comments?per_page=100&sort=created&direction=desc': [
        comment(203, 'ari-home'),
        comment(202, 'lead'),
        comment(201, 'ari-home'),
      ],
      '/repos/acme/app/pulls/1/reviews?per_page=100': [
        { id: 300, user: { login: 'lead' }, body: 'See comments', state: 'CHANGES_REQUESTED', html_url: '' },
        { id: 301, user: { login: 'ari-home' }, body: '', state: 'COMMENTED', html_url: '' },
      ],
    };
    const watcher = new PrWatcher(testConfig, makeMockApi(responses));
    const events: (PrEvent | PrClosedEvent)[] = [];
    watcher.onEvent((e) => events.push(e));
    watcher.watch('agent-1', 'Ada', 'https://github.com/acme/app/pull/1', 'fix-bug');
    const state = watcher['watching'].get('https://github.com/acme/app/pull/1')!;

    await watcher.pollOne(state);
    assert.equal(events.length, 1);
    assert.deepEqual((events[0] as PrEvent).problems, [{
      kind: 'review',
      authors: ['ari-home', 'lead'],
      comments: 3,
      changesRequested: true,
      url: 'https://github.com/acme/app/pull/1',
      threads: [{ reviewer: 'ari-home', url: 'https://github.com/acme/app/pull/1#comment-203' }, { reviewer: 'lead', url: 'https://github.com/acme/app/pull/1#comment-202' }, { reviewer: 'ari-home', url: 'https://github.com/acme/app/pull/1#comment-201' }],
    }]);

    // Nothing new: nothing emitted.
    await watcher.pollOne(state);
    assert.equal(events.length, 1);

    // One more comment: one more event, for that comment alone.
    responses['/repos/acme/app/pulls/1/comments?per_page=100&sort=created&direction=desc'] = [
      comment(204, 'worker-bot'),
      comment(203, 'ari-home'),
      comment(202, 'lead'),
      comment(201, 'ari-home'),
    ];
    await watcher.pollOne(state);
    assert.equal(events.length, 2);
    assert.deepEqual((events[1] as PrEvent).problems, [{
      kind: 'review',
      authors: ['worker-bot'],
      comments: 1,
      changesRequested: false,
      url: 'https://github.com/acme/app/pull/1/files',
      threads: [{ reviewer: 'worker-bot', url: 'https://github.com/acme/app/pull/1#comment-204' }],
    }]);
  });

  it("skips a worker's signed replies, and offers a person's comment but not a bot's for a review lesson", async () => {
    // Copilot comments, and the worker answers it, signed, as the account that opened the PR.
    const comments = [
      { id: 3, user: { login: 'lead', type: 'User' }, body: 'Keep this hook pure', html_url: 'https://github.com/acme/app/pull/1#discussion_r3' },
      { id: 2, in_reply_to_id: 1, user: { login: 'worker-bot', type: 'User' }, body: 'Added a test that runs the real hook\n\n<!-- agent-office -->', html_url: 'https://github.com/acme/app/pull/1#discussion_r2' },
      { id: 1, user: { login: 'Copilot', type: 'Bot' }, body: 'This only tests the mock', html_url: 'https://github.com/acme/app/pull/1#discussion_r1' },
    ];
    const watcher = new PrWatcher(testConfig, makeMockApi({
      '/repos/acme/app/pulls/1': {
        number: 1,
        state: 'open',
        merged: false,
        mergeable: true,
        head: { sha: 'abc123', ref: 'fix-bug' },
        user: { login: 'Worker-Bot' },
      },
      '/repos/acme/app/commits/abc123/check-runs?per_page=100': { check_runs: [] },
      '/repos/acme/app/pulls/1/comments?per_page=100&sort=created&direction=desc': comments,
      '/repos/acme/app/pulls/1/reviews?per_page=100': [],
    }));
    const events: (PrEvent | PrClosedEvent)[] = [];
    watcher.onEvent((e) => events.push(e));
    watcher.watch('agent-1', 'Ada', 'https://github.com/acme/app/pull/1', 'fix-bug');
    const state = watcher['watching'].get('https://github.com/acme/app/pull/1')!;

    await watcher.pollOne(state);
    assert.deepEqual((events[0] as PrEvent).problems, [{
      kind: 'review',
      authors: ['lead', 'Copilot'],
      comments: 2,
      changesRequested: false,
      url: 'https://github.com/acme/app/pull/1/files',
      threads: [{ reviewer: 'lead', url: 'https://github.com/acme/app/pull/1#discussion_r3' }],
    }]);

    // Its answer to the lead is not new feedback, so it costs no fix attempt.
    comments.unshift({ id: 4, in_reply_to_id: 3, user: { login: 'worker-bot', type: 'User' }, body: 'Made it pure\n\n<!-- agent-office -->', html_url: 'https://github.com/acme/app/pull/1#discussion_r4' });
    await watcher.pollOne(state);
    assert.equal(events.length, 1);

    // An unsigned reply from that account is the user answering in the thread, and is theirs to credit.
    comments.unshift({ id: 5, in_reply_to_id: 1, user: { login: 'worker-bot', type: 'User' }, body: 'No, keep the mock; we test hooks in e2e', html_url: 'https://github.com/acme/app/pull/1#discussion_r5' });
    await watcher.pollOne(state);
    assert.equal(events.length, 2);
    assert.deepEqual((events[1] as PrEvent).problems[0], {
      kind: 'review',
      authors: ['worker-bot'],
      comments: 1,
      changesRequested: false,
      url: 'https://github.com/acme/app/pull/1/files',
      threads: [{ reviewer: 'worker-bot', url: 'https://github.com/acme/app/pull/1#discussion_r5' }],
    });
  });

  it('picks a watch back up from what it saved, so a restart sends nothing twice, and writes only what changed', async () => {
    const prUrl = 'https://github.com/acme/app/pull/1';
    const comments = [{ id: 200, user: { login: 'lead' }, body: 'Rename this', html_url: `${prUrl}#discussion_r200` }];
    const api = makeMockApi({
      '/repos/acme/app/pulls/1': {
        number: 1, state: 'open', merged: false, mergeable: false, head: { sha: 'abc123', ref: 'fix-bug' }, user: { login: 'worker-bot' },
      },
      '/repos/acme/app/commits/abc123/check-runs?per_page=100': {
        check_runs: [{ id: 100, name: 'CI', status: 'completed', conclusion: 'failure', html_url: null }],
      },
      '/repos/acme/app/pulls/1/comments?per_page=100&sort=created&direction=desc': comments,
      '/repos/acme/app/pulls/1/reviews?per_page=100': [],
      '/repos/acme/app/issues/1/comments?per_page=100': [{ id: 500, user: { login: 'ada' }, body: 'And the docs', html_url: `${prUrl}#issuecomment-500` }],
    });
    const saved = new Map<string, string>();
    let writes = 0;
    const store = {
      load: (url: string) => saved.get(url) ?? null,
      save: (url: string, json: string) => {
        writes += 1;
        saved.set(url, json);
      },
      drop: (url: string) => saved.delete(url),
    };

    const before = new PrWatcher(testConfig, api, store);
    const heard: PrEvent[] = [];
    before.onEvent((e) => heard.push(e as PrEvent));
    before.watch('agent-1', 'Ada', prUrl, 'fix-bug');
    await before.pollOne(before['watching'].get(prUrl)!);
    assert.deepEqual(heard[0]!.problems.map((p) => p.kind), ['conflict', 'failed_check', 'review']);

    const after = new PrWatcher(testConfig, api, store);
    after.onEvent((e) => heard.push(e as PrEvent));
    after.watch('agent-1', 'Ada', prUrl, 'fix-bug');
    const written = writes;
    await after.pollOne(after['watching'].get(prUrl)!);
    assert.equal(heard.length, 1);
    assert.equal(writes, written);

    comments.unshift({ id: 201, user: { login: 'lead' }, body: 'And this', html_url: `${prUrl}#discussion_r201` });
    await after.pollOne(after['watching'].get(prUrl)!);
    assert.equal(heard.length, 2);
    assert.equal(writes, written + 1);
    assert.deepEqual(heard[1]!.problems, [{
      kind: 'review', authors: ['lead'], comments: 1, changesRequested: false, url: `${prUrl}/files`,
      threads: [{ reviewer: 'lead', url: `${prUrl}#discussion_r201` }],
    }]);
  });

  it('saves which worker a watch is for, so a restart gives it back to that worker', () => {
    const saved = new Map<string, string>([['https://github.com/acme/app/pull/2', '{"fixAttempts":1}']]);
    const watcher = new PrWatcher(testConfig, makeMockApi({}), { load: (url) => saved.get(url) ?? null, save: (url, json) => saved.set(url, json), drop: (url) => saved.delete(url) });
    watcher.watch('agent-1', 'Ada', 'https://github.com/acme/app/pull/1', 'fix-bug');
    watcher['save'](watcher['watching'].get('https://github.com/acme/app/pull/1')!);

    assert.equal(JSON.parse(saved.get('https://github.com/acme/app/pull/1')!).agentId, 'agent-1');
    assert.equal(watcher.savedOwner('https://github.com/acme/app/pull/1'), 'agent-1');
    // A watch saved before it named its worker, and a PR never watched.
    assert.equal(watcher.savedOwner('https://github.com/acme/app/pull/2'), null);
    assert.equal(watcher.savedOwner('https://github.com/acme/app/pull/3'), null);
  });

  it("forgets a saved watch once the PR is closed or isn't the worker's, and keeps it when unwatched", async () => {
    const pr = (n: number, state: string, ref: string) => ({ number: n, state, merged: false, mergeable: true, head: { sha: 'abc', ref }, user: { login: 'worker-bot' } });
    const api = makeMockApi({
      '/repos/acme/app/pulls/1': pr(1, 'closed', 'fix-bug'),
      '/repos/acme/app/pulls/2': pr(2, 'open', 'someone-else'),
      '/repos/acme/app/pulls/3': pr(3, 'open', 'fix-bug'),
    });
    const saved = new Map<string, string>();
    const watcher = new PrWatcher(testConfig, api, { load: (url) => saved.get(url) ?? null, save: (url, json) => saved.set(url, json), drop: (url) => saved.delete(url) });
    for (const n of [1, 2, 3]) {
      const prUrl = `https://github.com/acme/app/pull/${n}`;
      watcher.watch('agent-1', 'Ada', prUrl, 'fix-bug');
      watcher['save'](watcher['watching'].get(prUrl)!);
    }
    assert.equal(saved.size, 3);

    for (const n of [1, 2, 3]) await watcher.pollOne(watcher['watching'].get(`https://github.com/acme/app/pull/${n}`)!);
    assert.deepEqual([...saved.keys()], ['https://github.com/acme/app/pull/3']);

    // Turning watching off keeps what was reported, so turning it on again repeats nothing.
    watcher.unwatch('https://github.com/acme/app/pull/3', 'agent-1');
    assert.deepEqual(watcher.watchedPrs, []);
    assert.deepEqual([...saved.keys()], ['https://github.com/acme/app/pull/3']);
  });

  it('debounces: same check run is not reported twice', async () => {
    const api = makeMockApi({
      '/repos/acme/app/pulls/1': {
        number: 1,
        state: 'open',
        merged: false,
        mergeable: true,
        head: { sha: 'abc123', ref: 'fix-bug' },
        user: { login: 'worker-bot' },
      },
      '/repos/acme/app/commits/abc123/check-runs?per_page=100': {
        check_runs: [
          { id: 100, name: 'CI', status: 'completed', conclusion: 'failure', html_url: null },
        ],
      },
      '/repos/acme/app/pulls/1/comments?per_page=100&sort=created&direction=desc': [],
      '/repos/acme/app/pulls/1/reviews?per_page=100': [],
    });

    const watcher = new PrWatcher(testConfig, api);
    const events: (PrEvent | PrClosedEvent)[] = [];
    watcher.onEvent((e) => events.push(e));

    watcher.watch('agent-1', 'Ada', 'https://github.com/acme/app/pull/1', 'fix-bug');

    const state = watcher['watching'].get('https://github.com/acme/app/pull/1')!;
    await watcher.pollOne(state);
    await watcher.pollOne(state);

    // Only one event despite two polls
    assert.equal(events.length, 1);
  });

  it("reports a thread the PR author starts, and offers it for a review lesson, since that account may be the user's", async () => {
    const api = makeMockApi({
      '/repos/acme/app/pulls/1': {
        number: 1,
        state: 'open',
        merged: false,
        mergeable: true,
        head: { sha: 'abc123', ref: 'fix-bug' },
        user: { login: 'worker-bot' },
      },
      '/repos/acme/app/commits/abc123/check-runs?per_page=100': { check_runs: [] },
      '/repos/acme/app/pulls/1/comments?per_page=100&sort=created&direction=desc': [
        {
          id: 200,
          user: { login: 'worker-bot' }, // Same as PR author
          body: 'Please reword this',
          html_url: 'https://github.com/acme/app/pull/1#comment-200',
        },
      ],
      '/repos/acme/app/pulls/1/reviews?per_page=100': [],
    });

    const watcher = new PrWatcher(testConfig, api);
    const events: (PrEvent | PrClosedEvent)[] = [];
    watcher.onEvent((e) => events.push(e));

    watcher.watch('agent-1', 'Ada', 'https://github.com/acme/app/pull/1', 'fix-bug');

    const state = watcher['watching'].get('https://github.com/acme/app/pull/1')!;
    await watcher.pollOne(state);

    assert.equal(events.length, 1);
    const event = events[0] as PrEvent;
    assert.equal(event.problems[0]!.kind, 'review');
    assert.deepEqual((event.problems[0] as { authors: string[] }).authors, ['worker-bot']);
    assert.deepEqual((event.problems[0] as { threads: unknown[] }).threads, [{ reviewer: 'worker-bot', url: 'https://github.com/acme/app/pull/1#comment-200' }]);
  });

  it('reports changes requested by the PR author', async () => {
    const api = makeMockApi({
      '/repos/acme/app/pulls/1': {
        number: 1,
        state: 'open',
        merged: false,
        mergeable: true,
        head: { sha: 'abc123', ref: 'fix-bug' },
        user: { login: 'worker-bot' },
      },
      '/repos/acme/app/commits/abc123/check-runs?per_page=100': { check_runs: [] },
      '/repos/acme/app/pulls/1/comments?per_page=100&sort=created&direction=desc': [],
      '/repos/acme/app/pulls/1/reviews?per_page=100': [
        {
          id: 300,
          user: { login: 'worker-bot' }, // Same as PR author
          body: 'Needs another pass',
          state: 'CHANGES_REQUESTED',
          html_url: 'https://github.com/acme/app/pull/1#review-300',
        },
      ],
    });

    const watcher = new PrWatcher(testConfig, api);
    const events: (PrEvent | PrClosedEvent)[] = [];
    watcher.onEvent((e) => events.push(e));

    watcher.watch('agent-1', 'Ada', 'https://github.com/acme/app/pull/1', 'fix-bug');

    const state = watcher['watching'].get('https://github.com/acme/app/pull/1')!;
    await watcher.pollOne(state);

    assert.equal(events.length, 1);
    assert.deepEqual((events[0] as PrEvent).problems, [{
      kind: 'review',
      authors: ['worker-bot'],
      comments: 0,
      changesRequested: true,
      url: 'https://github.com/acme/app/pull/1',
      threads: [{ reviewer: 'worker-bot', url: 'https://github.com/acme/app/pull/1#review-300' }],
    }]);
  });

  it('keeps sending new conflicts and review comments, with no cap on how many times', async () => {
    const prUrl = 'https://github.com/acme/app/pull/1';
    const pull = { number: 1, state: 'open', merged: false, mergeable: false as boolean, head: { sha: 'abc', ref: 'fix-bug' }, user: { login: 'worker-bot' } };
    const comments: Array<{ id: number; user: { login: string }; body: string; html_url: string }> = [];
    const api = makeMockApi({
      '/repos/acme/app/pulls/1': pull,
      '/repos/acme/app/commits/abc/check-runs?per_page=100': { check_runs: [] },
      '/repos/acme/app/pulls/1/comments?per_page=100&sort=created&direction=desc': comments,
      '/repos/acme/app/pulls/1/reviews?per_page=100': [],
    });
    const saved = new Map<string, string>([[prUrl, JSON.stringify({ agentId: 'agent-1', fixAttempts: 9 })]]);
    const watcher = new PrWatcher(testConfig, api, { load: (url) => saved.get(url) ?? null, save: (url, json) => saved.set(url, json), drop: (url) => saved.delete(url) });
    const events: PrEvent[] = [];
    watcher.onEvent((e) => events.push(e as PrEvent));
    watcher.watch('agent-1', 'Ada', prUrl, 'fix-bug');
    const state = watcher['watching'].get(prUrl)!;

    for (let round = 0; round < 5; round++) {
      pull.mergeable = false;
      comments.unshift({ id: 200 + round, user: { login: 'bo' }, body: 'Again', html_url: `${prUrl}#discussion_r${200 + round}` });
      await watcher.pollOne(state);
      pull.mergeable = true;
      await watcher.pollOne(state);
    }

    assert.equal(events.length, 5);
    for (const event of events) assert.deepEqual(event.problems.map((p) => p.kind), ['conflict', 'review']);
    assert.equal(JSON.parse(saved.get(prUrl)!).fixAttempts, undefined);
  });

  it('sends what a watch saved before this held back past the old cap, once', async () => {
    const prUrl = 'https://github.com/acme/app/pull/1';
    const api = makeMockApi({
      '/repos/acme/app/pulls/1': { number: 1, state: 'open', merged: false, mergeable: false, head: { sha: 'abc', ref: 'fix-bug' }, user: { login: 'worker-bot' } },
      '/repos/acme/app/commits/abc/check-runs?per_page=100': { check_runs: [] },
      '/repos/acme/app/pulls/1/comments?per_page=100&sort=created&direction=desc': [{ id: 200, user: { login: 'bo' }, body: 'Rename this', html_url: `${prUrl}#discussion_r200` }],
      '/repos/acme/app/pulls/1/reviews?per_page=100': [],
    });
    const review = { kind: 'review', authors: ['bo'], comments: 1, changesRequested: false, url: `${prUrl}/files`, threads: [{ reviewer: 'bo', url: `${prUrl}#discussion_r200` }] };
    const saved = new Map<string, string>([[prUrl, JSON.stringify({
      agentId: 'agent-1', seenCommentIds: [200], reportedConflict: true, fixAttempts: 3,
      heldBack: [{ kind: 'conflict', conflictingFiles: [] }, review],
    })]]);
    const watcher = new PrWatcher(testConfig, api, { load: (url) => saved.get(url) ?? null, save: (url, json) => saved.set(url, json), drop: (url) => saved.delete(url) });
    const events: PrEvent[] = [];
    watcher.onEvent((e) => events.push(e as PrEvent));
    watcher.watch('agent-1', 'Ada', prUrl, 'fix-bug');
    const state = watcher['watching'].get(prUrl)!;

    await watcher.pollOne(state);
    await watcher.pollOne(state);

    assert.equal(events.length, 1);
    assert.deepEqual(events[0]!.problems, [{ kind: 'conflict', conflictingFiles: [] }, review]);
    assert.equal(JSON.parse(saved.get(prUrl)!).heldBack, undefined);
  });

  describe('failed checks it skips', () => {
    const prUrl = 'https://github.com/acme/app/pull/1';
    const setup = (base: Array<{ name: string; conclusion: string }>) => {
      const pull = { number: 1, state: 'open', merged: false, mergeable: true as boolean, head: { sha: 'h1', ref: 'fix-bug' }, base: { ref: 'main' }, user: { login: 'worker-bot' } };
      const responses: Record<string, unknown> = {
        '/repos/acme/app/pulls/1': pull,
        '/repos/acme/app/commits/main/check-runs?per_page=100': { check_runs: base.map((r, i) => ({ id: 900 + i, status: 'completed', html_url: null, ...r })) },
        '/repos/acme/app/pulls/1/comments?per_page=100&sort=created&direction=desc': [],
        '/repos/acme/app/pulls/1/reviews?per_page=100': [],
      };
      const fetched: string[] = [];
      const failing = new Set<string>();
      const api = makeMockApi(responses);
      const fetch = api.fetch.bind(api);
      api.fetch = async <T>(path: string) => {
        fetched.push(path);
        if (failing.delete(path)) throw new Error('GitHub 503');
        return fetch<T>(path);
      };
      const watcher = new PrWatcher(testConfig, api);
      const events: PrEvent[] = [];
      watcher.onEvent((e) => events.push(e as PrEvent));
      watcher.watch('agent-1', 'Ada', prUrl, 'fix-bug');
      const state = watcher['watching'].get(prUrl)!;
      const push = async (sha: string, runs: Array<{ id: number; name: string; conclusion: string }>) => {
        pull.head.sha = sha;
        responses[`/repos/acme/app/commits/${sha}/check-runs?per_page=100`] = { check_runs: runs.map((r) => ({ status: 'completed', html_url: null, ...r })) };
        return watcher.pollOne(state);
      };
      const sent = () => events.flatMap((e) => e.problems.map((p) => (p.kind === 'failed_check' ? p.checkName : p.kind)));
      return { push, sent, fetched, failing, pull };
    };

    it('skips a check that fails on the base branch too, and sends the rest', async () => {
      const s = setup([{ name: 'e2e', conclusion: 'failure' }, { name: 'lint', conclusion: 'success' }]);
      await s.push('h1', [{ id: 1, name: 'e2e', conclusion: 'failure' }, { id: 2, name: 'lint', conclusion: 'failure' }]);
      assert.deepEqual(s.sent(), ['lint']);
    });

    it('sends a failed check and a conflict once the base branch can be read again, after a read that failed', async () => {
      const s = setup([]);
      s.pull.mergeable = false;
      s.failing.add('/repos/acme/app/commits/main/check-runs?per_page=100');
      await assert.rejects(s.push('h1', [{ id: 1, name: 'lint', conclusion: 'failure' }]), /503/);
      assert.deepEqual(s.sent(), []);
      await s.push('h1', [{ id: 1, name: 'lint', conclusion: 'failure' }]);
      await s.push('h1', [{ id: 1, name: 'lint', conclusion: 'failure' }]);
      assert.deepEqual(s.sent(), ['conflict', 'lint']);
    });

    it("doesn't read the base branch when nothing new failed", async () => {
      const s = setup([]);
      await s.push('h1', [{ id: 1, name: 'lint', conclusion: 'success' }]);
      assert.equal(s.fetched.some((p) => p.includes('/commits/main/')), false);
    });

    it('skips a check that fails again after it was sent, until it passes', async () => {
      const s = setup([]);
      await s.push('h1', [{ id: 1, name: 'lint', conclusion: 'failure' }]);
      await s.push('h2', [{ id: 2, name: 'lint', conclusion: 'failure' }]);
      assert.deepEqual(s.sent(), ['lint']);

      await s.push('h3', [{ id: 3, name: 'lint', conclusion: 'success' }]);
      await s.push('h4', [{ id: 4, name: 'lint', conclusion: 'cancelled' }]);
      assert.deepEqual(s.sent(), ['lint', 'lint']);
    });
  });

  it('sends a conflict, failed checks and review comments from one poll as one event', async () => {
    const api = makeMockApi({
      '/repos/acme/app/pulls/1': {
        number: 1,
        state: 'open',
        merged: false,
        mergeable: false,
        head: { sha: 'abc123', ref: 'fix-bug' },
        user: { login: 'worker-bot' },
      },
      '/repos/acme/app/commits/abc123/check-runs?per_page=100': {
        check_runs: [
          { id: 100, name: 'CI / test', status: 'completed', conclusion: 'failure', html_url: null },
          { id: 101, name: 'CI / lint', status: 'completed', conclusion: 'timed_out', html_url: null },
        ],
      },
      '/repos/acme/app/pulls/1/comments?per_page=100&sort=created&direction=desc': [
        { id: 200, user: { login: 'reviewer' }, body: 'Fix this', html_url: '' },
      ],
      '/repos/acme/app/pulls/1/reviews?per_page=100': [],
    });

    const watcher = new PrWatcher(testConfig, api);
    const events: (PrEvent | PrClosedEvent)[] = [];
    watcher.onEvent((e) => events.push(e));
    watcher.watch('agent-1', 'Ada', 'https://github.com/acme/app/pull/1', 'fix-bug');
    await watcher.pollOne(watcher['watching'].get('https://github.com/acme/app/pull/1')!);

    assert.equal(events.length, 1);
    const event = events[0] as PrEvent;
    assert.deepEqual(event.problems.map((p) => p.kind), ['conflict', 'failed_check', 'failed_check', 'review']);
  });

  it('emits a closed event when PR is merged', async () => {
    const api = makeMockApi({
      '/repos/acme/app/pulls/1': {
        number: 1,
        state: 'closed',
        merged: true,
        head: { sha: 'abc123', ref: 'fix-bug' },
      },
    });

    const watcher = new PrWatcher(testConfig, api);
    const events: (PrEvent | PrClosedEvent)[] = [];
    watcher.onEvent((e) => events.push(e));

    watcher.watch('agent-1', 'Ada', 'https://github.com/acme/app/pull/1', 'fix-bug');

    const state = watcher['watching'].get('https://github.com/acme/app/pull/1')!;
    await watcher.pollOne(state);

    assert.equal(events.length, 1);
    const event = events[0] as PrClosedEvent;
    assert.equal('merged' in event, true);
    assert.equal(event.merged, true);

    // PR should be unwatched
    assert.equal(watcher['watching'].has('https://github.com/acme/app/pull/1'), false);
  });

  it("drops a PR whose head branch is not the worker's, or a worker without a branch, without a word", async () => {
    const prUrl = 'https://github.com/acme/app/pull/1';
    const api = makeMockApi({
      '/repos/acme/app/pulls/1': {
        number: 1,
        state: 'open',
        merged: false,
        mergeable: false,
        head: { sha: 'abc123', ref: 'toms-branch' },
        user: { login: 'ari-home' },
      },
      '/repos/acme/app/commits/abc123/check-runs?per_page=100': {
        check_runs: [{ id: 100, name: 'CI', status: 'completed', conclusion: 'failure', html_url: null }],
      },
      '/repos/acme/app/pulls/1/comments?per_page=100&sort=created&direction=desc': [
        { id: 200, user: { login: 'reviewer' }, body: 'Fix this', html_url: `${prUrl}#comment-200` },
      ],
      '/repos/acme/app/pulls/1/reviews?per_page=100': [],
    });

    for (const branch of ['fix-bug', null]) {
      const watcher = new PrWatcher(testConfig, api);
      const events: (PrEvent | PrClosedEvent)[] = [];
      watcher.onEvent((e) => events.push(e));
      watcher.watch('agent-1', 'Ada', prUrl, branch);
      await watcher.pollOne(watcher['watching'].get(prUrl)!);
      assert.deepEqual(events, []);
      assert.deepEqual(watcher.watchedPrs, []);
    }

    // The same PR on the worker's own branch is still followed.
    const watcher = new PrWatcher(testConfig, api);
    const events: (PrEvent | PrClosedEvent)[] = [];
    watcher.onEvent((e) => events.push(e));
    watcher.watch('agent-1', 'Ada', prUrl, 'toms-branch');
    await watcher.pollOne(watcher['watching'].get(prUrl)!);
    assert.equal(events.length, 1);
    assert.equal((events[0] as PrEvent).problems.length, 3);
    assert.deepEqual(watcher.watchedPrs, [prUrl]);
  });

  it('polls every 2 minutes by default', () => {
    assert.equal(DEFAULT_PR_WATCH_CONFIG.pollSeconds, 120);
  });

  it('reports each poll starting and how it ended: nothing new, problems, an error, or the PR dropped', async () => {
    const open = (n: number, ref = 'fix-bug') => ({ number: n, state: 'open', merged: false, mergeable: n !== 2, head: { sha: 'abc', ref }, user: { login: 'worker-bot' } });
    const api = makeMockApi({
      '/repos/acme/app/pulls/1': open(1),
      '/repos/acme/app/pulls/2': open(2),
      '/repos/acme/app/pulls/4': open(4, 'someone-else'),
    });
    const fetch = api.fetch;
    api.fetch = async <T>(path: string) => {
      if (path === '/repos/acme/app/pulls/3') throw new Error('502 Bad Gateway');
      return fetch<T>(path);
    };
    const watcher = new PrWatcher(testConfig, api);
    const reports: PrPollReport[] = [];
    watcher.onPoll((r) => reports.push(r));
    for (const n of [1, 2, 3, 4]) watcher.watch('agent-1', 'Ada', `https://github.com/acme/app/pull/${n}`, 'fix-bug');

    watcher['running'] = true;
    const warn = console.warn;
    console.warn = () => undefined;
    try {
      await watcher['pollAll']();
    } finally {
      console.warn = warn;
      watcher.stop();
    }

    const ends = reports.map((r) => (r.phase === 'start' ? `start ${r.prUrl.slice(-1)}` : `${r.result.kind} ${r.prUrl.slice(-1)}`));
    assert.deepEqual(ends, ['start 1', 'clear 1', 'start 2', 'found 2', 'start 3', 'error 3', 'start 4', 'dropped 4']);
    const found = reports.find((r) => r.phase === 'end' && r.result.kind === 'found');
    assert.deepEqual(found?.phase === 'end' && found.result.kind === 'found' && found.result.problems.map((p) => p.kind), ['conflict']);
    assert.deepEqual(watcher.watchedPrs, ['https://github.com/acme/app/pull/1', 'https://github.com/acme/app/pull/2', 'https://github.com/acme/app/pull/3']);
  });

  it('drops a check that was unwatched while it waited on GitHub: nothing sent, nothing marked seen', async () => {
    const prUrl = 'https://github.com/acme/app/pull/1';
    const comment = { id: 7, user: { login: 'reviewer' }, body: 'Rename this', html_url: `${prUrl}#discussion_r7` };
    let release!: () => void;
    const held = new Promise<void>((r) => { release = r; });
    let hold = true;
    const api: GitHubApi = {
      fetch: async <T>(path: string): Promise<T | null> => {
        if (path === '/repos/acme/app/pulls/1') return { number: 1, state: 'open', merged: false, mergeable: true, head: { sha: 'abc', ref: 'fix-bug' }, user: { login: 'worker-bot' } } as T;
        if (path.startsWith('/repos/acme/app/pulls/1/comments')) {
          if (hold) await held;
          return [comment] as T;
        }
        if (path.includes('/check-runs')) return { check_runs: [] } as T;
        return [] as T;
      },
      patch: async () => ({}) as never,
    };
    const saved = new Map<string, string>();
    const watcher = new PrWatcher(testConfig, api, { load: (url) => saved.get(url) ?? null, save: (url, json) => saved.set(url, json), drop: (url) => saved.delete(url) });
    const events: (PrEvent | PrClosedEvent)[] = [];
    const reports: PrPollReport[] = [];
    watcher.onEvent((e) => events.push(e));
    watcher.onPoll((r) => reports.push(r));
    watcher.start();
    try {
      watcher.watch('agent-1', 'Ada', prUrl, 'fix-bug');
      watcher.checkNow(prUrl);
      await new Promise((r) => setImmediate(r));
      // Turned off while the comments are on their way, and back on.
      watcher.unwatch(prUrl, 'agent-1');
      release();
      await new Promise((r) => setImmediate(r));
      assert.equal(events.length, 0);
      assert.equal(saved.size, 0);
      assert.deepEqual(reports.map((r) => r.phase), ['start']);

      hold = false;
      watcher.watch('agent-1', 'Ada', prUrl, 'fix-bug');
      watcher.checkNow(prUrl);
      await new Promise((r) => setImmediate(r));
      assert.equal(events.length, 1);
      assert.equal((events[0] as PrEvent).problems[0]!.kind, 'review');
    } finally {
      watcher.stop();
    }
  });

  it('keeps one watch per PR: a second worker gets none, and is told so', () => {
    const watcher = new PrWatcher(testConfig, makeMockApi({}));
    const prUrl = 'https://github.com/acme/app/pull/1';
    assert.equal(watcher.watch('agent-1', 'Ada', prUrl, 'fix-bug'), true);
    assert.equal(watcher.watch('agent-1', 'Ada', prUrl, 'fix-bug'), true);
    assert.equal(watcher.watch('agent-2', 'Bo', prUrl, 'fix-bug'), false);
    assert.equal(watcher.watcherOf(prUrl), 'agent-1');
    assert.equal(watcher.watch('agent-2', 'Bo', 'https://github.com/acme/app/issues/1', 'fix-bug'), false);
  });

  it('checks a PR at once when asked, once at a time, and not while stopped', async () => {
    let calls = 0;
    const api: GitHubApi = {
      fetch: async () => {
        calls += 1;
        return null;
      },
      patch: async () => ({}) as never,
    };
    const watcher = new PrWatcher(testConfig, api);
    const prUrl = 'https://github.com/acme/app/pull/1';
    watcher.watch('agent-1', 'Ada', prUrl, 'fix-bug');
    watcher.checkNow(prUrl);
    assert.equal(calls, 0);

    watcher.start();
    try {
      watcher.checkNow(prUrl);
      watcher.checkNow(prUrl);
      await new Promise((r) => setImmediate(r));
      assert.equal(calls, 1);
    } finally {
      watcher.stop();
    }
  });

  it('does not keep the process alive while it waits to poll', () => {
    const watcher = new PrWatcher(testConfig, makeMockApi({}));
    watcher.start();
    try {
      const timer = watcher['timer'];
      assert.ok(timer);
      assert.equal(timer.hasRef(), false);
    } finally {
      watcher.stop();
    }
  });

  it('respects trigger settings', async () => {
    const api = makeMockApi({
      '/repos/acme/app/pulls/1': {
        number: 1,
        state: 'open',
        merged: false,
        mergeable: false, // Has conflicts
        head: { sha: 'abc123', ref: 'fix-bug' },
        user: { login: 'worker-bot' },
      },
      '/repos/acme/app/commits/abc123/check-runs?per_page=100': {
        check_runs: [
          { id: 100, name: 'CI', status: 'completed', conclusion: 'failure', html_url: null },
        ],
      },
      '/repos/acme/app/pulls/1/comments?per_page=100&sort=created&direction=desc': [
        {
          id: 200,
          user: { login: 'reviewer' },
          body: 'Fix this',
          html_url: 'https://github.com/acme/app/pull/1#comment-200',
        },
      ],
      '/repos/acme/app/pulls/1/reviews?per_page=100': [],
    });

    // Disable all triggers
    const config: PrWatchConfig = {
      ...testConfig,
      triggers: {
        failedChecks: false,
        conflicts: false,
        reviewComments: false,
      },
    };

    const watcher = new PrWatcher(config, api);
    const events: (PrEvent | PrClosedEvent)[] = [];
    watcher.onEvent((e) => events.push(e));

    watcher.watch('agent-1', 'Ada', 'https://github.com/acme/app/pull/1', 'fix-bug');

    const state = watcher['watching'].get('https://github.com/acme/app/pull/1')!;
    const result = await watcher.pollOne(state);

    // No events because all triggers are disabled
    assert.equal(events.length, 0);
    // The merge readiness is still read: the triggers decide what the worker hears, not what the office knows.
    assert.equal(result?.kind, 'clear');
    assert.deepEqual(result?.kind === 'clear' && result.ready, { sha: 'abc123', checks: 'failed', mergeable: false, base: '', changesRequested: false, openComments: 1 });
  });

  describe('merge readiness', () => {
    const prUrl = 'https://github.com/acme/app/pull/1';
    const open = { number: 1, state: 'open', merged: false, mergeable: true, head: { sha: 'abc123', ref: 'fix-bug' }, base: { ref: 'main' }, user: { login: 'worker-bot' } };

    /** A watcher on the PR, with its check runs, code comments and reviews as given, and everything else empty. */
    function watched(opts: { runs?: unknown[]; comments?: unknown[]; reviews?: unknown[]; put?: GitHubApi['put'] } = {}) {
      const api = makeMockApi({
        '/repos/acme/app/pulls/1': open,
        '/repos/acme/app/commits/abc123/check-runs?per_page=100': { check_runs: opts.runs ?? [] },
        '/repos/acme/app/pulls/1/comments?per_page=100&sort=created&direction=desc': opts.comments ?? [],
        '/repos/acme/app/pulls/1/reviews?per_page=100': opts.reviews ?? [],
      });
      if (opts.put) api.put = opts.put;
      const watcher = new PrWatcher(testConfig, api);
      watcher.watch('agent-1', 'Ada', prUrl, 'fix-bug');
      const state = watcher['watching'].get(prUrl)!;
      /** The readiness of a clear poll. What a first poll reports as a problem is seen by the second, which is then clear. */
      const ready = async () => {
        let result = await watcher.pollOne(state);
        if (result?.kind === 'found') result = await watcher.pollOne(state);
        assert.equal(result?.kind, 'clear');
        return result!.kind === 'clear' ? result.ready : undefined!;
      };
      return { watcher, ready };
    }

    const run = (id: number, status: string, conclusion: string | null) => ({ id, name: `check ${id}`, status, conclusion, html_url: null });

    it('says the checks are green only once every run has finished and passed, pending while one runs or needs action, and none without any', async () => {
      assert.equal((await watched({ runs: [run(1, 'completed', 'success'), run(2, 'completed', 'neutral'), run(3, 'completed', 'skipped')] }).ready()).checks, 'green');
      assert.equal((await watched({ runs: [run(1, 'completed', 'success'), run(2, 'in_progress', null)] }).ready()).checks, 'pending');
      assert.equal((await watched({ runs: [run(1, 'completed', 'success'), run(2, 'completed', 'action_required')] }).ready()).checks, 'pending');
      assert.equal((await watched().ready()).checks, 'none');
    });

    it('says the checks failed, a failure outweighing a run still going, and keeps saying so after the failure was reported', async () => {
      const { watcher, ready } = watched({ runs: [run(1, 'completed', 'failure'), run(2, 'in_progress', null)] });
      const events: (PrEvent | PrClosedEvent)[] = [];
      watcher.onEvent((e) => events.push(e));
      assert.equal((await ready()).checks, 'failed');
      assert.equal(events.length, 1, 'the failure was reported to the worker once, on the first poll');
      assert.equal((await watched({ runs: [run(1, 'completed', 'timed_out')] }).ready()).checks, 'failed');
      assert.equal((await watched({ runs: [run(1, 'completed', 'cancelled')] }).ready()).checks, 'failed');
    });

    it("takes Changes requested from a person's latest stance, not from a bot's or a worker's signed review, and lets that person's approval lift it", async () => {
      const review = (id: number, login: string, state: string, at: string, extra: Record<string, unknown> = {}) => ({ id, user: { login, type: 'User' }, body: 'See comments', state, html_url: `${prUrl}#review-${id}`, submitted_at: at, ...extra });
      const reviews = [review(1, 'lead', 'CHANGES_REQUESTED', '2026-11-01T10:00:00Z')];
      assert.equal((await watched({ reviews }).ready()).changesRequested, true);
      // A comment from the lead in between is not a change of mind, as on GitHub.
      reviews.push(review(2, 'lead', 'COMMENTED', '2026-11-01T11:00:00Z'));
      assert.equal((await watched({ reviews }).ready()).changesRequested, true);
      // Someone else's approval does not speak for the lead.
      reviews.push(review(3, 'ada', 'APPROVED', '2026-11-01T12:00:00Z'));
      assert.equal((await watched({ reviews }).ready()).changesRequested, true);
      reviews.push(review(4, 'lead', 'APPROVED', '2026-11-01T13:00:00Z'));
      assert.equal((await watched({ reviews }).ready()).changesRequested, false);

      const bot = review(5, 'Copilot', 'CHANGES_REQUESTED', '2026-11-01T14:00:00Z', { user: { login: 'Copilot', type: 'Bot' } });
      assert.equal((await watched({ reviews: [bot] }).ready()).changesRequested, false);
      const signed = review(6, 'worker-bot', 'CHANGES_REQUESTED', '2026-11-01T14:00:00Z', { body: 'Self-review\n\n<!-- agent-office -->' });
      assert.equal((await watched({ reviews: [signed] }).ready()).changesRequested, false);
    });

    it("counts people's comments on the code, and not a bot's or the worker's signed replies", async () => {
      const comments = [
        { id: 3, user: { login: 'lead', type: 'User' }, body: 'Keep this hook pure', html_url: `${prUrl}#discussion_r3` },
        { id: 2, in_reply_to_id: 1, user: { login: 'worker-bot', type: 'User' }, body: 'Added a test\n\n<!-- agent-office -->', html_url: `${prUrl}#discussion_r2` },
        { id: 1, user: { login: 'Copilot', type: 'Bot' }, body: 'This only tests the mock', html_url: `${prUrl}#discussion_r1` },
      ];
      assert.equal((await watched({ comments }).ready()).openComments, 1);
      assert.equal((await watched().ready()).openComments, 0);
    });

    it("leaves out a person's comment once they approved the PR after it, and only their own approval does", async () => {
      const comment = { id: 7, user: { login: 'lead', type: 'User' }, body: 'Rename this', html_url: `${prUrl}#discussion_r7`, created_at: '2026-11-01T10:00:00Z' };
      const approval = (login: string, at: string) => ({ id: 8, user: { login, type: 'User' }, body: '', state: 'APPROVED', html_url: `${prUrl}#review-8`, submitted_at: at });
      assert.equal((await watched({ comments: [comment], reviews: [approval('lead', '2026-11-01T11:00:00Z')] }).ready()).openComments, 0);
      assert.equal((await watched({ comments: [comment], reviews: [approval('lead', '2026-11-01T09:00:00Z')] }).ready()).openComments, 1, 'an approval before the comment');
      assert.equal((await watched({ comments: [comment], reviews: [approval('ada', '2026-11-01T11:00:00Z')] }).ready()).openComments, 1, "someone else's approval");
    });

    it('carries the head commit, the base branch and whether GitHub can merge it', async () => {
      assert.deepEqual(await watched().ready(), { sha: 'abc123', checks: 'none', mergeable: true, base: 'main', changesRequested: false, openComments: 0 });
    });

    it('squash-merges the watched PR with a PUT, and says so', async () => {
      const puts: Array<{ path: string; body: unknown }> = [];
      const { watcher } = watched({ put: async <T>(path: string, body: unknown): Promise<T> => { puts.push({ path, body }); return { merged: true } as T; } });
      assert.deepEqual(await watcher.merge(prUrl), { merged: true, message: 'Squash-merged.' });
      assert.deepEqual(puts, [{ path: '/repos/acme/app/pulls/1/merge', body: { merge_method: 'squash' } }]);
    });

    it('merges only the head commit that was judged, and refuses one pushed since', async () => {
      const puts: Array<{ path: string; body: unknown }> = [];
      const { watcher } = watched({ put: async <T>(path: string, body: unknown): Promise<T> => { puts.push({ path, body }); return { merged: true } as T; } });
      assert.deepEqual(await watcher.merge(prUrl, 'def456'), { merged: false, message: 'A new commit was pushed since the checks passed.' });
      assert.deepEqual(puts, []);
      assert.deepEqual(await watcher.merge(prUrl, 'abc123'), { merged: true, message: 'Squash-merged.' });
      assert.deepEqual(puts, [{ path: '/repos/acme/app/pulls/1/merge', body: { merge_method: 'squash', sha: 'abc123' } }]);
    });

    it("refuses to merge a PR that is not on the worker's branch, is closed or gone, or is not watched, and never without a connection that can", async () => {
      const puts: string[] = [];
      const put = async <T>(path: string): Promise<T> => { puts.push(path); return {} as T; };
      const responses: Record<string, unknown> = { '/repos/acme/app/pulls/1': { ...open, head: { sha: 'abc123', ref: 'someone-else' } } };
      const api = makeMockApi(responses);
      api.put = put;
      const watcher = new PrWatcher(testConfig, api);
      watcher.watch('agent-1', 'Ada', prUrl, 'fix-bug');
      assert.deepEqual(await watcher.merge(prUrl), { merged: false, message: "The PR is not on Ada's branch." });
      responses['/repos/acme/app/pulls/1'] = { ...open, state: 'closed', merged: true };
      assert.deepEqual(await watcher.merge(prUrl), { merged: false, message: 'The PR is already merged.' });
      delete responses['/repos/acme/app/pulls/1'];
      assert.deepEqual(await watcher.merge(prUrl), { merged: false, message: 'The PR could not be found on GitHub.' });
      assert.deepEqual(await watcher.merge('https://github.com/acme/app/pull/2'), { merged: false, message: 'This PR is not being watched.' });
      assert.deepEqual(puts, []);

      // GitHub saying no is passed on in its words, not thrown.
      responses['/repos/acme/app/pulls/1'] = open;
      api.put = async () => { throw new Error('GitHub refused PUT /repos/acme/app/pulls/1/merge (405) as ari-home.'); };
      assert.deepEqual(await watcher.merge(prUrl), { merged: false, message: 'GitHub refused PUT /repos/acme/app/pulls/1/merge (405) as ari-home.' });

      delete api.put;
      assert.deepEqual(await watcher.merge(prUrl), { merged: false, message: 'This GitHub connection cannot merge.' });
    });

    it('says why in the squash commit when told', async () => {
      const puts: Array<{ path: string; body: unknown }> = [];
      const { watcher } = watched({ put: async <T>(path: string, body: unknown): Promise<T> => { puts.push({ path, body }); return { merged: true } as T; } });
      await watcher.merge(prUrl, 'abc123', 'Auto-merged: low risk.');
      assert.deepEqual(puts[0]!.body, { merge_method: 'squash', sha: 'abc123', commit_message: 'Auto-merged: low risk.' });
    });
  });

  describe('upsertNote', () => {
    const prUrl = 'https://github.com/acme/app/pull/1';
    const comments = '/repos/acme/app/issues/1/comments?per_page=100&page=1';

    /** A watched PR with `existing` conversation comments, keeping what the watcher posts and edits. */
    function noted(existing: Array<{ id: number; body: string }>) {
      const responses: Record<string, unknown> = { [comments]: existing };
      const api = makeMockApi(responses);
      const sent: Array<{ how: string; path: string; body: unknown }> = [];
      api.post = async <T>(path: string, body: unknown): Promise<T> => (sent.push({ how: 'POST', path, body }), {} as T);
      api.patch = async <T>(path: string, body: unknown): Promise<T> => (sent.push({ how: 'PATCH', path, body }), {} as T);
      const watcher = new PrWatcher(testConfig, api);
      watcher.watch('agent-1', 'Ada', prUrl, 'fix-bug');
      return { watcher, api, sent };
    }

    it('posts a signed note the first time, and edits that same note after', async () => {
      const body = '**Auto-merge:** a person needs to merge.\n\n<!-- agent-office:auto-merge -->\n<!-- agent-office -->';
      const first = noted([{ id: 4, body: 'Looks good' }]);
      await first.watcher.upsertNote(prUrl, 'auto-merge', '**Auto-merge:** a person needs to merge.');
      assert.deepEqual(first.sent, [{ how: 'POST', path: '/repos/acme/app/issues/1/comments', body: { body } }]);

      const again = noted([{ id: 4, body: 'Looks good' }, { id: 9, body }]);
      await again.watcher.upsertNote(prUrl, 'auto-merge', '**Auto-merged.**');
      assert.deepEqual(again.sent, [{ how: 'PATCH', path: '/repos/acme/app/issues/comments/9', body: { body: '**Auto-merged.**\n\n<!-- agent-office:auto-merge -->\n<!-- agent-office -->' } }]);
    });

    it("finds its note past the first page of a busy PR's comments", async () => {
      const { watcher, api, sent } = noted(Array.from({ length: 100 }, (_, i) => ({ id: i + 1, body: 'comment' })));
      const responses = { '/repos/acme/app/issues/1/comments?per_page=100&page=2': [{ id: 150, body: 'x\n\n<!-- agent-office:auto-merge -->\n<!-- agent-office -->' }] };
      const first = api.fetch.bind(api);
      api.fetch = async <T>(path: string) => ((responses as Record<string, unknown>)[path] as T) ?? first<T>(path);
      await watcher.upsertNote(prUrl, 'auto-merge', 'Merged.');
      assert.deepEqual(sent.map((s) => `${s.how} ${s.path}`), ['PATCH /repos/acme/app/issues/comments/150']);
    });

    it('keeps each kind of note apart, and posts nothing on a PR not watched or a connection that cannot', async () => {
      const { watcher, api, sent } = noted([{ id: 9, body: 'x\n\n<!-- agent-office:auto-merge -->\n<!-- agent-office -->' }]);
      await watcher.upsertNote(prUrl, 'review', 'Approved.');
      assert.equal(sent[0]!.how, 'POST');
      await watcher.upsertNote('https://github.com/acme/app/pull/2', 'review', 'Approved.');
      delete api.post;
      await watcher.upsertNote(prUrl, 'review', 'Approved.');
      assert.equal(sent.length, 1);
    });
  });
});

describe('ensurePrFooter', () => {
  const prUrl = 'https://github.com/acme/app/pull/7';
  const path = '/repos/acme/app/pulls/7';

  /** An API that serves one PR body and keeps every PATCH. */
  function prApi(body: string | null, ref = 'fix-login'): { api: GitHubApi; patches: Array<{ path: string; body: unknown }> } {
    const patches: Array<{ path: string; body: unknown }> = [];
    const api: GitHubApi = {
      fetch: async <T>(p: string): Promise<T | null> =>
        p === path ? ({ number: 7, state: 'open', head: { sha: 'abc', ref }, body } as T) : null,
      patch: async <T>(p: string, b: unknown): Promise<T> => {
        patches.push({ path: p, body: b });
        return {} as T;
      },
    };
    return { api, patches };
  }

  it('adds the footer to a body that lacks it', async () => {
    const { api, patches } = prApi('Fixes the login.\n\n🤖 Generated with Claude Code\n');
    assert.equal(await new PrWatcher(testConfig, api).ensurePrFooter(prUrl, 'fix-login'), 'added');
    assert.deepEqual(patches, [{ path, body: { body: `Fixes the login.\n\n🤖 Generated with Claude Code\n\n${PR_FOOTER}\n` } }]);
  });

  it('leaves a body that already has it alone', async () => {
    const { api, patches } = prApi(`Fixes the login.\n\n${PR_FOOTER}`);
    assert.equal(await new PrWatcher(testConfig, api).ensurePrFooter(prUrl, 'fix-login'), 'present');
    assert.equal(patches.length, 0);
  });

  it('writes just the footer when the PR has no body', async () => {
    const { api, patches } = prApi(null);
    assert.equal(await new PrWatcher(testConfig, api).ensurePrFooter(prUrl, 'fix-login'), 'added');
    assert.deepEqual(patches, [{ path, body: { body: `${PR_FOOTER}\n` } }]);
  });

  it('does nothing when the PR cannot be read', async () => {
    const { api, patches } = prApi('x');
    const watcher = new PrWatcher(testConfig, api);
    assert.equal(await watcher.ensurePrFooter('https://github.com/acme/app/pull/8', 'fix-login'), 'unknown');
    assert.equal(await watcher.ensurePrFooter('not a PR', 'fix-login'), 'unknown');
    assert.equal(patches.length, 0);
  });

  it("leaves a PR alone whose branch is not the worker's", async () => {
    const { api, patches } = prApi('Upstream fix.', 'someone-else');
    const watcher = new PrWatcher(testConfig, api);
    assert.equal(await watcher.ensurePrFooter(prUrl, 'fix-login'), 'unknown');
    assert.equal(await watcher.ensurePrFooter(prUrl, null), 'unknown');
    assert.equal(patches.length, 0);
  });

  it('counts an unlinked or differently cased footer as present', () => {
    assert.ok(hasPrFooter('Created by The Agent Office'));
    assert.ok(hasPrFooter('created by [the agent office](https://example.com)'));
    assert.ok(!hasPrFooter('Created by Claude Code'));
  });
});
