import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { QUESTS, type Onboarding } from '@shared';
import type { Store } from '../state/store.js';

/** Just enough of a DOM for el(), appendChild and append. */
class FakeNode {
  className = '';
  textContent = '';
  type = '';
  children: FakeNode[] = [];
  constructor(readonly tagName: string) {}
  appendChild(child: FakeNode): FakeNode {
    this.children.push(child);
    return child;
  }
  append(...children: FakeNode[]): void {
    this.children.push(...children);
  }
  addEventListener(): void {}
}
(globalThis as { document?: unknown }).document = { createElement: (tag: string) => new FakeNode(tag.toUpperCase()) };

const { onboardingSection } = await import('./tour-settings.js');

function buttons(node: FakeNode): FakeNode[] {
  return [...(node.tagName === 'BUTTON' ? [node] : []), ...node.children.flatMap(buttons)];
}

function render(onboarding: Pick<Onboarding, 'done' | 'skipped' | 'tourDismissed'>): FakeNode[] {
  const store = { state: { onboarding: { tourReplay: null, ...onboarding } }, patch: () => {} } as unknown as Store;
  return buttons(onboardingSection(store) as unknown as FakeNode);
}

describe('the Onboarding settings card', () => {
  it('offers only Show the first-day setup', () => {
    assert.deepEqual(render({ done: [], skipped: [], tourDismissed: false }).map((b) => b.textContent), ['Show the first-day setup']);
  });

  it('offers no Resume, even when the setup was closed with steps left', () => {
    const shown = render({ done: [QUESTS[0]!.id], skipped: [], tourDismissed: true });
    assert.deepEqual(shown.map((b) => b.textContent), ['Show the first-day setup']);
    assert.match(shown[0]!.className, /\bprimary\b/);
  });
});
