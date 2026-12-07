import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import Fastify from 'fastify';
import { WebSocket } from 'ws';
import { EventBus } from '../bus.js';
import type { TerminalFrame } from '../protocol.js';
import { attachTerminalSocket, officeOrigin } from '../http/ws.js';
import { NoTerminalError, TERMINAL_KEPT, Terminals, type Pty, type SpawnPty } from './terminals.js';

/** A terminal that prints what the test tells it to, and records what it was sent. */
class FakePty implements Pty {
  process = 'zsh';
  written: string[] = [];
  sizes: Array<[number, number]> = [];
  killed = false;
  env: Record<string, string> = {};
  private data = new Set<(d: string) => void>();
  private exit = new Set<(e: { exitCode: number }) => void>();
  constructor(readonly cwd: string) {}
  onData(fn: (d: string) => void) {
    this.data.add(fn);
  }
  onExit(fn: (e: { exitCode: number }) => void) {
    this.exit.add(fn);
  }
  write(d: string) {
    this.written.push(d);
  }
  resize(cols: number, rows: number) {
    this.sizes.push([cols, rows]);
  }
  kill() {
    this.killed = true;
    for (const fn of this.exit) fn({ exitCode: 129 });
  }
  print(d: string) {
    for (const fn of this.data) fn(d);
  }
  quit(exitCode: number) {
    for (const fn of this.exit) fn({ exitCode });
  }
}

function fakes() {
  const started: FakePty[] = [];
  const spawn: SpawnPty = (_file, _args, opts) => {
    const pty = new FakePty(opts.cwd);
    pty.env = opts.env;
    started.push(pty);
    return pty;
  };
  return { started, spawn };
}

const SHELL = process.env.SHELL;

