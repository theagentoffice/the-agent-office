import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DEFAULT_CONFIG, type Config } from '../../config.js';
import { pathKey, projectOf } from '../../protocol.js';
import { NeedsLoginError } from '../mcp-client.js';
import { buildGitHubBrief } from './brief.js';
import { GitHubSource, assigneeQualifiers, githubIssueQueries } from './github-source.js';
import { githubRepoOf, parseIssueKey } from './keys.js';

type Answer = (body: unknown, url: URL) => unknown;

/** A GitHub source whose API is a script keyed by "METHOD /path", and every call is kept. */
function scripted(answers: Record<string, Answer>, patch: Partial<Config['github']> = {}, checkouts = new Map<string, string>()) {
  const cfg = structuredClone(DEFAULT_CONFIG);
  cfg.github = { ...cfg.github, enabled: true, ...patch };
  cfg.tracker = 'github';
  const calls: Array<{ call: string; body: unknown }> = [];
  const tokens: string[] = [];
  const fakeFetch = (async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const call = `${init?.method ?? 'GET'} ${url.pathname}`;
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ call, body });
    tokens.push(String((init?.headers as Record<string, string>)['authorization']));
    const answer = answers[call];
    if (!answer) return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 });
    const result = answer(body, url);
    if (result instanceof Response) return result;
    return new Response(JSON.stringify(result ?? {}), { status: 200 });
  }) as typeof fetch;
  let n = 0;
  const source = new GitHubSource(cfg, { token: () => `t${++n}` }, { fetch: fakeFetch, checkouts: async () => checkouts });
  return { source, calls, tokens };
}

const ME = { 'GET /user': () => ({ login: 'ari' }) };
const words = (text: string) => ({ text, mine: false, unassigned: false });

