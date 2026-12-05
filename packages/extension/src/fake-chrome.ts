/**
 * Just enough of the chrome.* API for the service worker to run under node's
 * test runner: storage in memory, events tests can fire, and a record of what
 * the worker asked the debugger and the tabs for.
 */

type Listener = (...args: any[]) => unknown;

class FakeEvent {
  listeners: Listener[] = [];
  addListener(fn: Listener) {
    this.listeners.push(fn);
  }
  fire(...args: unknown[]): unknown[] {
    return this.listeners.map((fn) => fn(...args));
  }
}

class FakeArea {
  data: Record<string, unknown> = {};
  async get(key: string | string[]) {
    const keys = Array.isArray(key) ? key : [key];
    return Object.fromEntries(keys.filter((k) => k in this.data).map((k) => [k, structuredClone(this.data[k])]));
  }
  async set(items: Record<string, unknown>) {
    for (const [k, v] of Object.entries(items)) this.data[k] = structuredClone(v);
  }
  async remove(key: string | string[]) {
    for (const k of Array.isArray(key) ? key : [key]) delete this.data[k];
  }
}

export interface FakeTab {
  id: number;
  url: string;
  title: string;
  active: boolean;
  windowId: number;
}

export function fakeChrome() {
  const tabs = new Map<number, FakeTab>();
  const sent: Array<{ tabId: number; message: unknown }> = [];
  const attached = new Set<number>();
  const commands: Array<{ tabId: number; method: string }> = [];
  const chrome = {
    storage: { session: new FakeArea(), local: new FakeArea() },
    runtime: { onMessage: new FakeEvent(), onInstalled: new FakeEvent(), onStartup: new FakeEvent() },
    tabs: {
      onRemoved: new FakeEvent(),
      async get(id: number) {
        const tab = tabs.get(id);
        if (!tab) throw new Error('No tab');
        return { ...tab };
      },
      async sendMessage(tabId: number, message: unknown) {
        sent.push({ tabId, message });
      },
      async captureVisibleTab() {
        return null;
      },
    },
    webNavigation: {
      onCommitted: new FakeEvent(),
      onCompleted: new FakeEvent(),
      onHistoryStateUpdated: new FakeEvent(),
      onCreatedNavigationTarget: new FakeEvent(),
    },
    debugger: {
      onEvent: new FakeEvent(),
      onDetach: new FakeEvent(),
      async attach(target: { tabId: number }) {
        attached.add(target.tabId);
      },
      async detach(target: { tabId: number }) {
        attached.delete(target.tabId);
      },
      async sendCommand(target: { tabId: number }, method: string) {
        commands.push({ tabId: target.tabId, method });
        if (method === 'Network.getResponseBody') return { body: '{"ok":false}', base64Encoded: false };
        return {};
      },
    },
    action: { async setBadgeText() {}, async setBadgeBackgroundColor() {} },
    scripting: { async registerContentScripts() {}, async unregisterContentScripts() {} },
  };
  return { chrome, tabs, sent, attached, commands };
}

/** Lets every queued promise and timer settle. */
export const settle = () => new Promise((r) => setTimeout(r, 20));
