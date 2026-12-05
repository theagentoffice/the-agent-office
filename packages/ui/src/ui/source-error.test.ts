import assert from 'node:assert/strict';
import { afterEach, describe, it, mock } from 'node:test';
import type { Health, SourceId } from '@shared';
import type { Store } from '../state/store.js';
import { connectionStatus } from './connection-status.js';

/** Just enough of a DOM for a source's error card. */
class FakeNode {
  className = '';
  type = '';
  disabled = false;
  children: FakeNode[] = [];
  attrs: Record<string, string> = {};
  listeners: Record<string, Array<(e?: unknown) => unknown>> = {};
  classList = {
    add: (c: string) => void (this.className = `${this.className} ${c}`.trim()),
    remove: (c: string) => void (this.className = this.className.split(' ').filter((x) => x !== c).join(' ')),
    contains: (c: string) => this.className.split(' ').includes(c),
  };
  private text = '';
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
  append(...children: FakeNode[]): void {
    this.children.push(...children);
  }
  setAttribute(name: string, value: string): void {
    this.attrs[name] = value;
  }
  addEventListener(type: string, fn: (e?: unknown) => unknown): void {
    (this.listeners[type] ??= []).push(fn);
  }
  find(text: string): FakeNode | undefined {
    if (this.text === text) return this;
    for (const c of this.children) {
      const hit = c.find(text);
      if (hit) return hit;
    }
    return undefined;
  }
  async click(): Promise<void> {
    for (const fn of this.listeners.click ?? []) await fn();
  }
}

(globalThis as { document?: unknown }).document = { createElement: (tag: string) => new FakeNode(tag.toUpperCase()) };
const dispatched: Array<{ type: string; detail: unknown }> = [];
(globalThis as { window?: unknown }).window = {
  dispatchEvent: (e: CustomEvent) => dispatched.push({ type: e.type, detail: e.detail }),
};

const { sourceErrorCard, sourceFailures } = await import('./tickets.js');
const { api } = await import('../net/client.js');

const CERT = "Couldn't verify api.github.com's certificate (UNABLE_TO_GET_ISSUER_CERT_LOCALLY). A network proxy (e.g. Zscaler) may be intercepting HTTPS.";

function health(over: { github?: Partial<Health['trackers']['github']>; factory?: Health['factory']; factoryError?: string | null } = {}): Health {
  const tracker = (id: 'jira' | 'linear' | 'github') => ({ id, status: 'disabled' as const, error: null, lastPoll: null });
  return {
    factory: over.factory ?? 'ok',
    factoryError: over.factoryError ?? null,
    factoryLastPoll: null,
    tracker: { ...tracker('github'), ...over.github },
    trackers: { jira: tracker('jira'), linear: tracker('linear'), github: { ...tracker('github'), ...over.github } },
  } as Health;
}

function fakeStore(): { store: Store; patches: unknown[] } {
  const patches: unknown[] = [];
  return { store: { patch: (p: unknown) => patches.push(p) } as unknown as Store, patches };
}

afterEach(() => {
  mock.restoreAll();
  dispatched.length = 0;
});

describe('the sources whose check failed', () => {
  it('are every shown source in error, the inactive trackers and 8090 included', () => {
    const h = health({ github: { status: 'error', error: CERT, lastPoll: 'then' }, factory: 'error', factoryError: "Can't reach mcp.8090.ai" });
    assert.deepEqual(sourceFailures(h, ['github', '8090']), [
      { source: 'github', error: CERT, lastPoll: 'then' },
      { source: '8090', error: "Can't reach mcp.8090.ai", lastPoll: null },
    ]);
  });

  it('leave out hidden sources, working ones, and ones waiting on a sign-in', () => {
    const h = health({ github: { status: 'error', error: CERT }, factory: 'unconfigured', factoryError: '8090 is not connected.' });
    assert.deepEqual(sourceFailures(h, ['8090']), []);
    assert.deepEqual(sourceFailures(health(), ['github', '8090']), []);
  });
});

describe('a source error card', () => {
  const failure = { source: 'github' as SourceId, error: CERT, lastPoll: null };

  it('shows the source, what went wrong, when it last worked, and a way back', () => {
    const { store } = fakeStore();
    const card = sourceErrorCard(store, failure) as unknown as FakeNode;
    assert.equal(card.attrs.role, 'alert');
    assert.ok(card.find('GitHub'), 'source badge');
    assert.ok(card.find("Can't load GitHub issues"));
    assert.ok(card.find(CERT));
    assert.ok(card.find('Has not worked since the office started.'));
    assert.ok(card.find('Reconnect'));
    assert.ok(card.find('Open Settings'));
    const recent = sourceErrorCard(store, { ...failure, lastPoll: new Date().toISOString() }) as unknown as FakeNode;
    assert.ok(recent.find('Last worked just now.'));
  });

  it('Reconnect re-runs the checks, is busy meanwhile, and puts what they found on the board', async () => {
    const { store, patches } = fakeStore();
    const fresh = health();
    let busy: { disabled: boolean; text: string } | null = null;
    const card = sourceErrorCard(store, failure) as unknown as FakeNode;
    const button = card.find('Reconnect')!;
    const refresh = mock.method(api, 'refreshTickets', async () => {
      busy = { disabled: button.disabled, text: button.textContent };
      return { tickets: [], health: fresh };
    });
    await button.click();
    assert.equal(refresh.mock.callCount(), 1);
    assert.deepEqual(busy, { disabled: true, text: 'Reconnecting…' });
    assert.deepEqual(patches, [{ tickets: [], health: fresh }]);
    assert.equal(button.disabled, false);
    assert.equal(button.textContent, 'Reconnect');
    // Redrawn while still failing, it says it was tried again.
    assert.ok((sourceErrorCard(store, failure) as unknown as FakeNode).find('Has not worked since the office started. Tried again just now.'));
  });

  it('shows why a Reconnect that could not run failed', async () => {
    const { store, patches } = fakeStore();
    const card = sourceErrorCard(store, failure) as unknown as FakeNode;
    mock.method(api, 'refreshTickets', async () => {
      throw new Error('The office server is not answering.');
    });
    await card.find('Reconnect')!.click();
    assert.deepEqual(patches, []);
    assert.ok(card.find('The office server is not answering.'));
  });

  it('Open Settings goes to the ticket sources, on this source', async () => {
    const { store } = fakeStore();
    await (sourceErrorCard(store, { ...failure, source: '8090' }) as unknown as FakeNode).find('Open Settings')!.click();
    assert.deepEqual(dispatched, [{ type: 'open-workspace-tickets', detail: { source: '8090' } }]);
  });
});

describe('a ticket source label in Settings', () => {
  it('says Connected only when the last check worked', () => {
    assert.deepEqual(connectionStatus(true, { status: 'ok', error: null }), { label: 'Connected', pill: 'pill-ok', error: null });
    assert.deepEqual(connectionStatus(true, { status: 'connecting', error: null }), { label: 'Connected', pill: 'pill-ok', error: null });
  });

  it("says Can't reach, with why, when signed in but failing", () => {
    assert.deepEqual(connectionStatus(true, { status: 'error', error: CERT }), { label: "Can't reach", pill: 'pill-warn', error: CERT });
    assert.equal(connectionStatus(true, { status: 'error', error: null }).error, 'The last check failed.');
  });

  it('says Off when it is not signed in or turned off, whatever the last check said', () => {
    assert.deepEqual(connectionStatus(false, { status: 'error', error: CERT }), { label: 'Off', pill: 'pill-off', error: null });
  });
});
