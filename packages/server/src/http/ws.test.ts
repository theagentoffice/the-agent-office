import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { describe, it } from 'node:test';
import Fastify from 'fastify';
import { WebSocket } from 'ws';
import { EventBus } from '../bus.js';
import type { Snapshot } from '../protocol.js';
import { attachWebSocket } from './ws.js';

describe('the socket', () => {
  it('lets the server close while a browser is still connected', async () => {
    const app = Fastify({ logger: false });
    attachWebSocket(app, { bus: new EventBus(), token: 'test-token', snapshot: () => ({ seq: 0 }) as unknown as Snapshot });
    await app.listen({ port: 0, host: '127.0.0.1' });
    const { port } = app.server.address() as AddressInfo;

    const browser = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { 'x-agent-office-token': 'test-token' } });
    await new Promise((resolve, reject) => browser.once('message', resolve).once('error', reject));

    let timer: NodeJS.Timeout | undefined;
    const closed = app.close().then(() => 'closed');
    const waited = new Promise((resolve) => {
      timer = setTimeout(resolve, 2000, 'still open after 2s');
    });
    try {
      assert.equal(await Promise.race([closed, waited]), 'closed');
    } finally {
      clearTimeout(timer);
      browser.terminate();
    }
  });

  it('hands a new window what was held for it, right after its snapshot', async () => {
    const app = Fastify({ logger: false });
    const bus = new EventBus();
    const held = ['Telegram remote control is gone.'];
    attachWebSocket(app, {
      bus,
      token: 'test-token',
      snapshot: () => ({ seq: bus.currentSeq }) as unknown as Snapshot,
      onConnect: () => {
        for (const text of held.splice(0)) bus.toast(text);
      },
    });
    await app.listen({ port: 0, host: '127.0.0.1' });
    const { port } = app.server.address() as AddressInfo;
    const browser = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { 'x-agent-office-token': 'test-token' } });
    const frames: Array<{ type: string; seq: number; toast?: { text: string } }> = [];
    await new Promise<void>((resolve, reject) => {
      browser.on('message', (data) => {
        frames.push(JSON.parse(String(data)));
        if (frames.length === 2) resolve();
      });
      browser.once('error', reject);
    });
    browser.terminate();
    await app.close();
    assert.deepEqual(frames.map((f) => f.type), ['snapshot', 'toast']);
    // No gap in seq, so the window does not fetch the snapshot again.
    assert.equal(frames[1]!.seq, frames[0]!.seq + 1);
    assert.equal(frames[1]!.toast?.text, 'Telegram remote control is gone.');
    assert.deepEqual(held, []);
  });
});
