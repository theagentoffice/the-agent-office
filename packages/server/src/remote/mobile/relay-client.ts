/**
 * The office's line out to the relay. A websocket when the network allows
 * one; after two that never opened, HTTPS long-polling for a while, since
 * that is what corporate proxies still let through, then a websocket again.
 */

import { WebSocket } from 'ws';

const PROOF_HEADER = 'x-ao-proof';

export const DEFAULT_RELAY_URL = 'https://relay.theagentoffice.app';

/** How long to stay on long-polling before trying a websocket again. */
const POLL_SPELL_MS = 10 * 60_000;
const MAX_BACKOFF_MS = 30_000;
/** How often an open websocket checks the relay still answers. */
const PING_EVERY_MS = 30_000;
/** A socket whose ping goes unanswered this long is dead. */
const PONG_WAIT_MS = 10_000;
/** How often the open socket looks at the clock: a jump means the Mac slept, and the socket is likely dead. */
const TICK_MS = 5_000;

export type RelayLink = 'connecting' | 'online' | 'polling' | 'offline' | 'conflict';

export interface RelayTransport {
  start(): void;
  stop(): void;
  send(frame: object): void;
  /** Takes the office over from another Mac on record, forgetting its phones. */
  claim(): void;
}

export interface RelayClientOptions {
  url: string;
  /** A live session token, or null when there is none to give right now. */
  token: () => string | null;
  onFrame: (frame: Record<string, unknown>) => void;
  onLink: (link: RelayLink) => void;
  /** Connected, by either transport: time to tell the relay which phones are approved. */
  onOpen: () => void;
  /** The relay turned the token down. */
  onUnauthorized: () => void;
  /** The x-ao-proof header for a request: the Mac's signing key over it. */
  proof: (method: string, pathAndQuery: string, body?: string) => Promise<string>;
}

export class RelayClient implements RelayTransport {
  private ws: WebSocket | null = null;
  private stopped = true;
  private failedSockets = 0;
  private pollUntil = 0;
  private backoff = 1000;
  private retry: NodeJS.Timeout | null = null;
  private poller: AbortController | null = null;
  /** The open websocket's heartbeat. */
  private beat: NodeJS.Timeout | null = null;
  /** The next connection asks the relay to forget the Mac on record. */
  private reset = false;

