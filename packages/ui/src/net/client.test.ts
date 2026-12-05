import assert from 'node:assert/strict';
import { afterEach, describe, it, mock } from 'node:test';
import { api, connect, SERVER_UNREACHABLE_MS } from './client.js';

/** Sockets that never open until told to, standing in for the office server. */
class FakeSocket {
  static all: FakeSocket[] = [];
  private readonly handlers = new Map<string, Array<() => void>>();
  constructor() {
    FakeSocket.all.push(this);
  }
  addEventListener(type: string, fn: () => void): void {
    this.handlers.set(type, [...(this.handlers.get(type) ?? []), fn]);
  }
  fire(type: string): void {
    for (const fn of this.handlers.get(type) ?? []) fn();
  }
  close(): void {
    this.fire('close');
  }
}

const globals = globalThis as Record<string, unknown>;

afterEach(() => {
  mock.timers.reset();
  FakeSocket.all = [];
  delete globals.WebSocket;
  delete globals.location;
  delete globals.desktop;
  mock.restoreAll();
});

describe('the office server going away', () => {
  it('says once that it is unreachable after a long outage, and again only after it came back', () => {
    mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    globals.WebSocket = FakeSocket;
    globals.location = { protocol: 'http:', host: '127.0.0.1:4318' };
    let unreachable = 0;
    connect({ onEvent: () => {}, onStatus: () => {}, onGap: () => {}, onUnreachable: () => unreachable++ });

    const failFor = (ms: number) => {
      const until = Date.now() + ms;
      while (Date.now() < until) {
        FakeSocket.all.at(-1)!.close();
        mock.timers.tick(10_000);
      }
    };
    failFor(SERVER_UNREACHABLE_MS - 10_000);
    assert.equal(unreachable, 0);
    failFor(60_000);
    assert.equal(unreachable, 1);

    FakeSocket.all.at(-1)!.fire('open');
    failFor(SERVER_UNREACHABLE_MS + 10_000);
    assert.equal(unreachable, 2);
  });
});

describe('picking a folder', () => {
  it("asks the desktop app for its own picker, and never the server's", async () => {
    const fetched = mock.method(globalThis, 'fetch', async () => new Response('{}'));
    const prompts: string[] = [];
    globals.desktop = { chooseFolder: async (prompt: string) => (prompts.push(prompt), '/home/me/code/app') };
    assert.deepEqual(await api.chooseFolder('Pick a repo'), { path: '/home/me/code/app' });
    assert.deepEqual(prompts, ['Pick a repo']);
    assert.equal(fetched.mock.callCount(), 0);
  });

  it('passes a cancelled desktop picker on as no folder', async () => {
    globals.desktop = { chooseFolder: async () => null };
    assert.deepEqual(await api.chooseFolder('Pick a repo'), { path: null });
  });

  it('asks the server in a browser, which opens the Mac picker', async () => {
    const fetched = mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify({ path: '/Users/me/code' })));
    assert.deepEqual(await api.chooseFolder('Pick a repo'), { path: '/Users/me/code' });
    const [url, init] = fetched.mock.calls[0]!.arguments as [string, RequestInit];
    assert.equal(url, '/api/folders/choose');
    assert.equal(init.body, JSON.stringify({ prompt: 'Pick a repo' }));
  });
});
