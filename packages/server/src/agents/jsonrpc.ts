import type { Readable, Writable } from 'node:stream';

type Id = number | string;

export interface JsonRpcRequest {
  jsonrpc: '2.0';
  id: Id;
  method: string;
  params?: unknown;
}

export interface JsonRpcNotification {
  jsonrpc: '2.0';
  method: string;
  params?: unknown;
}

interface Pending {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
}

export type RequestHandler = (method: string, params: unknown, id: Id) => Promise<unknown> | unknown;
export type NotificationHandler = (method: string, params: unknown) => void;

/** An error the other side sent back, as opposed to one that happened on this side. */
export class RpcError extends Error {
  constructor(
    message: string,
    readonly code: number | undefined,
    /** Additional error data from the JSON-RPC response, if any. */
    readonly data?: unknown,
  ) {
    super(message);
  }
}

const ERROR_KINDS: Record<string, string> = {
  transport_lost: 'Lost the connection to the agent.',
  worker_shutdown: 'The agent shut down.',
};

/**
 * What an error response says went wrong. ACP adapters send most failures,
 * a used-up plan included, as a bare "Internal error" with the reason in
 * `data` or after a colon, which on its own tells the user nothing.
 */
function readableMessage(error: { message?: string; code?: number; data?: unknown }): string {
  const message = error.message ?? `JSON-RPC error ${error.code ?? ''}`.trim();
  const generic = /^Internal error(?:: ([\s\S]*))?$/.exec(message);
  if (!generic) return message;
  if (generic[1]?.trim()) return generic[1].trim();
  const data = error.data;
  if (typeof data === 'string' && data.trim()) return data.trim();
  if (data && typeof data === 'object') {
    const fields = data as Record<string, unknown>;
    for (const key of ['message', 'additionalDetails', 'details']) {
      const value = fields[key];
      if (typeof value === 'string' && value.trim()) return value.trim();
    }
    const kind = fields['errorKind'];
    if (typeof kind === 'string' && ERROR_KINDS[kind]) return ERROR_KINDS[kind];
  }
  return message;
}

/**
 * Line-delimited JSON-RPC 2.0 peer over a child process's stdio, which is
 * what `agent acp` speaks.
 *
 * Deliberately tolerant: an unrecognised message is handed to the handlers
 * rather than rejected, so a protocol revision in the CLI degrades to missing
 * features instead of a dead session.
 */
export class JsonRpcPeer {
  private nextId = 1;
  private readonly pending = new Map<Id, Pending>();
  private buffer = '';
  private closed = false;

  constructor(
    private readonly stdin: Writable,
    stdout: Readable,
    private readonly handlers: {
      onRequest?: RequestHandler;
      onNotification?: NotificationHandler;
      onParseError?: (line: string) => void;
    } = {},
  ) {
    stdout.setEncoding('utf8');
    stdout.on('data', (chunk: string) => this.consume(chunk));
    stdout.on('close', () => this.failAll(new Error('The agent process closed its output stream.')));
  }

  private consume(chunk: string): void {
    this.buffer += chunk;
    let newline = this.buffer.indexOf('\n');
    while (newline >= 0) {
      const line = this.buffer.slice(0, newline).trim();
      this.buffer = this.buffer.slice(newline + 1);
      if (line) this.handleLine(line);
      newline = this.buffer.indexOf('\n');
    }
  }

  private handleLine(line: string): void {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(line) as Record<string, unknown>;
    } catch {
      this.handlers.onParseError?.(line);
      return;
    }

    const id = msg['id'] as Id | undefined;
    const method = msg['method'] as string | undefined;

    // A response carries an id and no method.
    if (id !== undefined && method === undefined) {
      const pending = this.pending.get(id);
      if (!pending) return;
      this.pending.delete(id);
      const error = msg['error'] as { message?: string; code?: number; data?: unknown } | undefined;
      if (error) pending.reject(new RpcError(readableMessage(error), error.code, error.data));
      else pending.resolve(msg['result']);
      return;
    }

    if (method === undefined) return;

    // A request carries both; a notification has no id.
    if (id !== undefined) {
      void this.respond(id, method, msg['params']);
    } else {
      this.handlers.onNotification?.(method, msg['params']);
    }
  }

  private async respond(id: Id, method: string, params: unknown): Promise<void> {
    if (!this.handlers.onRequest) {
      this.write({ jsonrpc: '2.0', id, error: { code: -32601, message: `No handler for ${method}` } });
      return;
    }
    try {
      const result = await this.handlers.onRequest(method, params, id);
      this.write({ jsonrpc: '2.0', id, result: result ?? null });
    } catch (err) {
      this.write({ jsonrpc: '2.0', id, error: { code: -32000, message: (err as Error).message } });
    }
  }

  request<T = unknown>(method: string, params?: unknown, timeoutMs = 10 * 60_000): Promise<T> {
    if (this.closed) return Promise.reject(new Error('The agent session is closed.'));
    const id = this.nextId++;
    const promise = new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${method} timed out after ${Math.round(timeoutMs / 1000)}s`));
      }, timeoutMs);
      timer.unref();
      this.pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v as T);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
    });
    this.write({ jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) });
    return promise;
  }

  /**
   * Whether the other side is still reading what it is sent. Any reply counts,
   * an error included, which is why this asks for a method nothing implements.
   */
  async answers(timeoutMs: number): Promise<boolean> {
    try {
      await this.request('office/ping', undefined, timeoutMs);
      return true;
    } catch (err) {
      return err instanceof RpcError;
    }
  }

  notify(method: string, params?: unknown): void {
    this.write({ jsonrpc: '2.0', method, ...(params === undefined ? {} : { params }) });
  }

  private write(msg: unknown): void {
    if (this.closed) return;
    try {
      this.stdin.write(`${JSON.stringify(msg)}\n`);
    } catch (err) {
      this.failAll(err as Error);
    }
  }

  close(): void {
    this.closed = true;
    this.failAll(new Error('The agent session was closed.'));
  }

  private failAll(err: Error): void {
    for (const [, p] of this.pending) p.reject(err);
    this.pending.clear();
  }
}
