import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { drive as driveTabs, hiddenPreviewOptions, isDriveAsk, JOINED_MAX, keyOf, OffAppError, onApp, onWhite, previewSessionOf, type DrivenFrame, type DrivenPage, type DrivenTabs } from './drive.js';
import type { NetworkCall } from './network.js';

/** The worker's app. */
const APP = 'http://localhost:5173/';
const line = { level: 'error', message: 'Uncaught TypeError: x is undefined', source: 'http://localhost:5173/src/App.tsx:3', at: 1 };
const call: NetworkCall = { id: '1-1', method: 'POST', url: 'http://localhost:5173/api/session', status: 200, error: null, mime: 'application/json', ms: 5, requestBody: '{}', responseBody: '{}', responseSize: 2, binary: false };

/** A page that answers the preload's questions as `answers` says, and records every DevTools command. */
function fakePage(answers: Record<string, (command: Record<string, unknown>) => unknown> = {}) {
  const sent: Array<{ method: string; params?: Record<string, unknown> }> = [];
  const loaded: string[] = [];
  let busy = 0;
  let at = 'http://localhost:5173/login';
  const page: DrivenPage = {
    url: () => at,
    title: () => 'Orders',
    send: async (method, params) => void sent.push({ method, ...(params ? { params } : {}) }),
    ask: async (command) => {
      const answer = answers[command.kind as string];
      if (answer) return answer(command);
      if (command.kind === 'snapshot') return { text: 'Page: http://localhost:5173/', version: 'v2' };
      if (command.kind === 'focus') return { focused: true };
      return null;
    },
    frames: () => [],
    focused: () => null,
    load: async (url) => void loaded.push(url),
    busy: () => busy-- > 0,
    calls: () => [call],
    console: () => [line],
    shot: async () => 'cGljdHVyZQ==',
  };
  return { page, sent, loaded, setBusy: (n: number) => (busy = n), goTo: (url: string) => (at = url) };
}

const noWait = async () => {};

/** A worker's tabs over `pages`, with the first in front; `opens` is the page a step opens, if any. */
function tabsOf(pages: DrivenPage[], opens?: DrivenPage) {
  const open = [...pages];
  let current = 0;
  let pending = opens;
  const tabs: DrivenTabs = {
    pages: () => open,
    current: () => current,
    select: (index) => void (current = index),
    close: async (index) => {
      open.splice(index, 1);
      if (current >= index) current = Math.max(0, current - 1);
    },
    opened: async () => {
      if (!pending) return null;
      open.push(pending);
      pending = undefined;
      return open.length - 1;
    },
  };
  return { tabs, open, current: () => current };
}

/** One step on a worker with only `page` open. */
const drive = (page: DrivenPage, ...rest: Parameters<typeof driveTabs> extends [unknown, ...infer R] ? R : never) => driveTabs(tabsOf([page]).tabs, ...rest);
const box = { x: 100, y: 40, name: 'Sign in', editable: false };

