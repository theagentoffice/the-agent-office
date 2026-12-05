import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import { chromium, type Browser, type Frame, type Page } from 'playwright';
import { drive, type DrivenPage, type DrivenTabs } from './drive.js';

/**
 * The picker's preload (preview-preload.cjs) in a real page, with a stand-in
 * for Electron's ipcRenderer: what a worker reads of the page (issue #640)
 * and where it clicks.
 */
const PRELOAD = readFileSync(new URL('./preview-preload.cjs', import.meta.url), 'utf8');

const LOGIN = `<!doctype html><title>Acme</title><body>
  <h1>Sign in</h1>
  <p>Welcome back. Use your <b>work</b> email.</p>
  <label for="email">Email</label><input id="email" value="ada@example.com">
  <label>Password <input type="password" value="hunter2-long"></label>
  <button id="go">Sign in</button>
  <button style="display:none">Hidden away</button>
  <div style="visibility:hidden"><a href="/secret-link">Invisible link</a></div>
  <div aria-hidden="true"><button>Behind a dialog</button></div>
  <a href="/empty" style="display:block;width:0;height:0;overflow:hidden"></a>
  <div style="cursor:pointer" onclick="this.textContent = 'Opened'"><span>Open order 42</span></div>
  <input type="checkbox" checked aria-label="Remember me">
</body>`;

let browser: Browser;
let page: Page;

before(async () => {
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
});
after(() => browser?.close());

/**
 * Stands in for ipcRenderer, counts every read of a password field's value,
 * and runs the preload. Plain JavaScript, as tsx would add helpers to a
 * function the page can't see.
 */
const SETUP = `
  const listeners = {};
  const answers = new Map();
  window.passwordReads = 0;
  window.events = [];
  const value = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
  Object.defineProperty(HTMLInputElement.prototype, 'value', {
    get() {
      if (this.type === 'password') window.passwordReads++;
      return value.get.call(this);
    },
    set(v) { value.set.call(this, v); },
  });
  let next = 0;
  window.ask = (command) => {
    const id = ++next;
    listeners['preview:command']({}, { ...command, id });
    return answers.get(id);
  };
  const ipcRenderer = {
    on: (channel, fn) => (listeners[channel] = fn),
    send: (channel, id, answer) => (channel === 'preview:reply' ? answers.set(id, answer) : window.events.push(id)),
    invoke: async () => null,
  };
  new Function('require', ${JSON.stringify(PRELOAD)})(() => ({ ipcRenderer }));
`;

/** Opens `html` with the preload in it. */
async function open(html: string): Promise<void> {
  await page.setContent(html);
  await page.evaluate(SETUP);
}

const ask = (command: Record<string, unknown>) => page.evaluate(`window.ask(${JSON.stringify(command)})`);

