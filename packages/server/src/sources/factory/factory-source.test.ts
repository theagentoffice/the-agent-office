import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DEFAULT_CONFIG } from '../../config.js';
import { NeedsLoginError } from '../mcp-client.js';
import { FactoryWorkSource } from './factory-source.js';
import { createdWorkOrderKey } from './work-orders.js';

const USERS = [
  '38 user(s) (page 1 of 13)',
  '',
  'Ari Lane (ari@example.com) [user id: 00000000-0000-4000-8000-000000000001] (current user)',
  'Sam Okafor (sam@example.com) [user id: 00000000-0000-4000-8000-000000000002]',
].join('\n');

const LIST = `Entity type: work_order
{
  "items": [
    {
      "work_order_number": 695,
      "title": "Upgrade Outdated Frontend Libraries",
      "status": "In Progress",
      "priority": "low",
      "type": "fix",
      "phase_number": 3,
      "assignee_name": "Ari Lane",
      "labels": ["Frontend"]
    },
    { "work_order_number": 18, "title": "Someone else's", "status": "In Progress", "assignee_name": "Sam Okafor" },
    { "work_order_number": 21, "title": "Up for grabs", "status": "Ready", "phase_number": null, "assignee_name": null }
  ],
  "total_items": 3,
  "page": 1,
  "page_size": 100
}`;

const DETAIL = `Entity type: work_order
Created: 2026-06-24T19:14:44.211217Z
Metadata (null means unknown or no value): {"work_order_number": 695, "status": "In Review", "pull_requests": []}

WO-695: Upgrade Outdated Frontend Libraries
Work Order ID: 00000000-0000-4000-8000-0000000000cc
Status: In Review  Priority: low
Type: fix
Assignee: ari@example.com
Pull requests:
  corp-org/sample-app #1797: fix(frontend, WO-695): upgrade [github, Closed] https://github.com/corp-org/sample-app/pull/1797

Description:
## Summary

Bump the libraries.`;

const ORG = 'https://api.factory.8090.dev/v3/mcp/org/00000000-0000-4000-8000-0000000000aa';

function scripted(answers: Record<string, (args: Record<string, unknown>) => string>, assignee: string | null = null) {
  const cfg = structuredClone(DEFAULT_CONFIG);
  cfg.factory = { ...cfg.factory, enabled: true, mcpUrl: ORG, projectId: 'p1', projectName: 'Shop', filter: { ...cfg.factory.filter, assignee } };
  const calls: Array<{ tool: string; args: Record<string, unknown> }> = [];
  const source = new FactoryWorkSource(cfg);
  (source as unknown as { mcp: unknown }).mcp = {
    callText: async (tool: string, args: Record<string, unknown>) => {
      calls.push({ tool, args });
      const answer = answers[tool];
      if (!answer) throw new Error(`unexpected ${tool}`);
      return answer(args);
    },
    callTool: async (tool: string, args: Record<string, unknown>) => {
      calls.push({ tool, args });
      return { content: [] };
    },
    close: async () => undefined,
  };
  return { source, calls, cfg };
}

const P1 = { project_id: 'p1' };