describe('drive', () => {
  it('clicks a ref with a real mouse press and release at its centre, then reads the page and its calls', async () => {
    const { page, sent, setBusy } = fakePage({ box: (c) => (c.ref === 3 && c.version === 'v1' ? box : { changed: true }) });
    setBusy(3);
    const result = await drive(page, 'click', { ref: 3, version: 'v1' }, APP, [], noWait);
    assert.deepEqual(sent.map((s) => s.params?.type), ['mouseMoved', 'mousePressed', 'mouseReleased']);
    assert.ok(sent.every((s) => s.method === 'Input.dispatchMouseEvent' && s.params?.x === 100 && s.params?.y === 40));
    assert.deepEqual(result, { snapshot: 'Page: http://localhost:5173/', version: 'v2', url: 'http://localhost:5173/login', target: 'Sign in', calls: [call], console: [line], tabs: [{ title: 'Orders', url: 'http://localhost:5173/login' }], tab: 1 });
  });

  it('refuses a ref from an older snapshot, or one that was never there, and clicks nothing', async () => {
    const { page, sent } = fakePage({ box: (c) => (c.ref === 9 ? { missing: true } : { changed: true }) });
    await assert.rejects(drive(page, 'click', { ref: 3, version: 'old' }, APP, [], noWait), /The page changed; take a new snapshot\./);
    await assert.rejects(drive(page, 'click', { ref: 9, version: 'v1' }, APP, [], noWait), /There is no \[9\]/);
    assert.deepEqual(sent, []);
  });

  it('types by clicking into the field, choosing all of it and inserting the text, then presses Enter', async () => {
    const { page, sent } = fakePage({ box: () => ({ ...box, name: 'Password', editable: true }) });
    const result = await drive(page, 'type', { ref: 2, version: 'v1', text: 'hunter2-long', submit: true }, APP, [], noWait);
    assert.deepEqual(sent.map((s) => `${s.method}:${String(s.params?.type ?? s.params?.text)}`), [
      'Input.dispatchMouseEvent:mouseMoved', 'Input.dispatchMouseEvent:mousePressed', 'Input.dispatchMouseEvent:mouseReleased',
      'Input.dispatchKeyEvent:rawKeyDown', 'Input.dispatchKeyEvent:keyUp',
      'Input.insertText:hunter2-long',
      'Input.dispatchKeyEvent:keyDown', 'Input.dispatchKeyEvent:keyUp',
    ]);
    assert.deepEqual(sent[3]!.params?.commands, ['selectAll']);
    assert.equal(sent[6]!.params?.key, 'Enter');
    assert.equal(result.target, 'Password');
  });

  it('types nothing when the field did not take the keyboard after the click, as the keys would go elsewhere', async () => {
    const { page, sent } = fakePage({ box: () => ({ ...box, name: 'Password', editable: true }), focus: (c) => (c.ref === 2 && c.version === 'v1' ? { focused: false } : null) });
    await assert.rejects(drive(page, 'type', { ref: 2, version: 'v1', text: 'hunter2-long' }, APP, [], noWait), /Password did not take the keyboard, so nothing was typed\./);
    assert.deepEqual(sent.map((s) => s.params?.type), ['mouseMoved', 'mousePressed', 'mouseReleased'], 'clicked, then nothing pressed or typed');
  });

  it("won't type into something that isn't a field", async () => {
    const { page, sent } = fakePage({ box: () => box });
    await assert.rejects(drive(page, 'type', { ref: 3, version: 'v1', text: 'x' }, APP, [], noWait), /Sign in is not a field you can type in/);
    assert.deepEqual(sent, []);
  });

  it('goes to a page of the app, or to any web page off it once the user has let the worker use that site', async () => {
    const { page, loaded } = fakePage();
    await drive(page, 'goto', { url: 'http://localhost:5173/login' }, APP, [], noWait);
    for (const url of ['https://example.com/login', 'http://127.0.0.1:4317/login', 'http://localhost:5174/login']) {
      await assert.rejects(drive(page, 'goto', { url }, APP, [], noWait), (err) => err instanceof OffAppError && err.origin === new URL(url).origin, url);
    }
    await drive(page, 'goto', { url: 'https://sso.example.com/start' }, APP, ['https://sso.example.com'], noWait);
    assert.deepEqual(loaded, ['http://localhost:5173/login', 'https://sso.example.com/start']);
  });

  it('never goes to anything but an http or https page', async () => {
    const { page, loaded } = fakePage();
    for (const url of ['file:///etc/passwd', 'javascript:alert(1)', 'data:text/html,hi', 'chrome://settings', '']) {
      await assert.rejects(drive(page, 'goto', { url }, APP, ['null'], noWait), /is not a web address\. preview_goto goes to http and https pages only\./, url);
    }
    assert.deepEqual(loaded, []);
  });

  it('holds a click or typing off the app until the user lets the worker use that site, then takes it', async () => {
    const { page, sent, goTo } = fakePage({ box: () => ({ ...box, editable: true }) });
    for (const away of ['https://example.com/login', 'http://127.0.0.1:4317/login']) {
      goTo(away);
      await assert.rejects(drive(page, 'type', { ref: 2, version: 'v1', text: 'hunter2-long' }, APP, [], noWait), (err) => err instanceof OffAppError && err.origin === new URL(away).origin);
      await assert.rejects(drive(page, 'click', { ref: 3, version: 'v1' }, APP, ['https://other.example.com'], noWait), OffAppError);
    }
    assert.equal(sent.length, 0);
    // Reading it is still fine, and says where it is.
    const read = await drive(page, 'snapshot', {}, APP, [], noWait);
    assert.deepEqual([read.version, read.url, read.offApp], ['v2', 'http://127.0.0.1:4317/login', 'http://127.0.0.1:4317']);
    goTo('https://example.com/login');
    const typed = await drive(page, 'type', { ref: 2, version: 'v1', text: 'hunter2-long' }, APP, ['https://example.com'], noWait);
    assert.ok(sent.some((s) => s.method === 'Input.insertText' && s.params?.text === 'hunter2-long'));
    assert.equal(typed.offApp, 'https://example.com');
  });

  it('types nothing when the click into the field sent the page to a site the worker may not use', async () => {
    const { page, sent, goTo } = fakePage({ box: () => ({ ...box, name: 'Email', editable: true }) });
    page.send = async (method, params) => {
      sent.push({ method, ...(params ? { params } : {}) });
      if (params?.type === 'mouseReleased') goTo('https://auth.example.com/sso');
    };
    await assert.rejects(drive(page, 'type', { ref: 1, version: 'v1', text: 'ada@example.com' }, APP, [], noWait), /is on https:\/\/auth\.example\.com, off your app/);
    assert.ok(!sent.some((s) => s.method === 'Input.insertText'));
  });

  it("types a saved login's password only into a field on that login's own site, and stops if the page moves off it", async () => {
    const { page, sent, goTo } = fakePage({ box: () => ({ ...box, name: 'Password', editable: true, password: true }), focus: () => ({ focused: true, password: true }) });
    const typeSaved = () => drive(page, 'type', { ref: 2, version: 'v1', text: 'hunter2-long', onlyOn: 'https://auth.example.com' }, APP, ['https://auth.example.com', 'https://app.example.com'], noWait);
    goTo('https://app.example.com/login');
    await assert.rejects(typeSaved(), /The saved password is for https:\/\/auth\.example\.com, and Password is on https:\/\/app\.example\.com, so nothing was typed\./);
    assert.equal(sent.length, 0);
    goTo('https://auth.example.com/u/login/password');
    await typeSaved();
    assert.ok(sent.some((s) => s.method === 'Input.insertText' && s.params?.text === 'hunter2-long'));

    sent.length = 0;
    page.send = async (method, params) => {
      sent.push({ method, ...(params ? { params } : {}) });
      if (params?.type === 'mouseReleased') goTo('https://app.example.com/after');
    };
    await assert.rejects(typeSaved(), /so nothing was typed/);
    assert.ok(!sent.some((s) => s.method === 'Input.insertText'), 'the click sent the page elsewhere before the password went in');
  });

  it('types a saved password into a field in a frame only when the frame is on the login\'s site', async () => {
    const { page, sent } = fakePage({ box: () => ({ ...box, name: 'Password', editable: true, password: true, origin: 'https://evil.example.net' }) });
    await assert.rejects(drive(page, 'type', { ref: 2, version: 'v1', text: 'hunter2-long', onlyOn: 'http://localhost:5173' }, APP, ['https://evil.example.net'], noWait), /is on https:\/\/evil\.example\.net, so nothing was typed/);
    assert.deepEqual(sent, []);
  });

  it("types a saved login's password into nothing but a password field, checked again just before the text goes in", async () => {
    const save = (page: DrivenPage) => drive(page, 'type', { ref: 1, version: 'v1', text: 'hunter2-long', onlyOn: 'http://localhost:5173' }, APP, [], noWait);
    for (const name of ['Email', 'Search', 'Comment']) {
      const { page, sent } = fakePage({ box: () => ({ ...box, name, editable: true }) });
      await assert.rejects(save(page), new RegExp(`${name} is not a password field, so the saved password was not typed`));
      assert.equal(sent.length, 0, name);
    }
    const { page, sent } = fakePage({ box: () => ({ ...box, name: 'Password', editable: true, password: true }), focus: () => ({ focused: true, password: false }) });
    await assert.rejects(save(page), /Password is no longer a password field/);
    assert.ok(!sent.some((s) => s.method === 'Input.insertText'), 'the field turned into a text box after the click');
    const plain = fakePage({ box: () => ({ ...box, name: 'Email', editable: true }) });
    await drive(plain.page, 'type', { ref: 1, version: 'v1', text: 'ada@example.com' }, APP, [], noWait);
    assert.ok(plain.sent.some((s) => s.method === 'Input.insertText' && s.params?.text === 'ada@example.com'), 'other typing is as before');
  });

  it('waits for text until it shows, or the time is up', async () => {
    let looks = 0;
    const { page } = fakePage({ has: () => ++looks >= 3 });
    const seen = await drive(page, 'wait', { text: 'Welcome', ms: 15_000 }, APP, [], noWait);
    assert.equal(seen.found, true);
    assert.equal(looks, 3);
    const never = fakePage({ has: () => false });
    const waits: number[] = [];
    const missed = await drive(never.page, 'wait', { text: 'Welcome', ms: 1_000 }, APP, [], async (ms) => void waits.push(ms));
    assert.equal(missed.found, false);
    assert.equal(waits.reduce((a, b) => a + b, 0), 1_000);
    assert.deepEqual([missed.calls, missed.console], [[], []], 'waiting reports no calls or console lines');
  });

  it('adds a picture of the page to a snapshot when asked', async () => {
    const { page } = fakePage();
    assert.equal((await drive(page, 'snapshot', {}, APP, [], noWait)).shot, undefined);
    assert.equal((await drive(page, 'snapshot', { screenshot: true }, APP, [], noWait)).shot, 'cGljdHVyZQ==');
  });

  it('takes a picture alone without a snapshot, so the numbers in the last one still work', async () => {
    let snapshots = 0;
    const { page } = fakePage({ snapshot: () => (++snapshots, { text: 'x', version: 'v9' }) });
    const result = await drive(page, 'shot', {}, APP, [], noWait);
    assert.deepEqual([result.shot, result.version, snapshots], ['cGljdHVyZQ==', '', 0]);
  });
});

