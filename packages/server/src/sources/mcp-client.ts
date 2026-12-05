import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { UnauthorizedError } from '@modelcontextprotocol/sdk/client/auth.js';
import type { CallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js';
import { FileOAuthProvider } from './oauth-store.js';

export class NeedsLoginError extends Error {
  constructor(
    public readonly authorizationUrl: string | null,
    message = '8090 is not connected. Connect it in Settings.',
  ) {
    super(message);
    this.name = 'NeedsLoginError';
  }
}

export interface McpClientOptions {
  url: string;
  headers: Record<string, string>;
  redirectUri: string;
  label?: string;
  /** A static bearer token, which skips OAuth entirely when 8090 issues one. */
  bearerToken?: string | undefined;
}

/**
 * Thin MCP client over 8090's streamable HTTP endpoint.
 *
 * Every tool on that server answers with human-readable text rather than
 * structured JSON, so callers get the raw text back and the parsers in
 * work-source.ts turn it into tickets.
 */
export class McpClient {
  private client: Client | null = null;
  private transport: StreamableHTTPClientTransport | null = null;
  private connecting: Promise<void> | null = null;
  readonly auth: FileOAuthProvider | null;

  constructor(private readonly opts: McpClientOptions) {
    this.auth = opts.bearerToken ? null : new FileOAuthProvider(opts.url, opts.redirectUri);
  }

  get isConnected(): boolean {
    return this.client !== null;
  }

  async connect(): Promise<void> {
    if (this.client) return;
    // Collapse concurrent callers (startup check racing the first poll) onto
    // one handshake; a second transport would start a second OAuth flow.
    this.connecting ??= this.doConnect().finally(() => {
      this.connecting = null;
    });
    return this.connecting;
  }

  private async doConnect(): Promise<void> {
    // With no tokens yet, a handshake would start a fresh OAuth flow and
    // overwrite the state and verifier of a sign-in the user is midway through.
    if (this.auth && !this.auth.hasTokens()) throw this.needsLogin();

    const headers: Record<string, string> = { ...this.opts.headers };
    if (this.opts.bearerToken) headers['Authorization'] = `Bearer ${this.opts.bearerToken}`;

    const transport = new StreamableHTTPClientTransport(new URL(this.opts.url), {
      ...(this.auth ? { authProvider: this.auth } : {}),
      requestInit: { headers },
    });
    const client = new Client(
      { name: 'agent-office', version: '0.1.0' },
      { capabilities: {} },
    );

    try {
      await client.connect(transport);
    } catch (err) {
      await transport.close().catch(() => {});
      if (err instanceof UnauthorizedError) {
        throw this.needsLogin();
      }
      throw err;
    }
    this.client = client;
    this.transport = transport;
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<CallToolResult> {
    await this.connect();
    if (!this.client) throw new Error('MCP client is not connected');

    try {
      return (await this.client.callTool({ name, arguments: args })) as CallToolResult;
    } catch (err) {
      if (err instanceof UnauthorizedError) {
        // The session expired. Drop it so the next call re-handshakes.
        await this.close();
        throw this.needsLogin();
      }
      throw err;
    }
  }

  /** Calls a tool and flattens its text content into one string. */
  async callText(name: string, args: Record<string, unknown>): Promise<string> {
    const result = await this.callTool(name, args);

    const content = Array.isArray(result.content) ? result.content : [];
    const text = content
      .filter((c): c is { type: 'text'; text: string } => (c as { type?: string }).type === 'text')
      .map((c) => c.text)
      .join('\n');

    if (result.isError) {
      throw new Error(`${this.opts.label ?? '8090'} tool ${name} failed: ${text || 'unknown error'}`);
    }
    return text;
  }

  private needsLogin(): NeedsLoginError {
    const url = this.auth?.pendingAuthorizationUrl() ?? null;
    return this.opts.label ? new NeedsLoginError(url, `Not signed in to ${this.opts.label}.`) : new NeedsLoginError(url);
  }

  async listTools(): Promise<Tool[]> {
    await this.connect();
    if (!this.client) throw new Error('MCP client is not connected');
    return (await this.client.listTools()).tools;
  }

  async listToolNames(): Promise<string[]> {
    return (await this.listTools()).map((t) => t.name);
  }

  async close(): Promise<void> {
    const t = this.transport;
    this.client = null;
    this.transport = null;
    if (t) await t.close().catch(() => {});
  }
}