describe('GitHubSource', () => {
  it('searches the repos the board read for any open issue by words or number, leaving out pull requests', async () => {
    const queries: string[] = [];
    const { source } = scripted({
      ...ME,
      'GET /issues': () => [{ number: 1, title: 'New', state: 'open', repository: { full_name: 'acme/app' } }],
      'GET /search/issues': (_b, url) => {
        queries.push(url.searchParams.get('q') ?? '');
        return {
          items: [
            { number: 7, title: 'Old flaky test', state: 'open', assignees: [{ login: 'quincy' }], repository: { full_name: 'acme/app' } },
            { number: 8, title: 'A PR', pull_request: {}, repository: { full_name: 'acme/app' } },
          ],
        };
      },
    });
    assert.deepEqual(await source.searchTickets(words('flaky')), [], 'nothing to search before the board has been read');
    await source.list();
    const found = await source.searchTickets(words('flaky'));
    assert.deepEqual(found.map((t) => t.key), ['acme/app#7']);
    assert.equal(found[0]!.assignedToMe, false);
    await source.searchTickets(words('#7'));
    assert.deepEqual(queries, ['is:issue is:open repo:acme/app flaky', 'is:issue is:open repo:acme/app 7']);
  });

  it('asks GitHub for the Assignment boxes, and finds mine and unassigned issues behind a page of other people\'s', async () => {
    const issue = (number: number, assignee: string | null, day: number) => ({
      number, title: `Issue ${number}`, state: 'open', updated_at: `2026-10-${String(day).padStart(2, '0')}T00:00:00Z`,
      assignees: assignee ? [{ login: assignee }] : [], repository: { full_name: 'acme/app' },
    });
    const theirs = Array.from({ length: 50 }, (_, i) => issue(100 + i, 'ada', 28));
    const all = [...theirs, issue(3, null, 20), issue(1, 'ari', 10)];
    const queries: string[] = [];
    const { source } = scripted(
      {
        ...ME,
        'GET /search/issues': (_b, url) => {
          const q = url.searchParams.get('q') ?? '';
          queries.push(q);
          const items = all.filter((i) =>
            q.includes('no:assignee') ? !i.assignees.length
              : q.includes('assignee:ari') ? i.assignees.some((a) => a.login === 'ari')
                : true);
          return { items: items.slice(0, Number(url.searchParams.get('per_page'))) };
        },
      },
      { repos: [{ key: 'acme/app', repo: null }] },
    );
    const keys = async (mine: boolean, unassigned: boolean) =>
      (await source.searchTickets({ text: '', mine, unassigned })).map((t) => t.key);

    assert.deepEqual(await keys(true, true), ['acme/app#3', 'acme/app#1'], 'fifty newer issues of Ada\'s do not crowd them out');
    assert.deepEqual(queries.splice(0), ['is:issue is:open repo:acme/app assignee:ari', 'is:issue is:open repo:acme/app no:assignee']);
    assert.deepEqual(await keys(true, false), ['acme/app#1']);
    assert.deepEqual(await keys(false, true), ['acme/app#3']);
    assert.equal((await keys(false, false)).length, 50);
  });

  it('turns the Assignment boxes into search qualifiers', () => {
    assert.deepEqual(assigneeQualifiers({ mine: true, unassigned: false }, 'ari'), ['assignee:ari']);
    assert.deepEqual(assigneeQualifiers({ mine: true, unassigned: true }, 'ari'), ['assignee:ari', 'no:assignee']);
    assert.deepEqual(assigneeQualifiers({ mine: false, unassigned: true }, 'ari'), ['no:assignee']);
    assert.deepEqual(assigneeQualifiers({ mine: false, unassigned: false }, 'ari'), ['']);
  });

  it('reads each chosen repo\'s open issues newest first, never searching, and leaves out pull requests', async () => {
    const asked: string[] = [];
    const { source, calls } = scripted(
      {
        ...ME,
        'GET /repos/acme/app/issues': (_b, url) => {
          asked.push(url.search);
          return [
            {
              number: 12, title: 'Fix login', body: ' Steps ', html_url: 'https://github.com/acme/app/issues/12', state: 'open',
              labels: [{ name: 'bug' }, { name: 'In Progress' }], assignees: [{ login: 'ari' }], updated_at: '2026-10-03T00:00:00Z',
              repository_url: 'https://api.github.com/repos/acme/app',
            },
            { number: 13, title: 'A PR', pull_request: {}, repository_url: 'https://api.github.com/repos/acme/app' },
          ];
        },
        'GET /repos/acme/docs/issues': () => [
          {
            number: 5, title: 'Docs', state: 'open', assignees: [{ login: 'quincy' }], updated_at: '2026-10-05T00:00:00Z',
            repository_url: 'https://api.github.com/repos/acme/docs',
          },
        ],
      },
      { repos: [{ key: 'acme/app', repo: null }, { key: 'Acme/Docs', repo: { path: '/repos/docs', baseBranch: 'main' } }] },
      new Map([['acme/app', '/code/app']]),
    );
    const tickets = await source.list();
    assert.deepEqual(calls.map((c) => c.call), ['GET /user', 'GET /repos/acme/app/issues', 'GET /repos/acme/docs/issues']);
    assert.deepEqual(asked, ['?state=open&sort=updated&direction=desc&per_page=100&page=1']);
    assert.deepEqual(tickets.map((t) => t.key), ['acme/docs#5', 'acme/app#12']);
    assert.equal(tickets[1]?.assignedToMe, true);
    assert.equal(tickets[1]?.repo, '/code/app');
    assert.equal(tickets[0]?.repo, '/repos/docs');
    assert.equal(tickets[0]?.assignedToMe, false);
  });

  it('pages a chosen repo past pull requests and stops at the limit', async () => {
    const issue = (number: number) => ({
      number, title: `Issue ${number}`, state: 'open', updated_at: `2026-10-01T00:00:${String(number % 60).padStart(2, '0')}Z`,
      repository_url: 'https://api.github.com/repos/acme/app',
    });
    const { source, calls } = scripted(
      {
        ...ME,
        'GET /repos/acme/app/issues': (_b, url) => {
          const page = Number(url.searchParams.get('page'));
          if (page === 1) return Array.from({ length: 100 }, (_, n) => ({ ...issue(n + 1), pull_request: {} }));
          return Array.from({ length: 100 }, (_, n) => issue(page * 100 + n));
        },
      },
      { repos: [{ key: 'acme/app', repo: null }], limit: 150 },
    );
    const tickets = await source.list();
    assert.equal(tickets.length, 150);
    assert.deepEqual(calls.map((c) => c.call), ['GET /user', ...Array(3).fill('GET /repos/acme/app/issues')]);
  });

  it('says when the rate limit resets, from GitHub\'s own answer', async () => {
    const limited = (headers: Record<string, string>) => () =>
      new Response(JSON.stringify({ message: 'API rate limit exceeded for user.' }), { status: 403, headers });
    const resetIn = (seconds: number) => ({ 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + seconds) });
    const refused = async (answer: Answer) => {
      const { source } = scripted({ 'GET /user': answer });
      return source.login().then(() => '', (err: Error) => err.message);
    };
    assert.match(await refused(limited(resetIn(20 * 60))), /resets in about (20|21) minutes/);
    assert.match(await refused(limited(resetIn(30))), /resets within a minute/);
    assert.match(await refused(limited({ 'retry-after': '120' })), /resets in about 2 minutes/);
    assert.match(await refused(limited({})), /resets within the hour/);
  });

  it('splits a long repo list into several searches', () => {
    const repos = Array.from({ length: 30 }, (_, i) => `acme/repo-${i}-with-a-long-name`);
    const queries = githubIssueQueries(repos);
    assert.ok(queries.length > 1);
    assert.ok(queries.every((q) => q.startsWith('is:issue is:open ') && q.length <= 250));
    const covered = queries.flatMap((q) => [...q.matchAll(/repo:(\S+)/g)].map((m) => m[1]));
    assert.deepEqual(covered, repos);
  });

  it('keeps reading after a page that is only pull requests', async () => {
    const { source, calls } = scripted({
      ...ME,
      'GET /issues': (_b, url) => {
        if (url.searchParams.get('page') === '1') {
          return Array.from({ length: 100 }, (_, n) => ({
            number: n + 1, title: 'A PR', pull_request: {}, repository: { full_name: 'acme/app' },
          }));
        }
        return [
          { number: 8, title: 'Unassigned', state: 'open', assignees: [], repository: { full_name: 'acme/app' } },
        ];
      },
    });
    const tickets = await source.list();
    assert.deepEqual(calls.map((c) => c.call), ['GET /user', 'GET /issues', 'GET /issues']);
    assert.deepEqual(tickets.map((t) => t.key), ['acme/app#8']);
    assert.equal(tickets[0]?.assignedToMe, false);
  });

  it('assigns me and adds the in-progress label on hire', async () => {
    const { source, calls } = scripted({
      ...ME,
      'POST /repos/acme/app/issues/12/assignees': () => ({}),
      'POST /repos/acme/app/issues/12/labels': () => [],
    });
    await source.markInProgress('acme/app#12');
    assert.deepEqual(calls.slice(1), [
      { call: 'POST /repos/acme/app/issues/12/assignees', body: { assignees: ['ari'] } },
      { call: 'POST /repos/acme/app/issues/12/labels', body: { labels: ['in progress'] } },
    ]);
  });

  it('knows a ticket is finished by GitHub’s own state, whoever it is assigned to', async () => {
    const { source } = scripted({
      'GET /repos/acme/app/issues/1': () => ({ number: 1, state: 'closed', labels: [{ name: 'done' }] }),
      'GET /repos/acme/app/issues/2': () => ({ number: 2, state: 'open', labels: [{ name: 'done' }] }),
    });
    assert.equal(await source.isFinished('acme/app#1'), true);
    assert.equal(await source.isFinished('acme/app#2'), false);
    await assert.rejects(source.isFinished('acme/app#3'));
  });

  it('marks done with a comment, swaps the in-progress label for the review one, and leaves the issue open', async () => {
    const { source, calls } = scripted({
      'POST /repos/acme/app/issues/12/comments': () => ({}),
      'GET /repos/acme/app/issues/12': () => ({ number: 12, labels: [{ name: 'bug' }, { name: 'In Progress' }] }),
      'DELETE /repos/acme/app/issues/12/labels/In%20Progress': () => [],
      'POST /repos/acme/app/issues/12/labels': () => [],
    });
    await source.markDone('acme/app#12', { prUrl: 'https://github.com/acme/app/pull/7', summary: 'Fixed it.' });
    assert.deepEqual(calls, [
      { call: 'POST /repos/acme/app/issues/12/comments', body: { body: 'Pull request: https://github.com/acme/app/pull/7\n\nFixed it.' } },
      { call: 'GET /repos/acme/app/issues/12', body: undefined },
      { call: 'DELETE /repos/acme/app/issues/12/labels/In%20Progress', body: undefined },
      { call: 'POST /repos/acme/app/issues/12/labels', body: { labels: ['in review'] } },
    ]);
    assert.ok(!calls.some((c) => c.call === 'PATCH /repos/acme/app/issues/12'));
  });

  it('reads an issue with its comments and the pull requests that mention it', async () => {
    const { source } = scripted({
      ...ME,
      'GET /repos/acme/app/issues/12': () => ({
        number: 12, title: 'Fix login', body: 'Do it.', state: 'open', repository_url: 'https://api.github.com/repos/acme/app',
      }),
      'GET /repos/acme/app/issues/12/comments': () => [{ body: 'Use the old API.', user: { login: 'quincy' } }, { body: ' ' }],
      'GET /repos/acme/app/issues/12/timeline': () => [
        { event: 'cross-referenced', source: { issue: { html_url: 'https://github.com/acme/app/pull/7', pull_request: {} } } },
        { event: 'cross-referenced', source: { issue: { html_url: 'https://github.com/acme/app/issues/3' } } },
        { event: 'labeled' },
      ],
    });
    const detail = await source.get('acme/app#12');
    assert.equal(detail.ticket.key, 'acme/app#12');
    assert.equal(detail.body, '### Description\n\nDo it.\n\n### Comments\n\n**quincy:** Use the old API.');
    assert.deepEqual(detail.pullRequestUrls, ['https://github.com/acme/app/pull/7']);
  });

  it('creates an issue assigned to me, keeping only labels the repo has', async () => {
    const { source, calls } = scripted({
      ...ME,
      'GET /repos/acme/app/labels': () => [{ name: 'Feature' }, { name: 'bug' }],
      'POST /repos/acme/app/issues': () => ({
        number: 31, html_url: 'https://github.com/acme/app/issues/31', repository_url: 'https://api.github.com/repos/acme/app',
      }),
    });
    const made = await source.createIssue({
      project: 'acme/app', issueType: 'Issue', summary: 'Saved filters', description: 'Why', labels: ['feature', 'made-up'], priority: 'High',
    });
    assert.deepEqual(made, { key: 'acme/app#31', url: 'https://github.com/acme/app/issues/31' });
    assert.deepEqual(calls.at(-1), {
      call: 'POST /repos/acme/app/issues',
      body: { title: 'Saved filters', body: 'Why', assignees: ['ari'], labels: ['Feature'] },
    });
  });

  it('adds a required label after the issue is made, which GitHub makes if the repo lacks it, and says when it could not', async () => {
    const issue = () => ({ number: 32, html_url: 'https://github.com/acme/app/issues/32', repository_url: 'https://api.github.com/repos/acme/app' });
    const { source, calls } = scripted({
      ...ME,
      'GET /repos/acme/app/labels': () => [{ name: 'bug' }],
      'POST /repos/acme/app/issues': issue,
      'POST /repos/acme/app/issues/32/labels': () => [{ name: 'unconfirmed' }],
    });
    const input = { project: 'acme/app', issueType: 'Issue', summary: 'Sign-in', description: 'Why', labels: ['bug'], priority: null, required: ['unconfirmed'] };
    assert.deepEqual(await source.createIssue(input), { key: 'acme/app#32', url: 'https://github.com/acme/app/issues/32' });
    assert.deepEqual(calls.at(-1), { call: 'POST /repos/acme/app/issues/32/labels', body: { labels: ['unconfirmed'] } });

    // GitHub saying no leaves the issue made, with the label reported.
    const { source: refusing } = scripted({ ...ME, 'GET /repos/acme/app/labels': () => [], 'POST /repos/acme/app/issues': issue });
    assert.deepEqual(await refusing.createIssue(input), { key: 'acme/app#32', url: 'https://github.com/acme/app/issues/32', unlabelled: ['unconfirmed'] });
  });

  it('finds repos by name, and looks up an exact owner/repo it was not given', async () => {
    const { source } = scripted({
      'GET /user/repos': () => [{ full_name: 'acme/app', name: 'app' }, { full_name: 'acme/docs', name: 'docs' }],
      'GET /repos/torvalds/linux': () => ({ full_name: 'torvalds/linux', name: 'linux' }),
    });
    assert.deepEqual(await source.searchProjects('DOC'), [{ key: 'acme/docs', name: 'docs' }]);
    assert.deepEqual(await source.searchProjects('torvalds/linux'), [{ key: 'torvalds/linux', name: 'linux' }]);
  });

  it('reads every page of repos the account can reach', async () => {
    const page = Array.from({ length: 100 }, (_, i) => ({ full_name: `acme/r${i}`, name: `r${i}` }));
    const { source, calls } = scripted({
      'GET /user/repos': (_b, url) => (url.searchParams.get('page') === '2' ? [{ full_name: 'acme/last', name: 'last' }] : page),
    });
    const found = await source.searchProjects('');
    assert.equal(found.length, 101);
    assert.equal(found.at(-1)?.key, 'acme/last');
    assert.deepEqual(calls.map((c) => c.call), ['GET /user/repos', 'GET /user/repos']);
  });

  it('reads the token again once when GitHub refuses it, then says to connect', async () => {
    let refusals = 1;
    const { source, tokens } = scripted({
      'GET /user': () => (refusals-- > 0 ? new Response('{}', { status: 401 }) : { login: 'ari' }),
    });
    assert.equal(await source.login(), 'ari');
    assert.deepEqual(tokens, ['Bearer t1', 'Bearer t2']);

    const { source: out } = scripted({ 'GET /user': () => new Response('{}', { status: 401 }) });
    await assert.rejects(out.login(), (err: unknown) => err instanceof NeedsLoginError && /Connect it in Settings/.test(err.message));

    const never = new GitHubSource(structuredClone(DEFAULT_CONFIG), { token: () => null }, { fetch: (() => assert.fail('no call')) as typeof fetch });
    await assert.rejects(never.list(), NeedsLoginError);
  });

  it('says what GitHub refused', async () => {
    const { source } = scripted({});
    await assert.rejects(source.get('acme/gone#1'), /GitHub could not find GET \/repos\/acme\/gone\/issues\/1/);
    await assert.rejects(source.markInProgress('not-a-key'), /not a GitHub issue/);
  });
});