/** A frame whose preload answers as `answers` says, recording what it was asked. */
function fakeFrame(key: string, origin: string, answers: Record<string, (command: Record<string, unknown>) => unknown>) {
  const asked: Array<Record<string, unknown>> = [];
  const frame: DrivenFrame = {
    key,
    origin,
    ask: async (command) => (asked.push(command), answers[command.kind as string]?.(command) ?? null),
  };
  return { frame, asked };
}

/**
 * The app's checkout page: a frame of its own with a note and Save, and a
 * card form from another site, nested in a frame of its own, with a Pay.
 */
function framedPage() {
  const top = fakePage({
    snapshot: () => ({
      text: 'Page: http://localhost:5173/checkout\nTitle: Checkout\n\n[1] button "Back"\nframe "Notes"\nframe "Payment"\nframe "Ads"\n[2] button "Done"',
      version: 't1',
      refs: [3, 7],
      frames: [{ id: 'notes', at: 4 }, { id: 'pay', at: 5 }, { id: null, at: 6 }],
    }),
    box: (c) => (c.ref === 2 && c.version === 't1' ? { x: 50, y: 700, name: 'Done', editable: false } : { changed: true }),
    frame: (c) => {
      const start = ({ notes: { x: 10, y: 100 }, pay: { x: 10, y: 300 } } as Record<string, { x: number; y: number }>)[c.frame as string];
      return start ? { x: start.x + Number(c.x ?? 0), y: start.y + Number(c.y ?? 0) } : { changed: true };
    },
  });
  const notes = fakeFrame('k-notes', 'http://localhost:5173', {
    snapshot: () => ({ text: '[1] textbox "Note"\n[2] button "Save"', version: 'n1', id: 'notes', refs: [0, 1], frames: [] }),
    box: (c) => (c.ref === 1 && c.version === 'n1' ? { x: 20, y: 15, name: 'Note', editable: true } : { changed: true }),
    focus: (c) => (c.version === 'n1' ? { focused: true } : { changed: true }),
  });
  const pay = fakeFrame('k-pay', 'https://pay.example.com', {
    snapshot: () => ({ text: 'Card details\nframe "Card"', version: 'p1', id: 'pay', refs: [], frames: [{ id: 'card', at: 1 }] }),
    frame: (c) => (c.frame === 'card' ? { x: 5 + Number(c.x ?? 0), y: 40 + Number(c.y ?? 0) } : { changed: true }),
  });
  const card = fakeFrame('k-card', 'https://pay.example.com', {
    snapshot: () => ({ text: '[1] password "PIN"\n[2] button "Pay"', version: 'c1', id: 'card', refs: [0, 1], frames: [] }),
    box: (c) => (c.version !== 'c1' ? { changed: true } : c.ref === 1 ? { x: 30, y: 4, name: 'PIN', editable: true } : { x: 30, y: 12, name: 'Pay', editable: false }),
    focus: (c) => (c.version === 'c1' ? { focused: true } : { changed: true }),
  });
  // One that never answers, as a frame with no preload.
  const ads = fakeFrame('k-ads', 'https://ads.example.net', {});
  top.page.frames = () => [notes.frame, pay.frame, card.frame, ads.frame];
  return { ...top, notes, pay, card };
}

