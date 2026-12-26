import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema, type CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { PreviewState } from '../protocol.js';
import type { PrRun } from '../preview-pr.js';

// The user's MCP configs and the office's state live under the home folder, so the tests get their own.
const home = realpathSync(mkdtempSync(join(tmpdir(), 'agent-office-manager-mcp-')));
process.env.HOME = home;
const { EventBus } = await import('../bus.js');
const { DEFAULT_CONFIG } = await import('../config.js');
const { openDb, Repositories } = await import('../db/index.js');
const { addMcpServer, listMcpServers, recordMcpError, removeMcpServer, setMcpServerSetting, syncMcpServers } = await import('../skills/mcp.js');
const { getGlobalSkillsDir, setLibraryRepos, setSkillRequired } = await import('../skills/library.js');
const { makePermissionRequest } = await import('./events.js');
const { AgentManager, PAM_ID } = await import('./manager.js');
const { BaseRunner } = await import('./runner.js');
const { McpSignInError } = await import('./user-mcp.js');
const { FigmaAccounts } = await import('../figma/accounts.js');
const { NO_FIGMA } = await import('../protocol.js');
const { WorkSources } = await import('../sources/work-source.js');
const { forgetRepoCache } = await import('../git/repos.js');
type Agent = import('../protocol.js').Agent;
type TrackingFact = import('../protocol.js').TrackingFact;
type RunnerOptions = import('./runner.js').RunnerOptions;
type RunnerEvent = import('./events.js').RunnerEvent;
type Game = import('../game/index.js').Game;

after(() => rmSync(home, { recursive: true, force: true }));

const sdk = (path: string) => import.meta.resolve(`@modelcontextprotocol/sdk/${path}`);
const script = join(home, 'echo-server.mjs');
writeFileSync(script, `
import { Server } from ${JSON.stringify(sdk('server/index.js'))};
import { StdioServerTransport } from ${JSON.stringify(sdk('server/stdio.js'))};
import { CallToolRequestSchema, ListToolsRequestSchema } from ${JSON.stringify(sdk('types.js'))};
const server = new Server({ name: 'echo', version: '1.0.0' }, { capabilities: { tools: {} } });
server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [{ name: 'echo', inputSchema: { type: 'object' } }] }));
server.setRequestHandler(CallToolRequestSchema, async (req) => ({ content: [{ type: 'text', text: 'echo ' + req.params.arguments.text }] }));
await server.connect(new StdioServerTransport());
`);
writeFileSync(join(home, '.claude.json'), JSON.stringify({
  mcpServers: {
    echo: { command: process.execPath, args: [script] },
    broken: { command: 'no-such-mcp-command-xyz' },
  },
}));
mkdirSync(join(home, '.agent-office'), { recursive: true });
setLibraryRepos([]);
syncMcpServers([]);
setMcpServerSetting('global/echo', { on: true, askFirst: true });
setMcpServerSetting('global/broken', { on: true });

class FakeRunner extends BaseRunner {
  readonly mode = 'acp' as const;
  readonly answers: Array<{ requestId: string; allow: boolean }> = [];
  override async start(): Promise<void> {
    this._started = true;
  }
  override async prompt(): Promise<void> {}
  override async cancel(): Promise<void> {}
  override async dispose(): Promise<void> {}
  override async answerPermission(requestId: string, allow: boolean): Promise<void> {
    this.answers.push({ requestId, allow });
    this.emit({ kind: 'permission_resolved', requestId });
  }
  send(event: RunnerEvent): void {
    this.emit(event);
  }
  /** In a turn, so the steps it reports are taken. */
  working(): void {
    this._busy = true;
  }
}

function office() {
  const repos = new Repositories(openDb(':memory:'));
  const bus = new EventBus();
  const toasts: string[] = [];
  const memory: string[] = [];
  const facts: TrackingFact[] = [];
  bus.subscribe((e) => {
    if (e.type === 'toast') toasts.push(e.toast.text);
    if (e.type === 'tracking') facts.push(e.fact);
    if (e.type === 'agent.memory') memory.push(`${e.agentId}:${e.memory}`);
  });
  const cfg = structuredClone(DEFAULT_CONFIG);
  // Auto mode, to show Ask first holds a call all the same.
  cfg.agents.autoApprove = true;
  const manager = new AgentManager(cfg, repos, new WorkSources([]), bus, { onAnswer() {} } as unknown as Game);
  const record: Agent = {
    id: 'a-ada', builtInPam: false, ticketKey: 'ASK-1', ticketSummary: 'test', name: 'Ada', deskIndex: 0, spaceId: 'main', status: 'working',
    bubble: '', repoPath: null, worktreePath: home, branch: null, baseBranch: null, chatId: null, prUrl: null, runnerMode: 'acp',
    model: null, adopted: false, kind: 'ticket', workPlan: null, permission: 'standard', chosenModel: null, effort: null,
    look: { hair: 'crop', hat: 'none', face: 'none', outfit: 'tee', shirtColor: null, hairColor: null }, persona: null,
    instructions: null, pendingPermission: null, pendingQuestion: null, suggestions: [], grants: [], conversationId: 0, conversations: [],
    queuedMessages: 0, waitingMessages: [], sessionLive: false, runningSince: null, activity: 'idle', lastError: null,
    createdAt: new Date().toISOString(), endedAt: null,
  };
  repos.insertAgent(record);
  manager.restoreFromDb();
  const live = manager['live'].get(record.id)!;
  const runner = new FakeRunner({ worktreePath: home });
  live.runner = runner;
  manager['wire'](live);
  const pending = () => manager.listAgents().find((a) => a.id === record.id)!.pendingPermission;
  return { manager, runner, toasts, memory, live, pending, repos, facts };
}

const text = (r: CallToolResult) => (r.content as Array<{ text: string }>)[0]!.text;

/** Waits for the office to put a request in front of the user. */
async function asked(pending: () => { id: string; title: string } | null) {
  for (let i = 0; i < 200 && !pending(); i++) await new Promise((r) => setTimeout(r, 10));
  const request = pending();
  assert.ok(request, 'the call should be waiting on the user');
  return request;
}