describe('GitHubWorkerTools', () => {
  it('returns a worker tools provider when connected', () => {
    const { source } = scripted(ME);
    const tools = source.workerTools();
    assert.ok(tools, 'workerTools() should return a provider when GitHub is connected');
  });

  it('returns a provider when another tracker is the main one', () => {
    const cfg = structuredClone(DEFAULT_CONFIG);
    cfg.github = { ...cfg.github, enabled: true };
    cfg.tracker = 'linear';
    const source = new GitHubSource(cfg, { token: () => 'tok' }, { fetch: async () => new Response(), checkouts: async () => new Map() });
    assert.ok(source.workerTools());
  });

  it('returns null when GitHub is switched off', () => {
    const cfg = structuredClone(DEFAULT_CONFIG);
    cfg.github = { ...cfg.github, enabled: false };
    cfg.tracker = 'github';
    const source = new GitHubSource(cfg, { token: () => 'tok' }, { fetch: async () => new Response(), checkouts: async () => new Map() });
    assert.equal(source.workerTools(), null);
  });

  it('returns null when no token is available', () => {
    const cfg = structuredClone(DEFAULT_CONFIG);
    cfg.github = { ...cfg.github, enabled: true };
    cfg.tracker = 'github';
    const source = new GitHubSource(cfg, { token: () => null }, { fetch: async () => new Response(), checkouts: async () => new Map() });
    assert.equal(source.workerTools(), null);
  });

  it('lists tools including github_create_issue', async () => {
    const { source } = scripted(ME);
    const tools = source.workerTools();
    assert.ok(tools);
    const toolList = await tools.listTools();
    const names = toolList.map((t) => t.name);
    assert.ok(names.includes('github_create_issue'));
    assert.ok(names.includes('github_get_issue'));
    assert.ok(names.includes('github_list_issues'));
    assert.ok(names.includes('github_search_repos'));
  });

  it('creates an issue through the github_create_issue tool', async () => {
    const { source, calls } = scripted({
      ...ME,
      'GET /repos/acme/app/labels': () => [{ name: 'bug' }],
      'POST /repos/acme/app/issues': () => ({
        number: 42, html_url: 'https://github.com/acme/app/issues/42', repository_url: 'https://api.github.com/repos/acme/app',
      }),
    });
    const tools = source.workerTools();
    assert.ok(tools);
    const result = await tools.callTool('github_create_issue', { repo: 'acme/app', title: 'Test issue', body: 'Description', labels: ['bug'] });
    assert.ok(!result.isError);
    const content = result.content as Array<{ type: string; text: string }>;
    const parsed = JSON.parse(content[0]!.text);
    assert.equal(parsed.key, 'acme/app#42');
    assert.equal(parsed.url, 'https://github.com/acme/app/issues/42');
    assert.ok(calls.some((c) => c.call === 'POST /repos/acme/app/issues'));
  });

  it('returns error when required args are missing', async () => {
    const { source } = scripted(ME);
    const tools = source.workerTools();
    assert.ok(tools);
    const result = await tools.callTool('github_create_issue', { title: 'No repo' });
    assert.ok(result.isError);
    const content = result.content as Array<{ type: string; text: string }>;
    assert.match(content[0]!.text, /repo is required/);
  });

  it('gets an issue through the github_get_issue tool', async () => {
    const { source } = scripted({
      ...ME,
      'GET /repos/acme/app/issues/12': () => ({
        number: 12, title: 'Fix login', body: 'Do it.', state: 'open', repository_url: 'https://api.github.com/repos/acme/app',
      }),
      'GET /repos/acme/app/issues/12/comments': () => [],
      'GET /repos/acme/app/issues/12/timeline': () => [],
    });
    const tools = source.workerTools();
    assert.ok(tools);
    const result = await tools.callTool('github_get_issue', { key: 'acme/app#12' });
    assert.ok(!result.isError);
    const content = result.content as Array<{ type: string; text: string }>;
    const parsed = JSON.parse(content[0]!.text);
    assert.equal(parsed.key, 'acme/app#12');
    assert.equal(parsed.summary, 'Fix login');
  });

  it('returns error for unknown tool', async () => {
    const { source } = scripted(ME);
    const tools = source.workerTools();
    assert.ok(tools);
    const result = await tools.callTool('unknown_tool', {});
    assert.ok(result.isError);
    const content = result.content as Array<{ type: string; text: string }>;
    assert.match(content[0]!.text, /Unknown tool/);
  });
});