describe('Terminals', () => {
  it("starts one shell per worker, in the worker's own folder, and shares it between windows", async () => {
    process.env.SHELL = '/bin/zsh';
    const { started, spawn } = fakes();
    const terminals = new Terminals({ dir: (id) => `/work/${id}`, spawn });
    const a: TerminalFrame[] = [];
    const b: TerminalFrame[] = [];
    await terminals.attach('ada', (f) => a.push(f));
    await terminals.attach('ada', (f) => b.push(f));
    await terminals.attach('bob', () => {});
    process.env.SHELL = SHELL;
    assert.deepEqual(started.map((p) => p.cwd), ['/work/ada', '/work/bob']);
    started[0]!.print('hello');
    assert.deepEqual(a, [{ type: 'output', data: 'hello' }]);
    assert.deepEqual(b, [{ type: 'output', data: 'hello' }]);
  });

  it('starts one shell when two windows connect while node-pty is still loading, and ends it when asked', async () => {
    const { started, spawn } = fakes();
    const loading = new Promise<SpawnPty>((resolve) => setTimeout(resolve, 20, spawn));
    const terminals = new Terminals({ dir: () => '/work', spawn: loading });
    await Promise.all([terminals.attach('ada', () => {}), terminals.attach('ada', () => {})]);
    assert.equal(started.length, 1);
    assert.equal(terminals.end('ada'), true);
    assert.equal(started[0]!.killed, true);
  });

  it('starts no shell for a worker who leaves while node-pty is still loading', async () => {
    const { started, spawn } = fakes();
    let here = true;
    const loading = new Promise<SpawnPty>((resolve) => setTimeout(resolve, 20, spawn));
    const terminals = new Terminals({ dir: () => (here ? '/work' : null), spawn: loading });
    const attaching = terminals.attach('ada', () => {});
    here = false;
    await assert.rejects(attaching, NoTerminalError);
    assert.equal(started.length, 0);
  });

  it("keeps the office's own settings out of the shell's environment", async () => {
    const { started, spawn } = fakes();
    const was = { home: process.env.AGENT_OFFICE_HOME, electron: process.env.ELECTRON_RUN_AS_NODE };
    process.env.AGENT_OFFICE_HOME = '/office';
    process.env.ELECTRON_RUN_AS_NODE = '1';
    try {
      await new Terminals({ dir: () => '/work', spawn }).attach('ada', () => {});
    } finally {
      if (was.home === undefined) delete process.env.AGENT_OFFICE_HOME;
      else process.env.AGENT_OFFICE_HOME = was.home;
      if (was.electron === undefined) delete process.env.ELECTRON_RUN_AS_NODE;
      else process.env.ELECTRON_RUN_AS_NODE = was.electron;
    }
    const env = started[0]!.env;
    assert.equal(env.AGENT_OFFICE_HOME, undefined);
    assert.equal(env.ELECTRON_RUN_AS_NODE, undefined);
    assert.equal(env.PATH, process.env.PATH);
    assert.equal(env.TERM, 'xterm-256color');
  });

  it('refuses a worker with no folder of its own', async () => {
    const terminals = new Terminals({ dir: () => null, spawn: fakes().spawn });
    await assert.rejects(terminals.attach('pam', () => {}), NoTerminalError);
    assert.deepEqual(terminals.state('pam'), { open: false, busy: false });
  });

  it('gives a window that comes back what the shell printed while it was away, up to the cap', async () => {
    const { started, spawn } = fakes();
    const terminals = new Terminals({ dir: () => '/work', spawn });
    const first = await terminals.attach('ada', () => {});
    started[0]!.print('$ ls\r\n');
    first.detach();
    started[0]!.print('README.md\r\n');
    const back: TerminalFrame[] = [];
    await terminals.attach('ada', (f) => back.push(f));
    assert.deepEqual(back, [{ type: 'output', data: '$ ls\r\nREADME.md\r\n' }]);

    started[0]!.print('x'.repeat(TERMINAL_KEPT));
    const later: TerminalFrame[] = [];
    await terminals.attach('ada', (f) => later.push(f));
    assert.equal((later[0] as { data: string }).data.length, TERMINAL_KEPT);
  });

  it('passes on keys and size, and says when a command is running', async () => {
    process.env.SHELL = '/bin/zsh';
    const { started, spawn } = fakes();
    const terminals = new Terminals({ dir: () => '/work', spawn });
    const link = await terminals.attach('ada', () => {});
    process.env.SHELL = SHELL;
    link.write('ls\r');
    link.resize(120, 40);
    assert.deepEqual(started[0]!.written, ['ls\r']);
    assert.deepEqual(started[0]!.sizes, [[120, 40]]);
    assert.deepEqual(terminals.state('ada'), { open: true, busy: false });
    started[0]!.process = 'npm';
    assert.deepEqual(terminals.state('ada'), { open: true, busy: true });
  });

  it('ends a shell when asked, tells its windows, and starts a fresh one next time', async () => {
    const { started, spawn } = fakes();
    const terminals = new Terminals({ dir: () => '/work', spawn });
    const frames: TerminalFrame[] = [];
    const old = await terminals.attach('ada', (f) => frames.push(f));
    started[0]!.print('old');
    assert.equal(terminals.end('ada'), true);
    assert.equal(started[0]!.killed, true);
    assert.deepEqual(frames.at(-1), { type: 'exit', code: 0 });
    assert.equal(terminals.end('ada'), false);
    // Keys for the shell that ended go nowhere.
    old.write('late');
    assert.deepEqual(started[0]!.written, []);

    const fresh: TerminalFrame[] = [];
    await terminals.attach('ada', (f) => fresh.push(f));
    assert.equal(started.length, 2);
    assert.deepEqual(fresh, []);
  });

  it('forgets a shell that exits by itself', async () => {
    const { started, spawn } = fakes();
    const terminals = new Terminals({ dir: () => '/work', spawn });
    const frames: TerminalFrame[] = [];
    await terminals.attach('ada', (f) => frames.push(f));
    started[0]!.quit(3);
    assert.deepEqual(frames, [{ type: 'exit', code: 3 }]);
    assert.deepEqual(terminals.state('ada'), { open: false, busy: false });
  });

  it('ends every shell when the office closes', async () => {
    const { started, spawn } = fakes();
    const terminals = new Terminals({ dir: () => '/work', spawn });
    await terminals.attach('ada', () => {});
    await terminals.attach('bob', () => {});
    terminals.endAll();
    assert.deepEqual(started.map((p) => p.killed), [true, true]);
  });
});

describe('officeOrigin', () => {
  it("takes the office's own page and the dev server's, and nothing else", () => {
    assert.equal(officeOrigin('http://127.0.0.1:4317', 4317), true);
    assert.equal(officeOrigin('http://localhost:4317', 4317), true);
    assert.equal(officeOrigin('http://127.0.0.1:4316', 4317), true);
    // A worker's app in Preview, on another port of the same machine.
    assert.equal(officeOrigin('http://127.0.0.1:3000', 4317), false);
    assert.equal(officeOrigin('https://evil.example', 4317), false);
    assert.equal(officeOrigin(undefined, 4317), false);
  });
});

