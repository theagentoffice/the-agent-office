import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { sendLatest } from './latest.js';

/** A server whose answers wait until the test lets them through, in any order. */
function slowServer() {
  const asked: Array<{ value: string; answer: () => void; fail: () => void }> = [];
  const send = (value: string) =>
    new Promise<void>((resolve, reject) => asked.push({ value, answer: resolve, fail: () => reject(new Error('down')) }));
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  return { asked, send, settle };
}

describe('sending a setting to the server', () => {
  it('ends on the newest when it changes while a request is out, skipping the ones between', async () => {
    const server = slowServer();
    const style = sendLatest(server.send);
    style.tell('ide');
    style.tell('standard');
    style.tell('ide');
    style.tell('standard');
    assert.deepEqual(server.asked.map((a) => a.value), ['ide']);
    server.asked[0]!.answer();
    await server.settle();
    assert.deepEqual(server.asked.map((a) => a.value), ['ide', 'standard']);
    server.asked[1]!.answer();
    await server.settle();
    assert.equal(server.asked.length, 2);
  });

  it('does not send what the server has, until it is forgotten', async () => {
    const server = slowServer();
    const style = sendLatest(server.send);
    style.tell('ide');
    server.asked[0]!.answer();
    await server.settle();
    style.tell('ide');
    assert.equal(server.asked.length, 1);
    style.forget();
    style.tell('ide');
    assert.equal(server.asked.length, 2);
  });

  it('sends again after a server that restarted mid-request', async () => {
    const server = slowServer();
    const style = sendLatest(server.send);
    style.tell('ide');
    style.forget();
    server.asked[0]!.answer();
    await server.settle();
    style.tell('ide');
    assert.equal(server.asked.length, 2);
  });

  it('asks a restarted server once a request made before the restart fails late', async () => {
    const server = slowServer();
    const style = sendLatest(server.send, 10_000);
    style.tell('ide');
    // The connection drops and comes back while the first request is still out.
    style.forget();
    style.tell('ide');
    assert.equal(server.asked.length, 1);
    server.asked[0]!.fail();
    await server.settle();
    assert.deepEqual(server.asked.map((a) => a.value), ['ide', 'ide']);
    server.asked[1]!.answer();
    await server.settle();
    style.tell('ide');
    assert.equal(server.asked.length, 2);
  });

  it('tries a failed request again by itself, without a flood from the same value told meanwhile', async () => {
    const server = slowServer();
    const style = sendLatest(server.send, 20);
    style.tell('ide');
    server.asked[0]!.fail();
    await server.settle();
    // Every other change in the window tells it again; none of those sends early.
    style.tell('ide');
    style.tell('ide');
    assert.equal(server.asked.length, 1);
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.deepEqual(server.asked.map((a) => a.value), ['ide', 'ide']);
    server.asked[1]!.answer();
    await server.settle();
    style.tell('ide');
    assert.equal(server.asked.length, 2);
  });

  it('sends a new value at once while a retry waits, and drops the retry once the server is gone', async () => {
    const server = slowServer();
    const style = sendLatest(server.send, 20);
    style.tell('ide');
    server.asked[0]!.fail();
    await server.settle();
    style.tell('standard');
    assert.deepEqual(server.asked.map((a) => a.value), ['ide', 'standard']);
    server.asked[1]!.fail();
    await server.settle();
    style.forget();
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.equal(server.asked.length, 2);
  });
});
