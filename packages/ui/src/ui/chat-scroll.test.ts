import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { chatScroll, drawn, FLING_PX, RECENT_END_MS, scrolled, startFollowing, unchanged, type ChatView, type Follow } from './chat-scroll.js';

const replying: ChatView = { agentId: 'a', messages: 3, streamed: 120 };

describe('chatScroll', () => {
  it('keeps your place and shows the pill as text streams in while you are scrolled up', () => {
    assert.deepEqual(chatScroll(replying, { ...replying, streamed: 180 }, false), { stick: false, pill: true });
  });

  it('follows streamed text while you are at the bottom', () => {
    assert.deepEqual(chatScroll(replying, { ...replying, streamed: 180 }, true), { stick: true, pill: false });
  });

  // Sending from the chat box turns following on, so it is the office's notes saved as yours that arrive like this.
  it('keeps your place and shows the pill when a message saved as yours arrives while you are scrolled up', () => {
    assert.deepEqual(chatScroll(replying, { ...replying, messages: 4 }, false), { stick: false, pill: true });
  });

  it('starts another worker at the bottom', () => {
    assert.deepEqual(chatScroll(replying, { ...replying, agentId: 'b' }, false), { stick: true, pill: false });
    assert.deepEqual(chatScroll(null, replying, false), { stick: true, pill: false });
  });

  it('leaves the pill alone when nothing changed', () => {
    assert.deepEqual(chatScroll(replying, { ...replying }, false), { stick: false, pill: false });
  });
});

// Drawn stuck to the bottom of a chat that can scroll to 1000.
const atBottom = (): Follow => drawn(startFollowing(), { top: 1000, end: 1000, at: 0 }, true);

describe('scrolled', () => {
  it('stops following on a small scroll up, inside the old 40px band', () => {
    assert.equal(scrolled(atBottom(), { top: 996, end: 1000, at: 10 }).following, false);
  });

  it('stays stopped when a trackpad bounces back down a pixel', () => {
    let f = scrolled(atBottom(), { top: 992, end: 1000, at: 10 });
    f = scrolled(f, { top: 993, end: 1000, at: 20 });
    assert.equal(f.following, false);
  });

  it('stays stopped on a short step down onto a bottom drawn moments ago', () => {
    // Text streamed in, so the bottom moved from 1000 to 1030 under you.
    let f = scrolled(atBottom(), { top: 992, end: 1000, at: 10 });
    f = drawn(f, { top: 992, end: 1030, at: 20 }, false);
    f = scrolled(f, { top: 1000, end: 1030, at: 30 });
    assert.equal(f.following, false);
  });

  it('starts following again on reaching the end', () => {
    let f = scrolled(atBottom(), { top: 500, end: 1000, at: 10 });
    f = scrolled(f, { top: 1000, end: 1000, at: 20 });
    assert.equal(f.following, true);
  });

  it('counts a fling that lands on a bottom drawn moments ago', () => {
    let f = scrolled(atBottom(), { top: 500, end: 1000, at: 10 });
    f = drawn(f, { top: 500, end: 1080, at: 20 }, false);
    // Chromium scrolled against the frame before the last render.
    f = scrolled(f, { top: 1000, end: 1080, at: 30 });
    assert.ok(1000 - 500 >= FLING_PX);
    assert.equal(f.following, true);
  });

  it('does not count a fling onto a bottom drawn long ago', () => {
    let f = scrolled(atBottom(), { top: 500, end: 1000, at: 10 });
    f = drawn(f, { top: 500, end: 3000, at: RECENT_END_MS + 10 }, false);
    f = scrolled(f, { top: 1000, end: 3000, at: RECENT_END_MS + 20 });
    assert.equal(f.following, false);
  });

  it("skips render's own scroll and the chat clamping to the end", () => {
    const f = atBottom();
    assert.equal(scrolled(f, { top: 1000, end: 1000, at: 10 }), f);
    // The panel grew taller, so the end moved up and the chat with it.
    assert.equal(scrolled(f, { top: 900, end: 900, at: 10 }).following, true);
  });
});

describe('drawn', () => {
  it('follows from the bottom once render pins the chat there, as the fire confirm does', () => {
    const f = scrolled(atBottom(), { top: 500, end: 1000, at: 10 });
    assert.equal(drawn(f, { top: 1000, end: 1000, at: 20 }, true).following, true);
  });

  it('keeps you where you are when render leaves the chat alone', () => {
    const f = scrolled(atBottom(), { top: 500, end: 1000, at: 10 });
    assert.equal(drawn(f, { top: 500, end: 1100, at: 20 }, false).following, false);
  });
});

describe('unchanged', () => {
  const worker = { id: 'a', status: 'idle' };
  const said = [{ id: 1, text: 'Hi' }, { id: 2, text: 'Hello' }];

  it('leaves the chat alone when another worker streams and nothing it shows was replaced', () => {
    assert.equal(unchanged([worker, undefined, ...said], [worker, undefined, ...said]), true);
  });

  it('draws it again when the worker, its reply or its messages change', () => {
    assert.equal(unchanged([worker, ...said], [{ ...worker }, ...said]), false);
    assert.equal(unchanged([worker, 'Work'], [worker, 'Working']), false);
    assert.equal(unchanged([worker, ...said], [worker, ...said, { id: 3, text: 'New' }]), false);
    assert.equal(unchanged([worker, ...said], [worker, said[0], { ...said[1]! }]), false);
  });

  it('draws it the first time', () => {
    assert.equal(unchanged(null, [worker]), false);
  });
});
