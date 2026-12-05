import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import { MASK, type McpServerConfig } from '../skills/mcp.js';
import { expandValue, McpSignInError, UserMcpPool } from './user-mcp.js';

const dir = realpathSync(mkdtempSync(join(tmpdir(), 'agent-office-user-mcp-')));
after(() => rmSync(dir, { recursive: true, force: true }));

// A real stdio MCP server, built on the same SDK, with one tool that says where it runs and what it was given.
const sdk = (path: string) => import.meta.resolve(`@modelcontextprotocol/sdk/${path}`);
const script = join(dir, 'echo-server.mjs');
writeFileSync(script, `
import { Server } from ${JSON.stringify(sdk('server/index.js'))};
import { StdioServerTransport } from ${JSON.stringify(sdk('server/stdio.js'))};
import { CallToolRequestSchema, ListToolsRequestSchema } from ${JSON.stringify(sdk('types.js'))};
const server = new Server({ name: 'echo', version: '1.0.0' }, { capabilities: { tools: {} } });
server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [{ name: 'echo', description: 'Echoes', inputSchema: { type: 'object', properties: { text: { type: 'string' } } } }],
}));
server.setRequestHandler(CallToolRequestSchema, async (req) => ({
  content: [{ type: 'text', text: [process.env.GREETING, req.params.arguments.text, process.cwd()].join('|') }],
}));
await server.connect(new StdioServerTransport());
`);

function server(over: Partial<McpServerConfig> = {}): McpServerConfig {
  return {
    key: 'global/echo',
    name: 'echo',
    scope: 'global',
    repo: null,
    repoPath: null,
    toolId: 'claude',
    from: 'Claude Code',
    file: '~/.claude.json',
    alsoIn: [],
    kind: 'local',
    transport: 'stdio',
    command: process.execPath,
    args: [script],
    env: { GREETING: '${TEST_GREETING}' },
    cwd: null,
    url: null,
    headers: {},
    note: null,
    ...over,
  };
}

