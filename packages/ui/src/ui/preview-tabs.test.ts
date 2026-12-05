import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

/** Just enough of a DOM for the strip: el(), closeButton(), clear() and a click. */
class FakeNode {
  className = '';
  type = '';
  title = '';
  innerHTML = '';
  children: FakeNode[] = [];
  readonly attributes = new Map<string, string>();
  private text = '';
  private readonly listeners = new Map<string, () => void>();
  constructor(readonly tagName: string) {}
  get textContent(): string {
    return this.text + this.children.map((c) => c.textContent).join('');
  }
  set textContent(value: string) {
    this.text = value;
    this.children = [];
  }
  appendChild(child: FakeNode): FakeNode {
    this.children.push(child);
    return child;
  }
  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }
  addEventListener(type: string, fn: () => void): void {
    this.listeners.set(type, fn);
  }
  click(): void {
    this.listeners.get('click')?.();
  }
}
(globalThis as { document?: unknown }).document = { createElement: (tag: string) => new FakeNode(tag.toUpperCase()) };

const { afterClose, afterStop, drawTabStrip, inSession, isBlank, MAX_TABS, startInto, tabTitle } = await import('./preview-tabs.js');

const tab = (title: string, url = 'http://localhost:5173/') => ({ title, url });

function strip(count: number, current = 0) {
  const node = new FakeNode('DIV');
  const did: string[] = [];
  const tabs = Array.from({ length: count }, (_, i) => tab(`Page ${i + 1}`));
  drawTabStrip(node as unknown as HTMLElement, tabs, current, { select: (i) => did.push(`select ${i}`), close: (i) => did.push(`close ${i}`), add: () => did.push('add') });
  const items = node.children.filter((c) => c.className.split(' ')[0] === 'preview-tab');
  return { node, did, items, add: node.children.find((c) => c.className === 'preview-tab-new') };
}

describe('the Preview tab strip', () => {
  it('shows each tab by its title, the current one marked, with a close button once there are two', () => {
    const one = strip(1);
    assert.equal(one.items.length, 1);
    assert.equal(one.items[0]!.children.length, 1, 'the only tab has no close button');
    const two = strip(2, 1);
    assert.deepEqual(two.items.map((t) => t.className), ['preview-tab', 'preview-tab current']);
    assert.deepEqual(two.items.map((t) => t.children[0]!.textContent), ['Page 1', 'Page 2']);
    assert.equal(two.items[1]!.children[0]!.attributes.get('aria-selected'), 'true');
    assert.equal(two.items[0]!.children[1]!.title, 'Close tab');
  });

  it('switches, closes and opens tabs from their buttons', () => {
    const { items, add, did } = strip(3);
    items[2]!.children[0]!.click();
    items[1]!.children[1]!.click();
    add!.click();
    assert.deepEqual(did, ['select 2', 'close 1', 'add']);
    assert.equal(add!.title, 'New tab');
  });

  it('has no + once MAX_TABS are open', () => {
    assert.ok(strip(MAX_TABS - 1).add);
    assert.equal(strip(MAX_TABS).add, undefined);
  });

  it('goes to the tab before one closed in front, or the one after when it was first, and keeps any other', () => {
    assert.equal(afterClose(3, 2, 2), 1);
    assert.equal(afterClose(3, 0, 0), 0);
    assert.equal(afterClose(3, 1, 2), 1, 'the one in front moves up a place');
    assert.equal(afterClose(3, 2, 0), 0);
  });

  it('names a tab by its address until its page has a title', () => {
    assert.equal(tabTitle('  Orders ', 'http://localhost:5173/orders'), 'Orders');
    assert.equal(tabTitle('', 'https://accounts.example.com/signin'), 'accounts.example.com/signin');
    assert.equal(tabTitle('', 'http://localhost:5173/'), 'localhost:5173');
    assert.equal(tabTitle('', ''), 'New tab');
    assert.equal(tabTitle('', 'about:blank'), 'New tab');
  });
});

describe('the Preview tabs whether or not the app runs (ASK-265)', () => {
  const app = 'http://localhost:5173/';

  it('closes on Stop only the tabs still on the app’s address, whatever their path', () => {
    const urls = ['https://example.com/', 'http://localhost:5173/orders', 'http://localhost:4000/api', 'http://localhost:5173/'];
    assert.deepEqual(afterStop(urls, 0, app).keep, [0, 2], 'another port on this Mac is another app');
  });

  it('keeps the tab in front when it stays, else the nearest kept one before it, else the first', () => {
    const urls = ['https://example.com/', 'http://localhost:5173/a', 'https://docs.example.com/'];
    assert.deepEqual(afterStop(urls, 2, app), { keep: [0, 2], current: 1 });
    assert.deepEqual(afterStop(urls, 1, app), { keep: [0, 2], current: 0 });
    assert.deepEqual(afterStop(['http://localhost:5173/', 'https://example.com/'], 0, app), { keep: [1], current: 0 });
  });

  it('leaves no tab when every one was on the app, for a blank one to take their place', () => {
    assert.deepEqual(afterStop(['http://localhost:5173/', 'http://localhost:5173/x'], 1, app).keep, []);
  });

  it('opens the app on Start in a new tab beside the others, or in place of a blank one in front', () => {
    assert.equal(startInto(['https://example.com/', 'about:blank'], 0), null, 'the outside page stays');
    assert.equal(startInto(['https://example.com/', 'about:blank'], 1), 1);
    assert.equal(startInto([''], 0), 0);
    assert.equal(startInto(Array.from({ length: MAX_TABS }, (_, i) => `https://example.com/${i}`), 3), 3, 'with MAX_TABS open, in the one in front');
  });

  it('keeps the page in front with MAX_TABS open when another tab is blank, and opens the app there', () => {
    const urls = Array.from({ length: MAX_TABS }, (_, i) => (i === 5 ? 'about:blank' : `https://example.com/${i}`));
    assert.equal(startInto(urls, 2), 5);
  });

  it('counts a tab with no address, or about:blank, as blank', () => {
    assert.equal(isBlank(''), true);
    assert.equal(isBlank('about:blank'), true);
    assert.equal(isBlank('https://example.com/'), false);
  });
});

describe('the Preview tabs when the worker’s sign-in session changes (issue #749)', () => {
  const shared = 'persist:preview-repo-0123456789abcdef';
  const own = 'persist:preview-a-ada';

  it('keeps the tabs while every one is in the session the worker uses', () => {
    assert.equal(inSession([{ partition: shared }, { partition: shared }], shared), true);
    assert.equal(inSession([], own), true);
  });

  it('retires them all, an off-app sign-in page that Stop would keep included, once one is in another session', () => {
    const tabs = [
      { url: 'http://localhost:5173/', partition: shared },
      { url: 'https://login.example.com/account', partition: shared },
    ];
    assert.deepEqual(afterStop(tabs.map((t) => t.url), 0, 'http://localhost:5173/').keep, [1], 'Stop alone keeps the off-app page');
    assert.equal(inSession(tabs, own), false);
    assert.equal(inSession([{ partition: own }, { partition: shared }], own), false);
  });
});
