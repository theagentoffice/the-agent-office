/**
 * Starts the user's own MCP servers for workers and calls them on their behalf.
 *
 * Each worker gets its own connection to each server that is on, started in
 * its folder as the tool that configured it would. A worker's runner reaches
 * it through the office's MCP endpoint, so every runner gets the same servers
 * and none of them sees the config or its secrets. A connection left unused
 * for a while is closed, and opens again on the next call.
 */

import { homedir } from 'node:os';
import { basename, sep } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { CallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js';
import { mcpFingerprint, scrubSecrets, type McpServerConfig } from '../skills/mcp.js';

const START_TIMEOUT_MS = 45_000;
/** A call can be a long database query; the MCP default of a minute is too short for one. */
const CALL_TIMEOUT_MS = 10 * 60_000;
const IDLE_MS = 10 * 60_000;
/** How long a server waiting on the user's sign-in is left running, so the browser sign-in it opened can still come back to it. */
const SIGN_IN_MS = 10 * 60_000;

/**
 * A value from a config with its references filled in, in the forms the
 * tools write them: `${VAR}` and `${VAR:-default}` (Claude Code),
 * `${env:VAR}`, `${userHome}` and `${workspaceFolder}` (Cursor).
 */
export function expandValue(value: string, cwd: string): string {
  return value.replace(/\$\{([^}]+)\}/g, (whole, inner: string) => {
    if (inner === 'userHome') return process.env.HOME || homedir();
    if (inner === 'workspaceFolder' || inner === 'CLAUDE_PROJECT_DIR') return cwd;
    if (inner === 'workspaceFolderBasename') return basename(cwd);
    if (inner === 'pathSeparator' || inner === '/') return sep;
    const fromEnv = /^env:(.+)$/.exec(inner)?.[1];
    const [name, fallback] = fromEnv ? [fromEnv, undefined] : inner.split(':-', 2);
    if (!name || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) return whole;
    return process.env[name] ?? fallback ?? '';
  });
}

const expandAll = (values: Record<string, string>, cwd: string): Record<string, string> =>
  Object.fromEntries(Object.entries(values).map(([k, v]) => [k, expandValue(v, cwd)]));

/** The office's own environment, which a stdio server inherits as it would from the tool. */
function inheritedEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && k !== 'ELECTRON_RUN_AS_NODE') env[k] = v;
  return env;
}

function transportFor(server: McpServerConfig, cwd: string, stderr: string[]): Transport {
  if (server.transport === 'stdio') {
    const transport = new StdioClientTransport({
      command: expandValue(server.command!, cwd),
      args: server.args.map((a) => expandValue(a, cwd)),
      env: { ...inheritedEnv(), ...expandAll(server.env, cwd) },
      cwd: server.cwd ? expandValue(server.cwd, cwd) : cwd,
      stderr: 'pipe',
    });
    transport.stderr?.on('data', (chunk: Buffer) => {
      stderr.push(chunk.toString('utf8'));
      if (stderr.length > 20) stderr.shift();
    });
    return transport;
  }
  const url = new URL(expandValue(server.url!, cwd));
  const requestInit = { headers: expandAll(server.headers, cwd) };
  return server.transport === 'sse' ? new SSEClientTransport(url, { requestInit }) : new StreamableHTTPClientTransport(url, { requestInit });
}

interface Open {
  client: Client;
  fingerprint: string;
  idle: NodeJS.Timeout | null;
}

/** What a server bridging to a remote one, such as mcp-remote, prints while it waits for the user to sign in in their browser. */
const SIGNING_IN = /Discovering OAuth server configuration|Please authorize this client|Waiting for authori[sz]ation|Authentication required/i;

/** A server that did not answer in time because it is waiting for the user to sign in: theirs to finish, not an office error. */
export class McpSignInError extends Error {
  constructor(server: McpServerConfig) {
    super(`The ${server.name} MCP server is waiting for you to sign in. Finish signing in in the browser window it opened within ${SIGN_IN_MS / 60_000} minutes, and the next session gets it.`);
  }
}