describe('FactoryWorkSource', () => {
  it('makes a work order from an issue report\'s ticket, in 8090\'s lowercase names, and links it by its number', async () => {
    const { source, calls } = scripted({ create_item: () => 'Created work order\n{"work_order_number": 702, "title": "Cart: total"}' });
    const made = await source.createWorkOrder({ title: 'Cart: total', description: 'D', type: 'Fix', priority: 'High' });
    assert.deepEqual(calls, [{ tool: 'create_item', args: { entity_type: 'work_order', title: 'Cart: total', description: 'D', type: 'fix', priority: 'high', ...P1 } }]);
    assert.deepEqual(made, { key: 'WO-702', url: 'https://factory.8090.ai/project/p1/work-orders/702' });
    assert.equal(createdWorkOrderKey('Created WO-88: Cart: total'), 'WO-88');
  });

  it('says a work order was made when 8090 doesn\'t say its number, so it isn\'t filed twice', async () => {
    const { source, calls } = scripted({ create_item: () => 'Done.' });
    assert.deepEqual(await source.createWorkOrder({ title: 'T', description: 'D', type: null, priority: null }), { key: 'a new work order', url: 'https://factory.8090.ai/project/p1/work-orders' });
    assert.deepEqual(calls[0]!.args, { entity_type: 'work_order', title: 'T', description: 'D', ...P1 }, '8090 picks its own type and priority');
  });

  it('lists my work orders plus unassigned ones, dropping everyone else', async () => {
    const { source, calls } = scripted({ list_users: () => USERS, list_items: () => LIST });

    const tickets = await source.list();

    const listCall = calls.find((c) => c.tool === 'list_items');
    assert.equal(listCall?.args['entity_type'], 'work_order');
    assert.equal(listCall?.args['assignee'], undefined);
    assert.deepEqual(tickets.map((t) => [t.key, t.assignedToMe]), [['WO-695', true], ['WO-21', false]]);
    assert.equal(tickets[0]?.summary, 'Upgrade Outdated Frontend Libraries');
    assert.equal(tickets[0]?.status, 'in_progress');
    assert.equal(tickets[0]?.phase, '3');
    assert.deepEqual(tickets[0]?.assignees, ['Ari Lane']);
    assert.deepEqual(tickets[1]?.assignees, []);
  });

  it('reads every page of the project', async () => {
    const page = (n: number, total: number) =>
      `{"items": [{"work_order_number": ${n}, "title": "WO ${n}", "assignee_name": null}], "total_items": ${total}}`;
    const { source, calls } = scripted({
      list_users: () => USERS,
      list_items: (args) => page(Number(args['page']), 2),
    });

    const tickets = await source.list();

    assert.deepEqual(calls.filter((c) => c.tool === 'list_items').map((c) => c.args['page']), [1, 2]);
    assert.deepEqual(tickets.map((t) => t.key), ['WO-1', 'WO-2']);
  });

  it('filters a configured assignee on the server, resolving a display name to an email', async () => {
    const { source, calls } = scripted(
      { list_users: () => USERS.split('\n').slice(3).join('\n'), list_items: () => LIST },
      'Sam Okafor',
    );

    await source.list();

    assert.equal(calls.find((c) => c.tool === 'list_items')?.args['assignee'], 'sam@example.com');
  });

  it('searches every work order by words and the Assignment boxes', async () => {
    const { source } = scripted({ list_users: () => USERS, list_items: () => LIST });
    const keys = async (text: string, mine: boolean, unassigned: boolean) =>
      (await source.searchTickets({ text, mine, unassigned })).map((t) => [t.key, t.assignedToMe]);

    assert.deepEqual(await keys('', false, false), [['WO-695', true], ['WO-18', false], ['WO-21', false]]);
    assert.deepEqual(await keys('', false, true), [['WO-21', false]]);
    assert.deepEqual(await keys('', true, false), [['WO-695', true]]);
    assert.deepEqual(await keys('', true, true), [['WO-695', true], ['WO-21', false]]);
    assert.deepEqual(await keys('grabs', false, false), [['WO-21', false]]);
    assert.deepEqual(await keys('wo-18', true, false), []);
  });

  it('reads a work order through read_item', async () => {
    const { source, calls } = scripted({ read_item: () => DETAIL });

    const detail = await source.get('WO-695');

    assert.deepEqual(calls[0]?.args, { entity_type: 'work_order', id: 695, ...P1 });
    assert.equal(detail.ticket.key, 'WO-695');
    assert.equal(detail.ticket.url, 'https://factory.8090.ai/project/p1/work-orders/695');
    assert.equal(detail.ticket.status, 'in_review');
    assert.equal(detail.body, '## Summary\n\nBump the libraries.');
    assert.deepEqual(detail.pullRequestUrls, ['https://github.com/corp-org/sample-app/pull/1797']);
  });

  it('writes status and PR links through edit_item', async () => {
    const { source, calls } = scripted({ edit_item: () => 'ok', add_comment: () => 'ok' });

    await source.markInProgress('WO-695');
    await source.markDone('WO-695', { prUrl: 'https://github.com/o/r/pull/1', summary: 'Done.' });

    assert.deepEqual(
      calls.map((c) => [c.tool, c.args]),
      [
        ['edit_item', { entity_type: 'work_order', id: 695, status: 'in_progress', ...P1 }],
        ['edit_item', { entity_type: 'work_order', id: 695, link_pull_request_url: 'https://github.com/o/r/pull/1', ...P1 }],
        ['add_comment', { entity_type: 'work_order', entity_id: '695', message: 'Done.', ...P1 }],
        ['edit_item', { entity_type: 'work_order', id: 695, status: 'in_review', ...P1 }],
      ],
    );
  });

  it('names the picked project on every call, since the organization connection starts with none (ASK-318)', async () => {
    const { source, calls } = scripted({ list_users: () => USERS, list_items: () => LIST });
    const tickets = await source.list();
    assert.deepEqual(calls.map((c) => c.args['project_id']), ['p1', 'p1']);
    assert.equal(tickets[0]?.url, 'https://factory.8090.ai/project/p1/work-orders/695');
  });

  it('asks for a project before calling 8090 when none is picked', async () => {
    const { source, calls, cfg } = scripted({ list_users: () => USERS, list_items: () => LIST });
    cfg.factory.projectId = null;
    await assert.rejects(source.list(), (err: Error) => err instanceof NeedsLoginError && /Pick your 8090 project/.test(err.message));
    assert.deepEqual(calls, []);
  });

  it('lists every page of the projects this sign-in can use', async () => {
    const pages: Record<number, string> = {
      1: 'Session project: none selected\n\n2 project(s), page 1 of 2\n\nCorp Flow (00000000-0000-4000-8000-0000000000bb); repositories: none',
      2: 'Session project: Corp Flow (00000000-0000-4000-8000-0000000000bb)\n\n2 project(s), page 2 of 2\n\nShop (beta) (11111111-1111-4111-8111-111111111111); repositories: https://github.com/o/shop',
    };
    const { source, calls } = scripted({ list_projects: (args) => pages[Number(args['page'])]! });
    assert.deepEqual(await source.listProjects(), [
      { id: '00000000-0000-4000-8000-0000000000bb', name: 'Corp Flow' },
      { id: '11111111-1111-4111-8111-111111111111', name: 'Shop (beta)' },
    ]);
    assert.deepEqual(calls.map((c) => c.args), [{ page: 1 }, { page: 2 }], 'listing projects needs no project');
  });

  it('keeps a worker\'s 8090 calls in the office\'s project, even one that names another', async () => {
    const { source, calls } = scripted({});
    const tools = source.workerTools()!;
    await tools.callTool('read_item', { entity_type: 'work_order', id: 5 });
    await tools.callTool('edit_item', { entity_type: 'work_order', id: 6, status: 'done', project_id: 'p2' });
    assert.deepEqual(calls.map((c) => c.args['project_id']), ['p1', 'p1']);
  });

  it('keeps back the tools that list or switch projects from workers', async () => {
    const { source, calls } = scripted({});
    (source as unknown as { mcp: { listTools: () => Promise<Array<{ name: string }>> } }).mcp.listTools = async () =>
      ['read_item', 'list_projects', 'switch_project'].map((name) => ({ name }));
    const tools = source.workerTools()!;
    assert.deepEqual((await tools.listTools()).map((t) => t.name), ['read_item']);
    const refused = await tools.callTool('switch_project', { project_id: 'p2' });
    assert.equal(refused.isError, true);
    assert.deepEqual(calls, [], 'nothing reaches 8090');
  });

  it('gives workers no 8090 tools until there is an organization address and a project', () => {
    const { source, cfg } = scripted({});
    cfg.factory.mcpUrl = '';
    assert.equal(source.workerTools(), null);
    cfg.factory.mcpUrl = ORG;
    cfg.factory.projectId = null;
    assert.equal(source.workerTools(), null, 'signed in, but no project picked yet');
  });

  it('connects to a new address once it is saved', async () => {
    const { source, cfg } = scripted({});
    const before = (source as unknown as { mcp: unknown }).mcp;
    await source.reset();
    assert.equal((source as unknown as { mcp: unknown }).mcp, before, 'the same address keeps its connection');
    cfg.factory.mcpUrl = 'https://api.factory.8090.dev/v3/mcp/org/22222222-2222-4222-8222-222222222222';
    await source.reset();
    assert.notEqual((source as unknown as { mcp: unknown }).mcp, before);
  });

  it('names the project in a worker\'s brief', () => {
    const { source } = scripted({});
    const brief = source.brief(
      { ticket: { key: 'WO-695', summary: 'Upgrade', type: 'fix', phase: null } as never, body: 'B', pullRequestUrls: [] },
      { branch: 'b', baseBranch: 'main', worktreePath: '/w', repoPath: '/r', note: null } as never,
    );
    assert.match(brief, /8090 project: Shop \(project_id p1\)/);
    assert.match(brief, /runs every 8090 tool call in project_id "p1"/);
  });
});