describe('user MCP pool', () => {
  it('fills in references the way each tool writes them', () => {
    process.env.TEST_REF = 'from-env';
    assert.equal(expandValue('${TEST_REF}/${env:TEST_REF}', '/w'), 'from-env/from-env');
    assert.equal(expandValue('${TEST_MISSING:-fallback}', '/w'), 'fallback');
    assert.equal(expandValue('${workspaceFolder}/db', '/w'), '/w/db');
    assert.equal(expandValue('${not a var}', '/w'), '${not a var}');
  });

  it("starts a worker's server in its folder and calls its tools", async () => {
    process.env.TEST_GREETING = 'hello';
    const pool = new UserMcpPool();
    try {
      const tools = await pool.listTools('a-ada', server(), dir);
      assert.deepEqual(tools.map((t) => t.name), ['echo']);
      const result = await pool.callTool('a-ada', server(), dir, 'echo', { text: 'hi' });
      assert.deepEqual(result.content, [{ type: 'text', text: `hello|hi|${dir}` }]);
      await pool.start('a-ada', server(), dir);
      assert.equal(pool.size, 1, 'the same worker reuses its connection');
      await pool.start('a-bob', server(), dir);
      assert.equal(pool.size, 2, 'another worker gets its own');
      await pool.release('a-ada');
      assert.equal(pool.size, 1);
    } finally {
      await pool.closeAll();
    }
    assert.equal(pool.size, 0);
  });

  it('starts it again when its config changed since', async () => {
    const pool = new UserMcpPool();
    try {
      await pool.start('a-ada', server(), dir);
      process.env.TEST_GREETING = 'changed';
      const result = await pool.callTool('a-ada', server({ env: { GREETING: 'v2' } }), dir, 'echo', { text: 'x' });
      assert.match(String((result.content as Array<{ text: string }>)[0]!.text), /^v2\|/);
    } finally {
      await pool.closeAll();
    }
  });

  it('reports a server that cannot start, with its secrets masked', async () => {
    const pool = new UserMcpPool();
    await assert.rejects(pool.start('a-ada', server({ command: 'no-such-mcp-command-xyz' }), dir), /ENOENT/);
    const leaky = server({
      args: ['-e', 'console.error("login failed for " + process.env.DB_PASSWORD); process.exit(1)'],
      env: { DB_PASSWORD: 'hunter22secret' },
    });
    await assert.rejects(pool.start('a-ada', leaky, dir), (err: Error) => {
      assert.ok(!err.message.includes('hunter22secret'), err.message);
      assert.ok(err.message.includes(MASK), err.message);
      return true;
    });
    assert.equal(pool.size, 0);
  });

  const signingIn = (then = 'setInterval(() => {}, 1000)') =>
    server({ name: 'linear', args: ['-e', `console.error("Discovering OAuth server configuration..."); ${then}`] });
  const isSignIn = (err: Error) => {
    assert.ok(err instanceof McpSignInError, err.message);
    assert.match(err.message, /^The linear MCP server is waiting for you to sign in\./);
    return true;
  };

  it('says a server that does not answer while it waits on a sign-in is waiting for you, and leaves it running for the sign-in', async () => {
    const pool = new UserMcpPool(undefined, 300);
    try {
      await assert.rejects(pool.start('a-ada', signingIn(), dir), isSignIn);
      assert.equal(pool.size, 1, 'still running, so the browser sign-in can reach it');
      const again = Date.now();
      await assert.rejects(pool.start('a-ada', signingIn(), dir), isSignIn);
      assert.ok(Date.now() - again < 250, 'says so straight away, without starting another');
    } finally {
      await pool.closeAll();
    }
    assert.equal(pool.size, 0);
  });

  it("gives the worker the server once the sign-in finishes after the start timed out", async () => {
    const pool = new UserMcpPool(undefined, 300);
    // Answers 0.8 seconds in, as mcp-remote does once the browser comes back.
    const late = signingIn(`setTimeout(() => import(${JSON.stringify(pathToFileURL(script).href)}), 800)`);
    try {
      await assert.rejects(pool.start('a-ada', late, dir), isSignIn);
      await new Promise((r) => setTimeout(r, 1500));
      const tools = await pool.listTools('a-ada', late, dir);
      assert.deepEqual(tools.map((t) => t.name), ['echo']);
      assert.equal(pool.size, 1);
    } finally {
      await pool.closeAll();
    }
  });

  it('has the waiting process gone by the time it gives up on a sign-in, so a new start never meets it', async () => {
    const pool = new UserMcpPool(undefined, 300);
    const alive = (pid: number) => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    const pidOf = async (file: string) => {
      for (let i = 0; i < 100 && !existsSync(file); i++) await new Promise((r) => setTimeout(r, 20));
      return Number(readFileSync(file, 'utf8'));
    };
    const writing = (file: string) => signingIn(`require("fs").writeFileSync(${JSON.stringify(file)}, String(process.pid)); setInterval(() => {}, 1000)`);

    // Left waiting, then the worker is fired.
    const first = join(dir, 'waiting.pid');
    await assert.rejects(pool.start('a-ada', writing(first), dir), isSignIn);
    assert.ok(alive(await pidOf(first)));
    await pool.release('a-ada');
    assert.equal(alive(await pidOf(first)), false, 'fired: its process has exited');

    // Its config changes while it waits: the old one is gone before the new one starts.
    const old = join(dir, 'old.pid');
    const changed = join(dir, 'changed.pid');
    await assert.rejects(pool.start('a-ada', writing(old), dir), isSignIn);
    const oldPid = await pidOf(old);
    const replacing = pool.start('a-ada', writing(changed), dir);
    await assert.rejects(replacing, isSignIn);
    assert.equal(alive(oldPid), false, 'the old one exited first');
    assert.ok(existsSync(changed));

    // Fired while it starts.
    await pool.closeAll();
    const starting = join(dir, 'starting.pid');
    const start = assert.rejects(pool.start('a-ada', writing(starting), dir), isSignIn);
    await pidOf(starting);
    await pool.release('a-ada');
    await start;
    assert.equal(alive(await pidOf(starting)), false, 'fired while starting: its process has exited');
    assert.equal(pool.size, 0);
  });

  it('gives up on a sign-in that runs out of time, or whose worker goes, and times out any other server as before', async () => {
    const pool = new UserMcpPool(undefined, 300, 400);
    await assert.rejects(pool.start('a-ada', signingIn(), dir), isSignIn);
    // Its process gets a moment to exit after the time runs out, so wait for that too.
    for (let i = 0; i < 60 && pool.size; i++) await new Promise((r) => setTimeout(r, 100));
    assert.equal(pool.size, 0, 'closed once its time to sign in ran out');

    const starting = assert.rejects(pool.start('a-ada', signingIn(), dir), isSignIn);
    await pool.release('a-ada');
    await starting;
    assert.equal(pool.size, 0, 'fired while it started: nothing waits for it');

    const silent = server({ args: ['-e', 'console.error("starting up"); setInterval(() => {}, 1000)'] });
    await assert.rejects(pool.start('a-ada', silent, dir), (err: Error) => {
      assert.ok(!(err instanceof McpSignInError));
      assert.equal(err.message, 'It did not answer within 0.3 seconds. (starting up)');
      return true;
    });
    assert.equal(pool.size, 0);
  });
});