/** The first time a server is found waiting on a sign-in: it is left running, and `connected` settles when the sign-in finishes or runs out of time. */
class StillSigningIn extends McpSignInError {
  readonly fingerprint: string;
  constructor(server: McpServerConfig, readonly connected: Promise<Open>, readonly cancel: () => Promise<void>) {
    super(server);
    this.fingerprint = mcpFingerprint(server);
  }
}

/** Leaves a server waiting on the user's sign-in running for `signInMs`, so the sign-in can still reach it, then closes it. */
function stillSigningIn(server: McpServerConfig, client: Client, connecting: Promise<void>, signInMs: number): StillSigningIn {
  let timer: NodeJS.Timeout | undefined;
  let closing: Promise<void> | undefined;
  // Settles once its process has exited, so a new start never meets the old one's sign-in port or token lock.
  const cancel = () => {
    clearTimeout(timer);
    return (closing ??= client.close().catch(() => {}));
  };
  const connected = Promise.race([
    connecting,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new McpSignInError(server)), signInMs);
      timer.unref();
    }),
  ]).then(
    (): Open => {
      clearTimeout(timer);
      return { client, fingerprint: mcpFingerprint(server), idle: null };
    },
    async (err: unknown) => {
      await cancel();
      throw err;
    },
  );
  // Given up on before anything waits for it, as when its worker is fired while it starts.
  connected.catch(() => {});
  return new StillSigningIn(server, connected, cancel);
}

async function connect(server: McpServerConfig, cwd: string, startTimeoutMs: number, signInMs: number): Promise<Open> {
  const stderr: string[] = [];
  const client = new Client({ name: 'agent-office', version: '0.1.0' }, { capabilities: {} });
  let timer: NodeJS.Timeout | undefined;
  let connecting: Promise<void> | undefined;
  let timedOut = false;
  try {
    connecting = client.connect(transportFor(server, cwd, stderr));
    await Promise.race([
      connecting,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          timedOut = true;
          reject(new Error(`It did not answer within ${startTimeoutMs / 1000} seconds.`));
        }, startTimeoutMs);
      }),
    ]);
  } catch (err) {
    if (timedOut && SIGNING_IN.test(stderr.join(''))) throw stillSigningIn(server, client, connecting!, signInMs);
    await client.close().catch(() => {});
    const said = stderr.join('').trim().split('\n').slice(-3).join(' ').slice(0, 300);
    throw new Error(scrubSecrets(`${(err as Error).message}${said ? ` (${said})` : ''}`, server));
  } finally {
    clearTimeout(timer);
  }
  return { client, fingerprint: mcpFingerprint(server), idle: null };
}

/** The user's servers, open per worker. */
export class UserMcpPool {
  private readonly open = new Map<string, Promise<Open>>();
  /** Connections left running while the user signs in, with how to give up on each. */
  private readonly signingIn = new Map<string, { fingerprint: string; cancel: () => Promise<void> }>();

  constructor(
    private readonly idleMs = IDLE_MS,
    private readonly startTimeoutMs = START_TIMEOUT_MS,
    private readonly signInMs = SIGN_IN_MS,
  ) {}

  private id(agentId: string, key: string): string {
    return `${agentId}\n${key}`;
  }

