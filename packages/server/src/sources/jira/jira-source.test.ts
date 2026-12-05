import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DEFAULT_CONFIG } from '../../config.js';
import { JiraSource, isIssueKey, searchQuery } from './jira-source.js';

/** A Jira source whose MCP server is a script: each tool answers from `answers`, and every call is kept. */
function scripted(answers: Record<string, (args: Record<string, unknown>) => unknown>, projects: string[] = []) {
  const cfg = structuredClone(DEFAULT_CONFIG);
  cfg.jira = { ...cfg.jira, enabled: true, projects: projects.map((key) => ({ key, repo: null })) };
  cfg.tracker = 'jira';
  const calls: Array<{ tool: string; args: Record<string, unknown> }> = [];
  const source = new JiraSource(cfg);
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

const SITE = {
  getAccessibleAtlassianResources: () => [{ id: 'cloud-1', url: 'https://acme.atlassian.net', scopes: ['read:jira-work'] }],
};

const EVERYONE = { mine: false, unassigned: false };
const words = (text: string) => ({ text, ...EVERYONE });

describe('JiraSource', () => {
  it('reads every page of projects the account can see', async () => {
    const page = Array.from({ length: 50 }, (_, i) => ({ key: `P${i}`, name: `Project ${i}` }));
    const { source, calls } = scripted({
      ...SITE,
      getVisibleJiraProjects: (args) =>
        args['startAt'] === 0
          ? { values: page, isLast: false, total: 51 }
          : { values: [{ key: 'LAST', name: 'Last project' }], isLast: true, total: 51 },
    });
    const found = await source.searchProjects('');
    assert.equal(found.length, 51);
    assert.equal(found.at(-1)?.key, 'LAST');
    const pages = calls.filter((c) => c.tool === 'getVisibleJiraProjects');
    assert.deepEqual(pages.map((c) => c.args['startAt']), [0, 50]);
    assert.ok(pages.every((c) => c.args['cloudId'] === 'cloud-1' && c.args['maxResults'] === 50));
  });

  it('searches open issues by words, whoever has them, and finds a typed key on its own', async () => {
    const issue = (key: string, summary: string) => ({ key, fields: { summary, project: { key: key.split('-')[0] }, status: { name: 'To Do' } } });
    const { source, calls } = scripted({
      ...SITE,
      searchJiraIssuesUsingJql: () => ({ issues: [issue('AUTH-7', 'Mentions AUTH-142'), issue('AUTH-142', 'Token refresh')] }),
      getJiraIssue: () => issue('AUTH-142', 'Token refresh'),
    });
    const found = await source.searchTickets(words('auth-142'));
    assert.deepEqual(found.map((t) => t.key), ['AUTH-142', 'AUTH-7'], 'the typed key first, and only once');
    const jql = calls.find((c) => c.tool === 'searchJiraIssuesUsingJql')?.args['jql'];
    assert.equal(jql, 'text ~ "auth-142" AND statusCategory != Done ORDER BY updated DESC');
    assert.ok(!String(jql).includes('assignee'), 'search is not limited to your own issues');
  });

  it('knows a ticket is finished by its status category, not its name', async () => {
    const status = (name: string, key: string) => ({ key: 'AUTH-1', fields: { status: { name, statusCategory: { key } } } });
    const answers = new Map([['AUTH-1', status('Shipped', 'done')], ['AUTH-2', status('Done', 'indeterminate')]]);
    const { source } = scripted({ ...SITE, getJiraIssue: (a) => answers.get(String(a['issueIdOrKey'])) });
    assert.equal(await source.isFinished('AUTH-1'), true);
    assert.equal(await source.isFinished('AUTH-2'), false);
  });

  it('leaves out a typed key whose issue is done', async () => {
    const { source } = scripted({
      ...SITE,
      searchJiraIssuesUsingJql: () => ({ issues: [] }),
      getJiraIssue: () => ({ key: 'AUTH-12', fields: { summary: 'Shipped', project: { key: 'AUTH' }, status: { name: 'Done', statusCategory: { key: 'done' } } } }),
    });
    assert.deepEqual(await source.searchTickets(words('AUTH-12')), []);
  });

  it('keeps the words search when a typed key does not exist', async () => {
    const { source } = scripted({
      ...SITE,
      searchJiraIssuesUsingJql: () => ({ issues: [] }),
      getJiraIssue: () => {
        throw new Error('Issue does not exist');
      },
    });
    assert.deepEqual(await source.searchTickets(words('NOPE-1')), []);
  });

  it('searches only the chosen projects, even for a typed key', async () => {
    const { source, calls } = scripted({ ...SITE, searchJiraIssuesUsingJql: () => ({ issues: [] }) }, ['MP', 'AUTH']);
    assert.deepEqual(await source.searchTickets(words('OTHER-9')), []);
    assert.equal(calls.find((c) => c.tool === 'searchJiraIssuesUsingJql')?.args['jql'], 'project in (MP, AUTH) AND text ~ "OTHER-9" AND statusCategory != Done ORDER BY updated DESC');
    assert.ok(!calls.some((c) => c.tool === 'getJiraIssue'), 'a key from another project is not looked up');
  });

  it('marks each ticket as mine, someone else\'s, or unassigned', async () => {
    const issue = (key: string, assignee: { accountId: string; displayName: string } | null) => ({
      key,
      fields: { summary: key, project: { key: 'MP' }, status: { name: 'Backlog' }, assignee },
    });
    const { source } = scripted({
      ...SITE,
      atlassianUserInfo: () => ({ account_id: 'me-1' }),
      searchJiraIssuesUsingJql: () => ({
        issues: [issue('MP-1', { accountId: 'me-1', displayName: 'The user' }), issue('MP-2', { accountId: 'x-2', displayName: 'Ada' }), issue('MP-732', null)],
      }),
    }, ['MP']);
    const found = await source.searchTickets({ text: '', ...EVERYONE });
    assert.deepEqual(found.map((t) => [t.key, t.assignedToMe, t.assignees]), [
      ['MP-1', true, ['The user']],
      ['MP-2', false, ['Ada']],
      ['MP-732', false, []],
    ]);
  });

  it('leaves mine unknown when it cannot tell who is signed in, but still knows unassigned', async () => {
    const { source } = scripted({
      ...SITE,
      searchJiraIssuesUsingJql: () => ({
        issues: [
          { key: 'MP-1', fields: { project: { key: 'MP' }, assignee: { accountId: 'x-2', displayName: 'Ada' } } },
          { key: 'MP-2', fields: { project: { key: 'MP' }, assignee: null } },
        ],
      }),
    }, ['MP']);
    const found = await source.searchTickets({ text: '', ...EVERYONE });
    assert.deepEqual(found.map((t) => t.assignedToMe), [null, false]);
  });
});

describe('Jira ticket search query', () => {
  it('quotes what was typed so it cannot break out of the query', () => {
    assert.equal(searchQuery(words('say "hi" \\ there'), []), 'text ~ "say \\"hi\\" \\\\ there" AND statusCategory != Done ORDER BY updated DESC');
  });

  it('needs words or chosen projects, so an empty search never reads the whole site', () => {
    assert.equal(searchQuery(words('  '), []), null);
    assert.equal(searchQuery(words(''), ['MP']), 'project in (MP) AND statusCategory != Done ORDER BY updated DESC');
  });

  it('turns the Assignment boxes into an assignee clause', () => {
    const jql = (mine: boolean, unassigned: boolean) => searchQuery({ text: 'login', mine, unassigned }, ['MP']);
    const around = (clause: string) => `project in (MP) AND ${clause}text ~ "login" AND statusCategory != Done ORDER BY updated DESC`;
    assert.equal(jql(true, false), around('assignee = currentUser() AND '));
    assert.equal(jql(true, true), around('(assignee = currentUser() OR assignee is EMPTY) AND '));
    assert.equal(jql(false, true), around('assignee is EMPTY AND '));
    assert.equal(jql(false, false), around(''));
  });

  it('knows an issue key from words', () => {
    assert.ok(isIssueKey('AUTH-142'));
    assert.ok(isIssueKey(' web_2-9 '));
    assert.ok(!isIssueKey('fix login'));
    assert.ok(!isIssueKey('142'));
  });
});
