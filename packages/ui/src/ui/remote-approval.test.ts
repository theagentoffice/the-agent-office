import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { RemoteSettings } from '@shared';
import type { Store } from '../state/store.js';

/** Enough of a DOM for the prompt: elements with text, attributes, clicks and keys. */
class FakeNode {
  className = '';
  textContent = '';
  type = '';
  id = '';
  disabled = false;
  hidden = false;
  focused = false;
  attrs = new Map<string, string>();
  children: FakeNode[] = [];
  private listeners = new Map<string, Array<(e: unknown) => void>>();
  constructor(readonly tagName: string) {}
  appendChild(child: FakeNode): FakeNode {
    this.children.push(child);
    return child;
  }
  append(...children: FakeNode[]): void {
    this.children.push(...children);
  }
  setAttribute(name: string, value: string): void {
    this.attrs.set(name, value);
  }
  addEventListener(type: string, fn: (e: unknown) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
  }
  dispatch(type: string, event: unknown = {}): void {
    for (const fn of this.listeners.get(type) ?? []) fn(event);
  }
  focus(): void {
    this.focused = true;
  }
}
const body = new FakeNode('BODY');
(globalThis as { document?: unknown }).document = { createElement: (tag: string) => new FakeNode(tag.toUpperCase()), body };
(globalThis as { window?: unknown }).window ??= {};

const { api } = await import('../net/client.js');
const { mountRemoteApproval } = await import('./remote-approval.js');

const all = (node: FakeNode): FakeNode[] => [node, ...node.children.flatMap(all)];
const settle = () => new Promise((r) => setTimeout(r, 0));

function setup() {
  const listeners: Array<() => void> = [];
  const store = {
    state: { remote: { enabled: true, link: 'online', devices: [], pending: [] } as RemoteSettings },
    subscribe: (fn: () => void) => void listeners.push(fn),
  };
  const ask = (pending: RemoteSettings['pending']) => {
    store.state.remote = { ...store.state.remote, pending };
    for (const fn of listeners) fn();
  };
  const calls: string[] = [];
  const a = api as unknown as Record<string, unknown>;
  a.remoteAllow = async (id: string) => void calls.push(`allow ${id}`);
  a.remoteDeny = async (id: string) => void calls.push(`deny ${id}`);
  body.children = [];
  mountRemoteApproval(store as unknown as Store);
  const modal = body.children[0]!;
  const button = (text: string) => all(modal).find((n) => n.tagName === 'BUTTON' && n.textContent === text)!;
  const text = () => all(modal).map((n) => n.textContent).filter(Boolean).join(' | ');
  return { modal, ask, calls, button, text };
}

describe('the remote control approval prompt', () => {
  it('stays hidden until a phone asks', () => {
    const { modal } = setup();
    assert.equal(modal.hidden, true);
  });

  it('names the phone and shows its code, with Allow ready to press', () => {
    const { modal, ask, button, text } = setup();
    ask([{ id: 'phone-1', name: 'iPhone', code: 'AB1 2CD' }]);
    assert.equal(modal.hidden, false);
    assert.match(text(), /Allow iPhone\?/);
    assert.match(text(), /AB1 2CD/);
    assert.equal(button('Allow').focused, true);
  });

  it('allows or denies the phone it shows', async () => {
    const { ask, button, calls } = setup();
    ask([{ id: 'phone-1', name: 'iPhone', code: 'AB1 2CD' }]);
    button('Allow').dispatch('click');
    await settle();
    ask([{ id: 'phone-2', name: 'Pixel', code: '999 000' }]);
    button('Deny').dispatch('click');
    await settle();
    assert.deepEqual(calls, ['allow phone-1', 'deny phone-2']);
  });

  it('denies on Escape, without closing the panel behind it', async () => {
    const { modal, ask, calls } = setup();
    ask([{ id: 'phone-1', name: 'iPhone', code: 'AB1 2CD' }]);
    let stopped = false;
    modal.dispatch('keydown', { key: 'Escape', preventDefault() {}, stopPropagation() { stopped = true; } });
    await settle();
    assert.deepEqual(calls, ['deny phone-1']);
    assert.equal(stopped, true);
  });

  it('goes away once nobody is asking', () => {
    const { modal, ask } = setup();
    ask([{ id: 'phone-1', name: 'iPhone', code: 'AB1 2CD' }]);
    ask([]);
    assert.equal(modal.hidden, true);
  });
});