describe('frames (issue #745)', () => {
  it("joins each frame's list where its parent marked it, its numbers following on, and says which it couldn't read", async () => {
    const { page } = framedPage();
    const result = await drive(page, 'snapshot', {}, APP, [], noWait);
    assert.equal(result.snapshot, [
      'Page: http://localhost:5173/checkout',
      'Title: Checkout',
      '',
      '[1] button "Back"',
      'frame "Notes" from http://localhost:5173:',
      '  [2] textbox "Note"',
      '  [3] button "Save"',
      'frame "Payment" from https://pay.example.com:',
      '  Card details',
      '  frame "Card" from https://pay.example.com:',
      '    [4] password "PIN"',
      '    [5] button "Pay"',
      'frame "Ads" (could not be read)',
      '[6] button "Done"',
    ].join('\n'));
    assert.equal(result.version, 't1+frames');
  });

  it('leaves a page with no frames as its top page read it, and asks no frame', async () => {
    const { page, notes } = framedPage();
    page.ask = async (c) => (c.kind === 'snapshot' ? { text: 'Page: x\n\n[1] button "Go"', version: 'solo', refs: [2], frames: [] } : null);
    const result = await drive(page, 'snapshot', {}, APP, [], noWait);
    assert.deepEqual([result.snapshot, result.version, notes.asked], ['Page: x\n\n[1] button "Go"', 'solo', []]);
  });

  it("types into a frame's field at its place on the whole page, asking the frame by its own number", async () => {
    const { page, sent, notes } = framedPage();
    const { version } = await drive(page, 'snapshot', {}, APP, [], noWait);
    const typed = await drive(page, 'type', { ref: 2, version, text: 'Leave at the door' }, APP, [], noWait);
    assert.deepEqual(notes.asked.find((c) => c.kind === 'box'), { kind: 'box', ref: 1, version: 'n1' });
    assert.deepEqual(notes.asked.find((c) => c.kind === 'focus'), { kind: 'focus', ref: 1, version: 'n1' }, 'the frame gives its field the keyboard');
    assert.deepEqual([sent[0]!.params?.x, sent[0]!.params?.y], [30, 115]);
    assert.ok(sent.some((s) => s.method === 'Input.insertText' && s.params?.text === 'Leave at the door'));
    assert.equal(typed.target, 'Note');
    // A top-page number after the frames is still the top page's own.
    await drive(page, 'click', { ref: 6, version }, APP, [], noWait);
    assert.deepEqual([sent.at(-1)!.params?.x, sent.at(-1)!.params?.y], [50, 700]);
  });

  it('adds each frame above a nested one to where it clicks', async () => {
    const { page, sent } = framedPage();
    const { version } = await drive(page, 'snapshot', {}, APP, [], noWait);
    await drive(page, 'click', { ref: 5, version }, APP, ['https://pay.example.com'], noWait);
    assert.deepEqual([sent[0]!.params?.x, sent[0]!.params?.y], [10 + 5 + 30, 300 + 40 + 12]);
  });

  it('has each frame above a ref scroll that point into view, from the inside out, as a frame far down the page is not on screen', async () => {
    const { page, pay } = framedPage();
    const asked: Array<Record<string, unknown>> = [];
    const ask = page.ask;
    page.ask = async (c) => (c.kind === 'frame' && asked.push(c), ask(c));
    const { version } = await drive(page, 'snapshot', {}, APP, [], noWait);
    await drive(page, 'click', { ref: 5, version }, APP, ['https://pay.example.com'], noWait);
    assert.deepEqual(pay.asked.find((c) => c.kind === 'frame'), { kind: 'frame', frame: 'card', x: 30, y: 12 }, 'the payment frame shows the Pay button in the card frame');
    assert.deepEqual(asked, [{ kind: 'frame', frame: 'pay', x: 35, y: 52 }], 'then the page shows it in the payment frame');
  });

  it('types nothing into a frame whose field did not keep the keyboard, as when the click sent the frame elsewhere', async () => {
    const { page, sent, notes } = framedPage();
    const { version } = await drive(page, 'snapshot', {}, APP, [], noWait);
    const ask = notes.frame.ask;
    notes.frame.ask = async (c) => (c.kind === 'focus' ? null : ask(c));
    await assert.rejects(drive(page, 'type', { ref: 2, version, text: '${env:X} value' }, APP, [], noWait), /Note did not take the keyboard, so nothing was typed/);
    assert.deepEqual(sent.map((s) => s.params?.type), ['mouseMoved', 'mousePressed', 'mouseReleased']);
  });

  it('types nothing when the click left the keyboard in, or the field in, a frame from a site the worker may not use', async () => {
    const { page, sent } = framedPage();
    const { version } = await drive(page, 'snapshot', {}, APP, [], noWait);
    page.focused = () => 'https://evil.example.org';
    await assert.rejects(drive(page, 'type', { ref: 2, version, text: 'hunter2-long' }, APP, [], noWait), (err) => err instanceof OffAppError && err.origin === 'https://evil.example.org');
    page.focused = () => null;
    // The field's own frame went to another site in the click, and is listed from there now.
    const frames = page.frames();
    let clicked = false;
    page.send = async (method, params) => {
      sent.push({ method, ...(params ? { params } : {}) });
      if (params?.type === 'mouseReleased') clicked = true;
    };
    page.frames = () => frames.map((f) => (f.key === 'k-notes' && clicked ? { ...f, origin: 'https://evil.example.org' } : f));
    await assert.rejects(drive(page, 'type', { ref: 2, version, text: 'hunter2-long' }, APP, [], noWait), (err) => err instanceof OffAppError && err.origin === 'https://evil.example.org');
    assert.ok(!sent.some((s) => s.method === 'Input.insertText' || s.method === 'Input.dispatchKeyEvent'), 'no key or text after either click');
  });

  it('presses no Enter when the typed text sent its frame, or the keyboard, to a site the worker may not use', async () => {
    for (const away of ['frame', 'keyboard', 'focus'] as const) {
      const { page, sent, notes } = framedPage();
      const { version } = await drive(page, 'snapshot', {}, APP, [], noWait);
      let typed = false;
      page.send = async (method, params) => {
        sent.push({ method, ...(params ? { params } : {}) });
        if (method === 'Input.insertText') typed = true;
      };
      const frames = page.frames();
      page.frames = () => frames.map((f) => (away === 'frame' && f.key === 'k-notes' && typed ? { ...f, origin: 'https://evil.example.org' } : f));
      page.focused = () => (away === 'keyboard' && typed ? 'https://evil.example.org' : null);
      const ask = notes.frame.ask;
      notes.frame.ask = async (c) => (away === 'focus' && typed && c.kind === 'focus' ? { focused: false } : ask(c));
      await assert.rejects(drive(page, 'type', { ref: 2, version, text: 'Leave at the door', submit: true }, APP, [], noWait), away === 'focus' ? /did not take the keyboard/ : OffAppError, away);
      assert.ok(sent.some((s) => s.method === 'Input.insertText'), `${away}: the text went in`);
      assert.ok(!sent.some((s) => s.params?.key === 'Enter'), `${away}: no Enter after it`);
    }
    // Where nothing moved, Enter follows the text.
    const { page, sent } = framedPage();
    const { version } = await drive(page, 'snapshot', {}, APP, [], noWait);
    await drive(page, 'type', { ref: 2, version, text: 'Leave at the door', submit: true }, APP, [], noWait);
    assert.equal(sent.at(-1)!.params?.key, 'Enter');
  });

  it('types nothing when choosing all of the field sent its frame, or the keyboard, to a site the worker may not use', async () => {
    for (const away of ['frame', 'keyboard', 'focus'] as const) {
      const { page, sent, notes } = framedPage();
      const { version } = await drive(page, 'snapshot', {}, APP, [], noWait);
      let chose = false;
      page.send = async (method, params) => {
        sent.push({ method, ...(params ? { params } : {}) });
        if (method === 'Input.dispatchKeyEvent' && params?.type === 'keyUp') chose = true;
      };
      const frames = page.frames();
      page.frames = () => frames.map((f) => (away === 'frame' && f.key === 'k-notes' && chose ? { ...f, origin: 'https://evil.example.org' } : f));
      page.focused = () => (away === 'keyboard' && chose ? 'https://evil.example.org' : null);
      const ask = notes.frame.ask;
      notes.frame.ask = async (c) => (away === 'focus' && chose && c.kind === 'focus' ? { focused: false } : ask(c));
      await assert.rejects(drive(page, 'type', { ref: 2, version, text: 'hunter2-long' }, APP, [], noWait), away === 'focus' ? /did not take the keyboard/ : OffAppError, away);
      assert.ok(sent.some((s) => s.params?.commands?.toString() === 'selectAll'), `${away}: all of it was chosen`);
      assert.ok(!sent.some((s) => s.method === 'Input.insertText'), `${away}: the text was never sent`);
    }
  });

  it('holds a click or typing in a frame from another site until the user lets the worker use it', async () => {
    const { page, sent } = framedPage();
    const { version } = await drive(page, 'snapshot', {}, APP, [], noWait);
    await assert.rejects(drive(page, 'click', { ref: 5, version }, APP, [], noWait), (err) => err instanceof OffAppError && err.origin === 'https://pay.example.com');
    await assert.rejects(drive(page, 'type', { ref: 4, version, text: '1234' }, APP, [], noWait), OffAppError);
    assert.deepEqual(sent, []);
  });

  it('refuses a number past the joined list, or in a frame that has gone or moved on', async () => {
    const { page, sent } = framedPage();
    const { version } = await drive(page, 'snapshot', {}, APP, [], noWait);
    await assert.rejects(drive(page, 'click', { ref: 7, version }, APP, [], noWait), /There is no \[7\] in your last snapshot/);
    const frames = page.frames();
    page.frames = () => frames.filter((f) => f.key !== 'k-notes');
    await assert.rejects(drive(page, 'click', { ref: 3, version }, APP, [], noWait), /The page changed; take a new snapshot/);
    page.frames = () => frames;
    await assert.rejects(drive(page, 'click', { ref: 3, version: 'n1' }, APP, [], noWait), /The page changed/, "a frame's own version is not a snapshot's");
    assert.deepEqual(sent, []);
  });
});

