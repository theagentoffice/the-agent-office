import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Agent } from '@shared';

/** Enough of a DOM for a button: text, attributes, clicks and focus. */
class FakeNode {
  className = '';
  textContent = '';
  type = '';
  title = '';
  disabled = false;
  focused = false;
  attrs = new Map<string, string>();
  children: FakeNode[] = [];
  private listeners = new Map<string, Array<(e: unknown) => unknown>>();
  constructor(readonly tagName: string) {}
  append(...children: FakeNode[]): void {
    this.children.push(...children);
  }
  setAttribute(name: string, value: string): void {
    this.attrs.set(name, value);
  }
  addEventListener(type: string, fn: (e: unknown) => unknown): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
  }
  /** What a browser does on a click, and on Enter or Space on a focused button. Ignored when disabled, as a browser does. */
  click(): void {
    if (this.disabled) return;
    for (const fn of this.listeners.get('click') ?? []) void fn({});
  }
  focus(): void {
    this.focused = true;
  }
}
(globalThis as { document?: unknown }).document = { createElement: (tag: string) => new FakeNode(tag.toUpperCase()) };

const { recoveryControls } = await import('./recovery.js');
const settle = () => new Promise((r) => setTimeout(r, 0));

const ada = { id: 'a-ada', name: 'Ada', run: { id: 'run-1', startedAt: new Date().toISOString() } } as Agent;

function setup(opts: { confirm?: boolean | (() => Promise<boolean>); agent?: Agent } = {}) {
  const calls: string[] = [];
  const asked: string[] = [];
  let finishRetry: () => void = () => {};
  const controls = recoveryControls(opts.agent ?? ada, {
    stopAndRetry: (id, runId) => {
      calls.push(`stopAndRetry ${id} ${runId}`);
      return new Promise((resolve) => (finishRetry = () => resolve({ retried: true })));
    },
    confirm: async (warning) => {
      asked.push(warning);
      const c = opts.confirm ?? true;
      return typeof c === 'function' ? c() : c;
    },
    onError: (m) => void calls.push(`error ${m}`),
  });
  return { ...controls, node: controls.node as unknown as FakeNode, retry: controls.retry as unknown as FakeNode, calls, asked, finishRetry: () => finishRetry() };
}

describe('Stop and retry', () => {
  it('is a button with a name that says what it does, for keyboard and screen reader', () => {
    const { retry } = setup();
    assert.equal(retry.tagName, 'BUTTON');
    assert.equal(retry.type, 'button');
    assert.equal(retry.textContent, 'Stop and retry');
    assert.equal(retry.attrs.get('aria-label'), "Stop and retry Ada's current run");
    assert.equal(retry.attrs.get('aria-haspopup'), 'dialog');
  });

  it('is the only button offered: there is no Check status any more', () => {
    const { node, retry } = setup();
    assert.deepEqual(node.children, [retry]);
  });

  it('asks before Stop and retry, and does nothing when the user cancels', async () => {
    const { retry, calls, asked } = setup({ confirm: false });
    retry.click();
    await settle();
    assert.deepEqual(asked, ['This interrupts the current run. Unfinished background work may be lost.']);
    assert.deepEqual(calls, []);
    // Ready again, with focus back where it was.
    assert.equal(retry.disabled, false);
    assert.equal(retry.focused, true);
  });

  it('stops and retries the run it was drawn for, once confirmed', async () => {
    const { retry, calls } = setup();
    retry.click();
    await settle();
    assert.deepEqual(calls, ['stopAndRetry a-ada run-1']);
    assert.equal(retry.textContent, 'Retrying…');
  });

  it('sends one request for a double click, even while the confirmation is open', async () => {
    let answer!: (ok: boolean) => void;
    const { retry, calls, asked, finishRetry } = setup({ confirm: () => new Promise((resolve) => (answer = resolve)) });
    retry.click();
    retry.click();
    answer(true);
    await settle();
    retry.click();
    finishRetry();
    await settle();
    retry.click();
    await settle();
    assert.equal(asked.length, 1);
    assert.deepEqual(calls, ['stopAndRetry a-ada run-1']);
  });

  it('is not offered for a worker with no run to stop', () => {
    const { retry } = setup({ agent: { ...ada, run: null } });
    assert.equal(retry.disabled, true);
  });
});
