import type { IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { FastifyInstance } from 'fastify';
import { WebSocketServer, type WebSocket } from 'ws';
import { DEV_UI_PORT, TERMINAL_PATH, type Snapshot, type TerminalFrame, type TerminalInput } from '../protocol.js';
import type { EventBus } from '../bus.js';
import { SESSION_COOKIE, readCookie, tokenMatches } from '../session.js';
import { NoTerminalError, type TerminalLink, type Terminals } from '../terminal/terminals.js';

export interface WsDeps {
  bus: EventBus;
  token: string;
  snapshot: () => Snapshot;
  /** Runs once the new socket is subscribed, so events it emits reach it in order. */
  onConnect?: () => void;
}

/**
 * One WebSocket channel at /ws carrying every change to the browser.
 *
 * Authenticated the same way as the REST API: the cookie set when Fastify
 * serves the page, or the token header the Vite dev proxy attaches.
 */
export function attachWebSocket(app: FastifyInstance, deps: WsDeps): void {
  const wss = new WebSocketServer({ noServer: true });

  app.server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (url.pathname !== '/ws') return;

    if (!tokenMatches(deps.token, upgradeToken(req, url))) {
      socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
  });

  wss.on('connection', (ws: WebSocket) => {
    const send = (payload: unknown) => {
      if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(payload));
    };

    // First frame is always a full snapshot, so the client has a baseline seq.
    const snap = deps.snapshot();
    send({ type: 'snapshot', seq: snap.seq, snapshot: snap });

    const unsubscribe = deps.bus.subscribe(send);
    deps.onConnect?.();

    // Keeps a sleeping laptop from leaving a half-dead socket behind.
    let alive = true;
    ws.on('pong', () => {
      alive = true;
    });
    const ping = setInterval(() => {
      if (!alive) {
        ws.terminate();
        return;
      }
      alive = false;
      ws.ping();
    }, 30_000);
    ping.unref();

    const cleanup = () => {
      clearInterval(ping);
      unsubscribe();
    };
    ws.on('close', cleanup);
    ws.on('error', cleanup);
  });

  // Before the HTTP server closes, not after: an open socket keeps it from
  // closing, so in onClose this would wait on the very clients it drops.
  app.addHook('preClose', async () => {
    for (const client of wss.clients) client.terminate();
    wss.close();
  });
}

/** The session token an upgrade request carries: the dev proxy's header, the cookie, or the query. */
function upgradeToken(req: IncomingMessage, url: URL): string | null | undefined {
  return (
    (req.headers['x-agent-office-token'] as string | undefined) ??
    readCookie(req.headers.cookie, SESSION_COOKIE) ??
    url.searchParams.get('token')
  );
}

/**
 * Whether an upgrade comes from the office's own page: served by this server,
 * or by the Vite dev server in front of it. A worker's app in Preview runs on
 * another port of the same machine, where the browser sends the session cookie
 * too, so the token alone does not tell them apart.
 */
export function officeOrigin(origin: string | undefined, port: number): boolean {
  return [port, DEV_UI_PORT].some((p) => origin === `http://127.0.0.1:${p}` || origin === `http://localhost:${p}`);
}

export interface TerminalSocketDeps {
  token: string;
  terminals: Terminals;
}

/**
 * Each worker's terminal at /terminal?agent=<id>. Only the office's own window
 * may connect. It is its own socket, apart from /ws, so what is typed and
 * printed never goes on the bus, which is all the phone's link ever sees.
 */
export function attachTerminalSocket(app: FastifyInstance, deps: TerminalSocketDeps): void {
  const wss = new WebSocketServer({ noServer: true });
  const refuse = (socket: { write(s: string): void; destroy(): void }, status: string) => {
    socket.write(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`);
    socket.destroy();
  };

  app.server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (url.pathname !== TERMINAL_PATH) return;
    if (!tokenMatches(deps.token, upgradeToken(req, url))) return refuse(socket, '401 Unauthorized');
    if (!officeOrigin(req.headers.origin, (app.server.address() as AddressInfo).port)) return refuse(socket, '403 Forbidden');
    const agentId = url.searchParams.get('agent');
    if (!agentId) return refuse(socket, '400 Bad Request');
    wss.handleUpgrade(req, socket, head, (ws) => void connectTerminal(ws, agentId));
  });

  const connectTerminal = async (ws: WebSocket, agentId: string) => {
    const send = (frame: TerminalFrame) => {
      if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(frame));
    };
    // What the window sends while the shell starts, such as its size, waits for it.
    let link: TerminalLink | null = null;
    const pending: TerminalInput[] = [];
    const take = (input: TerminalInput) => {
      if (input.type === 'input' && typeof input.data === 'string') link!.write(input.data);
      else if (input.type === 'resize' && validSize(input.cols) && validSize(input.rows)) link!.resize(input.cols, input.rows);
    };
    ws.on('message', (data) => {
      let input: TerminalInput;
      try {
        input = JSON.parse(String(data)) as TerminalInput;
      } catch {
        return;
      }
      if (link) take(input);
      else pending.push(input);
    });
    ws.on('close', () => link?.detach());
    ws.on('error', () => link?.detach());
    try {
      link = await deps.terminals.attach(agentId, send);
    } catch (err) {
      // 4404: nowhere to start a shell; 4500: the shell would not start.
      ws.close(err instanceof NoTerminalError ? 4404 : 4500, (err as Error).message.slice(0, 120));
      return;
    }
    if (ws.readyState !== ws.OPEN) return link.detach();
    for (const input of pending.splice(0)) take(input);
  };

  app.addHook('preClose', async () => {
    for (const client of wss.clients) client.terminate();
    wss.close();
    deps.terminals.endAll();
  });
}

const validSize = (n: unknown): n is number => Number.isInteger(n) && (n as number) > 0 && (n as number) <= 1000;