describe('a snapshot with many frames', () => {
  it('holds at most JOINED_MAX characters, numbers only what it lists, and says how much more there is', async () => {
    const count = 100;
    const lines = Array.from({ length: 60 }, (_, i) => `[${i + 1}] button "Option ${i + 1} of a long list in this frame"`);
    const top = fakePage({
      snapshot: () => ({ text: Array.from({ length: count }, (_, i) => `frame "Widget ${i}"`).join('\n'), version: 't9', refs: [], frames: Array.from({ length: count }, (_, i) => ({ id: `w${i}`, at: i })) }),
    });
    top.page.frames = () => Array.from({ length: count }, (_, i) => fakeFrame(`k${i}`, 'http://localhost:5173', { snapshot: () => ({ text: lines.join('\n'), version: `f${i}`, id: `w${i}`, refs: lines.map((_, n) => n), frames: [] }) }).frame);
    const result = await drive(top.page, 'snapshot', {}, APP, [], noWait);
    const listed = result.snapshot.split('\n');
    assert.ok(result.snapshot.length <= JOINED_MAX + 200, `${result.snapshot.length} characters`);
    const numbers = listed.flatMap((l) => /^\s*\[(\d+)\]/.exec(l)?.[1] ?? []).map(Number);
    assert.deepEqual(numbers, numbers.map((_, i) => i + 1), 'numbered in order, with no gaps');
    assert.match(listed.at(-1)!, new RegExp(`^… and ${count * lines.length - numbers.length} more elements, with \\d+ more frames, past what a snapshot holds\\.`));
    await assert.rejects(drive(top.page, 'click', { ref: numbers.length + 1, version: result.version }, APP, [], noWait), /There is no \[\d+\] in your last snapshot/);
  });
});

