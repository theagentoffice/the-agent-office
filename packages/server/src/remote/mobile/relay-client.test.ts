import assert from 'node:assert/strict';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, describe, it, mock } from 'node:test';
import { WebSocketServer } from 'ws';
import { RelayClient, type RelayLink } from './relay-client.js';

/**
 * A relay on a network that blocks websockets: every upgrade fails, so the
 * client long-polls. It records each request, and like the real relay it
 * wipes the approved phones on reset=1.
 */
function blockedRelay() {
  const requests: Array<{ method: string; path: string; body: string }> = [];
  let approved: string[] = ['phone-before'];
  const server = createServer((req: IncomingMessage, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      const path = req.url ?? '';
      requests.push({ method: req.method ?? '', path, body });
      if (path.includes('reset=1')) approved = [];
      if (path.startsWith('/send')) {
        const parsed = JSON.parse(body || '{}') as { t?: string; approved?: string[]; frames?: Array<{ t?: string; approved?: string[] }> };
        for (const frame of parsed.frames ?? [parsed]) if (frame.t === 'devices') approved = frame.approved ?? [];
        res.end('{"ok":true}');
      } else {
        // An empty poll, a little later, as the relay holds one until something arrives.
        setTimeout(() => res.end('{"frames":[]}'), 50);
      }
    });
  });
  server.on('upgrade', (_req, socket) => {
    socket.end('HTTP/1.1 503 Service Unavailable\r\n\r\n');
  });
  return { server, requests, approved: () => approved };
}

const until = async (check: () => boolean, ms = 8000) => {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('timed out');
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
};

describe('taking over the office over long-polling', () => {
  const relay = blockedRelay();
  after(() => relay.server.close());

  it('resets first, then sends the approved phones, and never resets again', async () => {
    await new Promise<void>((resolve) => relay.server.listen(0, '127.0.0.1', resolve));
    const { port } = relay.server.address() as AddressInfo;
    const links: RelayLink[] = [];
    let client!: RelayClient;
    client = new RelayClient({
      url: `http://127.0.0.1:${port}`,
      token: () => 'token',
      onFrame: () => {},
      onLink: (link) => links.push(link),
      // What MobileAdapter does on open: tell the relay which phones are approved.
      onOpen: () => client.send({ t: 'devices', approved: ['phone-mine'] }),
      onUnauthorized: () => {},
      proof: async () => 'proof',
    });
    client.claim();
    try {
      // Two failed websockets, then long-polling: a reset, the devices, and polls.
      await until(() => relay.requests.filter((r) => r.path.startsWith('/poll')).length >= 3);
    } finally {
      client.stop();
    }

    const http = relay.requests.filter((r) => r.method !== 'GET' || r.path.startsWith('/poll'));
    const resetAt = http.findIndex((r) => r.path.includes('reset=1'));
    const devicesAt = http.findIndex((r) => r.body.includes('"devices"'));
    assert.equal(http[resetAt]?.path, '/send?role=mac&reset=1');
    assert.ok(devicesAt > resetAt, 'the approved phones go after the reset');
    assert.equal(http[devicesAt]?.path, '/send?role=mac');
    assert.equal(http.filter((r) => r.path.includes('reset=1')).length, 1, 'one reset, and no poll resets again');
    assert.deepEqual(relay.approved(), ['phone-mine']);
    assert.ok(links.includes('polling'));
  });
});

describe('a websocket that went quiet', () => {
  /** A relay whose websocket answers pings or, like one lost to sleep or a network change, never does. */
  async function quietRelay(autoPong: boolean) {
    const server = createServer();
    const wss = new WebSocketServer({ server, autoPong });
    let connections = 0;
    const texts: string[] = [];
    wss.on('connection', (ws) => {
      connections++;
      ws.on('message', (data) => texts.push(String(data)));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    const client = new RelayClient({
      url: `http://127.0.0.1:${port}`,
      token: () => 'token',
      onFrame: () => {},
      onLink: () => {},
      onOpen: () => {},
      onUnauthorized: () => {},
      proof: async () => 'proof',
    });
    const close = () => {
      client.stop();
      for (const ws of wss.clients) ws.terminate();
      wss.close();
      server.close();
    };
    return { client, connections: () => connections, texts, close };
  }

  /** Moves the clock on in heartbeat ticks, letting pings and pongs cross the network between them. */
  const advance = async (ms: number) => {
    for (let t = 0; t < ms; t += 5000) {
      mock.timers.tick(5000);
      await new Promise((resolve) => setImmediate(resolve));
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  };
  const connected = async (relay: { connections(): number }, n: number) => {
    for (let i = 0; i < 200 && relay.connections() < n; i++) await new Promise((resolve) => setTimeout(resolve, 25));
    assert.equal(relay.connections(), n);
  };

  it('is dropped within a ping and its deadline when it misses a pong, and the client connects again', async () => {
    mock.timers.enable({ apis: ['setInterval', 'Date'], now: Date.now() });
    const relay = await quietRelay(false);
    try {
      relay.client.start();
      await connected(relay, 1);
      await advance(30_000);
      assert.equal(relay.connections(), 1, 'still waiting on the pong');
      await advance(15_000);
      await connected(relay, 2);
    } finally {
      relay.close();
      mock.timers.reset();
    }
  });

  it('is dropped as soon as the Mac wakes from sleep, without waiting on a ping', async () => {
    mock.timers.enable({ apis: ['setInterval', 'Date'], now: Date.now() });
    const relay = await quietRelay(true);
    try {
      relay.client.start();
      await connected(relay, 1);
      await advance(5000);
      // Asleep for ten minutes: the wall clock moved on, the heartbeat did not.
      mock.timers.setTime(Date.now() + 10 * 60_000);
      await advance(5000);
      await connected(relay, 2);
    } finally {
      relay.close();
      mock.timers.reset();
    }
  });

  it('is kept while the relay answers', async () => {
    mock.timers.enable({ apis: ['setInterval', 'Date'], now: Date.now() });
    const relay = await quietRelay(true);
    try {
      relay.client.start();
      await connected(relay, 1);
      await advance(120_000);
      await new Promise((resolve) => setTimeout(resolve, 1500));
      assert.equal(relay.connections(), 1);
    } finally {
      relay.close();
      mock.timers.reset();
    }
  });

  it('also says ping as text, which the relay answers without waking and can tell the Mac is there by', async () => {
    mock.timers.enable({ apis: ['setInterval', 'Date'], now: Date.now() });
    const relay = await quietRelay(true);
    try {
      relay.client.start();
      await connected(relay, 1);
      await advance(30_000);
      for (let i = 0; i < 40 && !relay.texts.length; i++) await new Promise((resolve) => setTimeout(resolve, 25));
      assert.deepEqual(relay.texts, ['ping']);
    } finally {
      relay.close();
      mock.timers.reset();
    }
  });
});