describe('the preview preload, for a worker driving its page', () => {
  it('numbers what a person can see and use, with headings and text, and never reads a password', async () => {
    await open(LOGIN);
    const snap = (await ask({ kind: 'snapshot' })) as { text: string; version: string };
    assert.equal(snap.text, [
      `Page: ${page.url()}`,
      'Title: Acme',
      '',
      'heading "Sign in"',
      'Welcome back. Use your work email.',
      '[1] textbox "Email" value="ada@example.com"',
      '[2] password "Password"',
      '[3] button "Sign in"',
      '[4] clickable "Open order 42"',
      '[5] checkbox "Remember me" checked',
    ].join('\n'));
    assert.ok(snap.version);
    assert.equal(await page.evaluate('window.passwordReads'), 0);
  });

  it("reads a sign-in form a web component shows through its slot, as staging's card does, and its own controls inside", async () => {
    await open(`<!doctype html><title>Meltwater - Login</title><body>
      <x-card><div><h1>Log in</h1><x-field label="Email"></x-field><label><input type="checkbox"> Remember me</label><x-button>Next</x-button></div></x-card>
      <script>
        customElements.define('x-card', class extends HTMLElement {
          constructor() { super(); this.attachShadow({ mode: 'open' }).innerHTML = '<style>slot { display: contents; }</style><section><slot></slot></section>'; }
        });
        customElements.define('x-field', class extends HTMLElement {
          constructor() { super(); this.attachShadow({ mode: 'open' }).innerHTML = '<label for="e">Email*</label><input id="e" type="email" autocomplete="username">'; }
        });
        customElements.define('x-button', class extends HTMLElement {
          constructor() { super(); this.attachShadow({ mode: 'open' }).innerHTML = '<button type="button"><slot></slot></button>'; }
        });
      </script>
    </body>`);
    const snap = (await ask({ kind: 'snapshot' })) as { text: string };
    assert.deepEqual(snap.text.split('\n').slice(3), ['heading "Log in"', '[1] textbox "Email*"', '[2] checkbox "Remember me"', '[3] button "Next"']);
  });

  it("says where a ref is, and refuses one from an older snapshot, or whose element has gone", async () => {
    await open(LOGIN);
    const first = (await ask({ kind: 'snapshot' })) as { version: string };
    const box = (await ask({ kind: 'box', ref: 3, version: first.version })) as { x: number; y: number; name: string; editable: boolean };
    const button = await page.locator('#go').boundingBox();
    assert.deepEqual({ ...box, x: Math.round(box.x), y: Math.round(box.y) }, { x: Math.round(button!.x + button!.width / 2), y: Math.round(button!.y + button!.height / 2), name: 'Sign in', editable: false });
    assert.equal(((await ask({ kind: 'box', ref: 2, version: first.version })) as { editable: boolean }).editable, true);
    assert.deepEqual(await ask({ kind: 'box', ref: 99, version: first.version }), { missing: true });

    const second = (await ask({ kind: 'snapshot' })) as { version: string };
    assert.notEqual(second.version, first.version);
    assert.deepEqual(await ask({ kind: 'box', ref: 3, version: first.version }), { changed: true });
    await page.evaluate(`document.getElementById('go').remove()`);
    assert.deepEqual(await ask({ kind: 'box', ref: 3, version: second.version }), { changed: true });
  });

  it('says whether a ref is a password field, where it is and again once it has the keyboard', async () => {
    await open(`<input id="email" type="email" aria-label="Email"><input id="pass" type="password" aria-label="Password"><div contenteditable="true" aria-label="Comment">hi</div>`);
    const { version } = (await ask({ kind: 'snapshot' })) as { version: string };
    const is = async (ref: number) => [((await ask({ kind: 'box', ref, version })) as { password?: boolean }).password === true, ((await ask({ kind: 'focus', ref, version })) as { password?: boolean }).password === true];
    assert.deepEqual(await is(1), [false, false]);
    assert.deepEqual(await is(2), [true, true]);
    assert.deepEqual(await is(3), [false, false]);
    await page.evaluate(`document.getElementById('pass').type = 'text'`);
    assert.deepEqual(await ask({ kind: 'focus', ref: 2, version }), { changed: true }, 'a password field turned into a text box is not the field it was');
  });

  it('finds text on the page, never in a field', async () => {
    await open(LOGIN);
    assert.equal(await ask({ kind: 'has', text: 'Welcome back' }), true);
    assert.equal(await ask({ kind: 'has', text: 'hunter2' }), false);
  });

  it('scrolls the page by most of a screen, or to the top or bottom, and says when nothing moved', async () => {
    await open('<!doctype html><body style="margin:0"><button>Top</button><div style="height:5000px"></div><button>Bottom</button></body>');
    assert.deepEqual(await ask({ kind: 'scroll', to: 'up' }), { moved: false });
    assert.deepEqual(await ask({ kind: 'scroll', to: 'down' }), { moved: true });
    assert.equal(Math.round(Number(await page.evaluate('scrollY'))), Math.round(860 * 0.85));
    await ask({ kind: 'scroll', to: 'bottom' });
    assert.deepEqual(await ask({ kind: 'scroll', to: 'down' }), { moved: false });
    await ask({ kind: 'scroll', to: 'top' });
    assert.equal(await page.evaluate('scrollY'), 0);
    assert.equal(await ask({ kind: 'scroll', to: 'sideways' }), null);
  });

  it('scrolls the pane around a ref, or the biggest pane when the page itself does not scroll', async () => {
    await open(`<!doctype html><body style="margin:0;height:100vh;overflow:hidden">
      <nav style="height:200px;overflow:auto"><div style="height:600px"><button>Menu</button></div></nav>
      <main style="height:600px;overflow:auto"><div style="height:6000px"><button>Message</button></div></main></body>`);
    const snap = (await ask({ kind: 'snapshot' })) as { version: string };
    assert.deepEqual(await ask({ kind: 'scroll', to: 'down', ref: 1, version: snap.version }), { moved: true });
    assert.deepEqual(await page.evaluate(`[document.querySelector('nav').scrollTop > 0, document.querySelector('main').scrollTop]`), [true, 0]);
    await ask({ kind: 'scroll', to: 'down' });
    assert.equal(await page.evaluate(`document.querySelector('main').scrollTop`), 600 * 0.85);
    assert.deepEqual(await ask({ kind: 'scroll', to: 'down', ref: 1, version: 'old' }), { changed: true });
  });

  it('says when most of the text on the page is hidden from the list', async () => {
    const words = 'Channel message from a teammate. '.repeat(60);
    await open(`<!doctype html><body><div aria-hidden="true"><p>${words}</p><button>Send</button></div><div role="dialog"><p>loading…</p></div></body>`);
    const text = ((await ask({ kind: 'snapshot' })) as { text: string }).text;
    assert.match(text, /loading…\n\(Much of the text on this page is not in this list/);
    await open(LOGIN);
    assert.doesNotMatch(((await ask({ kind: 'snapshot' })) as { text: string }).text, /Much of the text/);
  });
});

const DIALOG = `<!doctype html><body>
  <div id="dialog" tabindex="-1"><h2>Generate report</h2><button id="go">Generate</button></div>
  <script>
    const dialog = document.getElementById('dialog');
    window.dismissed = false;
    document.addEventListener('focusin', (event) => { if (!dialog.contains(event.target)) dialog.focus(); });
    document.addEventListener('keydown', (event) => { if (event.key === 'Escape') window.dismissed = true; }, true);
    dialog.focus();
  </script>
</body>`;

const MODAL = `<!doctype html><body>
  <dialog id="dialog"><h2>Generate report</h2><button id="go">Generate</button></dialog>
  <script>document.getElementById('dialog').showModal();</script>
</body>`;

describe('the preview preload, for a person picking elements', () => {
  const events = () => page.evaluate('window.events') as Promise<Array<{ kind: string; on?: boolean; pin?: { note: string } }>>;

  it("takes a note typed over a page's dialog, which keeps the keyboard otherwise", async () => {
    await open(DIALOG);
    await ask({ kind: 'pick', on: true, next: 1 });
    await page.click('#go');
    await page.keyboard.type('Make it blue');
    await page.keyboard.press('Enter');
    await page.waitForFunction('window.events.some((e) => e.kind === "pin")');
    assert.equal((await events()).find((e) => e.kind === 'pin')?.pin?.note, 'Make it blue');
  });

  it('closes the note on Esc, then stops picking on the next, and the dialog hears neither', async () => {
    await open(DIALOG);
    await ask({ kind: 'pick', on: true, next: 1 });
    await page.click('#go');
    await page.keyboard.press('Escape');
    assert.deepEqual(await events(), []);
    await page.keyboard.press('Escape');
    assert.deepEqual(await events(), [{ kind: 'picking', on: false }]);
    assert.equal(await page.evaluate('window.dismissed'), false);
  });

  it("takes a note typed over the page's native modal dialog, and Esc leaves the dialog open", async () => {
    await open(MODAL);
    await ask({ kind: 'pick', on: true, next: 1 });
    await page.click('#go');
    await page.keyboard.type('Make it blue');
    await page.keyboard.press('Enter');
    await page.waitForFunction('window.events.some((e) => e.kind === "pin")');
    assert.equal((await events()).find((e) => e.kind === 'pin')?.pin?.note, 'Make it blue');
    await page.click('#go');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    assert.deepEqual((await events()).at(-1), { kind: 'picking', on: false });
    assert.equal(await page.evaluate('document.getElementById("dialog").open'), true);
  });

  it('takes a note in the modal dialog opened last, wherever it is on the page', async () => {
    await open(`<!doctype html><body>
      <dialog id="top"><button id="go">Generate</button></dialog>
      <dialog id="bottom"><button>Behind</button></dialog>
      <script>document.getElementById('bottom').showModal(); document.getElementById('top').showModal();</script>
    </body>`);
    await ask({ kind: 'pick', on: true, next: 1 });
    await page.click('#go');
    await page.keyboard.type('Make it blue');
    await page.keyboard.press('Enter');
    await page.waitForFunction('window.events.some((e) => e.kind === "pin")');
    assert.equal((await events()).find((e) => e.kind === 'pin')?.pin?.note, 'Make it blue');
  });
});

type Snap = { text: string; version: string; id: string; refs: number[]; frames: Array<{ id: string | null; at: number }> };

/** The app on one site, with a frame from the same site, one from another, and one hidden. */
const APP = 'http://app.test/';
const FRAMES: Record<string, string> = {
  [APP]: `<!doctype html><title>Checkout</title><body style="margin:0">
    <h1>Checkout</h1><button>Back</button>
    <iframe title="Notes" src="/notes.html" style="border:3px solid; padding:5px; width:400px; height:150px"></iframe>
    <iframe src="http://pay.test/card.html" style="width:400px; height:200px"></iframe>
    <iframe title="Tracker" src="/notes.html" style="display:none"></iframe>
    <button>Done</button></body>`,
  'http://app.test/notes.html': '<!doctype html><body><input aria-label="Note"><button>Save</button></body>',
  'http://pay.test/card.html': '<!doctype html><body><label>Name on card <input value="Ada"></label><input type="password" value="hunter2-long" aria-label="Card PIN"><button>Pay</button></body>',
  // A frame far down the page, scrolling inside, with a frame from another site at its own bottom.
  'http://app.test/far.html': `<!doctype html><title>Far</title><body style="margin:0"><button>Top</button><div style="height:3000px"></div>
    <iframe title="Outer" src="/outer.html" style="width:500px; height:500px"></iframe></body>`,
  'http://app.test/outer.html': `<!doctype html><body><label>Outer note <input id="note"></label>
    <button onclick="document.getElementById('saved').textContent = 'Saved ' + document.getElementById('note').value">Save note</button><p id="saved"></p><div style="height:1500px"></div>
    <iframe title="Card" src="http://pay.test/far-card.html" style="width:450px; height:150px"></iframe></body>`,
  // A frame drawn at half its size, with a frame from another site inside it.
  'http://app.test/scaled.html': `<!doctype html><body style="margin:0"><iframe title="Small" src="/scaled-outer.html"
    style="position:absolute; left:100px; top:100px; width:800px; height:600px; border:0; transform:scale(0.5); transform-origin:0 0"></iframe></body>`,
  'http://app.test/scaled-outer.html': `<!doctype html><body style="margin:0"><div style="height:300px"></div>
    <iframe title="Card" src="http://pay.test/far-card.html" style="width:500px; height:200px; border:0; margin-left:200px"></iframe></body>`,
  'http://pay.test/far-card.html': `<!doctype html><body><label>Name on card <input id="name"></label>
    <button onclick="document.getElementById('paid').textContent = 'Paid by ' + document.getElementById('name').value">Pay</button><p id="paid"></p></body>`,
};

describe('the preview preload, in a page with frames (issue #745)', () => {
  /** The framed page, with the preload in every frame, or only in the top one. */
  async function framed(everywhere: boolean) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
    await context.route(/^http:\/\/(app|pay)\.test\//, (route) => route.fulfill({ contentType: 'text/html', body: FRAMES[route.request().url()] ?? '' }));
    if (everywhere) await context.addInitScript(SETUP);
    const top = await context.newPage();
    await top.goto(APP);
    if (!everywhere) await top.evaluate(SETUP);
    await top.waitForLoadState('load');
    const frameAsk = (url: string, command: Record<string, unknown>) => top.frames().find((f) => f.url() === url)!.evaluate(`window.ask(${JSON.stringify(command)})`);
    return { context, top, topAsk: (command: Record<string, unknown>) => top.evaluate(`window.ask(${JSON.stringify(command)})`), frameAsk };
  }


  it("marks each frame on screen with its own frame's id, and each frame lists its own controls with no address", async () => {
    const { context, top, topAsk, frameAsk } = await framed(true);
    try {
      const snap = (await topAsk({ kind: 'snapshot' })) as Snap;
      const lines = snap.text.split('\n');
      assert.deepEqual(lines.slice(3), ['heading "Checkout"', '[1] button "Back"', 'frame "Notes"', 'frame "pay.test"', '[2] button "Done"']);
      assert.deepEqual(snap.refs.map((at) => lines[at]), ['[1] button "Back"', '[2] button "Done"']);
      const notes = (await frameAsk('http://app.test/notes.html', { kind: 'snapshot' })) as Snap;
      const card = (await frameAsk('http://pay.test/card.html', { kind: 'snapshot' })) as Snap;
      assert.deepEqual(snap.frames, [{ id: notes.id, at: 5 }, { id: card.id, at: 6 }], 'the hidden frame is not listed');
      assert.equal(notes.text, '[1] textbox "Note"\n[2] button "Save"');
      assert.deepEqual(notes.refs, [0, 1]);
      assert.equal(card.text, '[1] textbox "Name on card" value="Ada"\n[2] password "Card PIN"\n[3] button "Pay"');

      // Where each frame's page starts, inside its border and padding, and which frame is at a point.
      const outer = (await top.locator('iframe').first().boundingBox())!;
      assert.deepEqual(await topAsk({ kind: 'frame', frame: notes.id }), { x: outer.x + 8, y: outer.y + 8 });
      assert.deepEqual(await topAsk({ kind: 'frame', frame: 'gone' }), { changed: true });
      const there = (await topAsk({ kind: 'at', x: outer.x + 50, y: outer.y + 50 })) as { id: string };
      assert.equal(there.id, notes.id);
      assert.equal(await topAsk({ kind: 'at', x: 5, y: 5 }), null);

      // A ref in a frame is where it is in that frame.
      const save = (await frameAsk('http://app.test/notes.html', { kind: 'box', ref: 2, version: notes.version })) as { x: number; name: string };
      assert.equal(save.name, 'Save');
      assert.ok(save.x > 0 && save.x < 400);
    } finally {
      await context.close();
    }
  });

  it('never reads a password in a frame from another site', async () => {
    const { context, frameAsk } = await framed(true);
    try {
      await frameAsk('http://pay.test/card.html', { kind: 'snapshot' });
      assert.equal(await frameAsk('http://pay.test/card.html', { kind: 'has', text: 'hunter2' }), false);
      assert.equal(await context.pages()[0]!.frames().find((f) => f.url().startsWith('http://pay.test'))!.evaluate('window.passwordReads'), 0);
    } finally {
      await context.close();
    }
  });

  it("reads a frame of the page's own site with no preload itself, and marks one from another site with no id, so it shows as unread", async () => {
    const { context, top, topAsk } = await framed(false);
    try {
      const snap = (await topAsk({ kind: 'snapshot' })) as Snap;
      const lines = snap.text.split('\n');
      assert.deepEqual(lines.slice(3), ['heading "Checkout"', '[1] button "Back"', 'frame "Notes":', '  [2] textbox "Note"', '  [3] button "Save"', 'frame "pay.test"', '[4] button "Done"']);
      assert.deepEqual(snap.refs.map((at) => lines[at]), ['[1] button "Back"', '  [2] textbox "Note"', '  [3] button "Save"', '[4] button "Done"']);
      assert.deepEqual(snap.frames, [{ id: null, at: 8 }]);

      // Its refs are where they are on the whole page, and a point on it is this page's own.
      const save = (await topAsk({ kind: 'box', ref: 3, version: snap.version })) as { x: number; y: number; name: string };
      const real = (await top.frames().find((f) => f.url().endsWith('/notes.html'))!.locator('button').boundingBox())!;
      const outer = (await top.locator('iframe').first().boundingBox())!;
      assert.deepEqual([Math.round(save.x), Math.round(save.y), save.name], [Math.round(real.x + real.width / 2), Math.round(real.y + real.height / 2), 'Save']);
      assert.equal(await topAsk({ kind: 'at', x: outer.x + 50, y: outer.y + 30 }), null);
      const pay = (await top.locator('iframe').nth(1).boundingBox())!;
      assert.deepEqual(await topAsk({ kind: 'at', x: pay.x + 20, y: pay.y + 20 }), { id: null, x: 18, y: 18 }, 'the point in its own page, inside its default 2px border');
    } finally {
      await context.close();
    }
  });

  it('reads a blank frame its page wrote into, as an editor or a live example does', async () => {
    await open(`<!doctype html><body><iframe title="Result" style="width:400px;height:200px"></iframe></body>`);
    await page.evaluate(`(() => { const d = document.querySelector('iframe').contentDocument; d.open(); d.write('<label>First name <input value="Ada"></label><button>Submit</button>'); d.close(); })()`);
    const snap = (await ask({ kind: 'snapshot' })) as Snap;
    assert.match(snap.text, /frame "Result":\n {2}\[1\] textbox "First name" value="Ada"\n {2}\[2\] button "Submit"$/);
    assert.equal(((await ask({ kind: 'box', ref: 1, version: snap.version })) as { editable: boolean }).editable, true);
    // The field takes the keyboard, inside its frame.
    assert.deepEqual(await ask({ kind: 'focus', ref: 1, version: snap.version }), { focused: true });
    assert.equal(await page.evaluate(`[document.activeElement.tagName, document.querySelector('iframe').contentDocument.activeElement.tagName].join()`), 'IFRAME,INPUT');
  });

  it("says when a field won't take the keyboard", async () => {
    await open('<!doctype html><body><input aria-label="Locked" style="pointer-events:none" readonly><input aria-label="Off" disabled></body>');
    const snap = (await ask({ kind: 'snapshot' })) as Snap;
    assert.deepEqual(await ask({ kind: 'focus', ref: 2, version: snap.version }), { focused: false });
    assert.deepEqual(await ask({ kind: 'focus', ref: 1, version: 'old' }), { changed: true });
  });

  it("keeps the frames' messages from the page's own listeners", async () => {
    const context = await browser.newContext();
    await context.route(/^http:\/\/(app|pay)\.test\//, (route) => route.fulfill({ contentType: 'text/html', body: FRAMES[route.request().url()] ?? '' }));
    await context.addInitScript(SETUP);
    await context.addInitScript(`window.heard = 0; window.addEventListener('message', () => window.heard++);`);
    const top = await context.newPage();
    try {
      await top.goto(APP);
      await top.waitForLoadState('load');
      assert.equal(await top.evaluate('window.heard'), 0);
    } finally {
      await context.close();
    }
  });
});

describe('drive.ts in a page with real frames (issue #745)', () => {
  /**
   * drive.ts over a real page: the preload in every frame, DevTools input
   * through the page's own session, as main.ts gives it.
   */
  async function driven(url: string) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
    await context.route(/^http:\/\/(app|pay)\.test\//, (route) => route.fulfill({ contentType: 'text/html', body: FRAMES[route.request().url()] ?? '' }));
    await context.addInitScript(SETUP);
    const top = await context.newPage();
    await top.goto(url);
    await top.waitForLoadState('load');
    const cdp = await context.newCDPSession(top);
    const keys = new WeakMap<Frame, string>();
    let frames = 0;
    const keyOf = (frame: Frame) => keys.get(frame) ?? (keys.set(frame, `frame-${++frames}`), keys.get(frame)!);
    const askIn = (frame: Frame) => (command: Record<string, unknown>) => frame.evaluate(`window.ask(${JSON.stringify(command)})`).catch(() => null);
    const page: DrivenPage = {
      url: () => top.url(),
      title: () => 'Far',
      send: (method, params) => cdp.send(method as never, params as never),
      ask: askIn(top.mainFrame()),
      frames: () => top.frames().filter((f) => f !== top.mainFrame()).map((f) => ({ key: keyOf(f), origin: new URL(f.url()).origin, ask: askIn(f) })),
      focused: () => null,
      load: async () => {},
      busy: () => false,
      calls: () => [],
      console: () => [],
      shot: async () => null,
    };
    const tabs: DrivenTabs = { pages: () => [page], current: () => 0, select: () => {}, close: async () => {}, opened: async () => null };
    const frame = (path: string) => top.frames().find((f) => f.url().endsWith(path))!;
    return { context, top, tabs, frame };
  }
  const noWait = async () => {};
  const refOf = (text: string, line: string) => Number(new RegExp(`\\[(\\d+)\\] ${line}`).exec(text)?.[1]);

  it('reads, types into and clicks the controls of a frame far down the page, and of a frame from another site inside it', async () => {
    const { context, top, tabs, frame } = await driven('http://app.test/far.html');
    try {
      const read = await drive(tabs, 'snapshot', {}, 'http://app.test/', [], noWait);
      assert.match(read.snapshot, /\[1\] button "Top"\nframe "Outer" from http:\/\/app\.test:\n {2}\[2\] textbox "Outer note"\n {2}\[3\] button "Save note"\n {2}frame "Card" from http:\/\/pay\.test:\n {4}\[4\] textbox "Name on card"\n {4}\[5\] button "Pay"/);
      const typed = await drive(tabs, 'type', { ref: refOf(read.snapshot, 'textbox "Name on card"'), version: read.version, text: 'Ada Lovelace' }, 'http://app.test/', ['http://pay.test'], noWait);
      assert.equal(await frame('/far-card.html').evaluate(`document.getElementById('name').value`), 'Ada Lovelace');
      assert.ok(Number(await top.evaluate('scrollY')) > 2000, 'the page scrolled down to the frame');
      await drive(tabs, 'click', { ref: refOf(typed.snapshot, 'button "Pay"'), version: typed.version }, 'http://app.test/', ['http://pay.test'], noWait);
      assert.equal(await frame('/far-card.html').evaluate(`document.getElementById('paid').textContent`), 'Paid by Ada Lovelace');
      // Back up the outer frame, which scrolled to its bottom for the card.
      const again = await drive(tabs, 'snapshot', {}, 'http://app.test/', [], noWait);
      await drive(tabs, 'type', { ref: refOf(again.snapshot, 'textbox "Outer note"'), version: again.version, text: 'Leave at the door' }, 'http://app.test/', [], noWait);
      assert.equal(await frame('/outer.html').evaluate(`document.getElementById('note').value`), 'Leave at the door');
      const typedNote = await drive(tabs, 'snapshot', {}, 'http://app.test/', [], noWait);
      await drive(tabs, 'click', { ref: refOf(typedNote.snapshot, 'button "Save note"'), version: typedNote.version }, 'http://app.test/', [], noWait);
      assert.equal(await frame('/outer.html').evaluate(`document.getElementById('saved').textContent`), 'Saved Leave at the door');
    } finally {
      await context.close();
    }
  });

  it('scrolls the page until a place in a frame far down it is on screen, when asked where that frame starts', async () => {
    const { context, top } = await driven('http://app.test/far.html');
    try {
      const snap = JSON.parse(JSON.stringify(await top.evaluate(`window.ask({ kind: 'snapshot' })`))) as Snap;
      const outer = snap.frames[0]!.id;
      assert.equal(await top.evaluate('scrollY'), 0);
      const without = (await top.evaluate(`window.ask({ kind: 'frame', frame: ${JSON.stringify(outer)} })`)) as { y: number };
      assert.ok(without.y > 860, 'only where it is, below the screen');
      const place = (await top.evaluate(`window.ask({ kind: 'frame', frame: ${JSON.stringify(outer)}, x: 20, y: 450 })`)) as { x: number; y: number };
      assert.ok(place.y >= 0 && place.y < 860, `the place is on screen: ${place.y}`);
      assert.ok(Number(await top.evaluate('scrollY')) > 2000);
    } finally {
      await context.close();
    }
  });

  it('types into, clicks and clicks by position in a frame from another site inside a frame drawn at half its size, asking about that site first', async () => {
    const { context, tabs, frame } = await driven('http://app.test/scaled.html');
    try {
      const card = frame('/far-card.html');
      const pay = (await card.locator('button').boundingBox())!;
      const point = { x: Math.round(pay.x + pay.width / 2), y: Math.round(pay.y + pay.height / 2) };
      const shot = { width: 1280, height: 860 };
      // On screen the Pay button is drawn at half size, inside the small frame.
      assert.ok(point.x > 200 && point.x < 600 && point.y > 250 && point.y < 400, JSON.stringify(point));
      await assert.rejects(drive(tabs, 'click', { ...point, shot }, 'http://app.test/', [], noWait), /The page is on http:\/\/pay\.test, off your app/);
      assert.equal(await card.evaluate(`document.getElementById('paid').textContent`), '', 'nothing was clicked');

      const read = await drive(tabs, 'snapshot', {}, 'http://app.test/', ['http://pay.test'], noWait);
      await drive(tabs, 'type', { ref: refOf(read.snapshot, 'textbox "Name on card"'), version: read.version, text: 'Ada' }, 'http://app.test/', ['http://pay.test'], noWait);
      assert.equal(await card.evaluate(`document.getElementById('name').value`), 'Ada');
      const clicked = await drive(tabs, 'click', { ...point, shot }, 'http://app.test/', ['http://pay.test'], noWait);
      assert.equal(await card.evaluate(`document.getElementById('paid').textContent`), 'Paid by Ada', 'the click by position landed on Pay');
      await card.evaluate(`document.getElementById('paid').textContent = ''`);
      await drive(tabs, 'click', { ref: refOf(clicked.snapshot, 'button "Pay"'), version: clicked.version }, 'http://app.test/', ['http://pay.test'], noWait);
      assert.equal(await card.evaluate(`document.getElementById('paid').textContent`), 'Paid by Ada', 'the click by number landed on Pay');
    } finally {
      await context.close();
    }
  });

  it("asks before typing into a frame from another site, and types nothing there till the user says so", async () => {
    const { context, tabs, frame } = await driven('http://app.test/far.html');
    try {
      const read = await drive(tabs, 'snapshot', {}, 'http://app.test/', [], noWait);
      await assert.rejects(drive(tabs, 'type', { ref: refOf(read.snapshot, 'textbox "Name on card"'), version: read.version, text: 'Ada' }, 'http://app.test/', [], noWait), /The page is on http:\/\/pay\.test, off your app/);
      assert.equal(await frame('/far-card.html').evaluate(`document.getElementById('name').value`), '');
    } finally {
      await context.close();
    }
  });
});

describe('the preview preload, for saved logins', () => {
  let tab: Page;
  beforeEach(async () => {
    tab = await browser.newPage();
  });
  afterEach(() => tab.close());

  const FORM = `<!doctype html><body>
    <form id="login"><input id="user" type="email"><input id="pass" type="password"><button>Sign in</button></form>
    <p id="sent"></p>
    <script>
      document.getElementById('login').addEventListener('submit', (e) => {
        e.preventDefault();
        const sent = document.getElementById('sent');
        sent.textContent = String(Number(sent.textContent || 0) + 1);
      });
    </script>
  </body>`;

  const withPreload = () => `
    window.events = [];
    window.invokes = 0;
    const ipcRenderer = {
      on: () => {},
      send: (channel, message) => window.events.push(message),
      invoke: () => (window.invokes++, Promise.resolve(null)),
    };
    new Function('require', ${JSON.stringify(PRELOAD)})(() => ({ ipcRenderer }));
  `;

  const settle = () => tab.evaluate('new Promise((r) => setTimeout(r, 50))');

  it('offers a login the user typed and sent to be saved', async () => {
    await tab.setContent(FORM);
    await tab.evaluate(withPreload());
    await tab.fill('#user', 'qa@example.com');
    await tab.fill('#pass', 'typed-pass-123');
    await tab.click('button');
    assert.deepEqual(await tab.evaluate('window.events'), [{ kind: 'login', username: 'qa@example.com', password: 'typed-pass-123' }]);
  });

  it('never fills in or sends a login form by itself: a worker signs in with preview_saved_login', async () => {
    await tab.setContent(FORM);
    await tab.evaluate(withPreload());
    await settle();
    assert.equal(await tab.evaluate('window.invokes'), 0);
    assert.equal(await tab.evaluate(`document.getElementById('user').value`), '');
    assert.equal(await tab.evaluate(`document.getElementById('sent').textContent`), '');
  });

  it('offers no login whose password is too short to mask', async () => {
    await tab.setContent(FORM);
    await tab.evaluate(withPreload());
    await tab.fill('#user', 'qa@example.com');
    await tab.fill('#pass', 'abc');
    await tab.click('button');
    assert.equal(await tab.evaluate(`document.getElementById('sent').textContent`), '1');
    assert.deepEqual(await tab.evaluate('window.events'), []);
  });

  it('offers a login typed into a page with no form, sent with its button or Enter', async () => {
    await tab.setContent(`<!doctype html><body>
      <input id="user" type="email"><input id="pass" type="password"><button id="go">Sign in</button><p id="sent"></p>
      <script>document.getElementById('go').addEventListener('click', () => (document.getElementById('sent').textContent = 'sent'));</script>
    </body>`);
    await tab.evaluate(withPreload());
    await tab.fill('#user', 'qa@example.com');
    await tab.fill('#pass', 'typed-pass-123');
    await tab.click('#go');
    assert.equal(await tab.evaluate(`document.getElementById('sent').textContent`), 'sent');
    await tab.press('#pass', 'Enter');
    const offer = { kind: 'login', username: 'qa@example.com', password: 'typed-pass-123' };
    assert.deepEqual(await tab.evaluate('window.events'), [offer, offer]);
  });

  it('offers a login sent by a plain button inside a form, which sends no submit event', async () => {
    await tab.setContent(`<form><input id="user" type="email"><input id="pass" type="password"><button id="go" type="button">Sign in</button></form>`);
    await tab.evaluate(withPreload());
    await tab.fill('#user', 'qa@example.com');
    await tab.fill('#pass', 'typed-pass-123');
    await tab.click('#go');
    assert.deepEqual(await tab.evaluate('window.events'), [{ kind: 'login', username: 'qa@example.com', password: 'typed-pass-123' }]);
  });
});