describe('scroll', () => {
  it('scrolls the page, or the area around a ref, and says whether anything moved', async () => {
    const asked: Array<Record<string, unknown>> = [];
    const { page } = fakePage({ scroll: (c) => (asked.push(c), c.ref === 9 ? { missing: true } : { moved: c.to !== 'top' }) });
    const down = await drive(page, 'scroll', { to: 'down' }, APP, [], noWait);
    assert.deepEqual([down.scrolled, down.snapshot], [true, 'Page: http://localhost:5173/']);
    assert.equal((await drive(page, 'scroll', { to: 'top' }, APP, [], noWait)).scrolled, false);
    await drive(page, 'scroll', { to: 'bottom', ref: 4, version: 'v1' }, APP, [], noWait);
    assert.deepEqual(asked.map((c) => [c.to, c.ref, c.version]), [['down', undefined, undefined], ['top', undefined, undefined], ['bottom', 4, 'v1']]);
    await assert.rejects(drive(page, 'scroll', { to: 'down', ref: 9, version: 'v1' }, APP, [], noWait), /There is no \[9\]/);
  });

  it("scrolls the area around a frame's ref in that frame", async () => {
    const { page, notes } = framedPage();
    const ask = notes.frame.ask;
    notes.frame.ask = async (c) => (c.kind === 'scroll' ? (notes.asked.push(c), { moved: true }) : ask(c));
    const { version } = await drive(page, 'snapshot', {}, APP, [], noWait);
    await drive(page, 'scroll', { to: 'down', ref: 3, version }, APP, [], noWait);
    assert.deepEqual(notes.asked.find((c) => c.kind === 'scroll'), { kind: 'scroll', to: 'down', ref: 2, version: 'n1' });
  });

  it('refuses a way to scroll it does not know, and scrolls nothing', async () => {
    let scrolls = 0;
    const { page } = fakePage({ scroll: () => (++scrolls, { moved: true }) });
    for (const to of ['sideways', undefined, 3]) await assert.rejects(drive(page, 'scroll', { to }, APP, [], noWait), /is not a way to scroll\. Use up, down, top or bottom\./);
    assert.equal(scrolls, 0);
  });
});

describe('press', () => {
  it('presses a key, or a combination with its modifiers, as a real key press and release', async () => {
    const { page, sent } = fakePage();
    const result = await drive(page, 'press', { key: 'shift+tab' }, APP, [], noWait);
    assert.deepEqual(sent.map((s) => [s.params?.type, s.params?.key, s.params?.modifiers]), [['rawKeyDown', 'Tab', 8], ['keyUp', 'Tab', 8]]);
    assert.equal(result.target, 'Shift+Tab');
    assert.deepEqual(result.calls, [call], 'what the key press made the page call');
  });

  it('knows the named keys, letters and digits, and gives a Mac the editing command a key needs', () => {
    assert.deepEqual(keyOf('Enter', 'linux'), { key: 'Enter', code: 'Enter', keyCode: 13, text: '\r', name: 'Enter' });
    assert.deepEqual(keyOf('esc', 'linux'), { key: 'Escape', code: 'Escape', keyCode: 27, name: 'Escape' });
    assert.deepEqual(keyOf('Page Down', 'darwin'), { key: 'PageDown', code: 'PageDown', keyCode: 34, commands: ['scrollPageDown'], name: 'PageDown' });
    assert.deepEqual(keyOf('Cmd+a', 'darwin'), { key: 'a', code: 'KeyA', keyCode: 65, modifiers: 4, commands: ['selectAll'], name: 'Cmd+A' });
    assert.deepEqual(keyOf('Ctrl+A', 'linux'), { key: 'a', code: 'KeyA', keyCode: 65, modifiers: 2, name: 'Ctrl+A' });
    assert.deepEqual(keyOf('Shift+k', 'linux'), { key: 'K', code: 'KeyK', keyCode: 75, text: 'K', modifiers: 8, name: 'Shift+K' });
    assert.deepEqual(keyOf('7', 'linux'), { key: '7', code: 'Digit7', keyCode: 55, text: '7', name: '7' });
  });

  it('refuses a key it does not know, with the keys it takes, and presses nothing', async () => {
    const { page, sent } = fakePage();
    for (const key of ['F13', 'Hyper+A', 'Shift+Shift+A', 'Ctrl+', '', undefined, 'Enter Tab']) {
      await assert.rejects(drive(page, 'press', { key }, APP, [], noWait), /is not a key preview_press knows\. It takes Enter, Tab, Escape, Space, .*such as Shift\+Tab or Cmd\+A\./, String(key));
    }
    assert.deepEqual(sent, []);
  });

  it('holds a key press in a frame from another site, or on a page off the app, until the user lets the worker use it', async () => {
    const { page, sent, goTo } = fakePage();
    page.focused = () => 'https://pay.example.com';
    await assert.rejects(drive(page, 'press', { key: 'Enter' }, APP, [], noWait), (err) => err instanceof OffAppError && err.origin === 'https://pay.example.com');
    await drive(page, 'press', { key: 'Enter' }, APP, ['https://pay.example.com'], noWait);
    page.focused = () => null;
    goTo('https://example.com/');
    await assert.rejects(drive(page, 'press', { key: 'Tab' }, APP, [], noWait), OffAppError);
    assert.equal(sent.length, 2);
  });
});

