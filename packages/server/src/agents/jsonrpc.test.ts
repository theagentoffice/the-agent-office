import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { describe, it } from 'node:test';
import { JsonRpcPeer, RpcError } from './jsonrpc.js';

/** A peer on streams the test plays the other end of. */
function connected(reply?: (msg: { id: number; method: string }) => unknown) {
  const toThem = new PassThrough();
  const fromThem = new PassThrough();
  toThem.setEncoding('utf8');
  toThem.on('data', (line: string) => {
    const answer = reply?.(JSON.parse(line) as { id: number; method: string });
    if (answer) fromThem.write(`${JSON.stringify(answer)}\n`);
  });
  return new JsonRpcPeer(toThem, fromThem);
}

describe('whether the other side answers', () => {
  it('counts an error reply, since any reply means it is reading', async () => {
    const peer = connected((msg) => ({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Method not found' } }));
    assert.equal(await peer.answers(1000), true);
  });

  it('is false when nothing comes back in time', async () => {
    const peer = connected();
    // The peer's own timer does not keep the process up.
    const awake = setInterval(() => {}, 1000);
    try {
      assert.equal(await peer.answers(20), false);
    } finally {
      clearInterval(awake);
    }
  });

  it('is false once the session is closed', async () => {
    const peer = connected((msg) => ({ jsonrpc: '2.0', id: msg.id, result: null }));
    peer.close();
    assert.equal(await peer.answers(1000), false);
  });
});

describe('an error the other side sends back', () => {
  const failing = (error: unknown) => connected((msg) => ({ jsonrpc: '2.0', id: msg.id, error })).request('session/prompt');

  it('says what Codex put in the data of a bare internal error', async () => {
    const message = "You've hit your usage limit. Upgrade to Pro or try again at 3:00 PM.";
    await assert.rejects(
      failing({ code: -32603, message: 'Internal error', data: { message, codexErrorInfo: 'usageLimitExceeded' } }),
      (err: RpcError) => err.message === message && err.code === -32603,
    );
  });

  it('says what came after "Internal error:"', async () => {
    await assert.rejects(
      failing({ code: -32603, message: "Internal error: You've hit your session limit · resets 5pm", data: { errorKind: 'rate_limit' } }),
      { message: "You've hit your session limit · resets 5pm" },
    );
  });

  it('says what a bare error kind means', async () => {
    await assert.rejects(failing({ code: -32603, message: 'Internal error', data: { errorKind: 'transport_lost' } }), {
      message: 'Lost the connection to the agent.',
    });
  });

  it('keeps an internal error with nothing more to say, and any other error, as it was', async () => {
    await assert.rejects(failing({ code: -32603, message: 'Internal error' }), { message: 'Internal error' });
    await assert.rejects(failing({ code: -32000, message: 'Authentication required', data: { message: 'other' } }), {
      message: 'Authentication required',
    });
  });
});