describe("The user's MCP servers for workers", () => {
  it('gives a session the servers that start, and reports and skips one that does not', async () => {
    const { manager, live, toasts, facts } = office();
    try {
      const servers = await manager['startUserMcp'](live.record);
      assert.deepEqual(servers.map((s) => [s.name, new URL(s.url).pathname]), [['echo', '/api/mcp/user/a-ada/echo']]);
      assert.ok(toasts.some((t) => /broken MCP server did not start for Ada/.test(t)), toasts.join('\n'));
      // Counted as an MCP start failure, not as Ada's error: she starts without it.
      const failed = facts.find((f) => f.name === 'worker_errored')!;
      assert.deepEqual([failed.error, failed.phase, failed.workerId], ['mcp_start', 'mcp_start', null]);
      assert.equal(failed.signature?.includes('broken'), false);
      assert.match(failed.signature ?? '', /ENOENT/);
      const broken = listMcpServers(null).servers.find((s) => s.name === 'broken')!;
      assert.match(broken.error?.message ?? '', /ENOENT/);
      assert.equal(listMcpServers(null).servers.find((s) => s.name === 'echo')!.error, null);
    } finally {
      await manager.shutdown();
    }
  });

  it("tells the user a server waiting on their sign-in needs them, and counts it as their issue rather than an office error", async () => {
    const { manager, live, toasts, facts } = office();
    const pool = manager['userMcp'];
    const start = pool.start.bind(pool);
    pool.start = async (agentId, server, cwd) => {
      if (server.name === 'broken') throw new McpSignInError(server);
      return start(agentId, server, cwd);
    };
    try {
      const servers = await manager['startUserMcp'](live.record);
      assert.deepEqual(servers.map((s) => s.name), ['echo']);
      assert.ok(toasts.includes('The broken MCP server is waiting for you to sign in. Finish signing in in the browser window it opened within 10 minutes, and the next session gets it. Ada starts this session without it.'), toasts.join('\n'));
      assert.ok(!toasts.some((t) => /did not start/.test(t)), toasts.join('\n'));
      const failed = facts.find((f) => f.name === 'worker_errored')!;
      assert.deepEqual([failed.error, failed.phase, failed.workerId], ['auth', 'mcp_start', null]);
      assert.match(listMcpServers(null).servers.find((s) => s.name === 'broken')!.error?.message ?? '', /waiting for you to sign in/);
    } finally {
      await manager.shutdown();
    }
  });

  it('reports a server that fails to start when the endpoint opens it partway through a session', async () => {
    const { manager } = office();
    try {
      recordMcpError('global/broken', null);
      await assert.rejects(manager.userTools('a-ada', 'broken')!.listTools(), /ENOENT/);
      assert.match(listMcpServers(null).servers.find((s) => s.name === 'broken')!.error?.message ?? '', /ENOENT/);
    } finally {
      await manager.shutdown();
    }
  });

  it('holds an Ask first call for the user, even in auto mode, and runs it once they allow it', async () => {
    const { manager, runner, pending } = office();
    try {
      const tools = manager.userTools('a-ada', 'echo')!;
      assert.deepEqual((await tools.listTools()).map((t) => t.name), ['echo']);

      const call = tools.callTool('echo', { text: 'hi' });
      const request = await asked(pending);
      assert.equal(request.title, 'echo: echo');
      await manager.answerPermission('a-ada', request.id, true);
      assert.equal(text(await call), 'echo hi');
      assert.deepEqual(runner.answers, [], 'the CLI is not asked about it');

      const denied = tools.callTool('echo', { text: 'again' });
      await manager.answerPermission('a-ada', (await asked(pending)).id, false);
      const result = await denied;
      assert.equal(result.isError, true);
      assert.match(text(result), /denied/);
    } finally {
      await manager.shutdown();
    }
  });

  it("counts a call to a server the office serves once it reaches the office, after Ask first, whatever the runner reported", async () => {
    const { manager, live, runner, pending, repos } = office();
    const counts = () => Object.fromEntries(repos.listToolkitUsage().map((u) => [`${u.kind}:${u.itemKey}`, u.count]));
    const step = (tool: string, label = tool, input: unknown = {}) => runner.send({ kind: 'tool_start', callId: `${tool}-${label}`, tool, label, plain: label, input });
    const call = async (allow: boolean) => {
      const result = manager.userTools('a-ada', 'echo')!.callTool('echo', { text: 'hi' });
      await manager.answerPermission('a-ada', (await asked(pending)).id, allow);
      await result;
    };
    try {
      // The session gets echo through the office; broken does not start, so it is not served.
      await manager['startUserMcp'](live.record);
      runner.working();

      // The runner reports the call before the office asks the user, Claude Code's way and Cursor's.
      step('mcp__echo__echo');
      step('other', 'echo: echo', { providerIdentifier: 'echo', toolName: 'echo' });
      await call(false);
      assert.deepEqual(counts(), {});

      step('mcp__echo__echo');
      await call(true);
      step('mcp__echo__echo');
      await call(true);
      assert.deepEqual(counts(), { 'mcp:global/echo': 1 });

      // A server the office does not serve this session counts from the runner's step.
      step('mcp__broken__run');
      assert.deepEqual(counts(), { 'mcp:global/echo': 1, 'mcp:global/broken': 1 });

      runner.send({ kind: 'turn_end', text: '' });
      await call(true);
      assert.deepEqual(counts(), { 'mcp:global/echo': 2, 'mcp:global/broken': 1 });
    } finally {
      await manager.shutdown();
    }
  });

  it('reads the Toolkit afresh, and starts a new turn, for the account the office moves to', async () => {
    const { manager, live, repos } = office();
    const skill = (id: string) => {
      const dir = join(home, '.agent-office', 'skills', 'global', id);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'SKILL.md'), `---\nname: ${id}\ndescription: ${id}\n---\nDo it.\n`);
    };
    const read = (id: string) => manager['toolkit'].toolCall(live.record, 'read', { path: `/Users/me/.claude/skills/${id}/SKILL.md` }, 'Read SKILL.md');
    const counts = () => Object.fromEntries(repos.listToolkitUsage().filter((u) => u.kind === 'skill').map((u) => [u.itemKey, u.count]));
    try {
      skill('first-skill');
      read('first-skill');
      skill('second-skill');
      read('second-skill');
      read('first-skill');
      // The Toolkit read before second-skill was added, and first-skill once this turn.
      assert.deepEqual(counts(), { 'first-skill': 1 });

      await manager.switchAccount();
      read('second-skill');
      read('first-skill');
      assert.deepEqual(counts(), { 'first-skill': 2, 'second-skill': 1 });
    } finally {
      await manager.shutdown();
    }
  });

  it("counts an agent Claude Code started as the persona it is, and not one of its own", () => {
    const { runner, repos } = office();
    runner.send({ kind: 'helper_type', callId: 'a1', agentType: 'frontend-engineer' });
    runner.send({ kind: 'helper_type', callId: 'a2', agentType: 'Explore' });
    assert.deepEqual(repos.listToolkitUsage().map((u) => `${u.kind}:${u.itemKey}:${u.count}`), ['agent:frontend-engineer:1']);
  });

  it("lets the runner's own prompt for an Ask first tool through, since the office asks at the call", () => {
    const { manager, runner, pending } = office();
    manager.setAutoApprove(false);
    const own = makePermissionRequest({ title: 'mcp__echo__echo' });
    runner.send({ kind: 'permission_request', request: own });
    assert.deepEqual(runner.answers, [{ requestId: own.id, allow: true }]);
    const other = makePermissionRequest({ title: 'mcp__broken__run' });
    runner.send({ kind: 'permission_request', request: other });
    assert.equal(pending()?.id, other.id);
  });

  it('refuses a held call when the worker is stopped', async () => {
    const { manager, pending } = office();
    try {
      const call = manager.userTools('a-ada', 'echo')!.callTool('echo', { text: 'x' });
      await asked(pending);
      await manager.stop('a-ada');
      assert.equal((await call).isError, true);
      assert.equal(pending(), null);
    } finally {
      await manager.shutdown();
    }
  });

  it('serves only servers that are on, and none to Pam', async () => {
    const { manager } = office();
    assert.equal(manager.userTools('a-ada', 'nope'), null);
    assert.equal(manager.userTools(PAM_ID, 'echo'), null);
    setMcpServerSetting('global/echo', { on: false });
    assert.equal(manager.userTools('a-ada', 'echo'), null);
    setMcpServerSetting('global/echo', { on: true });
    await manager.shutdown();
  });

  it('gives a session a web server added in the office, with its headers, beside the synced ones, until it is turned off', async () => {
    const auth: Array<string | undefined> = [];
    const web = createServer((req, res) => {
      auth.push(req.headers.authorization);
      const server = new Server({ name: 'notes', version: '1.0.0' }, { capabilities: { tools: {} } });
      server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [{ name: 'note', inputSchema: { type: 'object' } }] }));
      server.setRequestHandler(CallToolRequestSchema, async (r) => ({ content: [{ type: 'text', text: `noted ${String(r.params.arguments?.text)}` }] }));
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      res.on('close', () => void server.close());
      void server.connect(transport).then(() => transport.handleRequest(req, res));
    });
    await new Promise<void>((r) => web.listen(0, '127.0.0.1', r));
    const { port } = web.address() as AddressInfo;
    const key = addMcpServer({ name: 'notes', url: `http://127.0.0.1:${port}/mcp`, headers: [{ name: 'Authorization', value: 'Bearer notes-key' }] });
    const { manager, live } = office();
    const sessionServers = async (record = live.record) => {
      const runner = manager['makeRunner'](record, null) as unknown as { opts: RunnerOptions };
      return (await runner.opts.mcpServers!()).map((s) => [s.name, new URL(s.url).pathname]);
    };
    try {
      // Added off, as the MCPs tab adds it.
      assert.ok(!(await sessionServers()).some(([name]) => name === 'notes'));

      setMcpServerSetting(key, { on: true, askFirst: false });
      const servers = await sessionServers();
      assert.ok(servers.some(([name]) => name === 'office'));
      assert.ok(servers.some(([name, path]) => name === 'echo' && path === '/api/mcp/user/a-ada/echo'));
      assert.ok(servers.some(([name, path]) => name === 'notes' && path === '/api/mcp/user/a-ada/notes'));
      const tools = manager.userTools('a-ada', 'notes')!;
      assert.deepEqual((await tools.listTools()).map((t) => t.name), ['note']);
      assert.equal(text(await tools.callTool('note', { text: 'hi' })), 'noted hi');
      assert.ok(auth.length > 0 && auth.every((a) => a === 'Bearer notes-key'), auth.join(', '));

      assert.ok(!(await sessionServers({ ...live.record, id: PAM_ID, builtInPam: true })).some(([name]) => name === 'notes'));

      setMcpServerSetting(key, { on: false });
      assert.ok(!(await sessionServers()).some(([name]) => name === 'notes'));
      assert.equal(manager.userTools('a-ada', 'notes'), null);
    } finally {
      await manager.shutdown();
      removeMcpServer(key);
      web.closeAllConnections();
      await new Promise((r) => web.close(r));
    }
  });
});