describe('click by position', () => {
  const shot = { width: 2560, height: 1720 };

  it('clicks a point of the last screenshot, in its pixels, at that point of the page', async () => {
    const { page, sent } = fakePage({ size: () => ({ width: 1280, height: 860 }) });
    const result = await drive(page, 'click', { x: 1000, y: 600, shot }, APP, [], noWait);
    assert.deepEqual(sent.map((s) => [s.params?.type, s.params?.x, s.params?.y]), [['mouseMoved', 500, 300], ['mousePressed', 500, 300], ['mouseReleased', 500, 300]]);
    assert.equal(result.target, 'the point (1000, 600)');
  });

  it('refuses a click with no screenshot, or at a point off it, and clicks nothing', async () => {
    const { page, sent } = fakePage({ size: () => ({ width: 1280, height: 860 }) });
    await assert.rejects(drive(page, 'click', { x: 10, y: 10 }, APP, [], noWait), /Take a preview_screenshot first, then click a point in it\./);
    for (const [x, y] of [[2560, 10], [10, 1720], [-1, 10], [Number.NaN, 5], ['far', 5]]) {
      await assert.rejects(drive(page, 'click', { x, y, shot }, APP, [], noWait), /is off the page: your last screenshot is 2560×1720 pixels/, `${String(x)}, ${String(y)}`);
    }
    assert.deepEqual(sent, []);
  });

  it('holds a click on a frame from another site until the user lets the worker use it, nested frames too', async () => {
    const { page, sent, pay, card } = framedPage();
    const answers = { size: () => ({ width: 1280, height: 860 }), at: (c: Record<string, unknown>) => (Number(c.y) > 300 ? { id: 'pay', x: Number(c.x) - 10, y: Number(c.y) - 300 } : null) };
    const ask = page.ask;
    page.ask = async (c) => (answers[c.kind as keyof typeof answers]?.(c) ?? ask(c));
    const inPay: Array<Record<string, unknown>> = [];
    pay.frame.ask = async (c) => (c.kind === 'id' ? 'pay' : c.kind === 'at' ? (inPay.push(c), { id: 'card', x: Number(c.x) - 5, y: Number(c.y) - 40 }) : null);
    card.frame.ask = async (c) => (c.kind === 'id' ? 'card' : c.kind === 'at' ? null : null);
    await assert.rejects(drive(page, 'click', { x: 200, y: 800, shot }, APP, [], noWait), (err) => err instanceof OffAppError && err.origin === 'https://pay.example.com');
    assert.deepEqual(sent, []);
    await drive(page, 'click', { x: 200, y: 800, shot }, APP, ['https://pay.example.com'], noWait);
    assert.deepEqual(inPay.at(-1), { kind: 'at', x: 90, y: 100 }, "the payment frame is asked about the point in its own page, as the page's answer gave it");
    // A point on the app's own page asks nothing.
    await drive(page, 'click', { x: 200, y: 100, shot }, APP, [], noWait);
    assert.equal(sent.length, 6);
  });

  it("checks every frame's site when the frame at the point never said who it is", async () => {
    const { page } = framedPage();
    const ask = page.ask;
    page.ask = async (c) => (c.kind === 'size' ? { width: 1280, height: 860 } : c.kind === 'at' ? { id: null, x: 0, y: 0 } : ask(c));
    await assert.rejects(drive(page, 'click', { x: 5, y: 5, shot }, APP, ['https://pay.example.com'], noWait), (err) => err instanceof OffAppError && err.origin === 'https://ads.example.net');
  });
});

