import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DEFAULT_CONFIG, type Config } from '../../config.js';
import { createdIssue, LinearSource, teamOf } from './linear-source.js';

/** A Linear source whose MCP server is a script: each tool answers from `answers`, and every call is kept. */
function scripted(answers: Record<string, (args: Record<string, unknown>) => unknown>, patch: Partial<Config['linear']> = {}) {
  const cfg = structuredClone(DEFAULT_CONFIG);
  cfg.linear = { ...cfg.linear, enabled: true, ...patch };
  cfg.tracker = 'linear';
  const calls: Array<{ tool: string; args: Record<string, unknown> }> = [];
  const source = new LinearSource(cfg);
  (source as unknown as { mcp: unknown }).mcp = {
    callText: async (tool: string, args: Record<string, unknown>) => {
      calls.push({ tool, args });
      const answer = answers[tool];
      if (!answer) throw new Error(`unexpected ${tool}`);
      return JSON.stringify(answer(args));
    },
    close: async () => undefined,
  };
  return { source, calls };
}

const STATUSES = [
  { id: '1', type: 'started', name: 'In Review' },
  { id: '2', type: 'started', name: 'In Progress' },
  { id: '3', type: 'unstarted', name: 'Todo' },
];

describe('LinearSource', () => {
  it('lists open issues assigned to me, once each, newest first, scoped to the chosen teams', async () => {
    const byState: Record<string, unknown[]> = {
      started: [
        { id: 'ENG-2', title: 'Two', status: 'In Progress', statusType: 'started', estimate: 3, url: 'https://linear.app/x/issue/ENG-2/two', assignee: 'robert', labels: ['Feature'], updatedAt: '2026-10-02' },
      ],
      unstarted: [
        { id: 'ENG-1', title: 'One', status: 'Todo', statusType: 'unstarted', updatedAt: '2026-10-01' },
        { id: 'OPS-9', title: 'Elsewhere', status: 'Todo', statusType: 'unstarted', updatedAt: '2026-10-03' },
      ],
    };
    const { source, calls } = scripted(
      { list_issues: (args) => ({ issues: byState[args['state'] as string] ?? [] }) },
      { teams: [{ key: 'ENG', repo: { path: '/repos/app', baseBranch: 'main' } }] },
    );
    const tickets = await source.list();
    assert.deepEqual(calls.map((c) => c.args['state']), ['triage', 'backlog', 'unstarted', 'started']);
    assert.ok(calls.every((c) => c.args['assignee'] === 'me'));
    assert.deepEqual(tickets.map((t) => t.key), ['ENG-2', 'ENG-1']);
    assert.deepEqual(
      { ...tickets[0], fetchedAt: undefined },
      {
        key: 'ENG-2', source: 'linear', summary: 'Two', description: null, type: 'Feature', status: 'In Progress',
        phase: null, points: 3, url: 'https://linear.app/x/issue/ENG-2/two', assignees: ['robert'], assignedToMe: null, repo: '/repos/app',
        fetchedAt: undefined,
      },
    );
  });

  it('searches by words and the Assignment boxes, marking which issues are mine', async () => {
    const issues = [
      { id: 'ENG-1', title: 'Mine', statusType: 'started', assignee: 'Ari Lane', updatedAt: '2026-10-04' },
      { id: 'ENG-2', title: 'Theirs', statusType: 'backlog', assignee: 'Ada', updatedAt: '2026-10-03' },
      { id: 'ENG-3', title: 'Nobody', statusType: 'backlog', assignee: null, updatedAt: '2026-10-02' },
      { id: 'ENG-4', title: 'Shipped', statusType: 'completed', assignee: null, updatedAt: '2026-10-01' },
    ];
    const { source, calls } = scripted({
      list_issues: (args) => ({ issues: args['assignee'] === 'me' ? issues.filter((i) => i.assignee === 'Ari Lane') : issues }),
      get_user: () => ({ name: 'Ari Lane', email: 'ari@x.io' }),
    });
    const found = await source.searchTickets({ text: 'login', mine: true, unassigned: true });
    assert.deepEqual(found.map((t) => [t.key, t.assignedToMe]), [['ENG-1', true], ['ENG-3', false]]);
    assert.ok(calls.filter((c) => c.tool === 'list_issues').every((c) => c.args['query'] === 'login'));

    calls.length = 0;
    await source.searchTickets({ text: '', mine: true, unassigned: false });
    const asked = calls.filter((c) => c.tool === 'list_issues');
    assert.deepEqual(asked.map((c) => c.args['assignee']), ['me'], 'mine only is asked of Linear');
    assert.equal(asked[0]!.args['query'], undefined);

    const everyone = await source.searchTickets({ text: '', mine: false, unassigned: false });
    assert.deepEqual(everyone.map((t) => t.key), ['ENG-1', 'ENG-2', 'ENG-3']);
    const nobody = await source.searchTickets({ text: '', mine: false, unassigned: true });
    assert.deepEqual(nobody.map((t) => t.key), ['ENG-3']);
  });

  it('finds unassigned issues behind a full page of other people\'s, reading on by cursor', async () => {
    const theirs = Array.from({ length: 250 }, (_, i) => ({ id: `ENG-${100 + i}`, title: 'Theirs', statusType: 'backlog', assignee: 'Ada', updatedAt: '2026-10-28' }));
    const nobody = { id: 'ENG-3', title: 'Nobody', statusType: 'backlog', assignee: null, updatedAt: '2026-10-02' };
    const mine = { id: 'ENG-1', title: 'Mine', statusType: 'started', assignee: 'Ari Lane', updatedAt: '2026-10-01' };
    const { source, calls } = scripted({
      list_issues: (args) =>
        args['assignee'] === 'me' ? { issues: [mine] }
          : args['cursor'] === 'page-2' ? { issues: [nobody, mine], pageInfo: { hasNextPage: false, endCursor: null } }
            : { issues: theirs, pageInfo: { hasNextPage: true, endCursor: 'page-2' } },
      get_user: () => ({ name: 'Ari Lane' }),
    });
    const found = await source.searchTickets({ text: '', mine: true, unassigned: true });
    assert.deepEqual(found.map((t) => t.key), ['ENG-3', 'ENG-1']);
    assert.deepEqual(calls.filter((c) => c.tool === 'list_issues' && c.args['assignee'] !== 'me').map((c) => c.args['cursor']), [undefined, 'page-2']);
  });

  it('keeps the first page when Linear will not read on', async () => {
    const nobody = { id: 'ENG-3', title: 'Nobody', statusType: 'backlog', assignee: null };
    const { source } = scripted({
      list_issues: (args) => {
        if (args['cursor']) throw new Error('Unknown argument cursor');
        return { issues: [nobody], cursor: 'next', hasNextPage: true };
      },
      get_user: () => ({ name: 'Ari Lane' }),
    });
    assert.deepEqual((await source.searchTickets({ text: '', mine: false, unassigned: true })).map((t) => t.key), ['ENG-3']);
  });

  it('moves an issue by the status name its team spells, and says which names the team has when none match', async () => {
    const { source, calls } = scripted({ list_issue_statuses: () => STATUSES, save_issue: () => ({ id: 'ENG-2' }) }, { inProgressStatuses: ['in progress'] });
    await source.markInProgress('ENG-2');
    assert.deepEqual(calls.at(-1), { tool: 'save_issue', args: { id: 'ENG-2', state: 'In Progress' } });
    assert.equal(calls[0]?.args['team'], 'ENG');

    const { source: strict } = scripted({ list_issue_statuses: () => STATUSES }, { reviewStatuses: ['Code Review'] });
    await assert.rejects(strict.markDone('ENG-2', { prUrl: null, summary: null }), /no Code Review status\. Its team has: In Review, In Progress, Todo/);
  });

  it('marks done with a comment, the PR as a link, and the review status', async () => {
    const { source, calls } = scripted({ list_issue_statuses: () => STATUSES, save_comment: () => ({}), save_issue: () => ({}) });
    await source.markDone('ENG-2', { prUrl: 'https://github.com/a/b/pull/7', summary: 'Added it.' });
    assert.deepEqual(calls.slice(1), [
      { tool: 'save_comment', args: { issueId: 'ENG-2', body: 'Pull request: https://github.com/a/b/pull/7\n\nAdded it.' } },
      { tool: 'save_issue', args: { id: 'ENG-2', state: 'In Review', links: [{ url: 'https://github.com/a/b/pull/7', title: 'Pull request' }] } },
    ]);
  });

  it('creates an issue assigned to me, keeping only labels the team has and mapping the priority', async () => {
    const { source, calls } = scripted({
      list_issue_labels: () => ({ labels: [{ name: 'Feature' }, { name: 'Bug' }] }),
      save_issue: () => ({ id: 'ENG-730', url: 'https://linear.app/x/issue/ENG-730/saved' }),
    });
    const made = await source.createIssue({
      project: 'ENG', issueType: 'Issue', summary: 'Saved filters', description: 'Why', labels: ['feature', 'made-up'], priority: 'High',
    });
    assert.deepEqual(made, { key: 'ENG-730', url: 'https://linear.app/x/issue/ENG-730/saved' });
    assert.deepEqual(calls.at(-1), {
      tool: 'save_issue',
      args: { team: 'ENG', title: 'Saved filters', description: 'Why', assignee: 'me', priority: 2, labels: ['Feature'] },
    });
  });

  it('puts a required label on when the team has it, and reports it back when the team does not', async () => {
    const input = { project: 'ENG', issueType: 'Issue', summary: 'Sign-in', description: 'Why', labels: ['bug'], priority: null, required: ['unconfirmed'] };
    const made = () => ({ id: 'ENG-731', url: 'https://linear.app/x/issue/ENG-731/sign-in' });
    const { source, calls } = scripted({ list_issue_labels: () => ({ labels: [{ name: 'Bug' }, { name: 'Unconfirmed' }] }), save_issue: made });
    assert.deepEqual(await source.createIssue(input), { key: 'ENG-731', url: 'https://linear.app/x/issue/ENG-731/sign-in' });
    assert.deepEqual(calls.at(-1)?.args['labels'], ['Bug', 'Unconfirmed']);
    const { source: without } = scripted({ list_issue_labels: () => ({ labels: [{ name: 'Bug' }] }), save_issue: made });
    assert.deepEqual(await without.createIssue(input), { key: 'ENG-731', url: 'https://linear.app/x/issue/ENG-731/sign-in', unlabelled: ['unconfirmed'] });
  });

  it('reads an issue with its comments and the PRs already linked to it', async () => {
    const { source } = scripted({
      get_issue: () => ({
        id: 'ENG-2', title: 'Two', description: 'Do it.', status: 'Todo',
        attachments: [{ url: 'https://github.com/a/b/pull/7' }, { url: 'https://figma.com/x' }],
      }),
      list_comments: () => ({ comments: [{ body: 'Use the old API.', user: { displayName: 'quincy' } }, { body: ' ' }] }),
    });
    const detail = await source.get('ENG-2');
    assert.equal(detail.body, '### Description\n\nDo it.\n\n### Comments\n\n**quincy:** Use the old API.');
    assert.deepEqual(detail.pullRequestUrls, ['https://github.com/a/b/pull/7']);
  });
});