  /**
   * The worker's connection to a server, started in `cwd` if it has none or
   * its config changed since. Throws why it could not start, secrets masked.
   * One waiting on the user's sign-in is left running, and throws McpSignInError
   * straight away until he signs in, when it is the worker's connection.
   */
  async start(agentId: string, server: McpServerConfig, cwd: string): Promise<Client> {
    const id = this.id(agentId, server.key);
    const waiting = this.signingIn.get(id);
    if (waiting?.fingerprint === mcpFingerprint(server)) throw new McpSignInError(server);
    if (waiting) await this.close(id);
    const existing = this.open.get(id);
    if (existing) {
      const open = await existing.catch(() => null);
      if (open && open.fingerprint === mcpFingerprint(server) && this.open.get(id) === existing) {
        this.touch(id, open);
        return open.client;
      }
      if (this.open.get(id) === existing) await this.close(id);
    }
    const pending = connect(server, cwd, this.startTimeoutMs, this.signInMs);
    this.open.set(id, pending);
    try {
      const open = await pending;
      this.opened(id, pending, open);
      return open.client;
    } catch (err) {
      const current = this.open.get(id) === pending;
      if (current) this.open.delete(id);
      // Not current means it was closed while it started, and close() gives up on its sign-in.
      if (err instanceof StillSigningIn && current) this.waitForSignIn(id, err);
      throw err;
    }
  }

  private opened(id: string, pending: Promise<Open>, open: Open): void {
    open.client.onclose = () => {
      if (this.open.get(id) !== pending) return;
      this.open.delete(id);
      if (open.idle) clearTimeout(open.idle);
    };
    this.touch(id, open);
  }

  /** Keeps a server waiting on the user's sign-in as the worker's, so once they sign in its next session gets it without starting it again. */
  private waitForSignIn(id: string, waiting: StillSigningIn): void {
    const { connected } = waiting;
    this.open.set(id, connected);
    this.signingIn.set(id, { fingerprint: waiting.fingerprint, cancel: waiting.cancel });
    connected.then(
      (open) => {
        if (this.open.get(id) !== connected) return void open.client.close().catch(() => {});
        this.signingIn.delete(id);
        this.opened(id, connected, open);
      },
      () => {
        if (this.open.get(id) !== connected) return;
        this.open.delete(id);
        this.signingIn.delete(id);
      },
    );
  }

  private touch(id: string, open: Open): void {
    if (open.idle) clearTimeout(open.idle);
    open.idle = setTimeout(() => void this.close(id), this.idleMs);
    open.idle.unref();
  }

  async listTools(agentId: string, server: McpServerConfig, cwd: string): Promise<Tool[]> {
    const client = await this.start(agentId, server, cwd);
    const tools: Tool[] = [];
    let cursor: string | undefined;
    do {
      const page = await client.listTools(cursor ? { cursor } : undefined);
      tools.push(...page.tools);
      cursor = page.nextCursor;
    } while (cursor);
    return tools;
  }

  async callTool(agentId: string, server: McpServerConfig, cwd: string, name: string, args: Record<string, unknown>): Promise<CallToolResult> {
    const client = await this.start(agentId, server, cwd);
    return (await client.callTool({ name, arguments: args }, undefined, {
      timeout: CALL_TIMEOUT_MS,
      resetTimeoutOnProgress: true,
    })) as CallToolResult;
  }

  private async close(id: string): Promise<void> {
    const pending = this.open.get(id);
    if (!pending) return;
    this.open.delete(id);
    // Still waiting on a sign-in, so give up on it rather than wait for it, until its process has exited.
    const waiting = this.signingIn.get(id);
    if (waiting) {
      this.signingIn.delete(id);
      await waiting.cancel();
      return;
    }
    // Fired while it started, and found waiting on a sign-in then: nothing waits for it.
    const open = await pending.catch(async (err: unknown) => {
      if (err instanceof StillSigningIn) await err.cancel();
      return null;
    });
    if (!open) return;
    if (open.idle) clearTimeout(open.idle);
    await open.client.close().catch(() => {});
  }

  /** Closes a worker's servers, as when it is fired. */
  async release(agentId: string): Promise<void> {
    await Promise.all([...this.open.keys()].filter((id) => id.startsWith(`${agentId}\n`)).map((id) => this.close(id)));
  }

  async closeAll(): Promise<void> {
    await Promise.all([...this.open.keys()].map((id) => this.close(id)));
  }

  /** How many connections are open, for tests. */
  get size(): number {
    return this.open.size;
  }
}