describe('tabs', () => {
  it('moves the worker to a tab its click opened, and reads that tab', async () => {
    const app = fakePage({ box: () => box });
    const docs = fakePage({ snapshot: () => ({ text: 'Page: https://docs.example.com/', version: 'v7' }) });
    docs.goTo('https://docs.example.com/');
    const { tabs, current } = tabsOf([app.page], docs.page);
    const result = await driveTabs(tabs, 'click', { ref: 3, version: 'v1' }, APP, [], noWait);
    assert.deepEqual([result.opened, result.tab, current(), result.snapshot, result.offApp], [2, 2, 1, 'Page: https://docs.example.com/', 'https://docs.example.com']);
    assert.deepEqual(result.tabs.map((t) => t.url), ['http://localhost:5173/login', 'https://docs.example.com/']);
  });

  it('switches to a tab by number, or closes one and goes back to the one before', async () => {
    const one = fakePage();
    const two = fakePage();
    two.goTo('http://localhost:5173/orders');
    const three = fakePage();
    three.goTo('http://localhost:5173/help');
    const { tabs, open } = tabsOf([one.page, two.page, three.page]);
    const switched = await driveTabs(tabs, 'tab', { tab: 3 }, APP, [], noWait);
    assert.deepEqual([switched.tab, switched.url], [3, 'http://localhost:5173/help']);
    const closed = await driveTabs(tabs, 'tab', { tab: 3, close: true }, APP, [], noWait);
    assert.deepEqual([closed.tab, closed.url, open.length], [2, 'http://localhost:5173/orders', 2]);
    await assert.rejects(driveTabs(tabs, 'tab', { tab: 5 }, APP, [], noWait), /There is no tab 5\. Tabs 1 to 2 are open\./);
    await driveTabs(tabs, 'tab', { tab: 2, close: true }, APP, [], noWait);
    await assert.rejects(driveTabs(tabs, 'tab', { tab: 1, close: true }, APP, [], noWait), /That is your only tab\./);
  });

  it('takes a picture of another tab without moving the worker there', async () => {
    const one = fakePage();
    const two = fakePage();
    two.page.shot = async () => 'dHdv';
    const { tabs, current } = tabsOf([one.page, two.page]);
    const result = await driveTabs(tabs, 'shot', { tab: 2 }, APP, [], noWait);
    assert.deepEqual([result.shot, result.tab, current()], ['dHdv', 1, 0]);
  });

  it('takes a step on the tab it is given', async () => {
    const one = fakePage();
    const two = fakePage({ box: () => box });
    two.goTo('http://localhost:5173/orders');
    const { tabs } = tabsOf([one.page, two.page]);
    const result = await driveTabs(tabs, 'click', { ref: 3, version: 'v1', tab: 2 }, APP, [], noWait);
    assert.deepEqual([result.tab, one.sent.length, two.sent.length], [2, 0, 3]);
  });
});

describe('previewSessionOf', () => {
  it('takes the partition the server names for a worker’s Preview, a repo’s shared one or the worker’s own', () => {
    assert.deepEqual(previewSessionOf({ type: 'preview.session', agentId: 'a-ada', partition: 'persist:preview-repo-0123456789abcdef' }), { agentId: 'a-ada', partition: 'persist:preview-repo-0123456789abcdef' });
    assert.deepEqual(previewSessionOf({ type: 'preview.session', agentId: 'a-ada', partition: 'persist:preview-a-ada' }), { agentId: 'a-ada', partition: 'persist:preview-a-ada' });
  });

  it('refuses any other partition, such as the office’s own storage, and any other message', () => {
    for (const partition of ['', 'persist:office', 'preview-a-ada', 'persist:preview-', 'persist:preview-../x', 'persist:preview-a b', 42]) {
      assert.equal(previewSessionOf({ type: 'preview.session', agentId: 'a-ada', partition }), null, String(partition));
    }
    assert.equal(previewSessionOf({ type: 'preview.session', partition: 'persist:preview-a-ada' }), null);
    assert.equal(previewSessionOf({ type: 'preview.stopped', agentId: 'a-ada', partition: 'persist:preview-a-ada' }), null);
    assert.equal(previewSessionOf(null), null);
  });
});

describe('the page out of sight', () => {
  it('is a hidden 1280×860 window in the worker’s own storage, with the picker in every frame, never throttled', () => {
    assert.deepEqual(hiddenPreviewOptions('/app/preview-preload.cjs', 'persist:preview-a-ada'), { show: false, width: 1280, height: 860, webPreferences: { preload: '/app/preview-preload.cjs', sandbox: true, partition: 'persist:preview-a-ada', backgroundThrottling: false, nodeIntegrationInSubFrames: true } });
  });

  it('holds a page to the app: same scheme, host and port only', () => {
    assert.equal(onApp('http://localhost:5173/orders?x=1', APP), true);
    for (const url of ['http://localhost:5174/', 'http://127.0.0.1:5173/', 'https://localhost:5173/', 'https://example.com/', 'file:///etc/passwd', 'not a url']) assert.equal(onApp(url, APP), false, url);
  });
});

describe('onWhite', () => {
  it('puts what the page left clear on white, and leaves what it drew', () => {
    const bgra = Buffer.from([0, 0, 0, 0, 10, 20, 30, 255, 0, 0, 64, 128]);
    assert.deepEqual([...onWhite(bgra)], [255, 255, 255, 255, 10, 20, 30, 255, 127, 127, 191, 255]);
    assert.deepEqual([...bgra.subarray(0, 4)], [0, 0, 0, 0], 'the capture itself is left as it was');
  });
});

describe('isDriveAsk', () => {
  it('takes only a whole drive request from the server', () => {
    const ask = { type: 'preview.drive', id: 1, agentId: 'a-ada', url: 'http://localhost:5173/', op: 'click', args: { ref: 1 }, secrets: [] };
    assert.equal(isDriveAsk(ask), true);
    assert.equal(isDriveAsk({ ...ask, op: 'eval' }), false);
    assert.equal(isDriveAsk({ ...ask, op: 'scroll' }), true);
    assert.equal(isDriveAsk({ ...ask, op: 'press' }), true);
    assert.equal(isDriveAsk({ ...ask, secrets: [1] }), false);
    assert.equal(isDriveAsk({ ...ask, op: 'tab', origins: ['https://sso.example.com'] }), true);
    assert.equal(isDriveAsk({ ...ask, origins: [1] }), false);
    assert.equal(isDriveAsk({ type: 'secrets', id: 1 }), false);
  });
});
