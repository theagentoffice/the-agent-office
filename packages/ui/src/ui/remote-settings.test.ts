import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { RemoteDeviceView, RemoteSettings } from '@shared';
import type { Store } from '../state/store.js';

/** Enough of a DOM for the card: elements with text, classes, children and clicks. */
class FakeNode {
  className = '';
  textContent = '';
  type = '';
  id = '';
  href = '';
  target = '';
  rel = '';
  disabled = false;
  isConnected = true;
  attrs = new Map<string, string>();
  children: FakeNode[] = [];
  private clicks: Array<() => void> = [];
  classList = { add: (c: string) => void (this.className += ` ${c}`) };
  constructor(readonly tagName: string) {}
  appendChild(child: FakeNode): FakeNode {
    this.children.push(child);
    return child;
  }
  append(...children: FakeNode[]): void {
    this.children.push(...children);
  }
  replaceChildren(...children: FakeNode[]): void {
    this.children = children;
  }
  setAttribute(name: string, value: string): void {
    this.attrs.set(name, value);
  }
  addEventListener(type: string, fn: () => void): void {
    if (type === 'click') this.clicks.push(fn);
  }
  click(): void {
    for (const fn of this.clicks) fn();
  }
  querySelector(selector: string): FakeNode | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
  querySelectorAll(selector: string): FakeNode[] {
    const match = (c: FakeNode) => selector.startsWith('.') ? c.className.split(' ').includes(selector.slice(1)) : c.tagName === selector.toUpperCase();
    return this.children.flatMap((c) => [...(match(c) ? [c] : []), ...c.querySelectorAll(selector)]);
  }
}
(globalThis as { document?: unknown }).document = { createElement: (tag: string) => new FakeNode(tag.toUpperCase()) };
(globalThis as { window?: unknown }).window ??= {};
(globalThis as { BroadcastChannel?: unknown }).BroadcastChannel = undefined;

const { api } = await import('../net/client.js');
const { remoteSection } = await import('./remote-settings.js');

const settle = () => new Promise((r) => setTimeout(r, 0));
const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();
const device = (id: string, name: string, lastSeenHours: number | null, more: Partial<RemoteDeviceView> = {}): RemoteDeviceView => ({
  id,
  name,
  code: `C-${id}`,
  approvedAt: hoursAgo(100),
  lastSeen: lastSeenHours === null ? null : hoursAgo(lastSeenHours),
  ...more,
});

function setup(devices: RemoteDeviceView[]) {
  const store = {
    state: { remote: { enabled: true, link: 'online', devices, pending: [] } as RemoteSettings },
    subscribe: () => {},
  };
  const calls: string[] = [];
  (api as unknown as Record<string, unknown>).remoteRevoke = async (id: string) => void calls.push(`revoke ${id}`);
  const card = remoteSection(store as unknown as Store) as unknown as FakeNode;
  const rows = () => card.querySelectorAll('.sub-setting')
    .filter((row) => row.querySelectorAll('button').length)
    .map((row) => ({
      title: row.querySelector('.settings-label')!.textContent,
      text: row.querySelector('.m')!.textContent,
      buttons: row.querySelectorAll('button').map((b) => b.textContent),
      press: (label: string) => row.querySelectorAll('button').find((b) => b.textContent === label)!.click(),
    }));
  return { rows, calls };
}

describe('the remote control phones list', () => {
  it('shows each phone name once', () => {
    const { rows } = setup([
      device('a', 'iPhone', 30),
      device('b', 'iPhone', 2),
      device('c', 'iPhone', null),
      device('d', 'Mac browser', 1),
    ]);
    assert.deepEqual(rows().map((r) => r.title), ['iPhone', 'Mac browser']);
    assert.deepEqual(rows()[0]!.buttons, ['3 approvals', 'Revoke all']);
    assert.deepEqual(rows()[1]!.buttons, ['Revoke']);
  });

  it('describes the most recently seen of the same name', () => {
    const { rows } = setup([
      device('a', 'iPhone', 30),
      device('b', 'iPhone', 2),
      device('c', 'iPhone', null),
    ]);
    assert.match(rows()[0]!.text, /Code C-b · /);
    assert.match(rows()[0]!.text, /Last seen 2h ago/);
  });

  it('takes the code from another of the same name when the newest has none', () => {
    const { rows } = setup([device('a', 'iPhone', 30), device('b', 'iPhone', 2, { code: '' })]);
    assert.match(rows()[0]!.text, /^Code C-a · /);
  });

  it('keeps differently named phones apart', () => {
    const { rows } = setup([device('a', 'iPhone', 3), device('b', 'Android phone', 3)]);
    assert.deepEqual(rows().map((r) => r.title), ['iPhone', 'Android phone']);
  });

  it('revokes every phone of that name from Revoke all', async () => {
    const { rows, calls } = setup([
      device('a', 'iPhone', 30),
      device('b', 'iPhone', 2),
      device('d', 'Mac browser', 1),
    ]);
    rows()[0]!.press('Revoke all');
    await settle();
    await settle();
    assert.deepEqual(calls, ['revoke b', 'revoke a']);
  });

  it('opens a shared name to list and revoke two different iPhones one at a time', async () => {
    const { rows, calls } = setup([device('a', 'iPhone', 30), device('b', 'iPhone', 2)]);
    rows()[0]!.press('2 approvals');
    assert.deepEqual(rows().map((r) => [r.title, r.buttons]), [
      ['iPhone', ['Hide', 'Revoke all']],
      ['iPhone approval', ['Revoke']],
      ['iPhone approval', ['Revoke']],
    ]);
    assert.match(rows()[2]!.text, /Code C-a · .*Last seen/);
    rows()[2]!.press('Revoke');
    await settle();
    assert.deepEqual(calls, ['revoke a']);
    rows()[0]!.press('Hide');
    assert.equal(rows().length, 1);
  });
});
