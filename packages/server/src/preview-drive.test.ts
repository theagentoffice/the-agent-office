import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { describe, it } from 'node:test';
import { DriveError, listenForCalls, OffAppError, openPreviewDriver, previewEnded, previewSession, previewStopped, type DriveAsk } from './preview-drive.js';
import type { PreviewCall, PreviewConsoleLine } from './preview-calls.js';

/** Stands in for the IPC channel the desktop app opens: what was sent, and a way to answer. */
function channel() {
  const emitter = new EventEmitter();
  const sent: unknown[] = [];
  let unrefs = 0;
  return {
    sent,
    unrefs: () => unrefs,
    answer: (message: unknown) => emitter.emit('message', message),
    proc: {
      send: (message: unknown) => (sent.push(message), true),
      on: (event: 'message', listener: (message: unknown) => void) => emitter.on(event, listener),
      channel: { unref: () => void unrefs++ },
    },
  };
}

const ask: DriveAsk = { agentId: 'a-ada', url: 'http://localhost:5173/', op: 'click', args: { ref: 3, version: 'v1' }, secrets: ['hunter2-long'], origins: [] };
const line: PreviewConsoleLine = { level: 'error', message: 'Uncaught TypeError: order.total is undefined', source: 'http://localhost:5173/src/Orders.tsx:12', at: 1 };
const call: PreviewCall = { id: '7-1', method: 'POST', url: 'http://localhost:5173/api/login', status: 200, error: null, mime: 'application/json', ms: 12, requestBody: '{}', responseBody: '{"ok":true}', responseSize: 11, binary: false };

describe('openPreviewDriver', () => {
  it('asks the desktop app for a step and hands back its answer', async () => {
    const fake = channel();
    const drive = openPreviewDriver(fake.proc)!;
    assert.equal(fake.unrefs(), 1, 'the channel alone does not keep the server running');
    const pending = drive(ask);
    assert.deepEqual(fake.sent, [{ type: 'preview.drive', id: 1, ...ask }]);
    // An answer to another question, or another kind of message, is not this one's.
    fake.answer({ type: 'secrets.reply', id: 1, value: 'x' });
    fake.answer({ type: 'preview.drive.reply', id: 99, result: { snapshot: 'wrong', version: 'v9', calls: [] } });
    fake.answer({ type: 'preview.drive.reply', id: 1, result: { snapshot: 'Page: http://localhost:5173/', version: 'v2', target: 'Sign in', calls: [call, { not: 'a call' }], console: [line, { level: 1 }] } });
    assert.deepEqual(await pending, { snapshot: 'Page: http://localhost:5173/', version: 'v2', target: 'Sign in', calls: [call], console: [line] });
  });

  it("passes on the desktop app's refusal in its words", async () => {
    const fake = channel();
    const pending = openPreviewDriver(fake.proc)!(ask);
    fake.answer({ type: 'preview.drive.reply', id: 1, error: 'The page changed; take a new snapshot.' });
    await assert.rejects(pending, new DriveError('The page changed; take a new snapshot.'));
  });

  it('says which site off the app a held step is on, so the office can ask the user', async () => {
    const fake = channel();
    const pending = openPreviewDriver(fake.proc)!(ask);
    fake.answer({ type: 'preview.drive.reply', id: 1, error: 'The page is on https://sso.example.com, off your app.', offApp: 'https://sso.example.com' });
    await assert.rejects(pending, (err) => err instanceof OffAppError && err.origin === 'https://sso.example.com');
  });

  it('keeps the tab a call came from, and drops a tab number that cannot be one', async () => {
    const fake = channel();
    const pending = openPreviewDriver(fake.proc)!(ask);
    fake.answer({ type: 'preview.drive.reply', id: 1, result: { snapshot: 's', version: 'v', calls: [{ ...call, tab: 2 }, { ...call, tab: 'two' }], console: [{ ...line, tab: 3 }] } });
    const result = await pending;
    assert.deepEqual([result.calls.map((c) => c.tab), result.console[0]!.tab], [[2, undefined], 3]);
  });

  it('gives up when the desktop app does not answer', async () => {
    const fake = channel();
    const pending = openPreviewDriver(fake.proc, 20)!(ask);
    await assert.rejects(pending, /did not answer within 0\.02 s/);
    // A late answer goes nowhere.
    fake.answer({ type: 'preview.drive.reply', id: 1, result: { snapshot: 'late', version: 'v', calls: [] } });
  });

  it('is null without the desktop app', () => {
    assert.equal(openPreviewDriver({ on: () => undefined }), null);
  });
});

describe('previewStopped', () => {
  it('tells the desktop app a worker’s app stopped, only while it is connected', () => {
    const sent: unknown[] = [];
    previewStopped('a-ada', { send: (m: unknown) => (sent.push(m), true), connected: true });
    previewStopped('a-ada', { send: (m: unknown) => (sent.push(m), true), connected: false });
    previewStopped('a-ada', {});
    assert.deepEqual(sent, [{ type: 'preview.stopped', agentId: 'a-ada' }]);
  });
});

describe('previewSession and previewEnded', () => {
  it('tell the desktop app which partition a worker’s Preview uses, and when the worker ended, only while it is connected', () => {
    const sent: unknown[] = [];
    const proc = { send: (m: unknown) => (sent.push(m), true), connected: true };
    previewSession('a-ada', 'persist:preview-repo-0123456789abcdef', proc);
    previewEnded('a-ada', proc);
    previewSession('a-ada', 'persist:preview-a-ada', { ...proc, connected: false });
    previewEnded('a-ada', {});
    assert.deepEqual(sent, [
      { type: 'preview.session', agentId: 'a-ada', partition: 'persist:preview-repo-0123456789abcdef' },
      { type: 'preview.ended', agentId: 'a-ada' },
    ]);
  });
});

describe('listenForCalls', () => {
  it('records the calls and console lines a page made while the office window was closed, and nothing else', () => {
    const fake = channel();
    const recorded: Array<[string, PreviewCall | PreviewConsoleLine]> = [];
    listenForCalls(fake.proc, (agentId, c) => recorded.push([agentId, c]), (agentId, l) => recorded.push([agentId, l]));
    fake.answer({ type: 'preview.call', agentId: 'a-ada', call });
    fake.answer({ type: 'preview.call', agentId: 'a-ada', call: { ...call, url: 'file:///etc/passwd' } });
    fake.answer({ type: 'preview.call', call });
    fake.answer({ type: 'preview.console', agentId: 'a-ada', line });
    fake.answer({ type: 'preview.console', agentId: 'a-ada', line: { ...line, message: 7 } });
    fake.answer({ type: 'preview.drive.reply', id: 1 });
    assert.deepEqual(recorded, [['a-ada', call], ['a-ada', line]]);
  });
});
