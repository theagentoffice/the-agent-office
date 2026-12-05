import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import type { VoiceModel, VoiceSettings } from '@shared';
import type { Store } from '../state/store.js';

/** Enough of a DOM for the card: tour-settings.test.ts's, plus replaceChildren, querySelectorAll, classList and clicks. */
class FakeNode {
  className = '';
  textContent = '';
  type = '';
  id = '';
  disabled = false;
  hidden = false;
  max = 0;
  value = 0;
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
  querySelectorAll(selector: string): FakeNode[] {
    const tag = selector.toUpperCase();
    return this.children.flatMap((c) => [...(c.tagName === tag ? [c] : []), ...c.querySelectorAll(selector)]);
  }
}
(globalThis as { document?: unknown }).document = { createElement: (tag: string) => new FakeNode(tag.toUpperCase()) };
let mic: string = 'granted';
(globalThis as { window?: unknown }).window = { desktop: { micAccess: async () => mic } };

const { api } = await import('../net/client.js');
const { voiceSection } = await import('./voice-settings.js');
const { MIC_DENIED_STEPS } = await import('./voice.js');

const model = (status: VoiceModel['status'], more: Partial<VoiceModel> = {}): VoiceModel => ({ status, received: 0, total: 0, error: null, ...more });

/** A store holding `voice`, and the API calls the card made, each answered by moving the store on as the server would. */
function setup(voice: VoiceSettings) {
  const calls: string[] = [];
  let listener: ((v: VoiceSettings) => void) | null = null;
  const store = {
    state: { voice },
    onVoice: (fn: (v: VoiceSettings) => void) => ((listener = fn), () => (listener = null)),
  };
  const push = (next: VoiceSettings) => {
    store.state.voice = next;
    listener?.(next);
  };
  const a = api as unknown as Record<string, unknown>;
  a.saveVoice = async (update: Partial<VoiceSettings>) => {
    calls.push(`save ${JSON.stringify(update)}`);
    push({ ...store.state.voice, ...update });
    return store.state.voice;
  };
  a.downloadVoiceModel = async () => {
    calls.push('download');
    push({ ...store.state.voice, model: model('downloading', { received: 20_000_000, total: 80_000_000 }) });
  };
  a.cancelVoiceModel = async () => {
    calls.push('cancel');
    push({ ...store.state.voice, model: model('none') });
  };
  a.deleteVoiceModel = async () => {
    calls.push('delete');
    push({ ...store.state.voice, model: model('none') });
  };
  const card = voiceSection(store as unknown as Store) as unknown as FakeNode;
  return { card, calls, push, store };
}

const all = (node: FakeNode): FakeNode[] => [node, ...node.children.flatMap(all)];
const buttons = (card: FakeNode) => all(card).filter((n) => n.tagName === 'BUTTON');
const button = (card: FakeNode, text: string) => {
  const found = buttons(card).find((b) => b.textContent === text);
  assert.ok(found, `no ${text} button in ${buttons(card).map((b) => b.textContent).join(', ')}`);
  return found;
};
const texts = (card: FakeNode) => all(card).map((n) => n.textContent).filter(Boolean);
const settle = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  mic = 'granted';
});

describe('the Voice input settings card', () => {
  it('is off by default, with the ticket’s copy', () => {
    const { card } = setup({ enabled: false, rewrite: false, model: model('none') });
    assert.ok(texts(card).some((t) => /Hold Right Option to dictate.*Downloads an ~80 MB speech model; audio never leaves your Mac\./.test(t)));
    assert.equal(button(card, 'Off').attrs.get('aria-selected'), 'true');
    assert.deepEqual(buttons(card).map((b) => b.textContent), ['On', 'Off']);
  });

  it('asks for the mic first, then turns voice on and downloads with a progress bar', async () => {
    const { card, calls } = setup({ enabled: false, rewrite: false, model: model('none') });
    button(card, 'On').click();
    await settle();
    assert.deepEqual(calls, ['save {"enabled":true}', 'download']);
    const bar = all(card).find((n) => n.tagName === 'PROGRESS');
    assert.ok(bar);
    assert.equal(bar.value, 20_000_000);
    assert.equal(bar.max, 80_000_000);
    assert.ok(texts(card).some((t) => t.includes('25%')));
    assert.ok(button(card, 'Cancel'));
  });

  it('turns nothing on when the mic is refused, and says how to allow it', async () => {
    mic = 'denied';
    const { card, calls } = setup({ enabled: false, rewrite: false, model: model('none') });
    button(card, 'On').click();
    await settle();
    assert.deepEqual(calls, []);
    assert.ok(texts(card).includes(MIC_DENIED_STEPS));
  });

  it('does not download a model already on the Mac', async () => {
    const { card, calls } = setup({ enabled: false, rewrite: false, model: model('ready') });
    button(card, 'On').click();
    await settle();
    assert.deepEqual(calls, ['save {"enabled":true}']);
  });

  it('cancels a download, which turns voice back off', async () => {
    const { card, calls } = setup({ enabled: true, rewrite: false, model: model('downloading', { received: 1, total: 10 }) });
    button(card, 'Cancel').click();
    await settle();
    assert.deepEqual(calls, ['cancel', 'save {"enabled":false}']);
    assert.ok(!all(card).some((n) => n.tagName === 'PROGRESS'));
  });

  it('shows a failed download clearly, with Try again', async () => {
    const { card, calls } = setup({ enabled: true, rewrite: false, model: model('none', { error: "Couldn't download the speech model from huggingface.co: HTTP 403." }) });
    assert.ok(texts(card).some((t) => t.includes('HTTP 403')));
    button(card, 'Try again').click();
    await settle();
    assert.deepEqual(calls, ['download']);
  });

  it('switches the clean-up on its own', async () => {
    const { card, calls } = setup({ enabled: true, rewrite: false, model: model('ready') });
    assert.ok(texts(card).includes('Clean up with AI'));
    const tabs = buttons(card).filter((b) => b.textContent === 'On');
    tabs[1]!.click();
    await settle();
    assert.deepEqual(calls, ['save {"rewrite":true}']);
  });

  it('offers to delete the model when turned off, and a link to later after Keep', async () => {
    const { card, calls } = setup({ enabled: true, rewrite: true, model: model('ready') });
    button(card, 'Off').click();
    await settle();
    assert.deepEqual(calls, ['save {"enabled":false}']);
    assert.ok(texts(card).includes('Delete the speech model too?'));
    button(card, 'Keep').click();
    assert.ok(!texts(card).includes('Delete the speech model too?'));
    button(card, 'Delete speech model').click();
    await settle();
    assert.deepEqual(calls, ['save {"enabled":false}', 'delete']);
    assert.ok(!buttons(card).some((b) => b.textContent === 'Delete speech model'));
  });

  it('deletes the model from the question', async () => {
    const { card, calls } = setup({ enabled: true, rewrite: false, model: model('ready') });
    button(card, 'Off').click();
    await settle();
    button(card, 'Delete').click();
    await settle();
    assert.deepEqual(calls, ['save {"enabled":false}', 'delete']);
  });

  it('follows the download as it goes', () => {
    const { card, push, store } = setup({ enabled: true, rewrite: false, model: model('downloading', { received: 0, total: 100 }) });
    push({ ...store.state.voice, model: model('downloading', { received: 50, total: 100 }) });
    assert.equal(all(card).find((n) => n.tagName === 'PROGRESS')?.value, 50);
    push({ ...store.state.voice, model: model('ready') });
    assert.ok(!all(card).some((n) => n.tagName === 'PROGRESS'));
  });
});