describe('LinearSource.isFinished', () => {
  it('knows a ticket is finished by its state type: completed or canceled, not open or by name', async () => {
    const types: Record<string, string> = { 'ENG-1': 'completed', 'ENG-2': 'canceled', 'ENG-3': 'started', 'ENG-4': 'unstarted' };
    const { source } = scripted({ get_issue: (a) => ({ id: a['id'], status: 'Done', statusType: types[String(a['id'])] }) });
    assert.equal(await source.isFinished('ENG-1'), true);
    assert.equal(await source.isFinished('ENG-2'), true);
    assert.equal(await source.isFinished('ENG-3'), false);
    assert.equal(await source.isFinished('ENG-4'), false);
  });
});

describe('Linear helpers', () => {
  it('reads the team from an identifier', () => {
    assert.equal(teamOf('ENG-689'), 'ENG');
    assert.equal(teamOf('eng-1'), 'ENG');
  });

  it('finds the created issue in JSON or in words', () => {
    assert.deepEqual(createdIssue('{"id":"ENG-5","url":"u"}', 'ENG'), { key: 'ENG-5', url: 'u' });
    assert.deepEqual(createdIssue('{"id":"9442a7c7-uuid","identifier":"ENG-6"}', 'ENG'), { key: 'ENG-6', url: null });
    assert.deepEqual(createdIssue('Created issue ENG-7: Saved filters', 'ENG'), { key: 'ENG-7', url: null });
    assert.equal(createdIssue('{"ok":true}', 'ENG'), null);
  });
});