  constructor(private readonly opts: RelayClientOptions) {}

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    if (this.retry) clearTimeout(this.retry);
    this.retry = null;
    this.poller?.abort();
    this.poller = null;
    if (this.beat) clearInterval(this.beat);
    this.beat = null;
    this.ws?.close(1000);
    this.ws = null;
    this.opts.onLink('offline');
  }

  send(frame: object): void {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(frame));
      return;
    }
    const token = this.opts.token();
    if (!this.poller || !token) return;
    const body = JSON.stringify(frame);
    void this.opts
      .proof('POST', '/send?role=mac', body)
      .then((proof) =>
        fetch(`${this.opts.url}/send?role=mac`, {
          method: 'POST',
          headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', [PROOF_HEADER]: proof },
          body,
        }),
      )
      .catch(() => {});
  }

  claim(): void {
    this.reset = true;
    this.pollUntil = 0;
    this.stop();
    this.start();
  }

  /** Another Mac holds the office: wait for the owner to claim it rather than retrying. */
  private conflict(): void {
    this.opts.onLink('conflict');
  }

  private connect(): void {
    void this.open().catch(() => this.later());
  }

  private async open(): Promise<void> {
    if (this.stopped) return;
    const token = this.opts.token();
    if (!token) {
      this.opts.onLink('offline');
      this.opts.onUnauthorized();
      return;
    }
    if (Date.now() < this.pollUntil) {
      void this.poll();
      return;
    }
    this.opts.onLink('connecting');
    const path = `/connect?role=mac${this.reset ? '&reset=1' : ''}`;
    const proof = await this.opts.proof('GET', path);
    if (this.stopped) return;
    const ws = new WebSocket(`${this.opts.url.replace(/^http/, 'ws')}${path}`, ['ao.v1', `bearer.${token}`], { headers: { [PROOF_HEADER]: proof } });
    this.ws = ws;
    let opened = false;
    let unauthorized = false;
    let conflict = false;
    let beat: NodeJS.Timeout | undefined;
    /** When the ping still waiting for its pong went out, or 0. */
    let pinged = 0;
    ws.on('pong', () => (pinged = 0));
    ws.on('open', () => {
      opened = true;
      // After sleep or a network change the socket can look open forever: drop it, and the close below reconnects.
      let last = Date.now();
      let lastPing = last;
      beat = setInterval(() => {
        const now = Date.now();
        const woke = now - last > TICK_MS * 3;
        last = now;
        if (woke || (pinged && now - pinged > PONG_WAIT_MS)) return ws.terminate();
        if (pinged || now - lastPing < PING_EVERY_MS) return;
        lastPing = pinged = now;
        ws.ping();
        ws.send('ping');
      }, TICK_MS);
      this.beat = beat;
      this.reset = false;
      this.failedSockets = 0;
      this.backoff = 1000;
      this.opts.onLink('online');
      this.opts.onOpen();
    });
    ws.on('message', (data) => this.receive(String(data)));
    ws.on('error', (err) => {
      if (/\b401\b/.test(err.message)) unauthorized = true;
      if (/\b409\b/.test(err.message)) conflict = true;
    });
    ws.on('close', (code) => {
      clearInterval(beat);
      if (this.beat === beat) this.beat = null;
      if (this.ws === ws) this.ws = null;
      if (this.stopped) return;
      if (conflict) return this.conflict();
      if (unauthorized) {
        this.opts.onLink('offline');
        this.opts.onUnauthorized();
        return;
      }
      if (!opened && ++this.failedSockets >= 2) this.pollUntil = Date.now() + POLL_SPELL_MS;
      // 4000: another copy of this office took over. Don't fight it every second.
      this.later(code === 4000 ? 60_000 : undefined);
    });
  }

  private async poll(): Promise<void> {
    const poller = new AbortController();
    this.poller = poller;
    this.opts.onLink('polling');
    // A takeover resets the office on its own request, confirmed before anything else is sent:
    // the approved phones sent after it must reach the relay, and no later poll may wipe them again.
    while (this.reset && !this.stopped && this.poller === poller) {
      const outcome = await this.resetOverHttp(poller.signal);
      if (outcome === 'done') this.reset = false;
      else if (outcome === 'unauthorized') {
        this.poller = null;
        this.opts.onLink('offline');
        this.opts.onUnauthorized();
        return;
      } else {
        if (this.stopped || poller.signal.aborted) return;
        await new Promise((resolve) => setTimeout(resolve, this.nextBackoff()));
      }
    }
    if (this.stopped || this.poller !== poller) return;
    this.opts.onOpen();
    while (!this.stopped && this.poller === poller && Date.now() < this.pollUntil) {
      const token = this.opts.token();
      if (!token) {
        this.poller = null;
        this.opts.onUnauthorized();
        return;
      }
      try {
        const path = '/poll?role=mac';
        const res = await fetch(`${this.opts.url}${path}`, {
          headers: { authorization: `Bearer ${token}`, [PROOF_HEADER]: await this.opts.proof('GET', path) },
          signal: poller.signal,
        });
        if (res.status === 409) {
          this.poller = null;
          return this.conflict();
        }
        if (res.status === 401) {
          this.poller = null;
          this.opts.onLink('offline');
          this.opts.onUnauthorized();
          return;
        }
        if (!res.ok) throw new Error(`relay answered ${res.status}`);
        const { frames } = (await res.json()) as { frames: Array<Record<string, unknown>> };
        this.backoff = 1000;
        for (const frame of frames) this.opts.onFrame(frame);
      } catch {
        if (this.stopped || poller.signal.aborted) return;
        await new Promise((resolve) => setTimeout(resolve, this.nextBackoff()));
      }
    }
    if (this.poller === poller) this.poller = null;
    this.connect();
  }

  /** Asks the relay to forget the Mac on record and take this one, with nothing else in the request. */
  private async resetOverHttp(signal: AbortSignal): Promise<'done' | 'unauthorized' | 'retry'> {
    const token = this.opts.token();
    if (!token) return 'unauthorized';
    const path = '/send?role=mac&reset=1';
    const body = JSON.stringify({ frames: [] });
    try {
      const res = await fetch(`${this.opts.url}${path}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', [PROOF_HEADER]: await this.opts.proof('POST', path, body) },
        body,
        signal,
      });
      if (res.status === 401) return 'unauthorized';
      return res.ok ? 'done' : 'retry';
    } catch {
      return 'retry';
    }
  }

  private receive(text: string): void {
    try {
      const frame = JSON.parse(text) as unknown;
      if (frame && typeof frame === 'object') this.opts.onFrame(frame as Record<string, unknown>);
    } catch {
      // Not ours to read.
    }
  }

  private later(ms = this.nextBackoff()): void {
    this.opts.onLink('connecting');
    this.retry = setTimeout(() => {
      this.retry = null;
      this.connect();
    }, ms);
  }

  private nextBackoff(): number {
    const ms = this.backoff;
    this.backoff = Math.min(this.backoff * 2, MAX_BACKOFF_MS);
    return ms;
  }
}