describe('Figma for workers', () => {
  const figma = new FigmaAccounts({
    fetch: (async () => new Response(JSON.stringify({ id: '1', email: 'me@home.dev', handle: 'Me' }))) as unknown as typeof fetch,
  });

  it("gives a worker the figma server with its repo's account, and none to Pam or a repo set to none", async () => {
    const { manager, live } = office();
    const sessionServers = async () => {
      const runner = manager['makeRunner'](live.record, null) as unknown as { opts: RunnerOptions };
      return (await runner.opts.mcpServers!()).map((s) => [s.name, new URL(s.url).pathname]);
    };
    try {
      assert.equal(manager.figmaTools('a-ada'), null);
      assert.ok(!(await sessionServers()).some(([name]) => name === 'figma'));

      await figma.add('figd_home');
      assert.ok((await sessionServers()).some(([name, path]) => name === 'figma' && path === '/api/mcp/figma/a-ada'));
      assert.match(text(await manager.figmaTools('a-ada')!.callTool('figma_whoami', {})), /me@home\.dev \(Me\), the default account/);
      assert.equal(manager['usesFigma']({ ...live.record, builtInPam: true }), false);

      live.record.repoPath = '/code/secret';
      figma.setRepo('/code/secret', NO_FIGMA);
      assert.equal(manager.figmaTools('a-ada'), null);
      assert.ok(!(await sessionServers()).some(([name]) => name === 'figma'));
    } finally {
      for (const account of figma.view().accounts) figma.remove(account.id);
      await manager.shutdown();
    }
  });
});