describe('the terminal socket', () => {
  const serve = async (terminals: Terminals) => {
    const app = Fastify({ logger: false });
    attachTerminalSocket(app, { token: 'test-token', terminals });
    await app.listen({ port: 0, host: '127.0.0.1' });
    const { port } = app.server.address() as AddressInfo;
    return { app, port };
  };
  const open = (port: number, agent: string, headers: Record<string, string>) =>
    new WebSocket(`ws://127.0.0.1:${port}/terminal?agent=${agent}`, { headers });
  const refusal = (ws: WebSocket) =>
    new Promise<number>((resolve) => {
      ws.once('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0));
      ws.once('open', () => resolve(101));
    });

  it('refuses a wrong origin, no origin, and no token, before starting any shell', async () => {
    const { started, spawn } = fakes();
    const { app, port } = await serve(new Terminals({ dir: () => '/work', spawn }));
    try {
      const own = `http://127.0.0.1:${port}`;
      assert.equal(await refusal(open(port, 'ada', { 'x-agent-office-token': 'test-token', origin: 'http://127.0.0.1:3000' })), 403);
      assert.equal(await refusal(open(port, 'ada', { 'x-agent-office-token': 'test-token' })), 403);
      assert.equal(await refusal(open(port, 'ada', { origin: own })), 401);
      assert.equal(await refusal(open(port, 'ada', { 'x-agent-office-token': 'wrong', origin: own })), 401);
      assert.equal(started.length, 0);
    } finally {
      await app.close();
    }
  });

  it('closes with 4404 for a worker with no folder of its own', async () => {
    const { app, port } = await serve(new Terminals({ dir: () => null, spawn: fakes().spawn }));
    try {
      const ws = open(port, 'pam', { 'x-agent-office-token': 'test-token', origin: `http://127.0.0.1:${port}` });
      const code = await new Promise<number>((resolve) => ws.once('close', resolve));
      assert.equal(code, 4404);
    } finally {
      await app.close();
    }
  });

  it('keeps what is typed and printed off the bus, which is all the phone sees', async () => {
    const { started, spawn } = fakes();
    const bus = new EventBus();
    const events: unknown[] = [];
    bus.subscribe((e) => events.push(e));
    const { app, port } = await serve(new Terminals({ dir: () => '/work', spawn }));
    try {
      const ws = open(port, 'ada', { 'x-agent-office-token': 'test-token', origin: `http://127.0.0.1:${port}` });
      await new Promise((resolve) => ws.once('open', resolve));
      // Sent before the shell is ready: it waits for it.
      ws.send(JSON.stringify({ type: 'resize', cols: 100, rows: 30 }));
      ws.send(JSON.stringify({ type: 'input', data: 'echo secret\r' }));
      ws.send(JSON.stringify({ type: 'resize', cols: -1, rows: 'x' }));
      ws.send('not json');
      const got = new Promise((resolve) => ws.once('message', (d) => resolve(JSON.parse(String(d)))));
      await waitFor(() => started[0]?.written.length === 1);
      started[0]!.print('secret\r\n');
      assert.deepEqual(await got, { type: 'output', data: 'secret\r\n' });
      assert.deepEqual(started[0]!.sizes, [[100, 30]]);
      assert.deepEqual(events, []);
      ws.terminate();
    } finally {
      await app.close();
    }
    assert.equal(started[0]!.killed, true);
  });

  it('runs a real shell in the folder, and shows its history to a window that reconnects', { skip: process.platform === 'win32' }, async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'ao-terminal-')));
    process.env.SHELL = '/bin/sh';
    const terminals = new Terminals({ dir: () => dir });
    const { app, port } = await serve(terminals);
    const headers = { 'x-agent-office-token': 'test-token', origin: `http://127.0.0.1:${port}` };
    const read = (ws: WebSocket) => {
      let text = '';
      ws.on('message', (d) => {
        const frame = JSON.parse(String(d)) as TerminalFrame;
        if (frame.type === 'output') text += frame.data;
      });
      return () => text;
    };
    try {
      const first = open(port, 'ada', headers);
      const seen = read(first);
      await new Promise((resolve) => first.once('open', resolve));
      first.send(JSON.stringify({ type: 'input', data: 'pwd; echo DONE-$((40+2))\r' }));
      await waitFor(() => seen().includes('DONE-42'));
      assert.match(seen(), new RegExp(dir));
      first.close();

      const again = open(port, 'ada', headers);
      const history = read(again);
      await new Promise((resolve) => again.once('open', resolve));
      await waitFor(() => history().includes('DONE-42'));
      again.terminate();
    } finally {
      process.env.SHELL = SHELL;
      await app.close();
      rmSync(dir, { recursive: true, force: true });
    }
    assert.deepEqual(terminals.state('ada'), { open: false, busy: false });
  });
});

async function waitFor(ok: () => boolean, ms = 5000): Promise<void> {
  const until = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > until) throw new Error('Timed out waiting.');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}