describe('GitHub helpers', () => {
  it('reads an issue key', () => {
    assert.deepEqual(parseIssueKey('acme/app#12'), { repo: 'acme/app', number: 12 });
    assert.deepEqual(parseIssueKey('my.org/my_app-2#3'), { repo: 'my.org/my_app-2', number: 3 });
    assert.equal(parseIssueKey('ENG-12'), null);
  });

  it('reads owner/repo from a git remote in any form, ssh host aliases included', () => {
    assert.equal(githubRepoOf('https://github.com/acme/app.git'), 'acme/app');
    assert.equal(githubRepoOf('https://github.com/acme/app'), 'acme/app');
    assert.equal(githubRepoOf('git@github.com:acme/app.git\n'), 'acme/app');
    assert.equal(githubRepoOf('git@github.com-personal:ari-home/agent-office.git'), 'ari-home/agent-office');
    assert.equal(githubRepoOf('ssh://git@github.com/acme/app.git'), 'acme/app');
    assert.equal(githubRepoOf('git@gitlab.com:acme/app.git'), null);
  });

  it('turns keys into folder names and projects, leaving Jira and Linear keys alone', () => {
    assert.equal(pathKey('acme/app#12'), 'acme-app-12');
    assert.equal(pathKey('github:acme/app#12'), 'github:acme-app-12');
    assert.equal(pathKey('ENG-12'), 'ENG-12');
    assert.equal(projectOf('acme/app#12'), 'acme/app');
    assert.equal(projectOf('ENG-12'), 'ENG');
  });

  it('tells the worker how to read the issue and to close it from the PR', () => {
    const brief = buildGitHubBrief(DEFAULT_CONFIG, {
      detail: {
        ticket: {
          key: 'acme/app#12', source: 'github', summary: 'Fix login', description: null, type: 'bug', status: 'Open',
          phase: null, points: null, url: 'https://github.com/acme/app/issues/12', assignees: [], assignedToMe: false,
          repo: null, fetchedAt: '',
        },
        body: 'Do it.',
        pullRequestUrls: [],
      },
      branch: 'acme-app-12-fix-login', baseBranch: 'main', worktreePath: '/w', repoPath: '/r',
    });
    assert.match(brief, /^You are picking up GitHub issue acme\/app#12: Fix login/);
    assert.match(brief, /gh issue view 12 --repo acme\/app/);
    assert.match(brief, /Do it\./);
    assert.match(brief, /Fixes acme\/app#12/);
  });
});

describe('GitHubSource for automation (issue #418)', () => {
  it('files an automated issue unassigned, and reports a label the repo lacks instead of dropping it silently', async () => {
    const { source, calls } = scripted({
      'GET /repos/acme/app/labels': () => [{ name: 'bug' }],
      'POST /repos/acme/app/issues': () => ({ number: 12, html_url: 'https://github.com/acme/app/issues/12', repository: { full_name: 'acme/app' } }),
    });
    const made = await source.createAutomationIssue('acme/app', { title: 'T', body: 'B', labels: ['bug', 'ready for development'] });
    assert.deepEqual(made, { key: 'acme/app#12', url: 'https://github.com/acme/app/issues/12', missingLabels: ['ready for development'] });
    const post = calls.find((c) => c.call === 'POST /repos/acme/app/issues')?.body as Record<string, unknown>;
    assert.deepEqual(post.labels, ['bug']);
    assert.equal(post.assignees, undefined);
  });

  it('finds an issue by its hidden marker in the issue list, never by search, whose index lags', async () => {
    const since = '2026-11-07T12:00:00Z';
    const { source, calls } = scripted({
      'GET /repos/acme/app/issues': () => [
        { number: 4, body: 'other', created_at: '2026-11-07T12:01:00Z' },
        { number: 3, body: 'x <!-- agent-office-finding-abc -->', created_at: '2026-11-07T12:00:30Z', repository: { full_name: 'acme/app' } },
      ],
    });
    assert.deepEqual(await source.findIssueByMarker('acme/app', 'agent-office-finding-abc', since), { key: 'acme/app#3', url: '' });
    assert.equal(await source.findIssueByMarker('acme/app', 'agent-office-finding-zzz', since), null, 'the whole list was read');
    assert.ok(!calls.some((c) => c.call.startsWith('GET /search')));
    const down = scripted({ 'GET /repos/acme/app/issues': () => new Response('{}', { status: 503 }) }).source;
    await assert.rejects(down.findIssueByMarker('acme/app', 'm', since));
  });

  it('cannot call it a miss before reading back past the entry, and says so', async () => {
    const newer = Array.from({ length: 100 }, (_, i) => ({ number: 5000 - i, body: '', created_at: '2026-11-07T13:00:00Z' }));
    const { source } = scripted({ 'GET /repos/acme/app/issues': () => newer });
    await assert.rejects(source.findIssueByMarker('acme/app', 'agent-office-finding-zzz', '2026-11-07T12:00:00Z'), /without reaching/);
  });

  it("reads every page of an issue's timeline for open PRs", async () => {
    const filler = Array.from({ length: 100 }, () => ({ event: 'commented' }));
    const { source } = scripted({
      'GET /repos/acme/app/issues/4/timeline': (_b, url) =>
        url.searchParams.get('page') === '1' ? filler : [{ event: 'cross-referenced', source: { issue: { pull_request: {}, state: 'open', html_url: 'https://github.com/acme/app/pull/2' } } }],
    });
    assert.deepEqual(await source.linkedOpenPrs('acme/app#4'), ['https://github.com/acme/app/pull/2']);
  });

  it("tells whether an issue was reopened after a time, from every page of its timeline", async () => {
    const filler = Array.from({ length: 100 }, () => ({ event: 'commented', created_at: '2026-11-20T00:00:00Z' }));
    const { source } = scripted({
      'GET /repos/acme/app/issues/4/timeline': (_b, url) =>
        url.searchParams.get('page') === '1' ? filler : [{ event: 'closed', created_at: '2026-11-21T00:00:00Z' }, { event: 'reopened', created_at: '2026-11-22T00:00:00Z' }],
    });
    assert.equal(await source.reopenedAfter('acme/app#4', '2026-11-21T12:00:00Z'), true);
    assert.equal(await source.reopenedAfter('acme/app#4', '2026-11-22T12:00:00Z'), false);
  });

  it('lists ready issues with their labels and assignees, leaving out PRs', async () => {
    const { source } = scripted({
      'GET /repos/acme/app/issues': (_b, url) => {
        assert.equal(url.searchParams.get('labels'), 'ready for development');
        return [
          { number: 1, title: 'One', body: 'b', labels: [{ name: 'ready for development' }], assignees: [{ login: 'ann' }] },
          { number: 2, title: 'PR', pull_request: {} },
        ];
      },
    });
    assert.deepEqual(await source.listLabeled('acme/app', 'ready for development'), [
      { key: 'acme/app#1', title: 'One', body: 'b', labels: ['ready for development'], assignees: ['ann'] },
    ]);
  });

  it("lists the open issues any office's QA filed from every page, leaving out PRs and issues without a marker", async () => {
    const byHand = Array.from({ length: 100 }, (_, i) => ({ number: 1000 - i, body: 'written by hand' }));
    const { source } = scripted({
      'GET /repos/acme/app/issues': (_b, url) => {
        assert.equal(url.searchParams.get('state'), 'open');
        return url.searchParams.get('page') === '1' ? byHand : [
          { number: 493, body: 'Fixes #486 <!-- agent-office-finding-6551e2b60c84aef3 -->', pull_request: {} },
          { number: 486, body: 'x <!-- agent-office-finding-6551e2b60c84aef3 -->', html_url: 'https://github.com/acme/app/issues/486' },
          { number: 2, body: null },
        ];
      },
    });
    assert.deepEqual(await source.openAutomationIssues('acme/app'), [
      { key: 'acme/app#486', url: 'https://github.com/acme/app/issues/486', body: 'x <!-- agent-office-finding-6551e2b60c84aef3 -->' },
    ]);
    const down = scripted({ 'GET /repos/acme/app/issues': () => new Response('{}', { status: 503 }) }).source;
    await assert.rejects(down.openAutomationIssues('acme/app'));
  });

  it('tells a missing Ready label from one it could not check', async () => {
    const { source } = scripted({ 'GET /repos/acme/app/labels/ready': () => ({ name: 'ready' }) });
    assert.equal(await source.labelExists('acme/app', 'ready'), true);
    assert.equal(await source.labelExists('acme/app', 'nope'), false);
    const down = scripted({ 'GET /repos/acme/app/labels/ready': () => new Response('{}', { status: 500 }) }).source;
    assert.equal(await down.labelExists('acme/app', 'ready'), null);
  });

  it('only counts open PRs that link the issue', async () => {
    const { source } = scripted({
      'GET /repos/acme/app/issues/4/timeline': () => [
        { event: 'cross-referenced', source: { issue: { pull_request: {}, state: 'open', html_url: 'https://github.com/acme/app/pull/9' } } },
        { event: 'cross-referenced', source: { issue: { pull_request: {}, state: 'closed', html_url: 'https://github.com/acme/app/pull/8' } } },
      ],
    });
    assert.deepEqual(await source.linkedOpenPrs('acme/app#4'), ['https://github.com/acme/app/pull/9']);
  });
});