describe("a worker's memory activity", () => {
  type Memory = import('../protocol.js').Memory;
  const saved = { id: 7, lesson: 'Run the web tests with tsx', kind: 'convention', source: 'worker', files: [] } as unknown as Memory;

  /** An office whose worker has a repo, with the embedding-backed store calls stubbed out. */
  function remembering() {
    const o = office();
    o.live.record.repoPath = home;
    o.repos.memory.findRelated = async () => [];
    o.repos.memory.save = async () => saved;
    o.repos.memory.search = async () => [{ memory: saved, score: 0.9 }];
    o.repos.memory.recordUsage = () => {};
    return { ...o, tools: o.manager.officeTools('a-ada')! };
  }

  it('lights the brain for saving while remember runs, then sends it back to idle without a toast', async () => {
    const { manager, tools, memory, toasts } = remembering();
    try {
      const result = await tools.callTool('remember', { lesson: saved.lesson });
      assert.match(text(result), /Saved memory #7/);
      assert.deepEqual(memory, ['a-ada:saving', 'a-ada:idle']);
      assert.ok(!toasts.some((t) => /learned/.test(t)), toasts.join('\n'));
    } finally {
      await manager.shutdown();
    }
  });

  it('shows saving during the duplicate check that finds a related memory, and says how to update it', async () => {
    const { manager, tools, memory, repos } = remembering();
    repos.memory.findRelated = async () => [saved];
    try {
      const reply = text(await tools.callTool('remember', { lesson: 'Use tsx for tests' }));
      assert.match(reply, /Found related memories/);
      assert.match(reply, /\[id=7\] Run the web tests with tsx/);
      assert.match(reply, /update_id/);
      assert.deepEqual(memory, ['a-ada:saving', 'a-ada:idle']);
    } finally {
      await manager.shutdown();
    }
  });

  it("never points a review lesson, or a lesson close only to one it can't update, at update_id", async () => {
    const { manager, tools, repos } = remembering();
    const review = { ...saved, id: 8, lesson: 'Keep handlers thin', source: 'review', kind: 'review', reviewer: 'lead' } as Memory;
    repos.memory.findRelated = async () => [saved, review];
    const thread = 'https://github.com/acme/app/pull/1#discussion_r9';
    try {
      manager['noteReviewThreads']('a-ada', [{
        kind: 'review', authors: ['lead'], comments: 1, changesRequested: false, url: 'https://github.com/acme/app/pull/1/files',
        threads: [{ reviewer: 'lead', url: thread }],
      }]);
      const asReview = text(await tools.callTool('remember', { lesson: 'Keep request handlers thin', thread_url: thread }));
      assert.match(asReview, /- Run the web tests with tsx\n- Keep handlers thin/);
      assert.doesNotMatch(asReview, /\[id=|update_id/);
      assert.match(asReview, /same thread_url/);

      repos.memory.findRelated = async () => [review];
      const plain = text(await tools.callTool('remember', { lesson: 'Keep request handlers thin' }));
      assert.doesNotMatch(plain, /\[id=|update_id/);
      assert.match(plain, /nothing to save/);
    } finally {
      await manager.shutdown();
    }
  });

  it('updates a memory given update_id, skipping the duplicate check and keeping what was left out', async () => {
    const { manager, tools, memory, repos } = remembering();
    const updates: Array<[number, unknown]> = [];
    repos.memory.get = (id) => (id === 7 ? { ...saved, repo: home } : null);
    repos.memory.findRelated = async () => {
      throw new Error('the duplicate check should not run');
    };
    repos.memory.update = async (id, input) => {
      updates.push([id, input]);
      return { ...saved, ...input, kind: input.kind ?? saved.kind, files: input.files ?? saved.files };
    };
    try {
      const result = await tools.callTool('remember', { lesson: 'Run the web tests with tsx --test', update_id: 7 });
      assert.match(text(result), /Updated memory #7/);
      assert.deepEqual(updates, [[7, { lesson: 'Run the web tests with tsx --test', kind: undefined, files: undefined }]]);
      assert.deepEqual(memory, ['a-ada:saving', 'a-ada:idle']);
    } finally {
      await manager.shutdown();
    }
  });

  it("refuses an update_id that is not one of this repo's memories", async () => {
    const { manager, tools, repos } = remembering();
    repos.memory.get = (id) => (id === 7 ? { ...saved, repo: '/some/other/repo' } : null);
    repos.memory.update = async () => {
      throw new Error('should not update');
    };
    try {
      for (const update_id of [7, 99, 'seven']) {
        const result = await tools.callTool('remember', { lesson: 'x', update_id });
        assert.equal(result.isError, true, String(update_id));
      }
    } finally {
      await manager.shutdown();
    }
  });

  it('refuses an update_id for a review lesson or one the user saved, since it carries their name', async () => {
    const { manager, tools, repos } = remembering();
    const theirs: Record<number, Memory> = {
      8: { ...saved, id: 8, repo: home, source: 'review', kind: 'review', reviewer: 'Nia' } as Memory,
      9: { ...saved, id: 9, repo: home, source: 'user', kind: 'correction' } as Memory,
    };
    repos.memory.get = (id) => theirs[id] ?? null;
    repos.memory.update = async () => {
      throw new Error('should not update');
    };
    try {
      for (const update_id of [8, 9]) {
        const result = await tools.callTool('remember', { lesson: 'x', update_id, kind: 'convention' });
        assert.equal(result.isError, true, String(update_id));
        assert.match(text(result), /not saved by a worker/);
      }
    } finally {
      await manager.shutdown();
    }
  });

  it('shows an id only on lessons a worker saved, in recall and the hire briefing', async () => {
    const { manager, tools, repos } = remembering();
    const review = { ...saved, id: 8, lesson: 'Keep handlers thin', source: 'review', kind: 'review', reviewer: 'Nia' } as Memory;
    repos.memory.search = async () => [{ memory: saved, score: 0.9 }, { memory: review, score: 0.8 }];
    try {
      const recalled = text(await tools.callTool('recall', { query: 'tests' }));
      assert.match(recalled, /\[id=7\]/);
      assert.match(recalled, /- \*\*Review:\*\* Keep handlers thin/);
      assert.doesNotMatch(recalled, /\[id=8\]/);

      const { brief } = await manager['buildMemoryBriefing']('a-ada', home, 'Fix the tests');
      assert.match(brief, /- Keep handlers thin \(Nia\)/);
      assert.doesNotMatch(brief, /\[id=8\]/);
    } finally {
      await manager.shutdown();
    }
  });

  it('tells workers and Pam when to recall and remember', async () => {
    const { manager, live } = remembering();
    try {
      const brief = manager['briefFor'](live.record, 'Do the ticket', '## Lessons from this repo\n\n- a lesson');
      assert.match(brief, /## Office memory/);
      assert.match(brief, /`recall` before/);
      assert.match(brief, /`remember` when/);
      assert.ok(brief.indexOf('## Lessons from this repo') < brief.indexOf('## Office memory'));
      assert.match(manager['briefFor'](live.record, 'Do the ticket'), /## Office memory/);

      // A library skill marked for every task reaches Pam too, without the self-review checklist.
      const skill = join(getGlobalSkillsDir(), 'house-style');
      mkdirSync(skill, { recursive: true });
      writeFileSync(join(skill, 'SKILL.md'), '---\nname: house-style\ndescription: How we write.\n---\nWrite plainly.\n');
      setSkillRequired('house-style', true, null);
      const pam = manager['briefFor']({ ...live.record, builtInPam: true }, 'Greet people');
      assert.match(pam, /## Skills for every task[\s\S]*`house-style`/);
      // Her own memory section: no "this repo", no review comments, and remember always names a repo.
      assert.match(pam, /## Office memory[\s\S]*leave out `repo` to search every repo[\s\S]*always pass `repo`/);
      assert.doesNotMatch(pam, /this repo|thread_url|## Before you finish/);

      // Claude loads skills only from the folder a session runs in, so her notes folder gets them linked.
      const notes = manager['live'].get(PAM_ID)!.record.worktreePath;
      void manager['makeRunner'](manager['live'].get(PAM_ID)!.record, null).dispose();
      assert.ok(existsSync(join(notes, '.claude', 'skills', 'house-style', 'SKILL.md')));
    } finally {
      setSkillRequired('house-style', false, null);
      rmSync(join(getGlobalSkillsDir(), 'house-style'), { recursive: true, force: true });
      await manager.shutdown();
    }
  });

  it('saves a review lesson credited to the reviewer of a thread the worker was sent', async () => {
    const { manager, tools, repos } = remembering();
    const saves: unknown[][] = [];
    repos.memory.save = async (...a) => {
      saves.push(a);
      return { ...saved, id: 12, source: 'review', kind: 'review' } as Memory;
    };
    const thread = 'https://github.com/acme/app/pull/1#discussion_r9';
    try {
      manager['noteReviewThreads']('a-ada', [{
        kind: 'review', authors: ['lead'], comments: 1, changesRequested: false, url: 'https://github.com/acme/app/pull/1/files',
        threads: [{ reviewer: 'lead', url: thread }],
      }]);
      const result = await tools.callTool('remember', { lesson: 'Keep handlers thin', kind: 'gotcha', thread_url: thread });
      assert.match(text(result), /Saved memory #12/);
      assert.equal(saves.length, 1);
      const [repo, input, source] = saves[0]!;
      assert.equal(repo, home);
      assert.deepEqual(input, { lesson: 'Keep handlers thin', kind: 'review', files: [], reviewer: 'lead', threadUrl: thread });
      assert.equal(source, 'review');
    } finally {
      await manager.shutdown();
    }
  });

  it('credits a review lesson to a thread the worker was sent before the office restarted', async () => {
    const { manager, repos } = remembering();
    repos.updateAgent('a-ada', { repoPath: home });
    const saves: unknown[][] = [];
    repos.memory.save = async (...a) => {
      saves.push(a);
      return { ...saved, id: 12, source: 'review', kind: 'review' } as Memory;
    };
    const thread = 'https://github.com/acme/app/pull/1#discussion_r9';
    manager['noteReviewThreads']('a-ada', [{
      kind: 'review', authors: ['lead'], comments: 1, changesRequested: false, url: 'https://github.com/acme/app/pull/1/files',
      threads: [{ reviewer: 'lead', url: thread }],
    }]);
    await manager.shutdown();

    const cfg = structuredClone(DEFAULT_CONFIG);
    cfg.agents.autoApprove = true;
    const after = new AgentManager(cfg, repos, new WorkSources([]), new EventBus(), { onAnswer() {} } as unknown as Game);
    after.restoreFromDb();
    try {
      const result = await after.officeTools('a-ada')!.callTool('remember', { lesson: 'Keep handlers thin', thread_url: thread });
      assert.match(text(result), /Saved memory #12/);
      assert.equal((saves[0]![1] as { reviewer: string }).reviewer, 'lead');
    } finally {
      await after.shutdown();
    }
  });

  it('refuses a thread_url the worker was not sent, and one alongside update_id', async () => {
    const { manager, tools, repos } = remembering();
    repos.memory.save = async () => {
      throw new Error('should not save');
    };
    const thread = 'https://github.com/acme/app/pull/1#discussion_r9';
    try {
      const unknown = await tools.callTool('remember', { lesson: 'Keep handlers thin', thread_url: thread });
      assert.equal(unknown.isError, true);
      assert.match(text(unknown), /review comment the office sent you/);

      manager['noteReviewThreads']('a-ada', [{
        kind: 'review', authors: ['lead'], comments: 1, changesRequested: false, url: 'https://github.com/acme/app/pull/1/files',
        threads: [{ reviewer: 'lead', url: thread }],
      }]);
      const both = await tools.callTool('remember', { lesson: 'Keep handlers thin', thread_url: thread, update_id: 7 });
      assert.equal(both.isError, true);
      assert.match(text(both), /leave out update_id/);
    } finally {
      await manager.shutdown();
    }
  });

  it('asks a worker fixing review comments to save the lasting ones, and tells every worker how', async () => {
    const { manager, live } = remembering();
    const { prFixMessage } = await import('./manager.js');
    try {
      const review = {
        kind: 'review' as const, authors: ['lead'], comments: 1, changesRequested: false, url: 'https://github.com/acme/app/pull/1/files',
        threads: [{ reviewer: 'lead', url: 'https://github.com/acme/app/pull/1#discussion_r9' }],
      };
      const message = prFixMessage([review], 'fix-bug');
      assert.match(message, /`remember`/);
      assert.match(message, /- lead: https:\/\/github\.com\/acme\/app\/pull\/1#discussion_r9/);
      assert.doesNotMatch(prFixMessage([{ ...review, threads: [] }], 'fix-bug'), /`remember`/);
      assert.match(prFixMessage([{ kind: 'conflict', conflictingFiles: [] }], 'fix-bug'), /<!-- agent-office -->/);
      assert.doesNotMatch(prFixMessage([{ kind: 'conflict', conflictingFiles: [] }], 'fix-bug'), /`remember`/);

      assert.match(manager['briefFor'](live.record, 'Do the ticket'), /`thread_url`/);
    } finally {
      await manager.shutdown();
    }
  });

  it('goes back to idle when saving fails', async () => {
    const { manager, tools, memory, repos } = remembering();
    repos.memory.save = async () => {
      throw new Error('disk full');
    };
    try {
      const result = await tools.callTool('remember', { lesson: saved.lesson });
      assert.equal(result.isError, true);
      assert.match(text(result), /disk full/);
      assert.deepEqual(memory, ['a-ada:saving', 'a-ada:idle']);
    } finally {
      await manager.shutdown();
    }
  });

  it('lights the brain for reading while recall runs, failure included', async () => {
    const { manager, tools, memory, repos } = remembering();
    try {
      const recalled = text(await tools.callTool('recall', { query: 'tests' }));
      assert.match(recalled, /\[id=7\] \*\*Convention:\*\* Run the web tests with tsx/);
      assert.match(recalled, /update_id/);
      assert.deepEqual(memory, ['a-ada:reading', 'a-ada:idle']);

      repos.memory.search = async () => {
        throw new Error('index gone');
      };
      const failed = await tools.callTool('recall', { query: 'tests' });
      assert.equal(failed.isError, true);
      assert.deepEqual(memory, ['a-ada:reading', 'a-ada:idle', 'a-ada:reading', 'a-ada:idle']);
    } finally {
      await manager.shutdown();
    }
  });

  it('leaves the brain alone for a call refused before any memory is touched', async () => {
    const { manager, tools, memory, live } = remembering();
    live.record.repoPath = null;
    try {
      assert.equal((await tools.callTool('recall', { query: 'tests' })).isError, true);
      assert.equal((await tools.callTool('remember', { lesson: '' })).isError, true);
      assert.deepEqual(memory, []);
    } finally {
      await manager.shutdown();
    }
  });

  it('shows reading while the hire briefing is built, and only for a worker with a repo', async () => {
    const { manager, memory, repos } = remembering();
    try {
      const briefing = await manager['buildMemoryBriefing']('a-ada', home, 'Fix the tests');
      assert.match(briefing.brief, /- \[id=7\] Run the web tests with tsx/);
      assert.match(briefing.brief, /update_id/);
      assert.deepEqual(memory, ['a-ada:reading', 'a-ada:idle']);

      repos.memory.search = async () => {
        throw new Error('index gone');
      };
      assert.deepEqual(await manager['buildMemoryBriefing']('a-ada', home, 'Fix the tests'), { brief: '', memoryIds: [] });
      await manager['buildMemoryBriefing']('a-ada', null, 'Fix the tests');
      assert.deepEqual(memory, ['a-ada:reading', 'a-ada:idle', 'a-ada:reading', 'a-ada:idle']);
    } finally {
      await manager.shutdown();
    }
  });
});

describe("hiring into the repo a worker asked for (issue #364)", () => {
  const git = (...args: string[]) => execFileSync('git', args, { stdio: 'ignore' });
  const gitRepo = (path: string, origin?: string): string => {
    git('init', '-q', '-b', 'main', path);
    git('-C', path, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init');
    if (origin) git('-C', path, 'remote', 'add', 'origin', origin);
    return path;
  };
  const web = gitRepo(join(home, 'code', 'web'), 'https://github.com/acme/web.git');
  // A folder named apart from its GitHub repo, so owner/repo has to be matched by origin.
  const api = gitRepo(join(home, 'code', 'api'), 'git@github.com:acme/api-server.git');
  const otherWeb = gitRepo(join(home, 'forks', 'web'));

  /** Pam and Ada, Ada in web, with every runner a fake one and web and api the known repos. */
  function hiring() {
    const o = office();
    const cfg = o.manager['cfg'];
    cfg.repos.roots = [];
    cfg.repos.known = [web, api].map((path) => ({ path, baseBranch: 'main' }));
    cfg.repos.default = { path: api, baseBranch: 'main' };
    cfg.repos.cloneInto = join(home, 'clones');
    forgetRepoCache();
    o.live.record.kind = 'ask';
    o.live.record.repoPath = web;
    const pam = o.manager['live'].get(PAM_ID)!;
    pam.runner = new FakeRunner({ worktreePath: home });
    void pam.runner.start();
    o.manager['wire'](pam);
    o.manager['makeRunner'] = () => new FakeRunner({ worktreePath: home });
    Object.assign(o.manager['game'], { onHire() {}, publish() {} });
    // An Ask is retitled by a one-shot session on the real CLI otherwise.
    o.manager.retitle = async () => 'title';
    const pamTools = o.manager.officeTools(PAM_ID)!;
    const hire = (args: Record<string, unknown>) => pamTools.callTool('hire_worker', args);
    const request = async (args: Record<string, unknown>) => {
      const result = await o.manager.officeTools('a-ada')!.callTool('request_hire', args);
      assert.equal(result.isError, undefined, text(result));
      return /hr-[0-9a-f]+/.exec(text(result))![0];
    };
    const hired = () => o.manager.listAgents().filter((a) => !a.builtInPam && a.id !== 'a-ada');
    return { ...o, cfg, pamTools, hire, request, hired };
  }

  it('hires into a repo given by name, or by owner/repo matched against origin', async () => {
    const { manager, hire, hired } = hiring();
    try {
      assert.match(text(await hire({ task: 'Fix the API', repo: 'API' })), new RegExp(`was hired for ASK-\\d+ in ${api}`));
      assert.match(text(await hire({ task: 'Fix the API again', repo: 'acme/api-server' })), new RegExp(`in ${api}`));
      assert.match(text(await hire({ task: 'Fix the site', repo: 'https://github.com/acme/web' })), new RegExp(`in ${web}`));
      assert.deepEqual(hired().map((a) => a.repoPath), [api, api, web]);
    } finally {
      await manager.shutdown();
    }
  });

  it('clones owner/repo that no repo here has as origin', async () => {
    const { manager, hire, toasts } = hiring();
    // GitHub is a local bare repo, and gh is missing, so the clone is plain git and stays on this Mac.
    const remote = join(home, 'remote', 'acme', 'tools.git');
    git('init', '-q', '--bare', '-b', 'main', remote);
    const seed = gitRepo(join(home, 'seed'));
    git('-C', seed, 'push', '-q', remote, 'main');
    const bin = join(home, 'bin');
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, 'gh'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    const env = { PATH: process.env.PATH, GIT_CONFIG_COUNT: process.env.GIT_CONFIG_COUNT };
    process.env.PATH = `${bin}:${process.env.PATH}`;
    Object.assign(process.env, {
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: `url.file://${join(home, 'remote')}/.insteadOf`,
      GIT_CONFIG_VALUE_0: 'https://github.com/',
    });
    try {
      const result = await hire({ task: 'Add a tool', repo: 'acme/tools' });
      assert.match(text(result), new RegExp(`in ${join(home, 'clones', 'tools')}`), text(result));
      assert.ok(toasts.some((t) => /Cloned tools into/.test(t)), toasts.join('\n'));
    } finally {
      process.env.PATH = env.PATH;
      if (env.GIT_CONFIG_COUNT === undefined) delete process.env.GIT_CONFIG_COUNT;
      else process.env.GIT_CONFIG_COUNT = env.GIT_CONFIG_COUNT;
      delete process.env.GIT_CONFIG_KEY_0;
      delete process.env.GIT_CONFIG_VALUE_0;
      await manager.shutdown();
    }
  });

  it('refuses a name two repos share, or one no repo has, and hires nobody', async () => {
    const { manager, cfg, hire, hired } = hiring();
    cfg.repos.known.push({ path: otherWeb, baseBranch: 'main' });
    forgetRepoCache();
    try {
      const twice = await hire({ task: 'Fix the site', repo: 'web' });
      assert.equal(twice.isError, true);
      assert.match(text(twice), new RegExp(`More than one repo is called web: .*${web}.*${otherWeb}|${otherWeb}.*${web}`));
      const none = await hire({ task: 'Fix it', repo: 'nope' });
      assert.match(text(none), /No repo called nope.*list_repos/);
      assert.deepEqual(hired(), []);
    } finally {
      await manager.shutdown();
    }
  });

  it("hires with a worker's request: its repo, task, model and effort, and tells the worker", async () => {
    const { manager, hire, request, hired, repos } = hiring();
    try {
      const id = await request({ task: 'Fix the API', repo: 'api', model: 'Sonnet', effort: 'low', wrong_repo: true, reason: 'This is the site repo' });
      const pamSaw = repos.listMessages(manager['live'].get(PAM_ID)!.record.conversationId).map((m) => m.text).join('\n');
      assert.match(pamSaw, new RegExp(`request_id "${id}"`));
      assert.match(pamSaw, new RegExp(`Ada is in the wrong repo: ${web}`));

      const result = await hire({ request_id: id });
      assert.match(text(result), new RegExp(`in ${api}\\. Ada was told\\.`), text(result));
      const [worker] = hired();
      assert.equal(worker!.repoPath, api);
      assert.equal(worker!.chosenModel, 'sonnet');
      assert.equal(worker!.effort, 'low');
      assert.ok(repos.listMessages(worker!.conversationId).some((m) => m.text === 'Fix the API'));
      const adaSaw = repos.listMessages(manager['live'].get('a-ada')!.record.conversationId).map((m) => m.text).join('\n');
      assert.match(adaSaw, new RegExp(`${worker!.name} was hired for your request in ${api}`));

      const again = await hire({ request_id: id });
      assert.equal(again.isError, true);
      assert.match(text(again), /No hire request/);
    } finally {
      await manager.shutdown();
    }
  });

  it("refuses to hire back into the requester's repo, or to guess one it did not name", async () => {
    const { manager, hire, request, hired } = hiring();
    try {
      symlinkSync(web, join(home, 'link-web'));
      for (const repo of ['web', web, `${web}/`, '~/code/web', join(home, 'link-web'), 'acme/web', 'https://github.com/acme/web']) {
        const refused = await hire({ request_id: await request({ task: 'Fix the site', repo }) });
        assert.equal(refused.isError, true, repo);
        assert.match(text(refused), /is the repo Ada is already in, so nobody was hired\. Ask Ada which repo/, repo);
      }
      const wrong = await request({ task: 'Fix the site', wrong_repo: true });
      const unnamed = await hire({ request_id: wrong });
      assert.match(text(unnamed), /did not say which one it needs, so nobody was hired/);
      // Pam's own repo wins over the request, and is checked all the same.
      assert.match(text(await hire({ request_id: wrong, repo: 'web' })), /already in/);
      assert.match(text(await hire({ request_id: wrong, repo: 'api' })), new RegExp(`in ${api}`));
      assert.deepEqual(hired().map((a) => a.repoPath), [api]);
    } finally {
      await manager.shutdown();
    }
  });

  it('tells Pam to ask the user which repo before she hires for a request', async () => {
    const { manager, request } = hiring();
    const notes: string[] = [];
    manager['deliverInterWorkerMessage'] = (m) => void notes.push(m.note ?? '');
    try {
      await request({ task: 'Fix the API', repo: 'api' });
      assert.match(notes[0]!, /^Hire request hr-\w+\. Ask the user which repo to start in first/);
      assert.doesNotMatch(notes[0]!, /it fills in what is below/);
      assert.match(notes[0]!, /- Repo: api, a suggestion only\. Ask the user which repo to start in before you hire\./);
    } finally {
      await manager.shutdown();
    }
  });

  it('lets a replacement take over the requester\'s ticket, and lets the requester go', async () => {
    const { manager, hire, request, hired, repos, live } = hiring();
    const ticket = {
      key: 'acme/web#5', source: 'github' as const, summary: 'Fix login', description: null, type: 'bug', status: 'Open',
      phase: null, points: null, url: 'https://github.com/acme/web/issues/5', assignees: [], assignedToMe: true,
      repo: web, fetchedAt: new Date().toISOString(),
    };
    repos.replaceTickets('github', [ticket]);
    const source = {
      get: async () => ({ ticket, body: 'Fix login', pullRequestUrls: [] }),
      brief: () => 'Fix login',
      markDone: async () => assert.fail('a replacement does not move the ticket'),
    };
    Object.assign(manager, { sources: { resolve: (key: string) => ({ source, key }) } });
    live.record.kind = 'ticket';
    live.record.ticketKey = 'acme/web#5';
    // Ada's desk is the only one, so the replacement has to take it over rather than queue.
    manager['cfg'].agents.maxConcurrent = 1;
    live.record.status = 'working';
    try {
      const result = await hire({ request_id: await request({ task: 'The login lives in api', repo: 'api', wrong_repo: true }) });
      assert.match(text(result), /Ada was let go, and their worktree stays\./, text(result));
      const [worker] = hired();
      assert.equal(worker!.ticketKey, 'acme/web#5');
      assert.equal(worker!.repoPath, api);
      assert.equal(manager['live'].has('a-ada'), false);
      assert.equal(repos.isFired('a-ada'), true);
    } finally {
      await manager.shutdown();
    }
  });

  it("never clones a second copy of the requester's own repo, even one the office does not list", async () => {
    const { manager, hire, request, hired, live, toasts } = hiring();
    live.record.repoPath = gitRepo(join(home, 'elsewhere', 'legacy'), 'https://github.com/acme/legacy.git');
    try {
      const refused = await hire({ request_id: await request({ task: 'Fix it', repo: 'acme/legacy' }) });
      assert.match(text(refused), /is the repo Ada is already in, so nobody was hired/);
      assert.ok(!toasts.some((t) => /Cloning/.test(t)), toasts.join('\n'));
      assert.deepEqual(hired(), []);
    } finally {
      await manager.shutdown();
    }
  });

  it("keeps a worker's request to the office's repos and GitHub, while Pam may name any repo", async () => {
    const { manager, hire, request, hired, toasts } = hiring();
    try {
      const path = await hire({ request_id: await request({ task: 'Fix the fork', repo: otherWeb }) });
      assert.match(text(path), /not one of the office's repos, so a worker cannot ask for it/);
      const remote = await hire({ request_id: await request({ task: 'Fix it', repo: 'https://git.example.com/team/tools.git' }) });
      assert.match(text(remote), /only GitHub repos are cloned from here/);
      assert.ok(!toasts.some((t) => /Cloning/.test(t)), toasts.join('\n'));
      assert.deepEqual(hired(), []);

      assert.match(text(await hire({ task: 'Fix the fork', repo: otherWeb })), new RegExp(`in ${otherWeb}`));
    } finally {
      await manager.shutdown();
    }
  });

  it('tells the requester once a hire that waited in the queue is made', async () => {
    const { manager, hire, request, hired, repos, live } = hiring();
    manager['cfg'].agents.maxConcurrent = 1;
    live.record.status = 'working';
    try {
      const queued = await hire({ request_id: await request({ task: 'Fix the API', repo: 'api' }) });
      assert.match(text(queued), /waiting queue\. Ada is told once the worker starts\./);
      assert.deepEqual(hired(), []);

      live.record.status = 'idle';
      await manager['drainQueue']();
      const [worker] = hired();
      assert.equal(worker!.repoPath, api);
      const adaSaw = repos.listMessages(live.record.conversationId).map((m) => m.text).join('\n');
      assert.match(adaSaw, new RegExp(`${worker!.name} was hired for your request in ${api}`));
    } finally {
      await manager.shutdown();
    }
  });

  it('takes a model by value or label, and refuses one or an effort not on the menu', async () => {
    const { manager, hire, hired } = hiring();
    try {
      await hire({ task: 'One', model: 'Opus', effort: 'High' });
      await hire({ task: 'Two', model: 'haiku' });
      assert.deepEqual(hired().map((a) => [a.chosenModel, a.effort]), [['opus', 'high'], ['haiku', null]]);

      const model = await hire({ task: 'Three', model: 'gpt-9' });
      assert.equal(model.isError, true);
      assert.match(text(model), /"gpt-9" is not a model\. Pick one of: .*claude-opus-5-5 \(Opus 5\.5\), opus \(Opus \(newest\)\)/);
      assert.match(text(await hire({ task: 'Four', effort: 'huge' })), /"huge" is not an effort level\. Pick one of: .*high \(High\)/);
      assert.match(text(await hire({ task: 'Five', runner: 'nope' })), /runner must be/);
      assert.equal(hired().length, 2);
    } finally {
      await manager.shutdown();
    }
  });

  it('gives Pam recall and remember, naming the repo to save to', async () => {
    const { manager, pamTools, repos } = hiring();
    // Keywords only, so the test needs no embedding model.
    repos.memory['embed'] = () => Promise.reject(new Error('model unavailable'));
    try {
      const listed = await pamTools.listTools();
      assert.ok(listed.some((t) => t.name === 'recall'), 'Pam has recall');
      const remember = listed.find((t) => t.name === 'remember')!;
      assert.doesNotMatch(remember.description ?? '', /this repo|review comment/);
      assert.deepEqual(Object.keys(remember.inputSchema.properties ?? {}).sort(), ['files', 'kind', 'lesson', 'repo', 'update_id']);

      const unnamed = await pamTools.callTool('remember', { lesson: 'The web checkout test is flaky' });
      assert.equal(unnamed.isError, true);
      assert.match(text(unnamed), /Name the repo/);
      assert.equal((await pamTools.callTool('remember', { lesson: 'x', repo: 'nope' })).isError, true);

      assert.match(text(await pamTools.callTool('remember', { lesson: 'The web checkout test is flaky', repo: 'web' })), /Saved memory/);
      const [mine] = repos.memory.listForRepo(web);
      assert.deepEqual([mine?.workerName, mine?.ticketKey, mine?.source], ['Pam', 'PAM', 'worker']);

      await repos.memory.save(api, { lesson: 'The api billing test is flaky' }, 'user');
      const found = text(await pamTools.callTool('recall', { query: 'flaky' }));
      // Each lesson names its repo as list_repos does, and says to pass it back to update one.
      assert.match(found, /`update_id` and that path as `repo`/);
      assert.match(found, new RegExp(`\\[web: ${web}\\] \\[id=${mine!.id}\\] .*checkout`));
      assert.match(found, new RegExp(`\\[api: ${api}\\] .*billing`));
      const one = text(await pamTools.callTool('recall', { query: 'flaky', repo: 'web' }));
      assert.match(one, new RegExp(`\\[web: ${web}\\]`));
      assert.doesNotMatch(one, /billing/);

      // Updating needs the repo too, and only finds the lesson in it.
      assert.match(text(await pamTools.callTool('remember', { lesson: 'The web checkout test is flaky in CI', repo: web, update_id: mine!.id })), /Updated memory/);
      assert.equal((await pamTools.callTool('remember', { lesson: 'x', repo: 'api', update_id: mine!.id })).isError, true);
    } finally {
      await manager.shutdown();
    }
  });

  it('lets Pam remember and recall a lesson for all repos with *', async () => {
    const { manager, pamTools, repos } = hiring();
    repos.memory['embed'] = () => Promise.reject(new Error('model unavailable'));
    try {
      const listed = await pamTools.listTools();
      for (const name of ['remember', 'recall']) assert.match(listed.find((t) => t.name === name)!.description ?? '', /"\*"/);

      assert.match(text(await pamTools.callTool('remember', { lesson: 'Never force push a shared branch', repo: '*' })), /Saved memory/);
      const [global] = repos.memory.listForRepo('*');
      assert.equal(global?.lesson, 'Never force push a shared branch');

      await repos.memory.save(web, { lesson: 'Never push to the web release branch' }, 'user');
      const found = text(await pamTools.callTool('recall', { query: 'push', repo: '*' }));
      assert.match(found, /\[all repos\] .*force push/);
      assert.doesNotMatch(found, /release branch/);

      assert.match(text(await pamTools.callTool('remember', { lesson: 'Never force push a branch someone else uses', repo: '*', update_id: global!.id })), /Updated memory/);
      assert.equal((await pamTools.callTool('remember', { lesson: 'x', repo: 'web', update_id: global!.id })).isError, true);
    } finally {
      await manager.shutdown();
    }
  });

  it('makes Pam pass a path when two repos share a name', async () => {
    const { manager, pamTools, cfg, repos } = hiring();
    cfg.repos.known.push({ path: otherWeb, baseBranch: 'main' });
    forgetRepoCache();
    repos.memory['embed'] = () => Promise.reject(new Error('model unavailable'));
    try {
      const both = await pamTools.callTool('remember', { lesson: 'Forks lag behind', repo: 'web' });
      assert.equal(both.isError, true);
      assert.match(text(both), new RegExp(`More than one repo is called web: .*${otherWeb}`));
      assert.match(text(await pamTools.callTool('remember', { lesson: 'Forks lag behind', repo: otherWeb })), /Saved memory/);
      assert.equal(repos.memory.listForRepo(otherWeb).length, 1);
      assert.equal((await pamTools.callTool('recall', { query: 'forks', repo: 'web' })).isError, true);
    } finally {
      await manager.shutdown();
    }
  });

  it("lists the repos for Pam, and each worker's repo in list_workers", async () => {
    const { manager, pamTools } = hiring();
    try {
      const listed = text(await pamTools.callTool('list_repos', {}));
      assert.match(listed, new RegExp(`- api: ${api} \\(base main\\)`));
      assert.match(listed, new RegExp(`- web: ${web} \\(base main\\)`));
      assert.match(text(await pamTools.callTool('list_workers', {})), new RegExp(`- Ada \\(a-ada\\): ASK-1 - idle - repo web \\(${web}\\)`));
      assert.equal((await manager.officeTools('a-ada')!.callTool('list_repos', {})).isError, true);
    } finally {
      await manager.shutdown();
    }
  });
});

const { publicSlackText } = await import('../share/public-slack-text.js');

describe('post_to_slack (issue #564)', () => {
  const RELEASES = { id: 'C2', name: 'eng-releases', private: false, team: 'T1' };
  const RANDOM = { id: 'C9', name: 'random', private: false, team: 'T1' };

  /** Ada, started, with a Slack that lists the owner's channels and records what it was asked to post. */
  async function slackOffice() {
    const o = office();
    const said: Array<{ channel: string; text: string; worker: string }> = [];
    o.manager.attachSlack({
      channels: async () => [RELEASES, RANDOM],
      publicText: (text) => publicSlackText(text, { repos: ['acme-billing'] }),
      say: async (channel, text, worker) => {
        said.push({ channel: channel.id, text, worker });
        return { ok: true, message: `Posted in #${channel.name}.` };
      },
    });
    await o.runner.start();
    const tools = o.manager.officeTools('a-ada')!;
    const post = (channel: string, words: string) => tools.callTool('post_to_slack', { channel, text: words });
    return { ...o, said, tools, post };
  }

  it('is offered to workers once Slack is in the office', async () => {
    const { manager, tools } = await slackOffice();
    try {
      assert.ok((await tools.listTools()).some((t) => t.name === 'post_to_slack'));
    } finally {
      await manager.shutdown();
    }
  });

  it('asks the owner with the exact cleaned text, even on full auto, with nothing to remember', async () => {
    const { manager, pending, post, said, repos } = await slackOffice();
    try {
      await manager.sendMessage('a-ada', 'Post the release notes in #eng-releases', undefined, undefined, ['C2']);
      const call = post('#eng-releases', 'Shipped fix/login-otp from /Users/me/git/acme-billing, thanks dev@acme.com');
      const request = (await asked(pending)) as import('../protocol.js').PermissionRequest;
      assert.equal(request.title, 'Post in #eng-releases:');
      assert.equal(request.rule, null);
      assert.doesNotMatch(request.detail ?? '', /fix\/login-otp|\/Users|acme-billing|dev@acme\.com/);
      assert.match(request.detail ?? '', /^Shipped /);
      // "Always" has no rule to keep: the next post asks again.
      await manager.answerPermission('a-ada', request.id, true, 'always');
      assert.equal(text(await call), 'Posted in #eng-releases.');
      assert.deepEqual(said, [{ channel: 'C2', text: request.detail, worker: 'Ada' }]);
      assert.equal(repos.listGrants().length, 0);
      const again = post('eng-releases', 'Deploy done');
      await manager.answerPermission('a-ada', (await asked(pending)).id, true);
      assert.equal(text(await again), 'Posted in #eng-releases.');
    } finally {
      await manager.shutdown();
    }
  });

  it('posts nothing when the owner denies it, and tells the worker', async () => {
    const { manager, pending, post, said } = await slackOffice();
    try {
      await manager.sendMessage('a-ada', 'Say deploy done in #eng-releases', undefined, undefined, ['C2']);
      const call = post('#eng-releases', 'Deploy done');
      await manager.answerPermission('a-ada', (await asked(pending)).id, false);
      const result = await call;
      assert.equal(result.isError, true);
      assert.match(text(result), /refused/);
      assert.deepEqual(said, []);
    } finally {
      await manager.shutdown();
    }
  });

  it('refuses a channel the owner did not pick in this message, before any card', async () => {
    const { manager, pending, post, said } = await slackOffice();
    try {
      // #random is the owner's, but only named in text, never picked; C404 isn't theirs; #eng-releases' chip was deleted.
      await manager.sendMessage('a-ada', 'Post it in #random too', undefined, undefined, ['C404', 'C2']);
      for (const channel of ['#random', 'C404', '#eng-releases']) {
        const result = await post(channel, 'Deploy done');
        assert.equal(result.isError, true);
        assert.match(text(result), /only post in a channel the owner picked/);
      }
      assert.equal(pending(), null);
      assert.deepEqual(said, []);
    } finally {
      await manager.shutdown();
    }
  });

  it('gives a queued message its own channels, and a turn the office starts none', async () => {
    const { manager, live, runner, post } = await slackOffice();
    try {
      await manager.sendMessage('a-ada', 'Post in #eng-releases', undefined, undefined, ['C2']);
      assert.deepEqual(live.turnChannels, [RELEASES]);
      runner.working();
      await manager.sendMessage('a-ada', 'And in #random', undefined, undefined, ['C9']);
      assert.deepEqual(live.queued.at(-1)!.channels, [RANDOM]);
      assert.match(live.queued.at(-1)!.text, /#random is a Slack channel \(ID C9\)/);
      await manager['startTurn'](live, 'A note from the office');
      const result = await post('#eng-releases', 'Deploy done');
      assert.equal(result.isError, true);
      assert.match(text(result), /picked none/);
    } finally {
      await manager.shutdown();
    }
  });
});

describe("a PR study's worker (issue #602)", () => {
  type Memory = import('../protocol.js').Memory;
  const thread = 'https://github.com/acme/app/pull/4#discussion_r1';

  /** Ada in a repo on GitHub whose merged PRs (#4 and up, `merged` of them) each have one comment from maria. */
  function studying(prStudy?: number, merged = 1) {
    const o = office();
    o.live.record.repoPath = home;
    if (prStudy) o.live.record.prStudy = prStudy;
    const asked: string[] = [];
    const api = {
      fetch: async <T>(path: string): Promise<T | null> => {
        asked.push(path);
        if (path.includes('state=closed')) {
          return Array.from({ length: merged }, (_, i) => ({ number: 4 + i, merged_at: `2026-11-01T00:${String(59 - i).padStart(2, '0')}:00Z`, updated_at: `2026-11-01T00:${String(59 - i).padStart(2, '0')}:00Z` })) as T;
        }
        if (path.endsWith('/comments?per_page=100&page=1')) return [{ user: { login: 'maria' }, body: 'Keep handlers thin.', html_url: thread, path: 'src/api.ts' }] as T;
        return [] as T;
      },
      patch: async <T>(): Promise<T> => { throw new Error('read only'); },
    };
    o.manager.attachGitHub({ api, accounts: async () => [{ name: 'app', path: home, github: 'acme/app', workers: null, watcher: { login: 'me', access: true, via: 'gh' } }] });
    o.repos.memory.findRelated = async () => [];
    return { ...o, asked, tools: o.manager.officeTools('a-ada')! };
  }

  it('has read_past_reviews only when hired for a study', async () => {
    const plain = studying();
    try {
      assert.ok(!(await plain.tools.listTools()).some((t) => t.name === 'read_past_reviews'));
      assert.match(text(await plain.tools.callTool('read_past_reviews', {})), /Only a worker hired to study past PRs/);
      assert.equal(plain.asked.length, 0);
    } finally {
      await plain.manager.shutdown();
    }
    const study = studying(30);
    try {
      assert.ok((await study.tools.listTools()).some((t) => t.name === 'read_past_reviews'));
    } finally {
      await study.manager.shutdown();
    }
  });

  it('records the links it read, so remember credits their reviewer, and no other link', async () => {
    const { manager, tools, repos } = studying(30);
    const saves: unknown[][] = [];
    repos.memory.save = async (...a) => {
      saves.push(a);
      return { id: 12, lesson: 'x', source: 'review', kind: 'review' } as unknown as Memory;
    };
    try {
      const page = text(await tools.callTool('read_past_reviews', {}));
      assert.match(page, /## src\/api\.ts\n- maria on #4: Keep handlers thin\./);
      assert.equal(repos.reviewThreadReviewer('a-ada', thread), 'maria');

      const made = await tools.callTool('remember', { lesson: 'Keep request handlers thin', thread_url: 'https://github.com/acme/app/pull/9#discussion_r2' });
      assert.equal(made.isError, true);
      await tools.callTool('remember', { lesson: 'Keep request handlers thin', thread_url: thread });
      assert.equal(saves.length, 1);
      const [repo, input, source] = saves[0]!;
      assert.equal(repo, home);
      assert.deepEqual(input, { lesson: 'Keep request handlers thin', kind: 'review', files: [], reviewer: 'maria', threadUrl: thread });
      assert.equal(source, 'review');
    } finally {
      await manager.shutdown();
    }
  });

  it('reads no more PRs than the study was hired for, whatever limit it passes', async () => {
    const { manager, tools } = studying(3, 8);
    try {
      assert.match(text(await tools.callTool('read_past_reviews', { limit: 100 })), /^Merged PRs 1 to 3 of 3 in acme\/app/);
      assert.match(text(await tools.callTool('read_past_reviews', { limit: 2 })), /^Merged PRs 1 to 2 of 2 in acme\/app/);
    } finally {
      await manager.shutdown();
    }
  });

  it('reports the study finished only after its last page, with the lessons it saved', async () => {
    const { manager, tools, live } = studying(30, 15);
    const finished: Array<{ count: number; result: string | null }> = [];
    manager['bus'].subscribe((e) => {
      if (e.type === 'tracking' && e.fact.name === 'pr_study_finished') finished.push({ count: e.fact.count, result: e.fact.result });
    });
    try {
      assert.match(text(await tools.callTool('read_past_reviews', {})), /cursor 10 for the next page/);
      manager['reportStudy'](live);
      assert.deepEqual(finished, []);
      assert.match(text(await tools.callTool('read_past_reviews', { cursor: 10 })), /That was the last page/);
      manager['reportStudy'](live);
      manager['reportStudy'](live);
      // It saved nothing: counts start at 1, so the result says so.
      assert.deepEqual(finished, [{ count: 1, result: 'failure' }]);
    } finally {
      await manager.shutdown();
    }
  });
});

describe('preview_network for a backend worker (issue #609)', () => {
  const running = { status: 'running' as const, url: 'http://localhost:4000/', command: 'npm run dev', error: null };

  it('says when no frontend runs against it yet, and that its calls are the paired frontend’s', async () => {
    const o = office();
    const states: Record<string, PreviewState> = { 'a-ada': { ...running, servingFor: ['a-fe'] }, 'a-fe': { ...running, status: 'stopped', url: null } };
    o.manager.previewCalls = () => [];
    o.manager.previewState = (id) => states[id]!;
    const tools = o.manager.officeTools('a-ada')!;
    try {
      assert.equal(text(await tools.callTool('preview_network', {})), 'Your API is running at http://localhost:4000/, but no frontend preview is using it yet.');
      states['a-fe'] = { ...running, url: 'http://localhost:5173/' };
      assert.match(text(await tools.callTool('preview_network', {})), /^The paired frontend has made no calls to your API/);
      // A worker no one runs against reads as before.
      states['a-ada'] = running;
      assert.match(text(await tools.callTool('preview_network', {})), /^Your app has made no fetch or XHR calls/);
    } finally {
      await o.manager.shutdown();
    }
  });
});

describe('preview_start without a folder of its own (ASK-275)', () => {
  const opened: PreviewState = { status: 'running', url: 'https://staging.example.com/', command: null, error: null, address: true };

  it('drives Preview, and opens a page, but runs no app of its own', async () => {
    const o = office();
    const opens: string[] = [];
    o.manager.previewOpen = (_id, url) => (opens.push(url), { ...opened, url });
    const tools = o.manager.officeTools('a-ada')!;
    try {
      const names = (await tools.listTools()).map((t) => t.name);
      for (const name of ['preview_start', 'preview_snapshot', 'preview_click', 'preview_goto']) assert.ok(names.includes(name), name);
      const none = await tools.callTool('preview_start', {});
      assert.equal(none.isError, true);
      assert.match(text(none), /no folder of your own to run an app from yet\. Give url to open a page, or pr to run a pull request/);
      const bad = await tools.callTool('preview_start', { url: 'file:///etc/passwd' });
      assert.equal(bad.isError, true);
      assert.match(text(bad), /not an http or https address/);
      assert.match(text(await tools.callTool('preview_start', { url: 'https://staging.example.com/' })), /^Opened https:\/\/staging\.example\.com\/ in the Preview tab/);
      assert.deepEqual(opens, ['https://staging.example.com/']);
    } finally {
      await o.manager.shutdown();
    }
  });

  it('asks for a fresh sign-in session, or the shared one, before opening, and refuses anything but true or false', async () => {
    const o = office();
    const asked: Array<[string, boolean]> = [];
    o.manager.previewOpen = (_id, url) => ({ ...opened, url });
    o.manager.previewFresh = (id, fresh) => void asked.push([id, fresh]);
    const tools = o.manager.officeTools('a-ada')!;
    try {
      const bad = await tools.callTool('preview_start', { url: 'https://staging.example.com/', fresh: 'yes' });
      assert.equal(bad.isError, true);
      assert.match(text(bad), /fresh should be true or false/);
      await tools.callTool('preview_start', { url: 'https://staging.example.com/', fresh: true });
      await tools.callTool('preview_start', { url: 'https://staging.example.com/' });
      await tools.callTool('preview_start', { url: 'https://staging.example.com/', fresh: false });
      assert.deepEqual(asked, [['a-ada', true], ['a-ada', false]]);
    } finally {
      await o.manager.shutdown();
    }
  });

  it('keeps an environment for a merged pull request’s repo, and only with one', async () => {
    const o = office();
    const kept: string[][] = [];
    o.manager.previewOpen = (_id, url) => ({ ...opened, url });
    o.manager.previewEnvironment = async (ref, name, url) => {
      kept.push([ref, name, url]);
      return ref.includes('/pull/4') ? { repo: 'acme/app' } : { error: 'acme/app#1 is not merged, so no environment is kept for it.' };
    };
    const tools = o.manager.officeTools('a-ada')!;
    try {
      const alone = await tools.callTool('preview_start', { url: 'https://staging.example.com/', environment: 'staging' });
      assert.equal(alone.isError, true);
      assert.match(text(alone), /Give pr too/);
      const saved = text(await tools.callTool('preview_start', { url: 'https://staging.example.com/', environment: 'staging', pr: 'https://github.com/Acme/App/pull/4' }));
      assert.match(saved, /kept as staging for acme\/app/);
      assert.deepEqual(kept, [['https://github.com/Acme/App/pull/4', 'staging', 'https://staging.example.com/']]);
      const open = await tools.callTool('preview_start', { url: 'https://staging.example.com/', environment: 'staging', pr: 'acme/app#1' });
      assert.equal(open.isError, true);
      assert.match(text(open), /is not merged/);
      for (const url of ['https://qa:s3cret@staging.example.com/', 'https://ghp_token123@staging.example.com/']) {
        const refused = await tools.callTool('preview_start', { url });
        assert.equal(refused.isError, true);
        assert.match(text(refused), /^That address has a user name or password in it, so it was not opened\./);
        assert.doesNotMatch(text(refused), /s3cret|ghp_token123|staging\.example/);
      }
      assert.doesNotMatch(JSON.stringify(kept), /s3cret/);
    } finally {
      await o.manager.shutdown();
    }
  });

  it('asks the user before an open pull request is copied and installed, unless in auto mode', async () => {
    const o = office();
    o.manager['cfg'].agents.autoApprove = false;
    const answers: boolean[] = [];
    o.manager.previewPr = async (_id, _ref, approve) => {
      const yes = await approve({ repo: 'acme/app', number: 4, title: 'Add totals' });
      answers.push(yes);
      return yes ? { error: 'ran' } : { error: 'The user said no, so acme/app#4 was not run.' };
    };
    const tools = o.manager.officeTools('a-ada')!;
    try {
      const call = tools.callTool('preview_start', { pr: 'acme/app#4' });
      const request = await asked(o.pending);
      assert.equal(request.title, 'Run acme/app#4 on this computer');
      await o.manager.answerPermission('a-ada', request.id, false);
      assert.match(text(await call), /The user said no/);
      o.manager['cfg'].agents.autoApprove = true;
      await tools.callTool('preview_start', { pr: 'acme/app#4' });
      assert.deepEqual(answers, [false, true]);
    } finally {
      await o.manager.shutdown();
    }
  });

  it('runs an open pull request, and for a merged one says to ask where, offering the environments kept', async () => {
    const o = office();
    let run: PrRun = { merged: { repo: 'acme/app', number: 4, title: 'Add totals', environments: { staging: 'https://staging.example.com/' } } };
    o.manager.previewPr = async () => run;
    const tools = o.manager.officeTools('a-ada')!;
    try {
      const merged = text(await tools.callTool('preview_start', { pr: 'acme/app#4' }));
      assert.match(merged, /^acme\/app#4 \(Add totals\) is merged/);
      assert.match(merged, /QUESTION:/);
      assert.match(merged, /- staging: https:\/\/staging\.example\.com\//);

      const pr = { repo: 'acme/app', number: 4, sha: '0123456789abcdef' };
      run = { state: { status: 'running', url: 'http://localhost:5173/', command: 'npm run dev', error: null, pr }, title: 'Add totals', local: false };
      const running = text(await tools.callTool('preview_start', { pr: 'acme/app#4' }));
      assert.match(running, /^acme\/app#4 \(Add totals\) at 0123456 is running at http:\/\/localhost:5173\//);
      assert.match(running, /description and any issue it links/);
      assert.match(running, /offer to post the report on the pull request/);
      assert.match(running, /don't offer a fix/);
      run = { ...run, local: true };
      assert.match(text(await tools.callTool('preview_start', { pr: 'acme/app#4' })), /you may offer to fix what fails/);

      run = { error: 'acme/app#4 was closed without being merged, so there is nothing to run.' };
      assert.equal((await tools.callTool('preview_start', { pr: 'acme/app#4' })).isError, true);
    } finally {
      await o.manager.shutdown();
    }
  });
});
